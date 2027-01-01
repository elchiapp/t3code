import { msg } from "gt-react-native";
import { mSource as m } from "gt-react-native";
import "./confirmation";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import * as Crypto from "expo-crypto";
import { WebView } from "react-native-webview";
import * as Effect from "effect/Effect";
import {
  clientAttestation,
  unavailableAttestation,
  createDeviceSharing,
  type DeviceApprovalOperations,
  createDeviceApprovalController,
  registerDeviceVersionOperations,
  createProofCollector,
} from "@t3tools/client-runtime/attestation";
import type { DeviceVersionOperations } from "@t3tools/client-runtime/attestation";
import * as Schema from "effect/Schema";
import { AttestationVersionReview } from "@t3tools/contracts/attestation";
import { classifyMobileOriginStatus, createMobileDeviceVerifier } from "./deviceVerifier";
import {
  type BundledMobilePolicy,
  pairedDeviceKeys,
  nativeTransportProtected,
  readBundledMobilePolicy,
  authenticateAttestationOwner,
  cancelAttestationAuthentication,
} from "./native";
import { mobileVersionStore } from "./versionStore";
import { googleFirmwareEvidence } from "./firmwareMetadata";
import { installVerifierRecovery } from "./hostLifecycle";
import { probeNativeTransport } from "./transportProbe";
import type { AttestationRequest, AttestationStatus } from "@t3tools/contracts/attestation";

interface WorkerReply {
  readonly id?: number;
  readonly ready?: boolean;
  readonly ok?: boolean;
  readonly value?: unknown;
  readonly error?: string;
}

const decodeFirmwareTargets = Schema.decodeUnknownSync(Schema.Array(Schema.String));
const decodeVersionReview = Schema.decodeUnknownSync(AttestationVersionReview);
const decodeHardwareResult = Schema.decodeUnknownSync(
  Schema.Struct({
    state: Schema.Literals(["verified", "approval_required"]),
    detail: Schema.optionalKey(Schema.String),
  }),
);
const collectHardwareResponse = createProofCollector();

async function collectProof(proofOrigin: string, input: unknown) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const result = await collectHardwareResponse(() =>
      fetch(proofOrigin + "/proof", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
        redirect: "error",
        signal: controller.signal,
      }),
    );
    if (!result.ok)
      throw new Error(
        result.status === 429
          ? "The VM hardware collector is busy. Check again."
          : `VM hardware proof request failed (HTTP ${result.status}).`,
      );
    const length = Number(result.headers.get("content-length"));
    if (Number.isFinite(length) && length > 524288)
      throw new Error("Evidence exceeds the size limit");
    const value = await result.text();
    if (value.length > 524288) throw new Error("Evidence exceeds the size limit");
    return JSON.parse(value);
  } finally {
    clearTimeout(timer);
  }
}

function tryReadBundledMobilePolicy(): BundledMobilePolicy | undefined {
  try {
    return readBundledMobilePolicy();
  } catch {
    return undefined;
  }
}

function mobileSharingOrigins(policy: BundledMobilePolicy): ReadonlyArray<string> {
  const modelHost = new URL(policy.modelOrigin).hostname;
  const origins = policy.environmentOrigins.filter((url) => {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "https:" && parsed.hostname === modelHost;
    } catch {
      return false;
    }
  });
  return origins.length > 0 ? origins : policy.environmentOrigins.slice(0, 1);
}

