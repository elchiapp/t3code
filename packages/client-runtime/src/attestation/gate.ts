import { msg } from "gt-i18n";
import { mSource as mFallback } from "gt-i18n";
import {
  attestationScope,
  failedAttestation,
  missingAttestation as absent,
  localAttestationOrigin as localOrigin,
} from "./scope.ts";
import type { AttestationRequest, AttestationStatus } from "@t3tools/contracts/attestation";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
export { createDeviceSharing, type SharingOperations, type DeviceKeys } from "./sharing.ts";
export { withClientAttestationThread } from "./commands.ts";
export { attestationReport, type AttestationProvider } from "./report.ts";
export { localAttestationOrigin } from "./scope.ts";
export {
  deviceSharing,
  shareVersion,
  canReviewAttestationVersions,
  defaultAttestationReviewOrigin,
  reviewAttestationVersions,
  decideAttestationVersion,
  sameReviewedVersion,
  registerDeviceVersionOperations,
  subscribeDeviceVersionOperations,
  canConfigureAttestationAuthentication,
  configureAttestationAuthentication,
  type DeviceVersionOperations,
} from "./versions.ts";
export {
  createDeviceApprovalController,
  type DeviceApprovalOperations,
  type DeviceVersionDecisionRecord,
} from "./approvals.ts";
export { createProofCollector } from "./proofCollector.mjs";

const REQUIRED_CHECKS = [
  "hardware",
  "tls_key_commitment",
  "inference",
  "environment_connection",
] as const;
const MAX_LEASE_MS = 60_000;
/** After an approval or revocation, re-check quickly until the verifier reflects it. */
const VERSION_CHANGE_WINDOW_MS = 30_000;
const VERSION_CHANGE_RECHECK_MS = 1_500;

export function requiresVersionApproval(status: AttestationStatus): boolean {
  return attestationScope(status).required.some(
    (key) =>
      (key === "hardware" || key === "inference") &&
      status.checks[key]?.state === "approval_required",
  );
}

const protectedTarget = (status: AttestationStatus) =>
  !!status.targets &&
  (status.origin === status.targets.vmOrigin ||
    !["not_offered", "not_configured"].includes(
      status.checks.inference?.state ?? "not_configured",
    ));

/**
 * The device verifier reports `not_configured` for an environment its policy does not attest
 * (for example another Mac reached over Tailscale). That is a classification, not a failed
 * proof. The confidential VM itself can never be classified this way.
 */
function unattestedEnvironment(status: AttestationStatus): boolean {
  return (
    status.targets !== undefined &&
    status.origin !== status.targets.vmOrigin &&
    absent(status.checks.environment_connection?.state)
  );
}

export function normalizeAttestationOrigin(value: string): string {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Unsupported attestation target");
  }
  return url.origin;
}

export function unavailableAttestation(
  origin: string,
  message = mFallback(msg("Device verification is unavailable.")),
): AttestationStatus {
  return { origin, phase: "unavailable", message, verifiedAt: null, expiresAt: null, checks: {} };
}

interface Entry {
  status: AttestationStatus;
  deadline: number;
  checkedGeneration: number;
  pending: Promise<AttestationStatus> | undefined;
  listeners: Set<() => void>;
  timer: AbortController | undefined;
}

export interface AttestationAuthorization {
  readonly status: AttestationStatus;
  readonly allowed: boolean;
  readonly requiresOverride: boolean;
  readonly cancelled?: boolean;
}

export interface AttestationConfirmation {
  readonly origin: string;
  readonly threadId: string;
  readonly status: AttestationStatus;
}

export class ClientAttestationGate {
  private readonly versionReviewListeners = new Set<(origin: string) => void>();
  private readonly versionChangeListeners = new Set<() => void>();
  private readonly entries = new Map<string, Entry>();
  private readonly overriddenThreads = new Map<string, Set<string>>();
  private verify: (request: AttestationRequest) => Promise<AttestationStatus>;
  private classify: ((origin: string) => AttestationStatus | undefined) | undefined;
  private generation = 0;
  private confirmOverride: ((request: AttestationConfirmation) => Promise<boolean>) | undefined;
  private readonly pendingConfirmations = new Map<string, Promise<boolean>>();
  private readonly threadProviders = new Map<string, string>();
  private readonly providerSnapshots = new WeakMap<
    AttestationStatus,
    Map<string, AttestationStatus>
  >();
  private readonly now: () => number;
  private readonly monotonic: () => number;
  private readonly versionChangeRecheckMs: number;
  private versionChangedAt = Number.NEGATIVE_INFINITY;
  constructor(
    verify: (request: AttestationRequest) => Promise<AttestationStatus>,
    now = Date.now,
    monotonic = () => performance.now(),
    options: { readonly versionChangeRecheckMs?: number } = {},
  ) {
    this.verify = verify;
    this.now = now;
    this.monotonic = monotonic;
    this.versionChangeRecheckMs = options.versionChangeRecheckMs ?? VERSION_CHANGE_RECHECK_MS;
  }

