import { T } from "gt-react";
import { useGT as useAttestationCopy } from "gt-react";
import type { AttestationStatus } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import {
  clientAttestation,
  attestationReport,
  type AttestationProvider,
} from "@t3tools/client-runtime/attestation";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";
import { Button } from "../ui/button";
import { cn } from "~/lib/utils";
import { AttestationVersionReview } from "./AttestationVersionReview";

export function AttestationIndicator({
  status,
  canSend,
  onRetry,
  overrideAccepted = false,
  onRevokeOverride,
  environmentLabel,
  provider,
}: {
  status: AttestationStatus;
  canSend: boolean;
  onRetry: () => void;
  overrideAccepted?: boolean;
  onRevokeOverride?: () => void;
  environmentLabel?: string | undefined;
  provider?: AttestationProvider | undefined;
}) {
  const attestationCopy = useAttestationCopy();
  const [open, setOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A blocked send requests the native review popover through the shared authorization gate.
  useEffect(
    () =>
      clientAttestation.onVersionReviewRequired((origin) => {
        if (origin === status.origin) setOpen(true);
      }),
    [status.origin],
  );
  const report = attestationReport(status, canSend, environmentLabel, provider);
  const state =
    report.tone === "green"
      ? "verified"
      : report.tone === "yellow"
        ? "partial"
        : report.tone === "gray"
          ? "unavailable"
          : "failed";
  return (
    <div
      className="flex min-h-6 items-center px-1 text-xs text-muted-foreground"
      data-attestation-state={state}
    >
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setVersionsOpen(false);
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-left text-xs"
              aria-label={`${report.label}${report.actionLabel ? `. ${report.actionLabel}` : ""}`}
            />
          }
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              report.tone === "green"
                ? "bg-success"
                : report.tone === "yellow"
                  ? "bg-warning"
                  : report.tone === "gray"
                    ? "bg-muted-foreground"
                    : "bg-error",
            )}
          />
          <span role="status" aria-live="polite">
            {report.label}
          </span>
          {report.actionLabel && (
            <span className="font-medium text-foreground underline underline-offset-2">
              {report.actionLabel}
            </span>
          )}
        </PopoverTrigger>
        <PopoverPopup width="md" align="start">
          <div className="max-h-[min(75vh,42rem)] space-y-4 overflow-y-auto text-xs">
            <p role="status">{report.summary}</p>
            {report.needsApproval && report.reviewComponents.length > 0 && (
              <AttestationVersionReview
                key={status.targets?.vmOrigin ?? status.origin}
                origin={status.targets?.vmOrigin ?? status.origin}
                onChanged={onRetry}
                components={report.reviewComponents}
                needsApproval={report.needsApproval}
              />
            )}
            {overrideAccepted && (
              <div className="space-y-2">
                <p>
                  <T>
                    Unverified sending is allowed for this conversation until you close the app.
                  </T>
                </p>
                <Button size="sm" variant="outline" onClick={onRevokeOverride}>
                  <T>Require verification</T>
                </Button>
              </div>
            )}
            <dl className="space-y-3">
              {report.sections.map((section) => (
                <div key={section.title} className="flex items-start justify-between gap-3">
                  <dt>
                    <span className="block text-muted-foreground">
                      {section.title === "Agent environment"
                        ? attestationCopy("Agents run on")
                        : attestationCopy("AI service")}
                    </span>
                    {section.name}
                  </dt>
                  <dd className="inline-flex shrink-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-1.5 rounded-full",
                        section.tone === "green"
                          ? "bg-success"
                          : section.tone === "red"
                            ? "bg-error"
                            : section.tone === "gray"
                              ? "bg-muted-foreground"
                              : "bg-warning",
                      )}
                    />
                    {section.result}
                  </dd>
                </div>
              ))}
            </dl>
            <Button size="sm" variant="outline" onClick={onRetry} disabled={report.pending}>
              <T>Check again</T>
            </Button>
            {!report.needsApproval && report.reviewComponents.length > 0 && (
              <details
                open={versionsOpen}
                onToggle={(event) => setVersionsOpen(event.currentTarget.open)}
              >
                <summary className="cursor-pointer">
                  <T>Approved versions</T>
                </summary>
                {versionsOpen && (
                  <AttestationVersionReview
                    key={status.targets?.vmOrigin ?? status.origin}
                    origin={status.targets?.vmOrigin ?? status.origin}
                    onChanged={onRetry}
                    components={report.reviewComponents}
                    management
                  />
                )}
              </details>
            )}
            <details>
              <summary className="cursor-pointer font-medium">
                <T>Technical details</T>
              </summary>
              <div className="mt-3 space-y-4">
                {report.sections.map((section) => (
                  <section key={section.title} className="space-y-2 border-b pb-3 last:border-0">
                    <h3 className="font-semibold">{section.title}</h3>
                    <p className="font-medium">{section.name}</p>
                    {section.origin && section.origin !== section.name && (
                      <p className="break-all text-muted-foreground">{section.origin}</p>
                    )}
                    <p>{section.summary}</p>
                    {section.route && (
                      <p className="break-all text-muted-foreground">{section.route}</p>
                    )}
                    <dl className="space-y-3">
                      {section.rows.map((row) => (
                        <div key={row.title} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
                          <dt>{row.title}</dt>
                          <dd className="inline-flex items-center gap-1.5 font-medium">
                            <span
                              aria-hidden="true"
                              data-attestation-tone={row.tone}
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                row.tone === "green"
                                  ? "bg-success"
                                  : row.tone === "red"
                                    ? "bg-error"
                                    : row.tone === "gray"
                                      ? "bg-muted-foreground"
                                      : "bg-warning",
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
                <p>
                  <T>
                    Checks run on this device. The VM and its software are trusted. Yellow
                    assumptions are outside the current proof scope; they are not failed checks.
                  </T>
                </p>
              </div>
            </details>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
