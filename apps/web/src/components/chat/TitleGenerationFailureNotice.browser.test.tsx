import { CommandId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2TitleGenerationFailure } from "@t3tools/contracts/orchestrationV2";
import { registerDeviceVersionOperations } from "@t3tools/client-runtime/attestation";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// The popup sits above the dialog's backdrop only with the app's styles.
import "~/index.css";

import { render } from "../../../test/render";
import { TitleGenerationFailureNotice } from "./TitleGenerationFailureNotice";

const blocked: OrchestrationV2TitleGenerationFailure = {
  requestId: CommandId.make("message-1"),
  kind: "initial",
  reason: "attestation_blocked",
  message:
    "Title generation uses tinfoil (glm-5-3), and its attestation gate blocked the request (inference). A pending attestation update may need review. The previous title was kept.",
};

it("opens a modal dialog with in-app attestation review when this device runs the blocked gate", async () => {
  await using screen = await render(
    <TitleGenerationFailureNotice
      failure={blocked}
      regenerating={false}
      canRetry
      onRetry={() => {}}
      environmentLabel="Marco's MacBook Air"
      attestation={{ origin: "http://127.0.0.1:3773", vmOrigin: "https://vm.example:8446" }}
    />,
  );
  await screen.getByRole("button", { name: "Title blocked by attestation" }).click();
  await expect.element(page.getByRole("dialog")).toHaveAttribute("data-slot", "dialog-popup");
  await expect.element(page.getByText("Review the pending attestation update")).toBeVisible();
  await expect.element(page.getByText(/needs your system authentication/)).toBeVisible();
});

