import { T } from "gt-react-native";
import { useGT as useAttestationCopy } from "gt-react-native";
import { msg } from "gt-react-native";
import { m as resolveAttestationCopy } from "../../i18n/messages";
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import type { AttestationVersionReview as Review } from "@t3tools/contracts";
import {
  canReviewAttestationVersions,
  decideAttestationVersion,
  reviewAttestationVersions,
  sameReviewedVersion,
} from "@t3tools/client-runtime/attestation";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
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
  const current = useRef<ReadonlyArray<Review>>([]);
  const generation = useRef(0);
  const inspected = useRef(false);
  const previousApproval = useRef(false);
  const available = canReviewAttestationVersions();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Closing the review cancels native authentication and invalidates any in-flight proof lookup.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      inspected.current = false;
      generation.current++;
      for (const review of current.current)
        void decideAttestationVersion({ reviewId: review.id, action: "cancel" }).catch(() => {});
    };
  }, []);
  const load = useCallback(async () => {
    const request = ++generation.current;
    for (const review of current.current)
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
    try {
      await load();
    } catch (cause) {
      if (mounted.current) {
        setMessage(attestationCopy("Couldn't check the update. Try again."));
        setErrorDetails(cause instanceof Error ? cause.message : "Version review is unavailable.");
      }
    }
    if (mounted.current) setBusy(false);
  }, [attestationCopy, load]);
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
        const result = await decideAttestationVersion({ reviewId: selected.id, action });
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
    <View className="gap-2">
      <Text className="text-sm text-foreground-muted">{review.explanation}</Text>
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
            <Text className="text-sm font-semibold">{link.label}</Text>
          </Pressable>
        ))}
      <Text className="text-xs text-foreground-muted">{review.sourceAvailability}</Text>
      <Text selectable className="text-xs">
        <T>Target:</T> {review.targetOrigin}
      </Text>
      <Text selectable className="text-xs">
        <T>Previous fingerprint:</T> {review.previousFingerprint ?? attestationCopy("None")}
      </Text>
      <Text selectable className="text-xs">
        <T>This fingerprint:</T> {review.fingerprint}
      </Text>
      <Text selectable className="text-xs">
        <T>Connection or source identity:</T> {review.binding}
      </Text>
      <Text className="text-xs text-foreground-muted">
        <T>
          Publisher signatures identify the release. They do not guarantee that its changes are
          safe.
        </T>
      </Text>
      {review.approvalState === "approved" && (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={() => void decide(review, "revoke")}
          className="rounded-xl bg-card-alt px-4 py-3"
        >
          <Text className="text-center font-semibold">
            <T>Revoke approval</T>
          </Text>
        </Pressable>
      )}
    </View>
  );
  return (
    <View className="gap-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text accessibilityRole="header" className="text-lg font-semibold">
          {management ? attestationCopy("Saved approvals") : attestationCopy("Updates")}
        </Text>
        {(errorDetails || pending.some((review) => !review.eligible)) && (
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void inspect()}>
            <Text className="text-sm font-semibold">
              {busy ? attestationCopy("Checking…") : attestationCopy("Try again")}
            </Text>
          </Pressable>
        )}
      </View>
      {message && (
        <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
          {message}
        </Text>
      )}
      {busy && reviews.length === 0 && (
        <Text accessibilityLiveRegion="polite" className="text-sm">
          <T>Checking update information…</T>
        </Text>
      )}
      {!management && !busy && !message && reviews.length > 0 && pending.length === 0 && (
        <Text className="text-sm">
          <T>No updates need approval.</T>
        </Text>
      )}
      {pending.map((review) => (
        <View key={review.id} className="gap-3 rounded-xl border border-border p-3">
          <Text accessibilityRole="header" className="font-semibold">
            {reviewName(review)} {review.eligible ? "update" : attestationCopy("needs attention")}
          </Text>
          <Text className="text-sm font-semibold">{versionChange(review)}</Text>
          <Text className="text-sm">
            {review.eligible
              ? attestationCopy("The identity checks passed. Approve this version to continue.")
              : attestationCopy("We couldn't verify this version. Check again or open details.")}
          </Text>
          {review.approvalState !== "approved" && (
            <Button
              label={attestationCopy("Approve update")}
              tone="contrast"
              disabled={busy || !review.eligible}
              onPress={() => void decide(review, "approve")}
            />
          )}
          {review.eligible && (
            <Text className="text-xs text-foreground-muted">
              <T>Your device will ask you to confirm your identity.</T>
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: expanded.has(review.id) }}
            onPress={() => toggle(review.id)}
          >
            <Text className="text-sm font-semibold">
              <T>Update details</T>
            </Text>
          </Pressable>
          {expanded.has(review.id) && details(review)}
        </View>
      ))}
      {approved.map((review) => (
        <View key={review.id} className="gap-2 rounded-xl border border-border p-3">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: expanded.has(review.id) }}
            onPress={() => toggle(review.id)}
          >
            <Text className="font-semibold">
              {reviewName(review)} · {review.version} <T>· Approved</T>
            </Text>
          </Pressable>
          {expanded.has(review.id) && details(review)}
        </View>
      ))}
      {errorDetails && (
        <View className="gap-2">
          <Pressable accessibilityRole="button" onPress={() => toggle("error")}>
            <Text className="text-sm font-semibold">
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
