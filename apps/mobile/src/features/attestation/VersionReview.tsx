import { T } from "gt-react-native";
import { useGT as useAttestationCopy } from "gt-react-native";
import { msg } from "gt-react-native";
import { m as resolveAttestationCopy } from "../../i18n/messages";
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import type {
  AttestationVersionReview as Review,
  DeviceSharingRequest,
  DeviceSharingStatus,
} from "@t3tools/contracts";
import {
  deviceSharing,
  shareVersion,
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
  const sharing = deviceSharing();
  const [linked, setLinked] = useState<DeviceSharingStatus | null>(null);
  const [sharingError, setSharingError] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const activeTargets = linked?.peers.filter((d) => d.ready) ?? [];
  const sharedRequest = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- While the shield is visible, reflect discoveries and expiring peer requests from the device verifier.
  useEffect(() => {
    if (!sharing || busy || sharingError) return;
    const generation = ++sharedRequest.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const value = await sharing({ action: "status" });
        if (generation !== sharedRequest.current) return;
        setLinked(value);
        if (value.pairing || value.peers.length) timer = setTimeout(() => void check(), 2500);
      } catch {
        if (generation === sharedRequest.current) setSharingError(true);
      }
    };
    void check();
    return () => {
      sharedRequest.current++;
      clearTimeout(timer);
    };
  }, [sharing, busy, sharingError]);

  const manage = async (command: DeviceSharingRequest) => {
    if (!sharing || busy) return;
    sharedRequest.current++;
    setBusy(true);
    setSharingError(false);
    setRemoving(null);
    setMessage(null);
    try {
      const state = await sharing(command);
      if (mounted.current) setLinked(state);
    } catch {
      if (mounted.current) setSharingError(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const available = canReviewAttestationVersions();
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
    try {
      await load();
    } catch (cause) {
      if (mounted.current) {
        setMessage(attestationCopy`Couldn't check the update. Try again.`);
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
  const decide = async (review: Review, action: "approve" | "revoke" | "share") => {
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
            setMessage(attestationCopy`This update changed. Review the new version below.`);
            return;
          }
          if (!sameReviewedVersion(review, next)) {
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
              activeTargets.map((d) => d.id),
            );
            if (mounted.current) {
              setMessage(
                attestationCopy`Approved here. Keep T3 open on both devices and check the receiving shield.`,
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

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  if (!available) return null;
  const toggle = (id: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const share = (review: Review) =>
    !sharingError &&
    activeTargets.length > 0 &&
    review.eligible &&
    (review.approvalState === "required" || review.approvalState === "approved") ? (
      <View className="gap-1">
        <Button
          label={attestationCopy`Approve on paired devices`}
          disabled={busy}
          onPress={() => void decide(review, "share")}
        />
        <Text className="text-xs text-foreground-muted">
          {activeTargets.map((d) => d.label + " · " + d.id.slice(0, 6)).join(", ")}
        </Text>
      </View>
    ) : null;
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
        <T>Previous fingerprint:</T> {review.previousFingerprint ?? attestationCopy`None`}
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
      {review.approvalState === "approved" && share(review)}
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
          {management ? attestationCopy`Saved approvals` : attestationCopy`Updates`}
        </Text>
        {(errorDetails || pending.some((review) => !review.eligible)) && (
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void inspect()}>
            <Text className="text-sm font-semibold">
              {busy ? attestationCopy`Checking…` : attestationCopy`Try again`}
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
            {reviewName(review)} {review.eligible ? "update" : attestationCopy`needs attention`}
          </Text>
          <Text className="text-sm font-semibold">{versionChange(review)}</Text>
          <Text className="text-sm">
            {review.eligible
              ? attestationCopy`The identity checks passed. Approve this version to continue.`
              : attestationCopy`We couldn't verify this version. Check again or open details.`}
          </Text>
          {review.approvalState !== "approved" && (
            <Button
              label={
                activeTargets.length
                  ? attestationCopy`Approve here`
                  : attestationCopy`Approve update`
              }
              tone="contrast"
              disabled={busy || !review.eligible}
              onPress={() => void decide(review, "approve")}
            />
          )}
          {share(review)}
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
      {sharing && (linked || sharingError) && (
        <View className="gap-3 border-t border-border pt-3">
          <Text className="font-semibold">
            <T>Paired devices</T>
          </Text>
          {sharingError ? (
            <>
              <Text>
                <T>Check your device lock and connection. Local approval is still available.</T>
              </Text>
              <Button
                label={attestationCopy`Try again`}
                disabled={busy}
                onPress={() => void manage({ action: "status" })}
              />
            </>
          ) : (
            linked && (
              <>
                {linked.peers.map((peer) => (
                  <View
                    key={peer.id}
                    className="flex-row flex-wrap items-center justify-between gap-1"
                  >
                    <View>
                      <Text>
                        {peer.label} · {peer.id.slice(0, 6)}
                      </Text>
                      <Text className="text-xs text-foreground-muted">
                        {peer.ready ? <T>Ready</T> : <T>Waiting for device</T>}
                      </Text>
                    </View>
                    {removing === peer.id ? (
                      <View className="flex-row gap-1">
                        <Button
                          size="compact"
                          tone="danger"
                          label={attestationCopy`Unpair here`}
                          disabled={busy}
                          onPress={() => void manage({ action: "unpair", id: peer.id })}
                        />
                        <Button
                          size="compact"
                          label={attestationCopy`Cancel`}
                          onPress={() => setRemoving(null)}
                        />
                      </View>
                    ) : (
                      <Button
                        size="compact"
                        tone="text"
                        label={attestationCopy`Unpair…`}
                        disabled={busy}
                        onPress={() => setRemoving(peer.id)}
                      />
                    )}
                  </View>
                ))}
                {linked.pairing ? (
                  <>
                    <Text className="text-sm">
                      <T>Open Pair devices on both devices. Only trust matching codes.</T>
                    </Text>
                    {linked.offers.map((peer) => (
                      <View key={peer.id} className="gap-2 rounded-xl border border-border p-3">
                        <Text>
                          {peer.label} · {peer.id.slice(0, 6)}
                        </Text>
                        <Text
                          selectable
                          className="rounded-lg bg-card-alt py-2 text-center font-mono text-sm"
                        >
                          {peer.code.replace(/^(.{19}) /, "$1\n")}
                        </Text>
                        <Button
                          label={attestationCopy`Codes match · Trust device`}
                          tone="contrast"
                          disabled={busy}
                          onPress={() =>
                            void manage({ action: "trust", id: peer.id, code: peer.code })
                          }
                        />
                      </View>
                    ))}
                    <Button
                      label={attestationCopy`Stop pairing`}
                      disabled={busy}
                      onPress={() => void manage({ action: "stop" })}
                    />
                  </>
                ) : (
                  <Button
                    label={attestationCopy`Pair devices`}
                    disabled={busy || linked.peers.length >= 6}
                    onPress={() => void manage({ action: "start" })}
                  />
                )}
              </>
            )
          )}
        </View>
      )}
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
