import { T, useGT as useAttestationCopy } from "gt-react";
import type { AttestationStatus } from "@t3tools/contracts/attestation";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  attestationReport,
  canReviewAttestationVersions,
  clientAttestation,
  deviceSharing,
  subscribeDeviceVersionOperations,
  type AttestationProvider,
} from "@t3tools/client-runtime/attestation";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { cn } from "~/lib/utils";
import { AttestationVersionReview } from "./AttestationVersionReview";

function toneDotClass(tone: string) {
  return tone === "green"
    ? "bg-success"
    : tone === "red"
      ? "bg-error"
      : tone === "gray"
        ? "bg-muted-foreground"
        : "bg-warning";
}

export function AttestationIndicator({
  status,
  canSend,
  onRetry,
  overrideAccepted = false,
  onRevokeOverride,
  onOpenPairingSettings,
  environmentLabel,
  provider,
}: {
  status: AttestationStatus;
  canSend: boolean;
  onRetry: () => void;
  overrideAccepted?: boolean;
  onRevokeOverride?: () => void;
  onOpenPairingSettings?: () => void;
  environmentLabel?: string | undefined;
  provider?: AttestationProvider | undefined;
}) {
  const attestationCopy = useAttestationCopy();
  const [open, setOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A blocked send requests the attestation modal through the shared authorization gate.
  useEffect(
    () =>
      clientAttestation.onVersionReviewRequired((origin) => {
        if (origin === status.origin) setOpen(true);
      }),
    [status.origin],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads paired device count once when the modal opens so the Settings shortcut reflects current pairing state.
  useEffect(() => {
    if (!open || !sharing || !onOpenPairingSettings) return;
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
  }, [open, sharing, onOpenPairingSettings]);

  const report = attestationReport(status, canSend, environmentLabel, provider);
  const state =
    report.tone === "green"
      ? "verified"
      : report.tone === "yellow"
        ? "partial"
        : report.tone === "gray"
          ? "unavailable"
          : "failed";
  const dialogTitle = report.needsApproval
    ? attestationCopy`Approve update`
    : report.tone === "red"
      ? attestationCopy`Verification issue`
      : attestationCopy`Attestation`;
  const reviewOrigin = status.targets?.vmOrigin ?? status.origin;

  return (
    <div
      className="flex min-h-6 items-center px-1 text-xs text-muted-foreground"
      data-attestation-state={state}
    >
      <button
        type="button"
        className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs transition-colors hover:text-foreground"
        aria-label={`${report.label}${report.actionLabel ? `. ${report.actionLabel}` : ""}`}
        onClick={() => setOpen(true)}
      >
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", toneDotClass(report.tone))}
        />
        <span role="status" aria-live="polite">
          {report.label}
        </span>
        {report.actionLabel && (
          <span className="font-medium text-foreground underline underline-offset-2">
            {report.actionLabel}
          </span>
        )}
      </button>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setVersionsOpen(false);
        }}
      >
        <DialogPopup className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              <span className="inline-flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn("size-2 shrink-0 rounded-full", toneDotClass(report.tone))}
                />
                {dialogTitle}
              </span>
            </DialogTitle>
            <DialogDescription role="status">{report.summary}</DialogDescription>
          </DialogHeader>

          <DialogPanel>
            {open && report.needsApproval && report.reviewComponents.length > 0 && (
              <AttestationVersionReview
                key={reviewOrigin}
                origin={reviewOrigin}
                onChanged={onRetry}
                components={report.reviewComponents}
                needsApproval={report.needsApproval}
              />
            )}

            {overrideAccepted && (
              <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/8 p-3 text-xs">
                <p>
                  <T>
                    Unverified sending is allowed for this conversation until you close the app.
                  </T>
                </p>
                <Button size="xs" variant="outline" onClick={onRevokeOverride}>
                  <T>Require verification</T>
                </Button>
              </div>
            )}

            <dl className="divide-y divide-border/70 rounded-lg border border-border/70 bg-muted/20 text-xs">
              {report.sections.map((section) => (
                <div
                  key={section.title}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <dt className="min-w-0 font-medium text-foreground">
                    <span className="block text-2xs font-normal text-muted-foreground">
                      {section.title === "Agent environment"
                        ? attestationCopy`Agents run on`
                        : attestationCopy`AI service`}
                    </span>
                    {section.name}
                  </dt>
                  <dd className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground">
                    <span
                      aria-hidden="true"
                      className={cn("size-1.5 rounded-full", toneDotClass(section.tone))}
                    />
                    {section.result}
                  </dd>
                </div>
              ))}
            </dl>

            <div className="space-y-2 text-xs">
              {!report.needsApproval && report.reviewComponents.length > 0 && canReviewVersions && (
                <details
                  className="group"
                  open={versionsOpen}
                  onToggle={(event) => setVersionsOpen(event.currentTarget.open)}
                >
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                    <ChevronRightIcon
                      aria-hidden="true"
                      className="size-3.5 transition-transform group-open:rotate-90"
                    />
                    <T>Approved versions</T>
                  </summary>
                  {open && versionsOpen && (
                    <div className="mt-2.5">
                      <AttestationVersionReview
                        key={reviewOrigin}
                        origin={reviewOrigin}
                        onChanged={onRetry}
                        components={report.reviewComponents}
                        management
                      />
                    </div>
                  )}
                </details>
              )}

              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                  <ChevronRightIcon
                    aria-hidden="true"
                    className="size-3.5 transition-transform group-open:rotate-90"
                  />
                  <T>Technical details</T>
                </summary>
                <div className="mt-3 space-y-4">
                  {report.sections.map((section) => (
                    <section
                      key={section.title}
                      className="space-y-2 border-b border-border/70 pb-3 last:border-0 last:pb-0"
                    >
                      <h3 className="font-semibold text-foreground">{section.title}</h3>
                      <p className="font-medium text-foreground">{section.name}</p>
                      {section.origin && section.origin !== section.name && (
                        <p className="break-all text-muted-foreground">{section.origin}</p>
                      )}
                      <p className="text-muted-foreground">{section.summary}</p>
                      {section.route && (
                        <p className="break-all text-muted-foreground">{section.route}</p>
                      )}
                      <dl className="space-y-2.5 pt-1">
                        {section.rows.map((row) => (
                          <div
                            key={row.title}
                            className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1"
                          >
                            <dt className="text-foreground">{row.title}</dt>
                            <dd className="inline-flex items-center gap-1.5 font-medium">
                              <span
                                aria-hidden="true"
                                data-attestation-tone={row.tone}
                                className={cn(
                                  "size-1.5 shrink-0 rounded-full",
                                  toneDotClass(row.tone),
                                )}
                              />
                              {row.result}
                            </dd>
                            <dd className="col-span-2">
                              <details>
                                <summary className="cursor-pointer text-muted-foreground">
                                  <T>About this check</T>
                                </summary>
                                <p className="mt-1 text-muted-foreground">{row.explanation}</p>
                                {row.detail && <p className="mt-1 break-words">{row.detail}</p>}
                              </details>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </section>
                  ))}
                  <p className="text-muted-foreground">
                    <T>
                      Checks run on this device. The VM and its software are trusted. Yellow
                      assumptions are outside the current proof scope; they are not failed checks.
                    </T>
                  </p>
                </div>
              </details>
            </div>
          </DialogPanel>

          <DialogFooter className="items-center justify-between sm:flex-row sm:justify-between">
            {onOpenPairingSettings && sharing ? (
              <button
                type="button"
                className="text-left text-xs text-muted-foreground underline decoration-border underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground/60"
                onClick={() => {
                  setOpen(false);
                  onOpenPairingSettings();
                }}
              >
                {pairedCount !== null && pairedCount > 0 ? (
                  attestationCopy`Manage paired devices (${{ count: pairedCount }})`
                ) : (
                  <T>Pair multiple devices for easier attestation</T>
                )}
              </button>
            ) : (
              <span />
            )}
            <Button size="sm" variant="outline" onClick={onRetry} disabled={report.pending}>
              <T>Check again</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
