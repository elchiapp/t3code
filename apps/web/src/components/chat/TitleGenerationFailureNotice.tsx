import { T } from "gt-react";
import { useGT as useAttestationCopy } from "gt-react";
import { msg } from "gt-react";
import { mSource as resolveAttestationCopy } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TitleGenerationFailure } from "@t3tools/contracts/orchestrationV2";
import {
  deviceSharing,
  localAttestationOrigin,
  subscribeDeviceVersionOperations,
} from "@t3tools/client-runtime/attestation";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useOriginAttestation } from "../../attestation/useOriginAttestation";
import { useEnvironmentHttpBaseUrl } from "../../state/environments";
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
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { AttestationVersionReview } from "./AttestationVersionReview";

function titleGenerationFailureLabel(failure: OrchestrationV2TitleGenerationFailure): string {
  return failure.reason === "attestation_blocked"
    ? resolveAttestationCopy(msg("Title blocked by attestation"))
    : resolveAttestationCopy(msg("Title not generated"));
}

/**
 * Explains why the thread kept its fallback title and offers a retry. The failure is
 * persisted on the thread, so this stays visible after a refresh until a retry succeeds,
 * the thread is renamed or a new generation starts.
 */
export function TitleGenerationFailureNotice({
  failure,
  regenerating,
  canRetry,
  onRetry,
  environmentLabel,
  attestation,
}: {
  failure: OrchestrationV2TitleGenerationFailure;
  regenerating: boolean;
  canRetry: boolean;
  onRetry: () => void;
  environmentLabel?: string | undefined;
  /** Present when this client verifies the environment that generated the title. */
  attestation?:
    | {
        readonly origin: string;
        readonly vmOrigin?: string | undefined;
        readonly checking?: boolean | undefined;
        readonly recheck?: (() => void) | undefined;
      }
    | undefined;
}) {
  const attestationCopy = useAttestationCopy();
  const [open, setOpen] = useState(false);
  const [pairedPeerState, setPairedPeerState] = useState<"idle" | "paired" | "unpaired">("idle");
  const sharing = useSyncExternalStore(
    subscribeDeviceVersionOperations,
    deviceSharing,
    () => undefined,
  );
  const label = regenerating ? "Generating title…" : titleGenerationFailureLabel(failure);
  const blocked = failure.reason === "attestation_blocked";
  const isLocal = Boolean(attestation && localAttestationOrigin(attestation.origin));
  const remoteReviewTarget = blocked && !isLocal ? attestation?.vmOrigin : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Checks whether paired devices are configured so remote blocked titles can be approved once here and synced automatically.
  useEffect(() => {
    if (!open || !remoteReviewTarget || !sharing) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const status = await sharing({ action: "status" });
        if (!active) return;
        setPairedPeerState(status.peers.length > 0 ? "paired" : "unpaired");
        if (status.peers.length > 0) timer = setTimeout(() => void check(), 2500);
      } catch {
        if (active) setPairedPeerState("unpaired");
      }
    };
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, remoteReviewTarget, sharing]);

  // The gate that refused the request runs next to the server. A client on the same
  // machine can always review its pending update; a remote client can also review inline
  // when paired devices are configured so one approval propagates automatically.
  const checkingPairedPeers = Boolean(
    open && remoteReviewTarget && sharing && pairedPeerState === "idle",
  );
  const checkingAttestationTargets = Boolean(
    open && blocked && attestation?.checking && !attestation.vmOrigin,
  );
  const canReviewViaPairing = Boolean(
    remoteReviewTarget && sharing && pairedPeerState === "paired",
  );
  const reviewOrigin =
    blocked && attestation && (isLocal || canReviewViaPairing) ? attestation.vmOrigin : undefined;
  const triggerClassName =
    "inline-flex shrink-0 items-center gap-1 rounded-sm px-1 py-0.5 text-xs text-warning-foreground hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
  const statusSummary =
    failure.kind === "initial"
      ? attestationCopy`The automatic title could not be generated.`
      : attestationCopy`The title could not be regenerated.`;

  if (blocked) {
    return (
      <>
        <button
          type="button"
          data-title-generation-failure={failure.reason}
          className={triggerClassName}
          onClick={() => setOpen(true)}
        >
          <TriangleAlertIcon aria-hidden className="size-3.5 text-warning" />
          <span>{label}</span>
        </button>
        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setPairedPeerState("idle");
          }}
        >
          <DialogPopup className="max-w-md">
            <DialogHeader>
              <DialogTitle>
                <span className="inline-flex items-center gap-2">
                  <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-warning" />
                  {titleGenerationFailureLabel(failure)}
                </span>
              </DialogTitle>
              <DialogDescription role="status">{statusSummary}</DialogDescription>
            </DialogHeader>

            <DialogPanel>
              <div className="space-y-2 text-xs">
                <p>{failure.message}</p>
                <p className="text-muted-foreground">
                  <T>
                    The conversation is not affected. The current title stays until a title is
                    generated or you rename the thread.
                  </T>
                </p>
              </div>

              {checkingAttestationTargets || checkingPairedPeers ? (
                <p role="status" className="border-t pt-3 text-xs text-muted-foreground">
                  <T>Checking update information…</T>
                </p>
              ) : reviewOrigin ? (
                <section className="space-y-2 border-t pt-3 text-xs">
                  <p className="font-medium">
                    <T>Review the pending attestation update</T>
                  </p>
                  <p className="text-muted-foreground">
                    {isLocal ? (
                      <T>
                        Retrying succeeds only after the attestation check passes. Review the new
                        version here; approving it needs your system authentication.
                      </T>
                    ) : (
                      <>
                        <T>
                          Retrying succeeds only after the attestation check passes. Approve the
                          update here to sync it to your paired devices, or review it in T3 Attested
                          on
                        </T>{" "}
                        {environmentLabel ?? attestationCopy`the machine running this thread`}.
                      </>
                    )}
                  </p>
                  {open && (
                    <AttestationVersionReview
                      origin={reviewOrigin}
                      onChanged={() => attestation?.recheck?.()}
                      components={["inference-release"]}
                      needsApproval
                      management={!isLocal}
                    />
                  )}
                </section>
              ) : (
                <p className="border-t pt-3 text-xs text-muted-foreground">
                  <T>
                    Retrying succeeds only after the attestation check passes. Review the pending
                    update in T3 Attested on
                  </T>{" "}
                  {environmentLabel ?? attestationCopy`the machine running this thread`}.
                </p>
              )}
            </DialogPanel>

            <DialogFooter>
              <Button
                size="sm"
                variant="outline"
                disabled={!canRetry || regenerating}
                onClick={() => {
                  onRetry();
                }}
              >
                {regenerating ? attestationCopy`Generating…` : attestationCopy`Retry title`}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      </>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            data-title-generation-failure={failure.reason}
            className={triggerClassName}
          />
        }
      >
        <TriangleAlertIcon aria-hidden className="size-3.5 text-warning" />
        <span>{label}</span>
      </PopoverTrigger>
      <PopoverPopup width="md" align="start">
        <div className="max-h-[min(75vh,36rem)] space-y-3 overflow-y-auto text-xs">
          <p className="font-medium" role="status">
            {statusSummary}
          </p>
          <p>{failure.message}</p>
          <p className="text-muted-foreground">
            <T>
              The conversation is not affected. The current title stays until a title is generated
              or you rename the thread.
            </T>
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={!canRetry || regenerating}
            onClick={() => {
              onRetry();
            }}
          >
            {regenerating ? attestationCopy`Generating…` : attestationCopy`Retry title`}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** Reads the environment's attestation targets only while a failure is shown. */
export function ConnectedTitleGenerationFailureNotice({
  environmentId,
  ...props
}: Omit<Parameters<typeof TitleGenerationFailureNotice>[0], "attestation"> & {
  environmentId: EnvironmentId;
}) {
  const baseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const attestation = useOriginAttestation(
    props.failure.reason === "attestation_blocked" ? baseUrl : null,
  );
  return (
    <TitleGenerationFailureNotice
      {...props}
      attestation={
        attestation.origin === ""
          ? undefined
          : {
              origin: attestation.origin,
              vmOrigin: attestation.status.targets?.vmOrigin,
              checking: attestation.status.phase === "checking",
              recheck: attestation.retry,
            }
      }
    />
  );
}