export function VerifierHost() {
  const webview = useRef<WebView<object>>(null);
  const [document, setDocument] = useState<{ html: string; id: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const documentId = useRef(0);
  const recoveries = useRef(0);
  const verify = useRef<((request: AttestationRequest) => Promise<AttestationStatus>) | null>(null);
  const classify = useRef<((origin: string) => AttestationStatus) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(
    new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>(),
  );
  const nextId = useRef(0);
  const ready = useRef(false);
  const approvedOrigins = useRef<ReadonlyArray<string>>([]);
  const stop = useRef(() => {});
  const versionOperations = useRef<DeviceVersionOperations | null>(null);
  const removeVersionOperations = useRef<(() => void) | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the native WebView verifier, signed asset and request registry in step with this host's mounted lifecycle.
  useEffect(() => {
    let active = true;
    let stopSharing: (() => void) | undefined;
    const currentAttempt = attempt;
    const unavailable = () => {
      removeVersionOperations.current?.();
      removeVersionOperations.current = null;
      cancelAttestationAuthentication();
      ready.current = false;
      const bundledPolicy = tryReadBundledMobilePolicy();
      const unavailableMessage =
        "Phone verification is unavailable. Sending requires confirmation.";
      const statusFor = (origin: string) =>
        bundledPolicy
          ? classifyMobileOriginStatus(origin, bundledPolicy, "unavailable", unavailableMessage)
          : unavailableAttestation(origin, unavailableMessage);
      clientAttestation.setDeviceVerifier(
        async (request) => statusFor(request.origin),
        bundledPolicy ? statusFor : undefined,
      );
      for (const operation of pending.current.values())
        operation.reject(new Error("Verifier stopped"));
      pending.current.clear();
    };
    stop.current = unavailable;
    const removeRecovery = installVerifierRecovery(() => {
      if (ready.current) return false;
      recoveries.current = 0;
      setError(null);
      setAttempt((value) => value + 1);
      return true;
    });
    unavailable();
    const initialize = async () => {
      const policy = readBundledMobilePolicy();
      approvedOrigins.current = policy.environmentOrigins;
      void probeNativeTransport(policy);
      const asset = Asset.fromModule(require("../../../.attestation-build/verifier.html"));
      await asset.downloadAsync();
      if (!asset.localUri) throw new Error("The bundled verifier is missing.");
      const text = await new File(asset.localUri).text();
      const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text);
      if (digest !== policy.verifierSha256)
        throw new Error("The bundled verifier does not match the signed policy.");
      if (!active) return;
      const call = (method: string, input?: unknown): Promise<unknown> => {
        if (!ready.current || !webview.current)
          return Promise.reject(new Error("Verifier is not ready"));
        const id = ++nextId.current;
        const operation = new Promise<unknown>((resolve, reject) => {
          pending.current.set(id, { resolve, reject });
          webview.current?.injectJavaScript(
            `void window.T3MobileVerifier.dispatch(${JSON.stringify({ id, method, input })}); true;`,
          );
        });
        return Effect.runPromise(
          Effect.promise(() => operation).pipe(Effect.timeout("40 seconds")),
        ).finally(() => pending.current.delete(id));
      };
      const firmwareInputs = async (evidence: unknown) => {
        const decisions = await mobileVersionStore.read();
        const measurements = decodeFirmwareTargets(
          await call("firmwareLookup", { evidence, decisions }),
        );
        return { decisions, firmwareEvidence: await googleFirmwareEvidence(measurements) };
      };
      const makeVerifier = () =>
        createMobileDeviceVerifier({
          policy,
          transportProtected: async () => active && ready.current && nativeTransportProtected(),
          prepare: async () =>
            (await call("prepare")) as {
              nonce: string;
              challenge: Readonly<Record<string, unknown>>;
              expiresAt: number;
            },
          collect: (input) => collectProof(policy.proofOrigin, input),
          verifyHardware: async (challenge, evidence) => {
            return decodeHardwareResult(
              await call("hardware", { challenge, evidence, ...(await firmwareInputs(evidence)) }),
            );
          },
          verifyInference: async () =>
            (await call("inference", { decisions: await mobileVersionStore.read() })) as {
              state: string;
              detail: string;
            },
        });
      const invalidate = () => {
        verify.current = makeVerifier();
        if (ready.current) {
          clientAttestation.setDeviceVerifier(verify.current, classify.current ?? undefined);
          clientAttestation.versionsChanged();
        }
      };
      verify.current = makeVerifier();
      classify.current = (origin) =>
        classifyMobileOriginStatus(origin, policy, "checking", "Checking device verification…");
      let authenticating: string | undefined;
      const operations: DeviceApprovalOperations = {
        review: async (origin) => {
          if (!policy.environmentOrigins.includes(origin))
            throw new Error("This environment has no trusted review policy.");
          const results = await Promise.allSettled([
            (async () => {
              const prepared = (await call("prepare")) as {
                nonce: string;
                challenge: Readonly<Record<string, unknown>>;
              };
              const evidence = await collectProof(policy.proofOrigin, {
                version: 1,
                modelOrigin: policy.modelOrigin,
                tlsSpkiSha256: policy.tlsSpkiSha256,
                nonce: prepared.nonce,
                challenge: prepared.challenge,
              });
              return decodeVersionReview(
                await call("reviewFirmware", {
                  origin,
                  challenge: prepared.challenge,
                  evidence,
                  ...(await firmwareInputs(evidence)),
                }),
              );
            })(),
            (async () =>
              decodeVersionReview(
                await call("reviewInference", {
                  origin,
                  decisions: await mobileVersionStore.read(),
                }),
              ))(),
          ]);
          const reviews = results.map((result, index): AttestationVersionReview =>
            result.status === "fulfilled"
              ? result.value
              : {
                  id: "",
                  origin,
                  component: index === 0 ? "vm-firmware" : "inference-release",
                  targetOrigin:
                    index === 0 ? policy.modelOrigin : (policy.inferenceOrigin ?? "Not configured"),
                  binding: "",
                  vendor: index === 0 ? "Google" : "Tinfoil",
                  title:
                    index === 0 ? m(msg("VM boot firmware (UEFI)")) : m(msg("Inference release")),
                  version: "Unavailable",
                  fingerprint: "",
                  previousVersion: null,
                  previousFingerprint: null,
                  eligible: false,
                  approvalState: "rejected",
                  explanation:
                    "Fresh evidence did not pass: " +
                    String(
                      result.reason instanceof Error ? result.reason.message : "Review unavailable",
                    ).slice(0, 200),
                  changes: [],
                  links: [],
                  sourceAvailability: "Source links require verified evidence.",
                  expiresAt: Date.now() + 60_000,
                },
          );
          return reviews;
        },
        authenticate: async (reason, review) => {
          authenticating = review.id;
          return authenticateAttestationOwner(reason).finally(() => {
            authenticating = undefined;
          });
        },
        read: mobileVersionStore.read,
        write: mobileVersionStore.write,
        invalidate,
      };
      const approvals = createDeviceApprovalController(operations, Date.now, () =>
        Crypto.randomUUID(),
      );
      const keys = pairedDeviceKeys();
      const sharing = keys
        ? createDeviceSharing({
            ...operations,
            keys,
            take: approvals.takeForSharing,
            now: Date.now,
            policy: async () => {
              const origins = mobileSharingOrigins(policy);
              const origin = origins[0];
              if (!active || !ready.current || !nativeTransportProtected() || !origin)
                throw new Error("Device verifier is unavailable.");
              return {
                origin,
                origins,
                modelOrigin: policy.modelOrigin,
                tlsSpkiSha256: policy.tlsSpkiSha256,
                inferenceOrigin: policy.inferenceOrigin,
              };
            },
          })
        : undefined;
      stopSharing = sharing?.stop;
      versionOperations.current = {
        defaultReviewOrigin:
          mobileSharingOrigins(policy)[0] ?? policy.environmentOrigins[0] ?? policy.modelOrigin,
        ...(sharing ? { deviceSharing: sharing.run } : {}),
        review: (origin) => approvals.review(origin),
        decide: (decision) => {
          if (decision.action === "cancel" && authenticating === decision.reviewId)
            cancelAttestationAuthentication();
          const decide = () => approvals.decide(decision.reviewId, decision.action);
          return sharing && decision.action !== "cancel" ? sharing.exclusive(decide) : decide();
        },
      };
      setDocument({ html: text, id: ++documentId.current + currentAttempt });
    };
    void initialize().catch((cause) => {
      if (active) {
        unavailable();
        setError(String(cause));
        if (__DEV__)
          console.warn("Phone verifier initialization failed:", String(cause).slice(0, 240));
      }
    });
    return () => {
      active = false;
      stopSharing?.();
      removeRecovery();
      unavailable();
    };
  }, [attempt]);

  const onMessage = (text: string) => {
    if (text.length > 524_288) return;
    let message: WorkerReply;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.ready) {
      if (!verify.current) return;
      ready.current = true;
      recoveries.current = 0;
      clientAttestation.setDeviceVerifier(verify.current, classify.current ?? undefined);
      removeVersionOperations.current?.();
      if (versionOperations.current)
        removeVersionOperations.current = registerDeviceVersionOperations(
          versionOperations.current,
        );
      for (const origin of approvedOrigins.current) {
        void clientAttestation.refresh(origin, false).then((status) => {
          if (__DEV__)
            console.info(
              "Phone verifier result:",
              JSON.stringify({
                phase: status.phase,
                message: status.message,
                checks: Object.fromEntries(
                  Object.entries(status.checks).map(([key, value]) => [key, value.state]),
                ),
              }),
            );
        });
      }
      return;
    }
    if (message.id === undefined) return;
    const operation = pending.current.get(message.id);
    if (!operation) return;
    pending.current.delete(message.id);
    if (message.ok) operation.resolve(message.value);
    else
      operation.reject(
        new Error(
          typeof message.error === "string"
            ? message.error.slice(0, 240)
            : "Device proof verification failed",
        ),
      );
  };

  const recover = (message: string) => {
    stop.current();
    if (recoveries.current < 2) {
      recoveries.current++;
      setAttempt((value) => value + 1);
    } else setError(message);
  };

  if (!document || error) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", width: 1, height: 1, opacity: 0 }}
    >
      <WebView<object>
        key={document.id}
        ref={webview}
        source={{ html: document.html, baseUrl: "https://t3-attestation.invalid/" }}
        originWhitelist={["https://t3-attestation.invalid", "about:blank"]}
        onShouldStartLoadWithRequest={(request) =>
          request.url === "about:blank" || request.url === "https://t3-attestation.invalid/"
        }
        onMessage={(event) => onMessage(event.nativeEvent.data)}
        onError={() => recover("Verifier failed")}
        onContentProcessDidTerminate={() => recover("Verifier stopped")}
        onRenderProcessGone={() => recover("Verifier stopped")}
        javaScriptEnabled
        incognito
        thirdPartyCookiesEnabled={false}
        domStorageEnabled={false}
        allowFileAccess={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode="never"
        cacheEnabled={false}
      />
    </View>
  );
}
