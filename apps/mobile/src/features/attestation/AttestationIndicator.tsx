import { T, useGT as useAttestationCopy } from "gt-react-native";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { Pressable, ScrollView, View } from "react-native";
import type { AttestationStatus } from "@t3tools/contracts/attestation";
import {
  attestationReport,
  canReviewAttestationVersions,
  clientAttestation,
  deviceSharing,
  subscribeDeviceVersionOperations,
  type AttestationProvider,
} from "@t3tools/client-runtime/attestation";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { VersionReview } from "./VersionReview";

export function AttestationIndicator({
  status,
  canSend,
  retry,
  overrideAccepted = false,
  revokeOverride,
  onOpenPairingSettings,
  environmentLabel,
  provider,
}: {
  status: AttestationStatus;
  canSend: boolean;
  retry: () => void;
  overrideAccepted?: boolean;
  revokeOverride?: () => void;
  onOpenPairingSettings?: () => void;
  environmentLabel?: string | undefined;
  provider?: AttestationProvider | undefined;
}) {
  const attestationCopy = useAttestationCopy();
  const [showDetails, setShowDetails] = useState(false);
  const [proofsExpanded, setProofsExpanded] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [expandedChecks, setExpandedChecks] = useState<ReadonlySet<string>>(new Set());
  const [pairedCount, setPairedCount] = useState<number | null>(null);
  const sharing = useSyncExternalStore(
    subscribeDeviceVersionOperations,
    deviceSharing,
    () => undefined,
  );
  const canReviewVersions = useSyncExternalStore(
    subscribeDeviceVersionOperations,
    canReviewAttestationVersions,
    () => false,
  );

  useFocusEffect(
    useCallback(
      () =>
        clientAttestation.onVersionReviewRequired((origin) => {
          if (origin === status.origin) setShowDetails(true);
        }),
      [status.origin],
    ),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads paired device count once when the modal opens so the Settings shortcut reflects current pairing state.
  useEffect(() => {
    if (!showDetails || !sharing || !onOpenPairingSettings) return;
    let active = true;
    void sharing({ action: "status" }).then(
      (value) => {
        if (active) setPairedCount(value.peers.length);
      },
      () => {
        if (active) setPairedCount(null);
      },
    );
    return () => {
      active = false;
    };
  }, [showDetails, sharing, onOpenPairingSettings]);

  const report = attestationReport(status, canSend, environmentLabel, provider);
  const sheetTitle = report.needsApproval
    ? attestationCopy`Approve update`
    : report.tone === "red"
      ? attestationCopy`Verification issue`
      : attestationCopy`Attestation`;
  const reviewOrigin = status.targets?.vmOrigin ?? status.origin;

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${report.label}${report.actionLabel ? `. ${report.actionLabel}` : ""}`}
        onPress={() => setShowDetails(true)}
        className="px-1 pb-1"
      >
        <Text
          accessibilityLiveRegion="polite"
          className={
            report.tone === "green"
              ? "text-xs text-adaptive-emerald-700-300"
              : report.tone === "yellow"
                ? "text-xs text-warning-foreground"
                : report.tone === "gray"
                  ? "text-xs text-foreground-muted"
                  : "text-xs text-danger-foreground"
          }
        >
          ● {report.label}
          {report.actionLabel && (
            <Text className="font-semibold underline"> · {report.actionLabel}</Text>
          )}
        </Text>
      </Pressable>
      {showDetails && (
        <Sheet
          title={sheetTitle}
          onClose={() => {
            setShowDetails(false);
            setVersionsOpen(false);
          }}
        >
          <ScrollView
            className="flex-1"
            nestedScrollEnabled
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 16 }}
          >
            <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">
              {report.summary}
            </Text>

            {report.needsApproval && report.reviewComponents.length > 0 && (
              <VersionReview
                key={reviewOrigin}
                origin={reviewOrigin}
                onChanged={retry}
                components={report.reviewComponents}
                needsApproval={report.needsApproval}
              />
            )}

            {overrideAccepted && (
              <View className="gap-2 rounded-xl border border-border bg-card-alt p-3.5">
                <Text className="text-sm text-foreground-muted">
                  <T>
                    Unverified sending is allowed for this conversation until you close the app.
                  </T>
                </Text>
                <Button
                  size="compact"
                  label={attestationCopy`Require verification`}
                  onPress={() => revokeOverride?.()}
                />
              </View>
            )}

            <View className="overflow-hidden rounded-xl border border-border bg-card">
              {report.sections.map((section, index) => (
                <View
                  key={section.title}
                  className={
                    index > 0
                      ? "flex-row items-center justify-between gap-3 border-t border-border/70 px-3.5 py-3"
                      : "flex-row items-center justify-between gap-3 px-3.5 py-3"
                  }
                >
                  <View className="min-w-0 flex-1">
                    <Text className="text-xs text-foreground-muted">
                      {section.title === "Agent environment"
                        ? attestationCopy`Agents run on`
                        : attestationCopy`AI service`}
                    </Text>
                    <Text className="text-sm font-medium">{section.name}</Text>
                  </View>
                  <Text
                    className={
                      section.tone === "green"
                        ? "text-xs text-adaptive-emerald-700-300"
                        : section.tone === "red"
                          ? "text-xs text-danger-foreground"
                          : section.tone === "gray"
                            ? "text-xs text-foreground-muted"
                            : "text-xs text-warning-foreground"
                    }
                  >
                    ● {section.result}
                  </Text>
                </View>
              ))}
            </View>

            <Button
              label={attestationCopy`Check again`}
              fullWidth
              disabled={report.pending}
              onPress={retry}
            />

            {onOpenPairingSettings && sharing && (
              <Pressable
                accessibilityRole="link"
                onPress={() => {
                  setShowDetails(false);
                  setVersionsOpen(false);
                  onOpenPairingSettings();
                }}
                className="py-1"
              >
                <Text className="text-center text-xs text-foreground-muted underline">
                  {pairedCount !== null && pairedCount > 0 ? (
                    attestationCopy`Manage paired devices (${{ count: pairedCount }})`
                  ) : (
                    <T>Pair multiple devices for easier attestation</T>
                  )}
                </Text>
              </Pressable>
            )}

            {!report.needsApproval && report.reviewComponents.length > 0 && canReviewVersions && (
              <View className="gap-3 border-t border-border/60 pt-3">
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: versionsOpen }}
                  onPress={() => setVersionsOpen((value) => !value)}
                >
                  <Text className="text-sm font-semibold text-foreground-muted">
                    <T>Approved versions</T>
                  </Text>
                </Pressable>
                {versionsOpen && (
                  <VersionReview
                    key={reviewOrigin}
                    origin={reviewOrigin}
                    onChanged={retry}
                    components={report.reviewComponents}
                    management
                  />
                )}
              </View>
            )}

            <View className="gap-3 border-t border-border/60 pt-3">
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: proofsExpanded }}
                onPress={() => setProofsExpanded((value) => !value)}
              >
                <Text className="text-sm font-semibold text-foreground-muted">
                  <T>Technical details</T>
                </Text>
              </Pressable>
              {proofsExpanded && (
                <View className="gap-4">
                  {report.sections.map((section) => (
                    <View key={section.title} className="gap-3 border-b border-border pb-4">
                      <Text accessibilityRole="header" className="text-base font-semibold">
                        {section.title}
                      </Text>
                      <Text className="text-sm font-semibold">{section.name}</Text>
                      {section.origin && section.origin !== section.name && (
                        <Text className="text-xs text-foreground-muted">{section.origin}</Text>
                      )}
                      <Text className="text-sm text-foreground-muted">{section.summary}</Text>
                      {section.route && (
                        <Text className="text-xs text-foreground-muted">{section.route}</Text>
                      )}
                      {section.rows.map((row) => (
                        <View key={row.title} className="gap-1">
                          <View className="flex-row items-center gap-2">
                            <View
                              accessible={false}
                              className={
                                row.tone === "green"
                                  ? "size-1.5 rounded-full bg-adaptive-emerald-700-300"
                                  : row.tone === "red"
                                    ? "size-1.5 rounded-full bg-danger-foreground"
                                    : row.tone === "gray"
                                      ? "size-1.5 rounded-full bg-foreground-muted"
                                      : "size-1.5 rounded-full bg-warning-foreground"
                              }
                            />
                            <Text className="flex-1 text-sm font-semibold">
                              {row.title}: {row.result}
                            </Text>
                          </View>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{
                              expanded: expandedChecks.has(section.title + row.title),
                            }}
                            onPress={() =>
                              setExpandedChecks((current) => {
                                const next = new Set(current);
                                const key = section.title + row.title;
                                if (next.has(key)) next.delete(key);
                                else next.add(key);
                                return next;
                              })
                            }
                          >
                            <Text className="text-xs text-foreground-muted">
                              <T>About this check</T>
                            </Text>
                          </Pressable>
                          {expandedChecks.has(section.title + row.title) && (
                            <View className="gap-1">
                              <Text className="text-sm text-foreground-muted">
                                {row.explanation}
                              </Text>
                              {row.detail && (
                                <Text className="text-sm text-foreground-muted">{row.detail}</Text>
                              )}
                            </View>
                          )}
                        </View>
                      ))}
                    </View>
                  ))}
                  <Text className="text-xs text-foreground-muted">
                    <T>
                      Checks run on this device. The VM and its software are trusted. Yellow
                      assumptions are outside the current proof scope; they are not failed checks.
                    </T>
                  </Text>
                </View>
              )}
            </View>
          </ScrollView>
        </Sheet>
      )}
    </>
  );
}
