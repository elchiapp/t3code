import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { readRecoveryMessage, recoveryHtml } from "@t3tools/client-runtime/state/recoveryReader";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { threadHandoffEnvironment } from "../../state/threadHandoff";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogDescription } from "../ui/dialog";

export function RestoreConversation({
  environmentId,
  projectId,
  destination,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly destination: string;
}) {
  const gt = useGT();
  const frame = useRef<HTMLIFrameElement>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const canImport = useAtomValue(threadHandoffEnvironment.restore.permissionAtom(environmentId));
  const restore = useAtomCommand(threadHandoffEnvironment.restore, { reportFailure: false });
  const navigate = useNavigate();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bridge the offline, sandboxed reader to this client only while the dialog is open
  useEffect(() => {
    if (!open || pending || !canImport) return;
    const receive = (event: MessageEvent<unknown>) => {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source || event.origin !== "null") return;
      const input = readRecoveryMessage(event.data, projectId);
      if (!input) {
        setError(gt`This conversation cannot be imported. The original backup is unchanged.`);
        source.postMessage("retry", "*");
        return;
      }
      setPending(true);
      setError("");
      void restore({ environmentId, input }).then((result) => {
        setPending(false);
        if (result._tag === "Failure") {
          const cause = squashAtomCommandFailure(result);
          setError(
            cause instanceof Error
              ? cause.message
              : gt`Restore failed. Check that this server supports recovery.`,
          );
          source.postMessage("retry", "*");
          return;
        }
        setOpen(false);
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(environmentId, result.value.threadId)),
        });
      });
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [canImport, environmentId, gt, navigate, open, pending, projectId, restore]);

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={!canImport}
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >{gt`Restore conversation`}</Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!pending) setOpen(next);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt`Restore conversation`}</DialogTitle>
            <DialogDescription>
              {gt`Destination`} · {destination}
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <p role="alert" className="px-4 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {pending ? <p role="status" className="px-4 text-sm">{gt`Restoring…`}</p> : null}
          {open ? (
            <iframe
              ref={frame}
              className="h-[65dvh] w-full"
              sandbox="allow-scripts allow-downloads"
              title={gt`Conversation recovery`}
              srcDoc={recoveryHtml}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}