  private recentVersionChange(): boolean {
    return this.monotonic() - this.versionChangedAt < VERSION_CHANGE_WINDOW_MS;
  }

  private classifyOrigin(origin: string): AttestationStatus | undefined {
    const classified = this.classify?.(origin);
    if (!classified || classified.origin !== origin || classified.phase === "verified")
      return undefined;
    return classified;
  }

  private resetVerifier(
    verify: (request: AttestationRequest) => Promise<AttestationStatus>,
    classify: ((origin: string) => AttestationStatus | undefined) | undefined,
    refreshMode: "check" | "force",
  ): void {
    this.generation++;
    this.verify = verify;
    this.classify = classify;
    this.overriddenThreads.clear();
    for (const [origin, entry] of this.entries) {
      entry.timer?.abort();
      entry.status =
        this.classifyOrigin(origin) ??
        unavailableAttestation(origin, "Device verifier changed. Fresh verification is required.");
      entry.deadline = 0;
      entry.pending = undefined;
      this.emit(entry);
      if (entry.listeners.size > 0) void this.refresh(origin, refreshMode === "force");
      else this.schedule(origin, entry);
    }
  }

  setDeviceVerifier(
    verify: (request: AttestationRequest) => Promise<AttestationStatus>,
    classify?: (origin: string) => AttestationStatus | undefined,
  ): void {
    this.resetVerifier(verify, classify, "check");
  }

  invalidate(): void {
    this.resetVerifier(this.verify, this.classify, "check");
  }

  /**
   * An approved or revoked version changes what the verifier accepts. Check every watched
   * environment now instead of on the next scheduled check, and keep re-checking briefly:
   * the verifier can still be finishing a check that started before the decision was saved.
   */
  versionsChanged(): void {
    this.versionChangedAt = this.monotonic();
    this.resetVerifier(this.verify, this.classify, "force");
    for (const listener of this.versionChangeListeners) listener();
  }

  onVersionsChanged(listener: () => void): () => void {
    this.versionChangeListeners.add(listener);
    return () => {
      this.versionChangeListeners.delete(listener);
    };
  }

  setOverrideConfirmation(
    confirm: ((request: AttestationConfirmation) => Promise<boolean>) | undefined,
  ): void {
    this.confirmOverride = confirm;
  }

  private entry(origin: string): Entry {
    let entry = this.entries.get(origin);
    if (!entry) {
      entry = {
        status: this.classifyOrigin(origin) ?? {
          ...unavailableAttestation(origin, "Checking device verification…"),
          phase: "checking",
        },
        deadline: 0,
        checkedGeneration: -1,
        pending: undefined,
        listeners: new Set(),
        timer: undefined,
      };
      this.entries.set(origin, entry);
    }
    return entry;
  }

  setInferenceProvider(origin: string, threadId: string, instanceId: string | undefined): void {
    const key = JSON.stringify([origin, threadId]);
    if (instanceId) this.threadProviders.set(key, instanceId);
    else this.threadProviders.delete(key);
  }

  private providerStatus(status: AttestationStatus, instanceId?: string): AttestationStatus {
    if (!instanceId) return status;
    let snapshots = this.providerSnapshots.get(status);
    if (!snapshots) {
      snapshots = new Map();
      this.providerSnapshots.set(status, snapshots);
    }
    const cached = snapshots.get(instanceId);
    if (cached) return cached;
    const directCloud = instanceId === "codex" || instanceId === "claudeAgent";
    const configured = status.targets?.inferenceProviderIds.includes(instanceId) === true;
    const configurationKnown =
      !!status.targets ||
      status.phase === "verified" ||
      Object.keys(status.checks).some((key) => key.startsWith("inference:")) ||
      status.checks.environment_connection?.state === "not_configured" ||
      status.checks.inference?.state === "not_configured";
    const inference = status.checks[`inference:${instanceId}`] ?? {
      state:
        configured || (!configurationKnown && !directCloud)
          ? status.phase === "checking"
            ? "checking"
            : "unavailable"
          : directCloud
            ? "not_offered"
            : status.checks.configuration?.state === "failed"
              ? "failed"
              : "not_configured",
      detail: configured
        ? mFallback(
            msg(
              "Attestation is configured for this provider, but its verification is unavailable.",
            ),
          )
        : directCloud
          ? mFallback(
              msg(
                "This connection does not offer TEE attestation. This is not a verification failure.",
              ),
            )
          : mFallback(
              msg("Independent inference verification is not configured for this provider."),
            ),
    };
    const uncovered = status.phase === "verified" && inference.state !== "verified";
    const unusedProxy = localOrigin(status.origin) && absent(inference.state);
    const snapshot: AttestationStatus = {
      ...status,
      phase: uncovered || unusedProxy ? "unavailable" : status.phase,
      message:
        uncovered || unusedProxy
          ? (inference.detail ??
            mFallback(msg("Inference verification did not pass for the selected provider.")))
          : status.message,
      checks: { ...status.checks, inference },
    };
    snapshots.set(instanceId, snapshot);
    return snapshot;
  }

