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
