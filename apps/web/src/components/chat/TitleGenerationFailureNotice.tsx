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
        readonly recheck?: (() => void) | undefined;
      }
    | undefined;
}) {
  const attestationCopy = useAttestationCopy();
  const [open, setOpen] = useState(false);
  const [hasPairedPeer, setHasPairedPeer] = useState(false);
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
        setHasPairedPeer(status.peers.length > 0);
        if (status.peers.length > 0) timer = setTimeout(() => void check(), 2500);
      } catch {
        if (active) setHasPairedPeer(false);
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
  // when paired devices are configured so one approval syncs automatically.
  const canReviewViaPairing = Boolean(remoteReviewTarget && sharing && hasPairedPeer);
  const reviewOrigin =
    blocked && attestation && (isLocal || canReviewViaPairing) ? attestation.vmOrigin : undefined;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setHasPairedPeer(false);
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            data-title-generation-failure={failure.reason}
            className="inline-flex shrink-0 items-center gap-1 rounded-sm px-1 py-0.5 text-xs text-warning-foreground hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <TriangleAlertIcon aria-hidden className="size-3.5 text-warning" />
        <span>{label}</span>
      </PopoverTrigger>
      <PopoverPopup width="md" align="start">
        <div className="max-h-[min(75vh,36rem)] space-y-3 overflow-y-auto text-xs">
          <p className="font-medium" role="status">
            {failure.kind === "initial"
              ? attestationCopy`The automatic title could not be generated.`
              : attestationCopy`The title could not be regenerated.`}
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
          {blocked ? (
            reviewOrigin ? (
              <section className="space-y-2 border-t pt-3">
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
                <AttestationVersionReview
                  origin={reviewOrigin}
                  onChanged={() => attestation?.recheck?.()}
                  components={["inference-release"]}
                  needsApproval
                  management={!isLocal}
                />
              </section>
            ) : (
              <p className="border-t pt-3 text-muted-foreground">
                <T>
                  Retrying succeeds only after the attestation check passes. Review the pending
                  update in T3 Attested on
                </T>{" "}
                {environmentLabel ?? attestationCopy`the machine running this thread`}.
              </p>
            )
          ) : null}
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
              recheck: attestation.retry,
            }
      }
    />
  );
}
