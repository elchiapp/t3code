import { msg, T, useGT as useAttestationCopy } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AttestationVersionReview as Review, DeviceSharingStatus } from "@t3tools/contracts";
import {
  canReviewAttestationVersions,
  clientAttestation,
  decideAttestationVersion,
  deviceSharing,
  reviewAttestationVersions,
  sameReviewedVersion,
  shareVersion,
  subscribeDeviceVersionOperations,
} from "@t3tools/client-runtime/attestation";
import { m as resolveAttestationCopy } from "../../i18n/messages";
import { Button } from "../ui/button";

function reviewNeedsRefresh(expiresAt: number): boolean {
  return expiresAt <= Date.now() + 5_000;
}

function safeLink(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Releases reviews nobody is deciding; a running decision keeps its review. */
function cancelIdleReviews(reviews: ReadonlyArray<Review>, deciding: ReadonlySet<string>) {
  for (const review of reviews)
    if (!deciding.has(review.id))
      void decideAttestationVersion({ reviewId: review.id, action: "cancel" }).catch(() => {});
}

const allComponents: ReadonlyArray<Review["component"]> = ["vm-firmware", "inference-release"];

function reviewName(review: Review) {
  return review.component === "vm-firmware"
    ? resolveAttestationCopy(msg("Private server"))
    : review.vendor;
}

function versionChange(review: Review) {
  return review.previousVersion && review.previousVersion !== review.version
    ? `${review.previousVersion} → ${review.version}`
    : resolveAttestationCopy(msg`Version ${review.version}`);
}

export function AttestationVersionReview({
  origin,
  onChanged,
  components = allComponents,
  needsApproval = false,
  management = false,
}: {
  origin: string;
  onChanged: () => void;
  components?: ReadonlyArray<Review["component"]>;
  needsApproval?: boolean;
  management?: boolean;
}) {
  const attestationCopy = useAttestationCopy();
  const [reviews, setReviews] = useState<ReadonlyArray<Review>>([]);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string | null>(null);
  const mounted = useRef(true);
  const current = useRef<ReadonlyArray<Review>>([]);
  const generation = useRef(0);
  const inspected = useRef(false);
  const previousApproval = useRef(false);
  const hasLoadError = useRef(false);
  // Reviews whose decision is already running. The system password prompt takes focus,
  // which can close the review; cancelling then would drop an approval the user just
  // authenticated for, and the next review would ask again forever.
  const deciding = useRef(new Set<string>());
  const sharing = useSyncExternalStore(
    subscribeDeviceVersionOperations,
    deviceSharing,
    () => undefined,
  );
  const available = useSyncExternalStore(
    subscribeDeviceVersionOperations,
    canReviewAttestationVersions,
    () => false,
  );
  const [linked, setLinked] = useState<DeviceSharingStatus | null>(null);
  const activeTargets = linked?.peers.filter((peer) => peer.ready) ?? [];
  const sharedRequest = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reflects whether paired devices are online so multi-device approval can be offered.
  useEffect(() => {
    if (!sharing || busy) return;
    const request = ++sharedRequest.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const value = await sharing({ action: "status" });
        if (!mounted.current || request !== sharedRequest.current) return;
        setLinked(value);
        if (value.peers.length > 0) timer = setTimeout(() => void check(), 2500);
      } catch {
        if (mounted.current && request === sharedRequest.current) setLinked(null);
      }
    };
    void check();
    return () => {
      sharedRequest.current++;
      clearTimeout(timer);
    };
  }, [sharing, busy]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Closing the review cancels native authentication and invalidates any in-flight proof lookup.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      inspected.current = false;
      generation.current++;
      cancelIdleReviews(current.current, deciding.current);
    };
  }, []);

  const load = async () => {
    const request = ++generation.current;
    cancelIdleReviews(current.current, deciding.current);
    current.current = [];
    const next = await reviewAttestationVersions(origin);
    if (!mounted.current || request !== generation.current) {
      for (const review of next)
        void decideAttestationVersion({ reviewId: review.id, action: "cancel" }).catch(() => {});
      return;
    }
    current.current = next;
    setReviews(next);
    return next;
  };

  const inspect = async () => {
    setBusy(true);
    setMessage(null);
    setErrorDetails(null);
    hasLoadError.current = false;
    const pendingLoad = load();
    const request = generation.current;
    try {
      await pendingLoad;
    } catch (cause) {
      if (mounted.current && generation.current === request) {
        hasLoadError.current = true;
        setMessage(attestationCopy`Couldn't check the update. Try again.`);
        setErrorDetails(cause instanceof Error ? cause.message : "Version review is unavailable.");
      }
    }
    if (mounted.current && generation.current === request) setBusy(false);
  };

  const refreshFromVersionChange = async () => {
    if (deciding.current.size > 0) return;
    const pendingLoad = load();
    const request = generation.current;
    try {
      await pendingLoad;
      if (mounted.current && generation.current === request) {
        setErrorDetails(null);
        if (hasLoadError.current) {
          hasLoadError.current = false;
          setMessage(null);
        }
        setBusy(false);
      }
    } catch (cause) {
      if (mounted.current && generation.current === request) {
        hasLoadError.current = true;
        setMessage(attestationCopy`Couldn't check the update. Try again.`);
        setErrorDetails(cause instanceof Error ? cause.message : "Version review is unavailable.");
        setBusy(false);
      }
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opening this panel or discovering a new pending update loads fresh native review metadata without another user click.
  useEffect(() => {
    if (!available) return;
    const shouldInspect = !inspected.current || (needsApproval && !previousApproval.current);
    inspected.current = true;
    previousApproval.current = needsApproval;
    if (shouldInspect) void inspect();
  }, [available, inspect, needsApproval]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reloads an open review when a paired device or another window changes saved version approvals.
  useEffect(() => {
    if (!available) return;
    return clientAttestation.onVersionsChanged(() => {
      void refreshFromVersionChange();
    });
  }, [available, refreshFromVersionChange]);

  const decide = async (review: Review, action: "approve" | "revoke" | "share") => {
    setBusy(true);
    setMessage(null);
    setErrorDetails(null);
    await (async () => {
      try {
        let selected = review;
        if (reviewNeedsRefresh(review.expiresAt)) {
          const fresh = await load();
          if (!mounted.current || !fresh) return;
          const next = fresh.find((item) => item.component === review.component);
          if (!next || !sameReviewedVersion(review, next)) {
            setMessage(attestationCopy`This update changed. Review the new version below.`);
            return;
          }
          selected = next;
        }
        deciding.current.add(selected.id);
        if (action === "share") {
          try {
            await shareVersion(
              selected.id,
              activeTargets.map((peer) => peer.id),
            );
            if (mounted.current) {
              setMessage(
                attestationCopy`Approved here and sent to your paired devices. Keep T3 open on both devices to finish syncing.`,
              );
              onChanged();
              await load();
            }
          } finally {
            deciding.current.delete(selected.id);
          }
          return;
        }
        const result = await decideAttestationVersion({ reviewId: selected.id, action }).finally(
          () => deciding.current.delete(selected.id),
        );
        if (!mounted.current) return;
        if (result === "cancelled") setMessage(attestationCopy`Cancelled.`);
        else setMessage(attestationCopy`Saved. Checking your connection…`);
        if (result !== "cancelled") onChanged();
        await load();
      } catch (cause) {
        if (mounted.current) {
          if (action === "share") setMessage(attestationCopy`Check each device before retrying.`);
          else setMessage(attestationCopy`Your approval wasn't saved. Try again or open details.`);
          setErrorDetails(cause instanceof Error ? cause.message : "Approval is unavailable.");
          await load().catch(() => {});
        }
      }
    })().finally(() => {
      if (mounted.current) setBusy(false);
    });
  };

  const visible = reviews.filter((review) => components.includes(review.component));
  const pending = visible.filter(
    (review) => review.approvalState !== "approved" || !review.eligible,
  );
  const approved = visible.filter(
    (review) => review.approvalState === "approved" && review.eligible,
  );

  if (!available) return null;

  const details = (review: Review) => (
    <div className="mt-2.5 space-y-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
      {review.eligible && <p>{review.explanation}</p>}
      {review.changes.length > 0 && (
        <ul className="list-disc space-y-1 pl-4">
          {review.changes.map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
      )}
      {review.links
        .filter((link) => safeLink(link.url))
        .map((link) => (
          <p key={link.url}>
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-2"
            >
              {link.label}
            </a>
          </p>
        ))}
      <p>{review.sourceAvailability}</p>
      <div className="space-y-1 break-all font-mono text-2xs">
        <p>
          <span className="font-sans text-muted-foreground">
            <T>Target:</T>{" "}
          </span>
          {review.targetOrigin}
        </p>
        <p>
          <span className="font-sans text-muted-foreground">
            <T>Previous fingerprint:</T>{" "}
          </span>
          {review.previousFingerprint ?? attestationCopy`None`}
        </p>
        <p>
          <span className="font-sans text-muted-foreground">
            <T>This fingerprint:</T>{" "}
          </span>
          {review.fingerprint}
        </p>
        <p>
          <span className="font-sans text-muted-foreground">
            <T>Connection or source identity:</T>{" "}
          </span>
          {review.binding}
        </p>
      </div>
      <p>
        <T>
          Publisher signatures identify the release. They do not guarantee that its changes are
          safe.
        </T>
      </p>
      {review.approvalState === "approved" && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {activeTargets.length > 0 && review.eligible && (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void decide(review, "share")}
            >
              <T>Approve on paired devices</T>
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void decide(review, "revoke")}
          >
            <T>Revoke approval</T>
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <section className="space-y-3 text-xs">
      {errorDetails && (
        <div className="flex items-center justify-end">
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => void inspect()}>
            {busy ? attestationCopy`Checking…` : attestationCopy`Try again`}
          </Button>
        </div>
      )}
      {message && (
        <p role="status" className="text-muted-foreground">
          {message}
        </p>
      )}
      {busy && reviews.length === 0 && (
        <p role="status" className="text-muted-foreground">
          <T>Checking update information…</T>
        </p>
      )}
      {!management && !busy && !message && reviews.length > 0 && pending.length === 0 && (
        <p className="text-muted-foreground">
          <T>No updates need approval.</T>
        </p>
      )}
      {pending.map((review) => (
        <section
          key={review.id}
          className="space-y-3 rounded-lg border border-border/80 bg-card p-3.5"
        >
          <div className="space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="text-sm font-semibold text-foreground">{reviewName(review)}</h4>
              <span className="font-mono text-xs text-muted-foreground">
                {versionChange(review)}
              </span>
            </div>
            <p className="text-muted-foreground">
              {review.eligible
                ? attestationCopy`Identity checks passed. Confirm on your device to continue.`
                : attestationCopy`We couldn't verify this version. Check again or open details.`}
            </p>
            {!review.eligible && review.explanation && (
              <p className="break-words text-foreground">{review.explanation}</p>
            )}
          </div>
          {!review.eligible ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void inspect()}>
                {busy ? attestationCopy`Checking…` : attestationCopy`Try again`}
              </Button>
            </div>
          ) : (
            review.approvalState !== "approved" && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  {activeTargets.length > 0 ? (
                    <>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => void decide(review, "share")}
                      >
                        <T>Approve on paired devices</T>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void decide(review, "approve")}
                      >
                        <T>Approve here</T>
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => void decide(review, "approve")}
                    >
                      <T>Approve update</T>
                    </Button>
                  )}
                </div>
                {activeTargets.length > 0 && (
                  <p className="text-2xs text-muted-foreground">
                    {activeTargets
                      .map((peer) => `${peer.label} · ${peer.id.slice(0, 6)}`)
                      .join(", ")}
                  </p>
                )}
              </div>
            )
          )}
          <details className="group">
            <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRightIcon
                aria-hidden="true"
                className="size-3 transition-transform group-open:rotate-90"
              />
              <T>Update details</T>
            </summary>
            {details(review)}
          </details>
        </section>
      ))}
      {approved.length > 0 && (
        <div className="divide-y divide-border/70 rounded-lg border border-border/70">
          {approved.map((review) => (
            <details key={review.id} className="group px-3 py-2.5">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-foreground [&::-webkit-details-marker]:hidden">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <ChevronRightIcon
                    aria-hidden="true"
                    className="size-3 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                  />
                  <span className="truncate">{reviewName(review)}</span>
                  <span className="font-mono font-normal text-muted-foreground">
                    {review.version}
                  </span>
                </span>
                <span className="shrink-0 font-normal text-muted-foreground">
                  <T>Approved</T>
                </span>
              </summary>
              {details(review)}
            </details>
          ))}
        </div>
      )}
      {errorDetails && (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3 transition-transform group-open:rotate-90"
            />
            <T>Error details</T>
          </summary>
          <p className="mt-2 break-words text-muted-foreground">{errorDetails}</p>
        </details>
      )}
    </section>
  );
}
