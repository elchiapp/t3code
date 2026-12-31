import type { DeviceSharingRequest, DeviceSharingStatus } from "@t3tools/contracts/attestation";
import {
  canConfigureAttestationAuthentication,
  configureAttestationAuthentication,
  deviceSharing,
  subscribeDeviceVersionOperations,
} from "@t3tools/client-runtime/attestation";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function AttestationSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const sharing = useSyncExternalStore(
    subscribeDeviceVersionOperations,
    deviceSharing,
    () => undefined,
  );
  const canConfigureAuth = canConfigureAttestationAuthentication();
  const [linked, setLinked] = useState<DeviceSharingStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [sharingError, setSharingError] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authMessage, setAuthMessage] = useState<string | null>(null);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the native device verifier for pairing discoveries and peer readiness while this page is open.
  useEffect(() => {
    if (!sharing || busy || sharingError) return;
    const generation = ++requestId.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const value = await sharing({ action: "status" });
        if (!mounted.current || generation !== requestId.current) return;
        setLinked(value);
        if (value.pairing || value.peers.length > 0) {
          timer = setTimeout(() => void check(), 2500);
        }
      } catch {
        if (mounted.current && generation === requestId.current) setSharingError(true);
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
    <SettingsPageContainer>
      <SettingsSection
        {...setting("attestation-paired-devices")}
        description={gt`Pair your other T3 devices so approving an attestation update on one device approves it across all of them.`}
        headerAction={
          sharing && linked ? (
            linked.pairing ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void manage({ action: "stop" })}
              >
                <T>Stop pairing</T>
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                disabled={busy || linked.peers.length >= 6}
                onClick={() => void manage({ action: "start" })}
              >
                <T>Pair devices</T>
              </Button>
            )
          ) : undefined
        }
      >
        {!sharing ? (
          <div className={ITEM_ROW_CLASSNAME}>
            <p className="text-xs text-muted-foreground">
              <T>
                Device pairing is available in the installed T3 Attested desktop and mobile apps.
              </T>
            </p>
          </div>
        ) : sharingError ? (
          <div className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <p role="alert" className="text-xs text-muted-foreground">
                <T>Check your device lock and connection. Local approvals are still available.</T>
              </p>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void manage({ action: "status" })}
              >
                <T>Try again</T>
              </Button>
            </div>
          </div>
        ) : !linked ? (
          <div className={ITEM_ROW_CLASSNAME}>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <span>
                <T>Checking paired devices…</T>
              </span>
            </div>
          </div>
        ) : (
          <>
            {linked.pairing ? (
              <div className={cn(ITEM_ROW_CLASSNAME, "space-y-3 bg-muted/20")}>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Open Settings → Attestation → Pair devices on your other device, then confirm
                    the codes match.
                  </T>
                </p>
                {linked.offers.length === 0 ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Spinner size="sm" />
                    <span>
                      <T>Waiting for another device…</T>
                    </span>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {linked.offers.map((peer) => (
                      <div
                        key={peer.id}
                        className="space-y-2.5 rounded-lg border bg-background p-3"
                      >
                        <p className="text-sm font-medium text-foreground">
                          {peer.label}{" "}
                          <span className="font-normal text-muted-foreground">
                            · {peer.id.slice(0, 6)}
                          </span>
                        </p>
                        <p className="whitespace-pre-line rounded-md bg-muted px-3 py-2 text-center font-mono text-sm tracking-wide select-text">
                          {peer.code.replace(/^(.{19}) /, "$1\n")}
                        </p>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void manage({ action: "trust", id: peer.id, code: peer.code })
                          }
                        >
                          <T>Codes match · Trust device</T>
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {linked.peers.map((peer) => (
              <div key={peer.id} className={ITEM_ROW_CLASSNAME}>
                <div className={ITEM_ROW_INNER_CLASSNAME}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-sm font-medium text-foreground">
                      {peer.label}{" "}
                      <span className="font-normal text-muted-foreground">
                        · {peer.id.slice(0, 6)}
                      </span>
                    </p>
                    <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          peer.ready ? "bg-success" : "bg-muted-foreground/60",
                        )}
                      />
                      {peer.ready ? <T>Ready</T> : <T>Syncs when online</T>}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {removing === peer.id ? (
                      <>
                        <Button
                          size="xs"
                          variant="destructive-outline"
                          disabled={busy}
                          onClick={() => void manage({ action: "unpair", id: peer.id })}
                        >
                          <T>Unpair here</T>
                        </Button>
                        <Button size="xs" variant="ghost" onClick={() => setRemoving(null)}>
                          <T>Cancel</T>
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setRemoving(peer.id)}
                      >
                        <T>Unpair</T>
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ))}

            {linked.peers.length === 0 && !linked.pairing ? (
              <div className={ITEM_ROW_CLASSNAME}>
                <p className="text-xs text-muted-foreground">
                  {linked.policyChanged ? (
                    <T>
                      Verification policy changed. Pair your devices again to resume automatic
                      approval sync.
                    </T>
                  ) : (
                    <T>No paired devices yet.</T>
                  )}
                </p>
              </div>
            ) : null}
          </>
        )}
      </SettingsSection>

      {canConfigureAuth ? (
        <SettingsSection id="attestation-device-auth" title={gt`Device authentication`}>
          <SettingsRow
            title={gt`Device approval setup`}
            description={gt`Enable system authentication on this device to approve attestation updates.`}
            status={authMessage ? <span role="status">{authMessage}</span> : undefined}
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={authBusy}
                onClick={() => {
                  setAuthBusy(true);
                  setAuthMessage(null);
                  void configureAttestationAuthentication()
                    .then(
                      (ready) => {
                        if (mounted.current) {
                          setAuthMessage(
                            ready ? gt`Device approval is ready.` : gt`Setup cancelled.`,
                          );
                        }
                      },
                      () => {
                        if (mounted.current) {
                          setAuthMessage(gt`Couldn't set up device approval.`);
                        }
                      },
                    )
                    .finally(() => {
                      if (mounted.current) setAuthBusy(false);
                    });
                }}
              >
                <T>Enable approval on this device</T>
              </Button>
            }
          />
        </SettingsSection>
      ) : null}
    </SettingsPageContainer>
  );
}
