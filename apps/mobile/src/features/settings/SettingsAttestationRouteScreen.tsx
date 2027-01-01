import type { DeviceSharingRequest, DeviceSharingStatus } from "@t3tools/contracts/attestation";
import {
  canReviewAttestationVersions,
  clientAttestation,
  defaultAttestationReviewOrigin,
  deviceSharing,
  subscribeDeviceVersionOperations,
} from "@t3tools/client-runtime/attestation";
import { T, useGT } from "gt-react-native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { VersionReview } from "../attestation/VersionReview";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

export function SettingsAttestationRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const canReview = useSyncExternalStore(
    subscribeDeviceVersionOperations,
    canReviewAttestationVersions,
    () => false,
  );
  const reviewOrigin = useSyncExternalStore(
    subscribeDeviceVersionOperations,
    defaultAttestationReviewOrigin,
    () => undefined,
  );
  const sharing = useSyncExternalStore(
    subscribeDeviceVersionOperations,
    deviceSharing,
    () => undefined,
  );
  const [linked, setLinked] = useState<DeviceSharingStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [sharingError, setSharingError] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const mounted = useRef(true);
  const requestId = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tracks unmount across async native pairing commands.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestId.current++;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the native device verifier for pairing discoveries and peer readiness while this screen is open.
  useEffect(() => {
    if (!sharing || busy || sharingError) return;
    const generation = ++requestId.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      let value: DeviceSharingStatus;
      try {
        value = await sharing({ action: "status" });
      } catch {
        if (mounted.current && generation === requestId.current) setSharingError(true);
        return;
      }
      if (!mounted.current || generation !== requestId.current) return;
      setLinked(value);
      if (value.pairing || value.peers.length > 0) {
        timer = setTimeout(() => void check(), 2500);
      }
    };
    void check();
    return () => {
      requestId.current++;
      clearTimeout(timer);
    };
  }, [sharing, busy, sharingError]);

  const manage = async (command: DeviceSharingRequest) => {
    if (!sharing || busy) return;
    requestId.current++;
    setBusy(true);
    setSharingError(false);
    setRemoving(null);
    try {
      const next = await sharing(command);
      if (mounted.current) setLinked(next);
    } catch {
      if (mounted.current) setSharingError(true);
    }
    if (mounted.current) setBusy(false);
  };

  return (
    <SettingsScreen title={gt`Attestation`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection
          title={gt`Approved versions`}
          footer={gt`Review, approve, or revoke attested private server and inference builds on this device.`}
        >
          <View className="gap-3 p-4">
            {!canReview || !reviewOrigin ? (
              <View className="flex-row items-center gap-2">
                <AppActivityIndicator colorClassName="accent-foreground-muted" />
                <Text className="text-sm text-foreground-muted">
                  <T>Starting device verifier…</T>
                </Text>
              </View>
            ) : (
              <VersionReview
                origin={reviewOrigin}
                onChanged={() => void clientAttestation.refresh(reviewOrigin)}
                management
              />
            )}
          </View>
        </SettingsSection>

        <SettingsSection
          title={gt`Paired devices`}
          footer={gt`Pair your other T3 devices so approving an attestation update on one device approves it across all of them.`}
        >
          <View className="gap-3 p-4">
            {!sharing ? (
              <View className="flex-row items-center gap-2">
                <AppActivityIndicator colorClassName="accent-foreground-muted" />
                <Text className="text-sm text-foreground-muted">
                  <T>Starting device verifier…</T>
                </Text>
              </View>
            ) : sharingError ? (
              <View className="gap-3">
                <Text className="text-sm text-foreground-muted">
                  <T>Check your device lock and connection. Local approvals are still available.</T>
                </Text>
                <Button
                  size="compact"
                  label={gt`Try again`}
                  disabled={busy}
                  onPress={() => void manage({ action: "status" })}
                />
              </View>
            ) : !linked ? (
              <View className="flex-row items-center gap-2">
                <AppActivityIndicator colorClassName="accent-foreground-muted" />
                <Text className="text-sm text-foreground-muted">
                  <T>Checking paired devices…</T>
                </Text>
              </View>
            ) : (
              <>
                {linked.peers.map((peer) => (
                  <View
                    key={peer.id}
                    className="flex-row flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3"
                  >
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="text-sm font-semibold">
                        {peer.label} · {peer.id.slice(0, 6)}
                      </Text>
                      <View className="flex-row items-center gap-1.5">
                        <View
                          accessible={false}
                          className={
                            peer.ready
                              ? "size-1.5 rounded-full bg-adaptive-emerald-700-300"
                              : "size-1.5 rounded-full bg-foreground-muted"
                          }
                        />
                        <Text className="text-xs text-foreground-muted">
                          {peer.ready ? <T>Ready</T> : <T>Syncs when online</T>}
                        </Text>
                      </View>
                    </View>
                    {removing === peer.id ? (
                      <View className="flex-row gap-2">
                        <Button
                          size="compact"
                          tone="danger"
                          label={gt`Unpair here`}
                          disabled={busy}
                          onPress={() => void manage({ action: "unpair", id: peer.id })}
                        />
                        <Button
                          size="compact"
                          label={gt`Cancel`}
                          onPress={() => setRemoving(null)}
                        />
                      </View>
                    ) : (
                      <Button
                        size="compact"
                        tone="text"
                        label={gt`Unpair`}
                        disabled={busy}
                        onPress={() => setRemoving(peer.id)}
                      />
                    )}
                  </View>
                ))}

                {linked.peers.length === 0 && !linked.pairing ? (
                  <Text className="text-sm text-foreground-muted">
                    {linked.policyChanged ? (
                      <T>
                        Verification policy changed. Pair your devices again to resume automatic
                        approval sync.
                      </T>
                    ) : (
                      <T>No paired devices yet.</T>
                    )}
                  </Text>
                ) : null}

                {linked.pairing ? (
                  <View className="gap-3 rounded-xl bg-card-alt p-3">
                    <Text className="text-sm text-foreground-muted">
                      <T>
                        Open Settings → Attestation → Pair devices on your other device, then
                        confirm the codes match.
                      </T>
                    </Text>
                    {linked.offers.length === 0 ? (
                      <View className="flex-row items-center gap-2">
                        <AppActivityIndicator colorClassName="accent-foreground-muted" />
                        <Text className="text-xs text-foreground-muted">
                          <T>Waiting for another device…</T>
                        </Text>
                      </View>
                    ) : (
                      linked.offers.map((peer) => (
                        <View key={peer.id} className="gap-2.5 rounded-xl border border-border p-3">
                          <Text className="text-sm font-semibold">
                            {peer.label} · {peer.id.slice(0, 6)}
                          </Text>
                          <Text
                            selectable
                            className="rounded-lg bg-screen py-2 text-center font-mono text-sm"
                          >
                            {peer.code.replace(/^(.{19}) /, "$1\n")}
                          </Text>
                          <Button
                            label={gt`Codes match · Trust device`}
                            tone="contrast"
                            fullWidth
                            disabled={busy}
                            onPress={() =>
                              void manage({ action: "trust", id: peer.id, code: peer.code })
                            }
                          />
                        </View>
                      ))
                    )}
                    <Button
                      size="compact"
                      label={gt`Stop pairing`}
                      disabled={busy}
                      onPress={() => void manage({ action: "stop" })}
                    />
                  </View>
                ) : (
                  <Button
                    size="compact"
                    tone="contrast"
                    label={gt`Pair devices`}
                    disabled={busy || linked.peers.length >= 6}
                    onPress={() => void manage({ action: "start" })}
                  />
                )}
              </>
            )}
          </View>
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
