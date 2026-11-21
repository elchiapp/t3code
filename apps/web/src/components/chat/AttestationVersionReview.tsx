import { T } from "gt-react";
import { useGT as useAttestationCopy } from "gt-react";
import { msg } from "gt-react";
import { m as resolveAttestationCopy } from "../../i18n/messages";
import { useEffect, useRef, useState } from "react";
import type { AttestationVersionReview as Review } from "@t3tools/contracts";
import {
  canReviewAttestationVersions,
  canConfigureAttestationAuthentication,
  configureAttestationAuthentication,
  decideAttestationVersion,
  reviewAttestationVersions,
  sameReviewedVersion,
} from "@t3tools/client-runtime/attestation";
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
    : resolveAttestationCopy(msg("Version {value1}", { value1: review.version }));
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
  // Reviews whose decision is already running. The system password prompt takes focus,
  // which can close this popover; cancelling then would drop an approval the user just
  // authenticated for, and the next review would ask again forever.
  const deciding = useRef(new Set<string>());
  const available = canReviewAttestationVersions();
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
    try {
      await load();
    } catch (cause) {
      if (mounted.current) {
        setMessage(attestationCopy("Couldn't check the update. Try again."));
        setErrorDetails(cause instanceof Error ? cause.message : "Version review is unavailable.");
      }
    }
    if (mounted.current) setBusy(false);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opening this panel or discovering a new pending update loads fresh native review metadata without another user click.
  useEffect(() => {
    if (!available) return;
    const shouldInspect = !inspected.current || (needsApproval && !previousApproval.current);
    inspected.current = true;
    previousApproval.current = needsApproval;
    if (shouldInspect) void inspect();
  }, [available, inspect, needsApproval]);
  const decide = async (review: Review, action: "approve" | "revoke") => {
    setBusy(true);
    setMessage(null);
    setErrorDetails(null);
    await (async () => {
      try {
        let selected = review;
        if (reviewNeedsRefresh(review.expiresAt)) {
          const fresh = await load();
          if (!mounted.current) return;
          if (!fresh) return;
          const next = fresh.find((item) => item.component === review.component);
          if (!next) {
            setMessage(attestationCopy("This update changed. Review the new version below."));
            return;
          }
          if (!sameReviewedVersion(review, next)) {
            setMessage(attestationCopy("This update changed. Review the new version below."));
            return;
          }
          selected = next;
        }
        deciding.current.add(selected.id);
        const result = await decideAttestationVersion({ reviewId: selected.id, action }).finally(
          () => deciding.current.delete(selected.id),
        );
        if (!mounted.current) return;
        if (result === "cancelled") setMessage(attestationCopy("Cancelled."));
        else setMessage(attestationCopy("Saved. Checking your connection…"));
        if (result !== "cancelled") onChanged();
        await load();
      } catch (cause) {
        if (mounted.current) {
          setMessage(attestationCopy("Your approval wasn't saved. Try again or open details."));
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
    <div className="mt-2 space-y-2 text-muted-foreground">
      <p>{review.explanation}</p>
      <ul className="list-disc space-y-1 pl-4">
        {review.changes.map((change) => (
          <li key={change}>{change}</li>
        ))}
      </ul>
      {review.links
        .filter((link) => safeLink(link.url))
        .map((link) => (
          <p key={link.url}>
            <a href={link.url} target="_blank" rel="noopener noreferrer" className="underline">
              {link.label}
            </a>
          </p>
        ))}
      <p>{review.sourceAvailability}</p>
      <p className="break-all">
        <T>Target:</T> {review.targetOrigin}
      </p>
      <p className="break-all">
        <T>Previous fingerprint:</T> {review.previousFingerprint ?? attestationCopy("None")}
      </p>
      <p className="break-all">
        <T>This fingerprint:</T> {review.fingerprint}
      </p>
      <p className="break-all">
        <T>Connection or source identity:</T> {review.binding}
      </p>
      <p>
        <T>
          Publisher signatures identify the release. They do not guarantee that its changes are
          safe.
        </T>
      </p>
      {review.approvalState === "approved" && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void decide(review, "revoke")}
        >
          <T>Revoke approval</T>
        </Button>
      )}
    </div>
  );
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">
          {management ? attestationCopy("Saved approvals") : attestationCopy("Updates")}
        </h3>
        {(errorDetails || pending.some((review) => !review.eligible)) && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void inspect()}>
            {busy ? attestationCopy("Checking…") : attestationCopy("Try again")}
          </Button>
        )}
      </div>
      {message && (
        <p role="status" className="text-muted-foreground">
          {message}
        </p>
      )}
      {busy && reviews.length === 0 && (
        <p role="status">
          <T>Checking update information…</T>
        </p>
      )}
      {!management && !busy && !message && reviews.length > 0 && pending.length === 0 && (
        <p>
          <T>No updates need approval.</T>
        </p>
      )}
      {pending.map((review) => (
        <section key={review.id} className="space-y-2 rounded border p-3">
          <h4 className="font-semibold">
            {reviewName(review)} {review.eligible ? "update" : attestationCopy("needs attention")}
          </h4>
          <p className="font-medium">{versionChange(review)}</p>
          <p>
            {review.eligible
              ? attestationCopy("The identity checks passed. Approve this version to continue.")
              : attestationCopy("We couldn't verify this version. Check again or open details.")}
          </p>
          {review.approvalState !== "approved" && (
            <Button
              size="sm"
              disabled={busy || !review.eligible}
              onClick={() => void decide(review, "approve")}
            >
              <T>Approve update</T>
            </Button>
          )}
          {review.eligible && (
            <p className="text-muted-foreground">
              <T>Your device will ask you to confirm your identity.</T>
            </p>
          )}
          <details>
            <summary className="cursor-pointer">
              <T>Update details</T>
            </summary>
            {details(review)}
          </details>
        </section>
      ))}
      {approved.length > 0 && (
        <div className="space-y-2">
          {approved.map((review) => (
            <details key={review.id} className="rounded border p-3">
              <summary className="cursor-pointer font-medium">
                {reviewName(review)} · {review.version} <T>· Approved</T>
              </summary>
              {details(review)}
            </details>
          ))}
        </div>
      )}
      {errorDetails && (
        <details>
          <summary className="cursor-pointer">
            <T>Error details</T>
          </summary>
          <p className="mt-2 break-words">{errorDetails}</p>
        </details>
      )}
      {canConfigureAttestationAuthentication() && (
        <details>
          <summary className="cursor-pointer">
            <T>Device approval setup</T>
          </summary>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void configureAttestationAuthentication()
                .then(
                  (ready) => {
                    if (mounted.current)
                      setMessage(
                        ready
                          ? attestationCopy("Device approval is ready.")
                          : attestationCopy("Setup cancelled."),
                      );
                  },
                  () => {
                    if (mounted.current)
                      setMessage(attestationCopy("Couldn't set up device approval."));
                  },
                )
                .finally(() => {
                  if (mounted.current) setBusy(false);
                });
            }}
          >
            <T>Enable approval on this device</T>
          </Button>
        </details>
      )}
    </section>
  );
}
