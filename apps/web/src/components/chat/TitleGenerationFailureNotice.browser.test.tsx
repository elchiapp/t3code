import { CommandId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2TitleGenerationFailure } from "@t3tools/contracts/orchestrationV2";
import { registerDeviceVersionOperations } from "@t3tools/client-runtime/attestation";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { TitleGenerationFailureNotice } from "./TitleGenerationFailureNotice";

const blocked: OrchestrationV2TitleGenerationFailure = {
  requestId: CommandId.make("message-1"),
  kind: "initial",
  reason: "attestation_blocked",
  message:
    "Title generation uses tinfoil (glm-5-3), and its attestation gate blocked the request (inference). A pending attestation update may need review. The previous title was kept.",
};

it("offers the in-app attestation review when this device runs the blocked gate", async () => {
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

it("offers inline paired-device approval on a remote thread when paired devices exist", async () => {
  const unregister = registerDeviceVersionOperations({
    review: async () => [
      {
        id: "tinfoil-1",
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
        approvalState: "required",
        explanation: "Evidence checks passed.",
        changes: [],
        links: [],
        sourceAvailability: "Source identified.",
        expiresAt: 4_102_444_800_000,
      },
    ],
    decide: async () => "cancelled",
    deviceSharing: async () => ({
      pairing: false,
      online: false,
      peers: [{ label: "MacBook Pro", id: "abcdef123456", code: "", ready: false }],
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
    await expect.element(page.getByText("Review the pending attestation update")).toBeVisible();
    await expect
      .element(
        page.getByText(
          /Approve the update here to sync it to your paired devices.*Marco's MacBook Pro/,
        ),
      )
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Approve update" })).toBeVisible();
  } finally {
    unregister();
  }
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

it("disables retry while a title is being generated or without permission", async () => {
  await using screen = await render(
    <TitleGenerationFailureNotice failure={blocked} regenerating canRetry onRetry={() => {}} />,
  );
  await screen.getByRole("button", { name: "Generating title…" }).click();
  await expect.element(page.getByRole("button", { name: "Generating…" })).toBeDisabled();
});
