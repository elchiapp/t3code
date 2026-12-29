import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TitleGenerationFailure } from "@t3tools/contracts/orchestrationV2";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The popup sits above the dialog's backdrop only with the app's styles.
import "~/index.css";

const persisted = vi.hoisted(() => ({ title: "", regenerateRequests: 0 }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title?: string; regenerateTitle?: boolean } }) => {
      if (input.title !== undefined) persisted.title = input.title;
      if (input.regenerateTitle === true) persisted.regenerateRequests++;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: ({ threadRef }) => ({
    openMenu: () => openMenu(threadRef?.threadId),
    closeMenu: () => {},
    readMenu: () => null,
  }),
}));

import { render } from "../../../test/render";
import { ChatHeader } from "./ChatHeader";

function header(
  title: string,
  titleState: {
    failure?: OrchestrationV2TitleGenerationFailure | null;
    regenerating?: boolean;
  } = {},
) {
  return (
    <>
      <ChatHeader
        titleGenerationFailure={titleState.failure ?? null}
        titleRegenerating={titleState.regenerating ?? false}
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        originTitle={null}
        originDescription={null}
        onOpenOrigin={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);
it("explains an attestation-blocked title, keeps the fallback title and recovers after a retry", async () => {
  persisted.regenerateRequests = 0;
  const fallback = "I should be able to start testing today @Costin. w...";
  const failure: OrchestrationV2TitleGenerationFailure = {
    requestId: CommandId.make("message-1"),
    kind: "initial",
    reason: "attestation_blocked",
    message:
      "Title generation uses tinfoil (glm-5-3), and its attestation gate blocked the request (inference). A pending attestation update may need review. The previous title was kept.",
  };
  await using screen = await render(header(fallback, { failure }));

  // Visible without opening anything, next to the fallback title.
  await expect
    .element(screen.getByRole("button", { name: `Thread actions for ${fallback}` }))
    .toBeVisible();
  const notice = screen.getByRole("button", { name: "Title blocked by attestation" });
  await expect.element(notice).toBeVisible();

  await notice.click();
  await expect.element(page.getByText("The automatic title could not be generated.")).toBeVisible();
  await expect.element(page.getByText(failure.message)).toBeVisible();
  await expect.element(page.getByText(/Review the pending update in T3 Attested on/)).toBeVisible();

  await page.getByRole("button", { name: "Retry title" }).click();
  expect(persisted.regenerateRequests).toBe(1);

  // The server clears the failure while the retry runs...
  await screen.rerender(header(fallback, { regenerating: true }));
  await expect
    .element(screen.getByRole("button", { name: "Title blocked by attestation" }))
    .not.toBeInTheDocument();
  // ...and a successful retry lands the generated title with no notice left.
  await screen.rerender(header("QVAC Dictate Linux bugs and UX"));
  await expect
    .element(
      screen.getByRole("button", { name: "Thread actions for QVAC Dictate Linux bugs and UX" }),
    )
    .toBeVisible();
  await expect.element(page.getByText("Title not generated")).not.toBeInTheDocument();
});

it("keeps a failed retry visible as a failure", async () => {
  const failure: OrchestrationV2TitleGenerationFailure = {
    requestId: CommandId.make("regenerate-1"),
    kind: "regenerate",
    reason: "provider_error",
    message: "Title generation with codex (gpt-6-luna) failed: 429 Too Many Requests",
  };
  await using screen = await render(header("Seed title", { failure }));
  await screen.getByRole("button", { name: "Title not generated" }).click();
  await expect.element(page.getByText("The title could not be regenerated.")).toBeVisible();
  await expect.element(page.getByText(failure.message)).toBeVisible();
  await expect.element(page.getByText(/Review the pending/)).not.toBeInTheDocument();
});

it("does not open the current thread's menu when the parent is right-clicked", async () => {
  openMenu.mockClear();
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make("thread")}
      activeThreadTitle="Child thread"
      isServerThread
      activeProject={null}
      originTitle="Parent thread"
      originDescription="Open parent thread: Parent thread"
      onOpenOrigin={() => {}}
      originThreadEnvironmentId={EnvironmentId.make("environment")}
      originThreadId={ThreadId.make("parent")}
      rightPanelOpen={false}
    />,
  );
  await screen
    .getByRole("button", { name: "Open parent thread: Parent thread" })
    .click({ button: "right" });
  expect(openMenu).not.toHaveBeenCalledWith("thread");
  expect(openMenu).toHaveBeenLastCalledWith("parent");

  await screen
    .getByRole("button", { name: "Thread actions for Child thread" })
    .click({ button: "right" });
  expect(openMenu).toHaveBeenLastCalledWith("thread");
});