  get(origin: string, instanceId?: string): AttestationStatus {
    const entry = this.entry(origin);
    if (
      entry.status.phase === "verified" &&
      (entry.status.expiresAt === null ||
        this.now() >= entry.status.expiresAt ||
        this.monotonic() >= entry.deadline)
    ) {
      entry.status = {
        ...entry.status,
        phase: "expired",
        message: mFallback(msg("Verification expired. Checking again before sending.")),
      };
    }
    return this.providerStatus(entry.status, instanceId);
  }

  canSend(origin: string, instanceId?: string): boolean {
    const entry = this.entry(origin);
    const status = this.providerStatus(entry.status, instanceId);
    return (
      status.phase === "verified" &&
      !failedAttestation(status) &&
      status.origin === origin &&
      status.expiresAt !== null &&
      this.now() < status.expiresAt &&
      this.monotonic() < entry.deadline &&
      REQUIRED_CHECKS.every((key) => status.checks[key]?.state === "verified")
    );
  }

  canProceed(origin: string, instanceId?: string): boolean {
    const entry = this.entry(origin);
    const status = this.providerStatus(entry.status, instanceId);
    if (failedAttestation(status)) return false;
    const required = attestationScope(status).required.filter(
      (key) => !absent(status.checks[key]?.state),
    );
    if (required.length === 0) return true;
    return (
      status.expiresAt !== null &&
      this.now() < status.expiresAt &&
      this.monotonic() < entry.deadline &&
      required.every((key) => status.checks[key]?.state === "verified")
    );
  }

  hasOverride(origin: string, threadId: string, instanceId?: string): boolean {
    const provider = instanceId ?? this.threadProviders.get(JSON.stringify([origin, threadId]));
    return (
      !requiresVersionApproval(this.providerStatus(this.entry(origin).status, provider)) &&
      this.overriddenThreads.get(origin)?.has(threadId) === true
    );
  }

  onVersionReviewRequired(listener: (origin: string) => void): () => void {
    this.versionReviewListeners.add(listener);
    return () => {
      this.versionReviewListeners.delete(listener);
    };
  }

  private versionApprovalBlocked(
    origin: string,
    status: AttestationStatus,
  ): AttestationAuthorization {
    for (const listener of this.versionReviewListeners) listener(origin);
    return {
      status: {
        ...status,
        message: mFallback(
          msg(
            "A changed TEE build needs approval. Open Review versions and confirm with system authentication.",
          ),
        ),
      },
      allowed: false,
      requiresOverride: false,
    };
  }

  override(origin: string, threadId: string): void {
    if (threadId === "") return;
    const entry = this.entry(origin);
    let threads = this.overriddenThreads.get(origin);
    if (!threads) {
      threads = new Set();
      this.overriddenThreads.set(origin, threads);
    }
    threads.add(threadId);
    entry.status = { ...entry.status };
    this.emit(entry);
  }

  revokeOverride(origin: string, threadId: string): void {
    if (!this.overriddenThreads.get(origin)?.delete(threadId)) return;
    const entry = this.entry(origin);
    entry.status = { ...entry.status };
    this.emit(entry);
  }

  moveOverride(origin: string, draftId: string, threadId: string): void {
    if (draftId === threadId) return;
    const draftProvider = this.threadProviders.get(JSON.stringify([origin, draftId]));
    if (draftProvider && !this.threadProviders.has(JSON.stringify([origin, threadId]))) {
      this.threadProviders.set(JSON.stringify([origin, threadId]), draftProvider);
    }
    const threads = this.overriddenThreads.get(origin);
    if (!threads?.delete(draftId)) return;
    threads.add(threadId);
    const entry = this.entry(origin);
    entry.status = { ...entry.status };
    this.emit(entry);
  }

