import { msg, T, useGT as useAttestationCopy } from "gt-react-native";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Linking, Pressable, View } from "react-native";
import type {
  AttestationVersionReview as Review,
  DeviceSharingStatus,
} from "@t3tools/contracts/attestation";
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
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { mSource as resolveAttestationCopy } from "gt-react-native";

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

function isCancelledAuthentication(cause: unknown): boolean {
  return cause instanceof Error && /did not confirm|cancelled/i.test(cause.message);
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

export function VersionReview({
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
  const deciding = useRef(new Set<string>());
  const current = useRef<ReadonlyArray<Review>>([]);
  const generation = useRef(0);
  const inspected = useRef(false);
  const previousApproval = useRef(false);
  const hasLoadError = useRef(false);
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
  const pairedPeers = linked?.peers ?? [];
  const sharedRequest = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the paired device list current so one approval automatically syncs everywhere.
  useEffect(() => {
    if (!sharing) return;
    const request = ++sharedRequest.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      if (deciding.current.size > 0) {
        timer = setTimeout(() => void check(), 2500);
        return;
      }
      let value: DeviceSharingStatus;
      try {
        value = await sharing({ action: "status" });
      } catch {
        if (mounted.current && request === sharedRequest.current) setLinked(null);
        return;
      }
      if (!mounted.current || request !== sharedRequest.current) return;
      setLinked(value);
      if (value.peers.length > 0) timer = setTimeout(() => void check(), 2500);
    };
    void check();
    return () => {
      sharedRequest.current++;
      clearTimeout(timer);
    };
  }, [sharing]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Closing the review cancels native authentication and invalidates any in-flight proof lookup.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      inspected.current = false;
      generation.current++;
      for (const review of current.current)
        if (!deciding.current.has(review.id))
          void decideAttestationVersion({ reviewId: review.id, action: "cancel" }).catch(() => {});
    };
  }, []);

  const load = useCallback(async () => {
    const request = ++generation.current;
    for (const review of current.current)
      if (!deciding.current.has(review.id))
        void decideAttestationVersion({ reviewId: review.id, action: "cancel" }).catch(() => {});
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
  }, [origin]);

  const inspect = useCallback(async () => {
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
  }, [attestationCopy, load]);

  const refreshFromVersionChange = useCallback(async () => {
    if (deciding.current.size > 0) return;
    const pendingLoad = load();
    const request = generation.current;
    const outcome = await pendingLoad.then(
      () => ({ ok: true as const }),
      (cause: unknown) => ({ ok: false as const, cause }),
    );
    if (!mounted.current || generation.current !== request) return;
    if (outcome.ok) {
      setErrorDetails(null);
      if (hasLoadError.current) {
        hasLoadError.current = false;
        setMessage(null);
      }
    } else {
      hasLoadError.current = true;
      setMessage(attestationCopy`Couldn't check the update. Try again.`);
      setErrorDetails(
        outcome.cause instanceof Error ? outcome.cause.message : "Version review is unavailable.",
      );
    }
    setBusy(false);
  }, [attestationCopy, load]);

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

  const decide = async (review: Review, action: "approve" | "revoke") => {
    setBusy(true);
    setMessage(null);
    setErrorDetails(null);
    await (async () => {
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
      const freshStatus =
        action === "approve" && sharing
          ? await sharing({ action: "status" }).catch(() => null)
          : null;
      if (mounted.current && freshStatus) setLinked(freshStatus);
      const shareTargets = (freshStatus ?? linked)?.peers ?? [];
      const shared = action === "approve" && shareTargets.length > 0;
      deciding.current.add(selected.id);
      if (shared) {
        const outcome = await shareVersion(
          selected.id,
          shareTargets.map((peer) => peer.id),
        )
          .then(
            () => ({ ok: true as const }),
            (cause: unknown) => ({ ok: false as const, cause }),
          )
          .finally(() => {
            deciding.current.delete(selected.id);
          });
        if (!outcome.ok) {
          if (mounted.current && isCancelledAuthentication(outcome.cause)) {
            setMessage(attestationCopy`Cancelled.`);
            await load().catch(() => {});
            return;
          }
          throw outcome.cause;
        }
        onChanged();
        if (mounted.current) {
          setMessage(attestationCopy`Approved here and syncing to your paired devices.`);
          await load();
        }
        return;
      }
      const result = await decideAttestationVersion({
        reviewId: selected.id,
        action,
      }).finally(() => deciding.current.delete(selected.id));
      if (result !== "cancelled") onChanged();
      if (!mounted.current) return;
      if (result === "cancelled") setMessage(attestationCopy`Cancelled.`);
      else setMessage(attestationCopy`Saved. Checking your connection…`);
      await load();
    })()
      .catch(async (cause: unknown) => {
        if (mounted.current) {
          setMessage(attestationCopy`Your approval wasn't saved. Try again or open details.`);
          setErrorDetails(cause instanceof Error ? cause.message : "Approval is unavailable.");
          await load().catch(() => {});
        }
      })
      .finally(() => {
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

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  if (!available) return null;

  const toggle = (id: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const details = (review: Review) => (
    <View className="gap-2 border-t border-border/60 pt-2.5">
      {review.eligible && (
        <Text className="text-sm text-foreground-muted">{review.explanation}</Text>
      )}
      {review.changes.map((change) => (
        <Text key={change} className="text-sm">
          • {change}
        </Text>
      ))}
      {review.links
        .filter((link) => safeLink(link.url))
        .map((link) => (
          <Pressable
            key={link.url}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(link.url)}
          >
            <Text className="text-sm font-semibold underline">{link.label}</Text>
          </Pressable>
        ))}
      <Text className="text-xs text-foreground-muted">{review.sourceAvailability}</Text>
      <Text selectable className="text-xs text-foreground-muted">
        <T>Target:</T> {review.targetOrigin}
      </Text>
      <Text selectable className="text-xs text-foreground-muted">
        <T>Previous fingerprint:</T> {review.previousFingerprint ?? attestationCopy`None`}
      </Text>
      <Text selectable className="text-xs text-foreground-muted">
        <T>This fingerprint:</T> {review.fingerprint}
      </Text>
      <Text selectable className="text-xs text-foreground-muted">
        <T>Connection or source identity:</T> {review.binding}
      </Text>
      <Text className="text-xs text-foreground-muted">
        <T>
          Publisher signatures identify the release. They do not guarantee that its changes are
          safe.
        </T>
      </Text>
      {review.approvalState === "approved" && (
        <View className="gap-2 pt-1">
          <Button
            size="compact"
            label={attestationCopy`Revoke approval`}
            disabled={busy}
            onPress={() => void decide(review, "revoke")}
          />
        </View>
      )}
    </View>
  );

  return (
    <View className="gap-3">
      {errorDetails && (
        <View className="flex-row justify-end">
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void inspect()}>
            <Text className="text-sm font-semibold">
              {busy ? attestationCopy`Checking…` : attestationCopy`Try again`}
            </Text>
          </Pressable>
        </View>
      )}
      {message && (
        <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
          {message}
        </Text>
      )}
      {busy && reviews.length === 0 && (
        <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
          <T>Checking update information…</T>
        </Text>
      )}
      {!management && !busy && !message && reviews.length > 0 && pending.length === 0 && (
        <Text className="text-sm text-foreground-muted">
          <T>No updates need approval.</T>
        </Text>
      )}
      {pending.map((review) => (
        <View key={review.id} className="gap-3 rounded-xl border border-border bg-card p-3.5">
          <View className="gap-1">
            <View className="flex-row flex-wrap items-baseline justify-between gap-2">
              <Text accessibilityRole="header" className="text-base font-semibold">
                {reviewName(review)}
              </Text>
              <Text className="font-mono text-xs text-foreground-muted">
                {versionChange(review)}
              </Text>
            </View>
            <Text className="text-sm text-foreground-muted">
              {review.eligible
                ? attestationCopy`Identity checks passed. Confirm on your device to continue.`
                : attestationCopy`We couldn't verify this version. Check again or open details.`}
            </Text>
            {!review.eligible && review.explanation ? (
              <Text className="text-sm">{review.explanation}</Text>
            ) : null}
          </View>
          {!review.eligible ? (
            <Button
              label={busy ? attestationCopy`Checking…` : attestationCopy`Try again`}
              fullWidth
              disabled={busy}
              onPress={() => void inspect()}
            />
          ) : (
            review.approvalState !== "approved" && (
              <View className="gap-2">
                <Button
                  label={attestationCopy`Approve update`}
                  tone="contrast"
                  fullWidth
                  disabled={busy}
                  onPress={() => void decide(review, "approve")}
                />
                {pairedPeers.length > 0 && (
                  <Text className="text-xs text-foreground-muted">
                    <T>Also syncs to:</T>{" "}
                    {pairedPeers.map((peer) => `${peer.label} · ${peer.id.slice(0, 6)}`).join(", ")}
                  </Text>
                )}
              </View>
            )
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: expanded.has(review.id) }}
            onPress={() => toggle(review.id)}
          >
            <Text className="text-xs font-semibold text-foreground-muted">
              <T>Update details</T>
            </Text>
          </Pressable>
          {expanded.has(review.id) && details(review)}
        </View>
      ))}
      {approved.length > 0 && (
        <View className="gap-2">
          {approved.map((review) => (
            <View key={review.id} className="gap-2 rounded-xl border border-border p-3">
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: expanded.has(review.id) }}
                onPress={() => toggle(review.id)}
                className="flex-row items-center justify-between gap-2"
              >
                <Text className="flex-1 text-sm font-semibold">
                  {reviewName(review)} · {review.version}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  <T>Approved</T>
                </Text>
              </Pressable>
              {expanded.has(review.id) && details(review)}
            </View>
          ))}
          {!busy && !message && pending.length === 0 && pairedPeers.length > 0 && (
            <Text className="text-xs text-foreground-muted">
              <T>Syncs automatically to:</T>{" "}
              {pairedPeers.map((peer) => `${peer.label} · ${peer.id.slice(0, 6)}`).join(", ")}
            </Text>
          )}
        </View>
      )}
      {errorDetails && (
        <View className="gap-2">
          <Pressable accessibilityRole="button" onPress={() => toggle("error")}>
            <Text className="text-xs font-semibold text-foreground-muted">
              <T>Error details</T>
            </Text>
          </Pressable>
          {expanded.has("error") && (
            <Text className="text-xs text-foreground-muted">{errorDetails}</Text>
          )}
        </View>
      )}
    </View>
  );
}