it("points at the machine that runs the gate when this client cannot review it", async () => {
  await using screen = await render(
    <TitleGenerationFailureNotice
      failure={blocked}
      regenerating={false}
      canRetry
      onRetry={() => {}}
      environmentLabel="Marco's MacBook Air"
      attestation={{ origin: "http://100.64.0.5:3773", vmOrigin: "https://vm.example:8446" }}
    />,
  );
  await screen.getByRole("button", { name: "Title blocked by attestation" }).click();
  await expect
    .element(page.getByText(/Review the pending update in T3 Attested on Marco's MacBook Air/))
    .toBeVisible();
  await expect
    .element(page.getByText("Review the pending attestation update"))
    .not.toBeInTheDocument();
});

it("approves once inside the modal on a remote thread and propagates to all paired devices without a separate sync action", async () => {
  const sharedCalls: Array<{ reviewId: string; targets: readonly string[] }> = [];
  let approved = false;
  const unregister = registerDeviceVersionOperations({
    review: async () => [
      {
        id: approved ? "tinfoil-2" : "tinfoil-1",
        origin: "https://vm.example:8446",
        component: "inference-release",
        targetOrigin: "https://inference.example",
        binding: "tinfoilsh/confidential-model-router",
        vendor: "Tinfoil",
        title: "Inference software release",
        version: "v0.0.193",
        fingerprint: "b".repeat(64),
        previousVersion: "v0.0.191",
        previousFingerprint: "c".repeat(64),
        eligible: true,
        approvalState: approved ? "approved" : "required",
        explanation: "Evidence checks passed.",
        changes: [],
        links: [],
        sourceAvailability: "Source identified.",
        expiresAt: 4_102_444_800_000,
      },
    ],
    decide: async () => "cancelled",
    deviceSharing: async (command) => {
      if (command.action === "share") {
        sharedCalls.push({ reviewId: command.reviewId, targets: command.targets });
        approved = true;
      }
      return {
        pairing: false,
        online: false,
        peers: [
          { label: "MacBook Pro", id: "abcdef123456", code: "", ready: false },
          { label: "iPhone", id: "fedcba654321", code: "", ready: true },
        ],
        offers: [],
      };
    },
  });
  try {
    await using screen = await render(
      <TitleGenerationFailureNotice
        failure={blocked}
        regenerating={false}
        canRetry
        onRetry={() => {}}
        environmentLabel="Marco's MacBook Pro"
        attestation={{ origin: "http://100.64.0.5:3773", vmOrigin: "https://vm.example:8446" }}
      />,
    );
    await screen.getByRole("button", { name: "Title blocked by attestation" }).click();
    await expect.element(page.getByRole("dialog")).toHaveAttribute("data-slot", "dialog-popup");
    await expect.element(page.getByText("Review the pending attestation update")).toBeVisible();
    await expect
      .element(
        page.getByText(
          /Approve the update here to sync it to your paired devices.*Marco's MacBook Pro/,
        ),
      )
      .toBeVisible();
    await page.getByRole("button", { name: "Approve update" }).click();
    await expect
      .poll(() => sharedCalls)
      .toEqual([{ reviewId: "tinfoil-1", targets: ["abcdef123456", "fedcba654321"] }]);
    await expect
      .element(page.getByText("Approved here and syncing to your paired devices."))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Sync to paired devices" }))
      .not.toBeInTheDocument();
  } finally {
    unregister();
  }
});

it("keeps non-attestation title failures in a popover rather than a modal dialog", async () => {
  await using screen = await render(
    <TitleGenerationFailureNotice
      failure={{
        requestId: CommandId.make("message-2"),
        kind: "regenerate",
        reason: "provider_error",
        message: "429 Too Many Requests",
      }}
      regenerating={false}
      canRetry
      onRetry={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Title not generated" }).click();
  await expect.element(page.getByText("429 Too Many Requests")).toBeVisible();
  await expect.element(page.getByRole("dialog")).toHaveAttribute("data-slot", "popover-popup");
});

it("keeps pointing at the remote machine when no paired devices are configured", async () => {
  const unregister = registerDeviceVersionOperations({
    review: async () => [],
    decide: async () => "cancelled",
    deviceSharing: async () => ({
      pairing: false,
      online: false,
      peers: [],
      offers: [],
    }),
  });
  try {
    await using screen = await render(
      <TitleGenerationFailureNotice
        failure={blocked}
        regenerating={false}
        canRetry
        onRetry={() => {}}
        environmentLabel="Marco's MacBook Pro"
        attestation={{ origin: "http://100.64.0.5:3773", vmOrigin: "https://vm.example:8446" }}
      />,
    );
    await screen.getByRole("button", { name: "Title blocked by attestation" }).click();
    await expect
      .element(page.getByText(/Review the pending update in T3 Attested on Marco's MacBook Pro/))
      .toBeVisible();
    await expect
      .element(page.getByText("Review the pending attestation update"))
      .not.toBeInTheDocument();
  } finally {
    unregister();
  }
});

it("reviews and approves both VM firmware and inference updates from the blocked-title modal", async () => {
  const decided: Array<{ reviewId: string; action: string }> = [];
  let firmwareApproved = false;
  let inferenceApproved = false;
  let recheckCount = 0;
  const unregister = registerDeviceVersionOperations({
    review: async () => [
      {
        id: firmwareApproved ? "fw-2" : "fw-1",
        origin: "https://vm.example:8446",
        component: "vm-firmware",
        targetOrigin: "https://vm.example:8447",
        binding: "a".repeat(64),
        vendor: "Google",
        title: "VM boot firmware (UEFI)",
        version: "1001116247",
        fingerprint: "d".repeat(96),
        previousVersion: null,
        previousFingerprint: null,
        eligible: true,
        approvalState: firmwareApproved ? "approved" : "required",
        explanation: "Firmware evidence checks passed.",
        changes: [],
        links: [],
        sourceAvailability: "Source identified.",
        expiresAt: 4_102_444_800_000,
      },
      {
        id: inferenceApproved ? "inf-2" : "inf-1",
        origin: "https://vm.example:8446",
        component: "inference-release",
        targetOrigin: "https://inference.example",
        binding: "tinfoilsh/confidential-model-router",
        vendor: "Tinfoil",
        title: "Inference software release",
        version: "v0.0.200",
        fingerprint: "b".repeat(64),
        previousVersion: "v0.0.193",
        previousFingerprint: "c".repeat(64),
        eligible: true,
        approvalState: inferenceApproved ? "approved" : "required",
        explanation: "Inference evidence checks passed.",
        changes: [],
        links: [],
        sourceAvailability: "Source identified.",
        expiresAt: 4_102_444_800_000,
      },
    ],
    decide: async (decision) => {
      if (decision.action === "approve") {
        decided.push(decision);
        if (decision.reviewId === "fw-1") firmwareApproved = true;
        if (decision.reviewId === "inf-1") inferenceApproved = true;
        return "approved";
      }
      return "cancelled";
    },
  });
  try {
    await using screen = await render(
      <TitleGenerationFailureNotice
        failure={{
          ...blocked,
          message:
            "Title generation uses tinfoil (deepseek-v4-1-flash), and its attestation gate blocked the request (hardware, inference, tls_key_commitment). A pending attestation update may need review. The previous title was kept.",
        }}
        regenerating={false}
        canRetry
        onRetry={() => {}}
        environmentLabel="Marco's MacBook Air"
        attestation={{
          origin: "http://127.0.0.1:3773",
          vmOrigin: "https://vm.example:8446",
          recheck: () => {
            recheckCount += 1;
          },
        }}
      />,
    );
    await screen.getByRole("button", { name: "Title blocked by attestation" }).click();
    await expect.element(page.getByText("Private server")).toBeVisible();
    await expect.element(page.getByText("Tinfoil")).toBeVisible();

    const buttons = page.getByRole("button", { name: "Approve update" });
    await buttons.first().click();
    await expect.poll(() => decided).toEqual([{ reviewId: "fw-1", action: "approve" }]);
    await page.getByRole("button", { name: "Approve update" }).click();
    await expect
      .poll(() => decided)
      .toEqual([
        { reviewId: "fw-1", action: "approve" },
        { reviewId: "inf-1", action: "approve" },
      ]);
    expect(recheckCount).toBe(2);
  } finally {
    unregister();
  }
});

it("disables retry while a title is being generated or without permission", async () => {
  await using screen = await render(
    <TitleGenerationFailureNotice failure={blocked} regenerating canRetry onRetry={() => {}} />,
  );
  await screen.getByRole("button", { name: "Generating title…" }).click();
  await expect.element(page.getByRole("button", { name: "Generating…" })).toBeDisabled();
});
