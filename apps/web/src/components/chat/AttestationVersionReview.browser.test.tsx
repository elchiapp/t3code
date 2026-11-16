import type { AttestationVersionReview as Review } from "@t3tools/contracts";
import { registerDeviceVersionOperations } from "@t3tools/client-runtime/attestation";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { AttestationVersionReview } from "./AttestationVersionReview";

const origin = "https://vm.example:8446";
const review = (id: string, component: Review["component"]): Review => ({
  id,
  origin,
  component,
  targetOrigin: component === "inference-release" ? "https://inference.example" : origin,
  binding:
    component === "inference-release" ? "tinfoilsh/confidential-model-router" : "a".repeat(64),
  vendor: component === "inference-release" ? "Tinfoil" : "Google",
  title: component === "inference-release" ? "Inference software release" : "VM boot firmware",
  version: component === "inference-release" ? "v0.0.177" : "972529506",
  fingerprint: "b".repeat(64),
  previousVersion: component === "inference-release" ? "v0.0.175" : "972529506",
  previousFingerprint: "c".repeat(64),
  eligible: true,
  approvalState: component === "inference-release" ? "required" : "approved",
  explanation: "Evidence checks passed.",
  changes: [],
  links: [],
  sourceAvailability: "Source identified.",
  expiresAt: 4_102_444_800_000, // 2100-01-01: never inside the refresh window.
});

// The Pro, 2026-11-16: Touch ID fell back to the password dialog, the returning focus closed the
// popover, and unmounting the review cancelled the approval the user had just authenticated.
it("keeps an authenticated approval when the review closes while the password prompt is open", async () => {
  const cancelled: string[] = [];
  let finishAuthentication: () => void = () => {};
  const outcome: { value?: string } = {};
  const unregister = registerDeviceVersionOperations({
    review: async () => [
      review("firmware-1", "vm-firmware"),
      review("tinfoil-1", "inference-release"),
    ],
    decide: ({ reviewId, action }) => {
      if (action === "cancel") {
        cancelled.push(reviewId);
        return Promise.resolve("cancelled");
      }
      return new Promise((resolve) => {
        finishAuthentication = () => {
          const value = cancelled.includes(reviewId) ? "cancelled" : "approved";
          outcome.value = value;
          resolve(value);
        };
      });
    },
  });
  try {
    const screen = await render(
      <AttestationVersionReview
        origin={origin}
        onChanged={() => {}}
        components={["inference-release"]}
        needsApproval
      />,
    );
    await screen.getByRole("button", { name: "Approve update" }).click();
    // Focus returns from the system dialog and the popover closes the review.
    await screen.unmount();
    finishAuthentication();
    await expect.poll(() => outcome.value).toBe("approved");
    expect(cancelled).not.toContain("tinfoil-1");
    // Reviews nobody is deciding are still released.
    expect(cancelled).toContain("firmware-1");
  } finally {
    unregister();
  }
});