  private emit(entry: Entry) {
    for (const listener of entry.listeners) listener();
  }

  async refresh(origin: string, force = true): Promise<AttestationStatus> {
    const entry = this.entry(origin);
    if (entry.pending) return entry.pending;
    const started = this.now();
    const generation = this.generation;
    const monotonicStarted = this.monotonic();
    if (force || entry.status.phase === "checking") {
      entry.status = {
        ...entry.status,
        phase: "checking",
        message: mFallback(msg("Verifying connection…")),
      };
    }
    entry.pending = (async () => {
      await Promise.resolve();
      try {
        const status = await this.verify({ origin, refresh: force });
        if (generation !== this.generation)
          return unavailableAttestation(
            origin,
            "Device verifier changed. Fresh verification is required.",
          );
        if (status.origin !== origin)
          throw new Error("Verification belongs to another environment.");
        if (
          status.phase === "verified" &&
          (status.verifiedAt === null ||
            !Number.isSafeInteger(status.verifiedAt) ||
            status.verifiedAt > this.now() + 30_000 ||
            status.expiresAt === null ||
            !Number.isSafeInteger(status.expiresAt) ||
            status.expiresAt <= this.now() ||
            !REQUIRED_CHECKS.every(
              (key) =>
                status.checks[key]?.state === "verified" ||
                (key === "environment_connection" && unattestedEnvironment(status)),
            ))
        )
          throw new Error("Complete, fresh device verification is required.");
        const expiresAt =
          status.expiresAt === null ? null : Math.min(status.expiresAt, started + MAX_LEASE_MS);
        entry.status = { ...status, expiresAt };
        entry.deadline =
          monotonicStarted + (expiresAt === null ? 0 : Math.max(0, expiresAt - started));
      } catch (error) {
        if (generation !== this.generation)
          return unavailableAttestation(
            origin,
            "Device verifier changed. Fresh verification is required.",
          );
        entry.status = {
          origin,
          phase: "failed",
          message: error instanceof Error ? error.message : mFallback(msg("Verification failed.")),
          verifiedAt: null,
          expiresAt: null,
          // Keep only the verifier's policy classification that this environment is outside
          // the attestation scope; every proof result is discarded.
          checks: unattestedEnvironment(entry.status)
            ? { environment_connection: entry.status.checks.environment_connection! }
            : {},
          ...(entry.status.targets ? { targets: entry.status.targets } : {}),
        };
        entry.deadline = 0;
      } finally {
        if (generation === this.generation) {
          entry.checkedGeneration = generation;
          entry.pending = undefined;
          this.emit(entry);
          this.schedule(origin, entry);
        }
      }
      return entry.status;
    })();
    this.emit(entry);
    return entry.pending;
  }

  async authorize(origin: string, threadId: string | null = null): Promise<void> {
    const authorization = await this.authorizeWithOverride(origin, threadId);
    if (!authorization.allowed)
      throw new Error(
        authorization.cancelled ? "Sending cancelled." : authorization.status.message,
      );
  }

