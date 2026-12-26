// oxlint-disable effecttsgo/node-builtin-import -- Test uses a temporary directory to verify disk persistence across relay restarts.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createApprovalRelay } from "./approvalRelay.ts";

it("keeps bounded, expiring slots and never reflects the sender's own frame", () => {
  const relay = createApprovalRelay();
  expect(relay("one", "a", 0)).toEqual([]);
  expect(relay("one", "b", 1)).toEqual([]);
  expect(relay("two", "c", 2)).toEqual(["b"]);
  expect(relay("one", "d", 3)).toEqual(["c"]);
  expect(relay("two", "", 45004)).toEqual([]);
  for (let k = 0; k < 40; k++) relay(String(k), "a", 50000);
  expect(relay("x", "b", 50001).length).toBeLessThanOrEqual(16);
  expect(relay("x", "x".repeat(8193), 50002)).toEqual([]);
});

it("persists signed ticket envelopes store-and-forward across expiry and restart, and clears on empty tickets", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-approval-relay-"));
  const cachePath = NodePath.join(dir, "approval-relay-cache.json");
  try {
    const senderFrame = JSON.stringify({
      scope: "a".repeat(64),
      key: "B" + "A".repeat(86) + "=",
      label: "MacBook Pro",
      discover: true,
      requests: [
        { to: "peer", nonce: { "vm-firmware": "n1", "inference-release": "n2" }, proof: "p" },
      ],
      tickets: [{ body: "signed-body", signature: "A".repeat(90) }],
    });
    const receiverFrame = JSON.stringify({
      scope: "a".repeat(64),
      key: "B" + "C".repeat(86) + "=",
      label: "MacBook Air",
      discover: false,
      requests: [],
      tickets: [],
    });

    const relay1 = createApprovalRelay({ cachePath, ticketTtlMs: 600_000 });
    expect(relay1("session-pro", senderFrame, 1_000)).toEqual([]);

    // While live, receiver gets the live frame once (not duplicated with the cached envelope).
    expect(relay1("session-air", receiverFrame, 2_000)).toEqual([senderFrame]);
    // Sender never gets its own cached envelope reflected back on a new session.
    expect(relay1("session-pro-2", senderFrame, 3_000)).toEqual([receiverFrame]);

    // After the 45s live slot expires and the server restarts, a waking receiver gets the
    // cached ticket-only envelope (with discover=false and requests=[]).
    const relay2 = createApprovalRelay({ cachePath, ticketTtlMs: 600_000 });
    const delivered = relay2("session-air-later", receiverFrame, 120_000);
    expect(delivered).toHaveLength(1);
    expect(JSON.parse(delivered[0]!)).toEqual({
      scope: "a".repeat(64),
      key: "B" + "A".repeat(86) + "=",
      label: "MacBook Pro",
      discover: false,
      requests: [],
      tickets: [{ body: "signed-body", signature: "A".repeat(90) }],
    });

    // When sender clears its tickets (e.g. local revocation or unpair), the cache clears on disk too.
    const clearedSender = JSON.stringify({
      scope: "a".repeat(64),
      key: "B" + "A".repeat(86) + "=",
      label: "MacBook Pro",
      discover: false,
      requests: [],
      tickets: [],
    });
    relay2("session-pro-3", clearedSender, 125_000);
    const relay3 = createApprovalRelay({ cachePath, ticketTtlMs: 600_000 });
    expect(relay3("session-air-after-clear", receiverFrame, 200_000)).toEqual([]);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
