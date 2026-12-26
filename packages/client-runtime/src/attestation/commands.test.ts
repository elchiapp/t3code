import { describe, expect, it } from "vite-plus/test";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  clientAttestationThreadId,
  requiresClientAttestation,
  withClientAttestationThread,
} from "./commands.ts";

describe("attestation write boundary", () => {
  it("carries an attachment's conversation context without changing its wire payload", () => {
    const payload = { name: "photo.png", mimeType: "image/png", sizeBytes: 12 };
    const scoped = withClientAttestationThread(payload, "thread-1");
    expect(clientAttestationThreadId(scoped)).toBe("thread-1");
    expect(JSON.parse(JSON.stringify(scoped))).toEqual(payload);
    expect(clientAttestationThreadId(JSON.parse(JSON.stringify(scoped)))).toBeNull();
  });
  it("uses the actual command thread instead of a conflicting client hint", () => {
    expect(
      clientAttestationThreadId(withClientAttestationThread({ threadId: "actual" }, "hint")),
    ).toBe("actual");
  });
  it.each([
    "message.dispatch",
    "queued-run.edit",
    "queued-run.start",
    "queue.resume",
    "runtime-request.respond",
    "thread.fork",
    "delegated_task.request",
  ])("protects %s", (type) => {
    expect(requiresClientAttestation(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, { type })).toBe(
      true,
    );
  });
  it.each(["thread.stop", "run.interrupt", "subagent.stop", "queued-run.cancel"])(
    "keeps %s available when proof fails",
    (type) => {
      expect(requiresClientAttestation(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, { type })).toBe(
        false,
      );
    },
  );
  it("protects unknown mutations and attachment metadata", () => {
    expect(
      requiresClientAttestation(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
        type: "future.write",
      }),
    ).toBe(true);
    expect(requiresClientAttestation(WS_METHODS.attachmentsCreateUploadUrl, {})).toBe(true);
    expect(requiresClientAttestation(WS_METHODS.assetsPersistChatAttachments, {})).toBe(true);
    expect(
      requiresClientAttestation(ORCHESTRATION_V2_WS_METHODS.launchThread, {
        initialMessage: { text: "first message" },
      }),
    ).toBe(true);
  });
  it("does not block ordinary reads", () => {
    expect(requiresClientAttestation(WS_METHODS.serverGetConfig, {})).toBe(false);
  });
  it("scopes an attestation override to the command thread", () => {
    expect(
      clientAttestationThreadId({
        type: "message.dispatch",
        threadId: "thread-1",
      }),
    ).toBe("thread-1");
    expect(clientAttestationThreadId({ type: "future.write" })).toBe(null);
    expect(clientAttestationThreadId(WS_METHODS.attachmentsCreateUploadUrl)).toBe(null);
  });
});
