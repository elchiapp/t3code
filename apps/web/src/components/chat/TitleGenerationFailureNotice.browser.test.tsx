import { CommandId, type OrchestrationV2TitleGenerationFailure } from "@t3tools/contracts";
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

it("disables retry while a title is being generated or without permission", async () => {
  await using screen = await render(
    <TitleGenerationFailureNotice failure={blocked} regenerating canRetry onRetry={() => {}} />,
  );
  await screen.getByRole("button", { name: "Generating title…" }).click();
  await expect.element(page.getByRole("button", { name: "Generating…" })).toBeDisabled();
});
