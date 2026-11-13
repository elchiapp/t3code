import type { DesktopIpcInvokeEvent } from "../ipc/DesktopIpc.ts";

interface ApprovalSenderFrame {
  readonly url: string;
  readonly parent: unknown;
  readonly frameTreeNodeId: number;
}

// Upstream types `senderFrame` as `unknown` (Electron's WebFrameMain exposes
// these as prototype getters), so narrow it before trusting any field.
function approvalSenderFrame(value: unknown): ApprovalSenderFrame | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const frame = value as Record<string, unknown>;
  if (typeof frame.url !== "string" || !("parent" in frame)) return undefined;
  if (typeof frame.frameTreeNodeId !== "number") return undefined;
  return frame as unknown as ApprovalSenderFrame;
}

export function isApprovalSender(
  event: DesktopIpcInvokeEvent | undefined,
  main: { readonly contentsId: number; readonly frameId: number },
  applicationUrl: string,
): boolean {
  const frame = approvalSenderFrame(event?.senderFrame);
  if (
    !frame ||
    frame.parent !== null ||
    event?.sender.id !== main.contentsId ||
    frame.frameTreeNodeId !== main.frameId
  )
    return false;
  try {
    const actual = new URL(frame.url);
    const expected = new URL(applicationUrl);
    return (
      actual.protocol === expected.protocol &&
      actual.host === expected.host &&
      actual.pathname === expected.pathname &&
      !actual.username &&
      !actual.password
    );
  } catch {
    return false;
  }
}