  async authorizeWithOverride(
    origin: string,
    threadId: string | null,
    instanceId?: string,
  ): Promise<AttestationAuthorization> {
    const provider =
      instanceId ??
      (threadId ? this.threadProviders.get(JSON.stringify([origin, threadId])) : undefined);
    let initial = this.get(origin, provider);
    if (requiresVersionApproval(initial)) {
      // The cached result may predate an approval made moments ago; only a fresh check may block.
      await this.refresh(origin, true);
      initial = this.get(origin, provider);
      if (requiresVersionApproval(initial) && this.recentVersionChange()) {
        await this.refresh(origin, true);
        initial = this.get(origin, provider);
      }
      if (requiresVersionApproval(initial)) return this.versionApprovalBlocked(origin, initial);
    }
    if (
      this.canProceed(origin, provider) &&
      attestationScope(initial).required.every((key) => absent(initial.checks[key]?.state))
    )
      return { status: initial, allowed: true, requiresOverride: false };
    if (threadId && this.hasOverride(origin, threadId, provider)) {
      if (protectedTarget(initial)) await this.refresh(origin, true);
      else void this.refresh(origin, false);
      const status = this.get(origin, provider);
      if (requiresVersionApproval(status)) return this.versionApprovalBlocked(origin, status);
      return { status, allowed: true, requiresOverride: false };
    }
    const entry = this.entry(origin);
    const known = this.get(origin, provider);
    const startGeneration = this.generation;
    if (
      this.confirmOverride &&
      threadId &&
      entry.checkedGeneration === this.generation &&
      known.phase !== "checking" &&
      !protectedTarget(known) &&
      !this.canSend(origin, provider)
    )
      void this.refresh(origin, false);
    else {
      await this.refresh(origin, false);
      if (this.generation !== startGeneration) {
        if (threadId !== null && threadId !== "") {
          const current = this.get(origin, provider);
          if (
            this.canProceed(origin, provider) &&
            attestationScope(current).required.every((key) => absent(current.checks[key]?.state))
          )
            return { status: current, allowed: true, requiresOverride: false };
          await this.refresh(origin, false);
        } else {
          return {
            status: unavailableAttestation(
              origin,
              "Device verifier changed. Fresh verification is required.",
            ),
            allowed: false,
            requiresOverride: false,
          };
        }
      }
    }
    const refreshed = this.get(origin, provider);
    if (requiresVersionApproval(refreshed)) return this.versionApprovalBlocked(origin, refreshed);
    if (this.canProceed(origin, provider))
      return { status: refreshed, allowed: true, requiresOverride: false };
    if (
      failedAttestation(refreshed) &&
      !this.canSend(origin, provider) &&
      threadId !== null &&
      threadId !== "" &&
      !this.hasOverride(origin, threadId, provider) &&
      this.confirmOverride
    ) {
      const key = JSON.stringify([origin, threadId]);
      let pending = this.pendingConfirmations.get(key);
      if (!pending) {
        const confirm = this.confirmOverride;
        const generation = this.generation;
        pending = Promise.resolve().then(async () => {
          if (this.canSend(origin, provider)) return true;
          const accepted = await confirm({
            origin,
            threadId,
            status: this.get(origin, provider),
          }).catch(() => false);
          if (!accepted || generation !== this.generation) return false;
          if (requiresVersionApproval(this.get(origin, provider))) return false;
          this.override(origin, threadId);
          return true;
        });
        this.pendingConfirmations.set(key, pending);
      }
      try {
        if (!(await pending)) {
          if (requiresVersionApproval(this.get(origin, provider)))
            return this.versionApprovalBlocked(origin, this.get(origin, provider));
          return {
            status: this.get(origin, provider),
            allowed: false,
            requiresOverride: !this.canSend(origin, provider),
            cancelled: true,
          };
        }
      } finally {
        if (this.pendingConfirmations.get(key) === pending) this.pendingConfirmations.delete(key);
      }
    }
    const status = this.get(origin, provider);
    if (requiresVersionApproval(status)) return this.versionApprovalBlocked(origin, status);
    const allowed =
      this.canProceed(origin, provider) ||
      (threadId !== null && threadId !== "" && this.hasOverride(origin, threadId, provider));
    return { status, allowed, requiresOverride: !allowed && failedAttestation(status) };
  }

  private schedule(origin: string, entry: Entry) {
    entry.timer?.abort();
    if (entry.listeners.size === 0) return;
    const delay =
      entry.status.phase === "verified" && entry.status.expiresAt !== null
        ? Math.min(10_000, Math.max(1_000, entry.status.expiresAt - this.now() - 10_000))
        : this.recentVersionChange()
          ? this.versionChangeRecheckMs
          : 15_000;
    const timer = new AbortController();
    entry.timer = timer;
    void Effect.runPromise(
      Effect.sleep(delay).pipe(Effect.andThen(Effect.promise(() => this.refresh(origin, false)))),
      { signal: timer.signal },
    ).catch(() => {});
  }

  subscribe(origin: string, listener: () => void): () => void {
    const entry = this.entry(origin);
    entry.listeners.add(listener);
    if (!this.canSend(origin) && !entry.pending) void this.refresh(origin, false);
    else this.schedule(origin, entry);
    return () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0) entry.timer?.abort();
    };
  }
}

function desktopBridge(): DesktopBridge | undefined {
  return (globalThis as { window?: { desktopBridge?: DesktopBridge } }).window?.desktopBridge;
}

export const clientAttestation = new ClientAttestationGate(async (request) => {
  const bridge = desktopBridge();
  if (!bridge?.getAttestationStatus)
    return {
      ...unavailableAttestation(request.origin, "This client has no configured device verifier."),
      checks: {
        environment_connection: { state: "not_configured" },
        inference: { state: "not_configured" },
      },
    };
  return bridge.getAttestationStatus(request);
});

desktopBridge()?.onAttestationVersionsChanged?.(() => clientAttestation.versionsChanged());
