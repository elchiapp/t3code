import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createScratchProjectActions } from "./useScratchProject";

const local = "local" as EnvironmentId;
const remote = "remote" as EnvironmentId;
const other = "other" as EnvironmentId;

function scratchEnvironment(environmentId: EnvironmentId, scratchWorkspaceRoot: string | null) {
  return {
    environmentId,
    connection: { phase: "connected" },
    serverConfig: { scratchWorkspaceRoot },
  } as never;
}

function actions(
  primary: EnvironmentId | null,
  localRoot: string | null,
  remoteRoot: string | null = "/remote/scratch",
) {
  const environments = [
    scratchEnvironment(local, localRoot),
    scratchEnvironment(remote, remoteRoot),
    scratchEnvironment(other, "/other/scratch"),
  ];
  return createScratchProjectActions({
    environments: () => environments,
    primaryEnvironmentId: () => primary,
    registry: AtomRegistry.make(),
    handleNewThread: async () => null,
  });
}

describe("scratchEnvironmentId", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it("prefers a paired scratch host while available, then falls back to the primary", () => {
    vi.stubEnv("VITE_T3_DEFAULT_THREAD_ENVIRONMENT_ID", remote);
    expect(actions(local, "/local").scratchEnvironmentId(other)).toBe(remote);
    expect(actions(local, "/local", null).scratchEnvironmentId(remote)).toBe(local);
    vi.stubEnv("VITE_T3_DEFAULT_THREAD_ENVIRONMENT_ID", "unknown");
    expect(actions(local, "/local").scratchEnvironmentId(null)).toBe(local);
  });

  it("prefers the primary environment over the one on screen", () => {
    expect(actions(local, "/local/scratch").scratchEnvironmentId(remote)).toBe(local);
    expect(actions(local, "/local/scratch").scratchEnvironmentId(null)).toBe(local);
  });
});
