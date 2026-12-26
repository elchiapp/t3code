import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import type { RecentThreadShortcut } from "../../persistence/imperative";
import { buildShortcutActions, shortcutHref, withRecentThreadShortcut } from "./appShortcuts";

function thread(suffix: string, title = `Thread ${suffix}`): RecentThreadShortcut {
  return { environmentId: `env-${suffix}`, threadId: `thread-${suffix}`, title };
}

describe("withRecentThreadShortcut", () => {
  it("moves a reopened thread to the front without duplicating it", () => {
    const next = withRecentThreadShortcut([thread("a"), thread("b")], thread("b"));
    expect(next.map((entry) => entry.threadId)).toEqual(["thread-b", "thread-a"]);
  });
});

describe("shortcutHref", () => {
  it("accepts exactly the destinations shortcuts can produce", () => {
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/new" } })).toBe("/new");
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/new/scratch" } })).toBe(
      "/new/scratch",
    );
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/new/scratch?dictate=1" } })).toBe(
      "/new/scratch?dictate=1",
    );
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/threads/env-1/thread-2" } })).toBe(
      "/threads/env-1/thread-2",
    );
    expect(
      shortcutHref({ id: "x", title: "x", params: { href: "/threads/env%201/thread%2F2" } }),
    ).toBe("/threads/env%201/thread%2F2");
    expect(
      shortcutHref({ id: "x", title: "x", params: { href: "/new/scratch?dictate=2" } }),
    ).toBeNull();
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/settings" } })).toBeNull();
  });
});

describe("buildShortcutActions", () => {
  it("publishes two No project quick actions with SF Symbols on iOS", () => {
    expect(buildShortcutActions([thread("a"), thread("b")], mSource, "ios")).toEqual([
      {
        id: "new-scratch",
        title: "New thread",
        subtitle: "No project",
        icon: "symbol:square.and.pencil",
        params: { href: "/new/scratch" },
      },
      {
        id: "new-scratch-dictate",
        title: "Dictate",
        subtitle: "No project",
        icon: "symbol:mic",
        params: { href: "/new/scratch?dictate=1" },
      },
    ]);
  });

  it("publishes both No project actions plus up to two recent threads on Android", () => {
    const actions = buildShortcutActions(
      [thread("a"), thread("b"), thread("c")],
      mSource,
      "android",
    );
    expect(actions.map((action) => ({ id: action.id, href: action.params?.href }))).toEqual([
      { id: "new-scratch", href: "/new/scratch" },
      { id: "new-scratch-dictate", href: "/new/scratch?dictate=1" },
      { id: "thread:/threads/env-a/thread-a", href: "/threads/env-a/thread-a" },
      { id: "thread:/threads/env-b/thread-b", href: "/threads/env-b/thread-b" },
    ]);
  });
});
