import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { type HomeProjectScope } from "../home/homeThreadList";
import {
  filterProjectScopes,
  getProjectScopeSelectionTarget,
  isSameRepository,
  newTaskDestination,
  newTaskListEnvironmentId,
  resolveDraftProjectSelection,
  resolveEnvironmentProjectMatch,
  resolveNewTaskScratchOption,
  resolveScratchDraftTarget,
} from "./new-task-project-selection";

function makeProject(
  id: string,
  environmentId = "environment",
  options: {
    readonly title?: string;
    readonly workspaceRoot?: string;
    readonly repositoryKey?: string;
  } = {},
): EnvironmentProject {
  return {
    environmentId: EnvironmentId.make(environmentId),
    id: ProjectId.make(id),
    title: options.title ?? id,
    workspaceRoot: options.workspaceRoot ?? `/work/${id}`,
    repositoryIdentity: options.repositoryKey
      ? {
          canonicalKey: options.repositoryKey,
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: `https://${options.repositoryKey}.git`,
          },
        }
      : null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

function makeScope(projects: ReadonlyArray<EnvironmentProject>): HomeProjectScope {
  return {
    key: "github.com/t3tools/t3code",
    title: "T3 Code",
    representative: projects[0]!,
    projects,
    projectRefs: projects.map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
    })),
    pinned: false,
    archived: false,
  };
}

describe("deployment thread host", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prefers a connected copy for picker and new from current project", () => {
    const first = makeProject("a", "one", { repositoryKey: "example.org/org/repo" });
    const other = makeProject("b", "two", { repositoryKey: "example.org/org/repo" });
    const projects = [first, other];
    const connectedIds = [first.environmentId, other.environmentId];
    vi.stubEnv("EXPO_PUBLIC_T3_DEFAULT_THREAD_ENVIRONMENT_ID", other.environmentId);
    expect(
      getProjectScopeSelectionTarget(
        makeScope(projects),
        first.environmentId,
        new Set(connectedIds),
      ),
    ).toBe(other);
    const result = newTaskDestination({
      projects,
      requestId: "request",
      onReadyMachine: (project) => project,
      useLastProject: true,
      currentProject: { environmentId: first.environmentId, projectId: first.id },
      lastProject: undefined,
      filteredProject: undefined,
      routing: {
        settings: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
        connectedIds,
      },
    });
    expect(result.draft).toMatchObject({ environmentId: other.environmentId, projectId: other.id });
  });

  it("chooses scratch on the preferred host only when ready", () => {
    const mac = EnvironmentId.make("mac");
    const cloud = EnvironmentId.make("cloud");
    vi.stubEnv("EXPO_PUBLIC_T3_DEFAULT_THREAD_ENVIRONMENT_ID", cloud);
    const pick = (state: "connected" | "offline") =>
      resolveNewTaskScratchOption({
        environments: [
          { environmentId: mac, connectionState: "connected" },
          { environmentId: cloud, connectionState: state },
        ],
        serverConfigs: new Map([
          [mac, { scratchWorkspaceRoot: "/a" }],
          [cloud, { scratchWorkspaceRoot: "/b" }],
        ]),
        selectedEnvironmentId: mac,
      });
    expect(pick("connected")?.environmentId).toBe(cloud);
    expect(pick("offline")?.environmentId).toBe(mac);
  });
});
describe("getProjectScopeSelectionTarget", () => {
  it("prefers a connected copy of a project that spans environments", () => {
    const mac = makeProject("t3code", "mac");
    const server = makeProject("t3code", "server");
    const target = (connected: ReadonlyArray<string>, preferred: string | null = null) =>
      getProjectScopeSelectionTarget(
        makeScope([mac, server]),
        preferred === null ? null : EnvironmentId.make(preferred),
        new Set(connected.map((id) => EnvironmentId.make(id))),
      );
    expect(target(["server"])).toBe(server);
    expect(target(["server"], "mac")).toBe(server);
    expect(target(["mac", "server"], "server")).toBe(server);
    expect(target(["mac", "server"])).toBe(mac);
    // With nothing connected, the usual order still applies.
    expect(target([], "server")).toBe(server);
    expect(target([])).toBe(mac);
  });
});

describe("filterProjectScopes", () => {
  it("finds a project typed without its accents", () => {
    const composed = makeScope([makeProject("cv", "environment", { title: "Résumé" })]);
    const decomposed = makeScope([
      makeProject("cv", "environment", { title: "Re\u0301sume\u0301" }),
    ]);
    expect(filterProjectScopes([composed], "resume")).toEqual([composed]);
    expect(filterProjectScopes([decomposed], "résumé")).toEqual([decomposed]);
  });
});

describe("newTaskListEnvironmentId", () => {
  it("reads a disabled or removed host's filter as all environments, like the thread list", () => {
    const disabled = EnvironmentId.make("disabled");
    const enabled = EnvironmentId.make("enabled");
    const environments = [
      { environmentId: disabled, isEnabled: false },
      { environmentId: enabled, isEnabled: true },
    ];

    expect(newTaskListEnvironmentId(disabled, environments)).toBeNull();
    expect(newTaskListEnvironmentId(EnvironmentId.make("removed"), environments)).toBeNull();
    expect(newTaskListEnvironmentId(enabled, environments)).toBe(enabled);
  });
});

describe("resolveEnvironmentProjectMatch", () => {
  it("follows the same repository onto the target machine", () => {
    const selected = makeProject("t3code", "mac", { repositoryKey: "github.com/t3tools/t3code" });
    const target = [
      makeProject("other", "server", { repositoryKey: "github.com/t3tools/other" }),
      makeProject("t3code-clone", "server", { repositoryKey: "github.com/t3tools/t3code" }),
    ];
    expect(resolveEnvironmentProjectMatch(target, selected)).toBe(target[1]);
    expect(isSameRepository(target[1]!, selected)).toBe(true);
  });
});

describe("resolveDraftProjectSelection", () => {
  const projects = [makeProject("t3code"), makeProject("t3code-2")];
  const draft = { incomingShareId: undefined, pickerClosed: false };

  it("selects the only logical project for shared content", () => {
    expect(
      resolveDraftProjectSelection(null, projects, [makeScope(projects)], {
        ...draft,
        incomingShareId: "share",
      }),
    ).toEqual({ kind: "select", project: projects[0] });
  });

  it("dismisses the draft when the first picker closes without a choice", () => {
    expect(
      resolveDraftProjectSelection(null, projects, [makeScope(projects)], {
        ...draft,
        pickerClosed: true,
      }),
    ).toEqual({ kind: "dismiss" });
  });

  it("keeps the draft when the picker closes after a choice", () => {
    expect(
      resolveDraftProjectSelection("environment:t3code-2", projects, [makeScope(projects)], {
        ...draft,
        pickerClosed: true,
      }),
    ).toEqual({ kind: "preserve" });
  });
});

describe("newTaskDestination", () => {
  const picker = { draft: { requestId: "request" } };

  function destination(options: {
    readonly useLastProject: boolean | undefined;
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly current?: EnvironmentProject;
    readonly filtered?: EnvironmentProject;
    readonly last?: { readonly environmentId: string; readonly projectId: string };
  }) {
    return newTaskDestination({
      projects: options.projects,
      requestId: "request",
      useLastProject: options.useLastProject,
      currentProject: options.current && {
        environmentId: options.current.environmentId,
        projectId: options.current.id,
      },
      filteredProject: options.filtered && {
        environmentId: options.filtered.environmentId,
        projectId: options.filtered.id,
      },
      lastProject: options.last,
      onReadyMachine: (project) => project,
    });
  }

  it("starts in the current thread's project ahead of the filtered and remembered ones", () => {
    const projects = [makeProject("remembered"), makeProject("current", "other-environment")];
    expect(
      destination({
        useLastProject: true,
        projects,
        current: projects[1],
        filtered: projects[0],
        last: { environmentId: "environment", projectId: "remembered" },
      }),
    ).toEqual({
      draft: { requestId: "request", environmentId: "other-environment", projectId: "current" },
    });
  });

  it("starts in the remembered project of its own environment when there is no current one", () => {
    const projects = [makeProject("chosen"), makeProject("chosen", "other-environment")];
    expect(
      destination({
        useLastProject: true,
        projects,
        last: { environmentId: "other-environment", projectId: "chosen" },
      }),
    ).toEqual({
      draft: { requestId: "request", environmentId: "other-environment", projectId: "chosen" },
    });
  });

  it("always opens the picker when the preference is off", () => {
    const only = makeProject("only");
    expect(
      destination({
        useLastProject: false,
        projects: [only],
        current: only,
        filtered: only,
        last: { environmentId: "environment", projectId: "only" },
      }),
    ).toEqual(picker);
  });
});

describe("resolveNewTaskScratchOption", () => {
  const environmentId = EnvironmentId.make("environment");
  const otherId = EnvironmentId.make("other");

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps the selected environment when every offering environment is connected", () => {
    expect(
      resolveNewTaskScratchOption({
        environments: [
          { environmentId: otherId, connectionState: "connected" },
          { environmentId, connectionState: "connected" },
        ],
        serverConfigs: new Map([
          [environmentId, { scratchWorkspaceRoot: "/scratch" }],
          [otherId, { scratchWorkspaceRoot: "/other-scratch" }],
        ]),
        selectedEnvironmentId: environmentId,
      }),
    ).toEqual({ environmentId, ready: true });
  });

  it("activates immediately while connecting or offline when a cached scratch project exists", () => {
    const cached = makeProject("scratch-1", environmentId, {
      title: "No project",
      workspaceRoot: "/scratch",
    });
    expect(
      resolveNewTaskScratchOption({
        projects: [cached],
        environments: [{ environmentId, connectionState: "connecting" }],
        serverConfigs: new Map([[environmentId, { scratchWorkspaceRoot: "/scratch" }]]),
        selectedEnvironmentId: null,
      }),
    ).toEqual({ environmentId, project: cached, ready: true });

    expect(
      resolveNewTaskScratchOption({
        projects: [cached],
        environments: [{ environmentId, connectionState: "offline" }],
        serverConfigs: new Map([[environmentId, { scratchWorkspaceRoot: "/scratch" }]]),
        selectedEnvironmentId: null,
      }),
    ).toEqual({ environmentId, project: cached, ready: true });
  });

  it("keeps the preferred default host while reconnecting if its scratch project is cached", () => {
    vi.stubEnv("EXPO_PUBLIC_T3_DEFAULT_THREAD_ENVIRONMENT_ID", otherId);
    const otherScratch = makeProject("scratch-other", otherId, {
      title: "No project",
      workspaceRoot: "/other-scratch",
    });
    const envScratch = makeProject("scratch-env", environmentId, {
      title: "No project",
      workspaceRoot: "/scratch",
    });
    expect(
      resolveNewTaskScratchOption({
        projects: [envScratch, otherScratch],
        environments: [
          { environmentId, connectionState: "connected" },
          { environmentId: otherId, connectionState: "connecting" },
        ],
        serverConfigs: new Map([
          [environmentId, { scratchWorkspaceRoot: "/scratch" }],
          [otherId, { scratchWorkspaceRoot: "/other-scratch" }],
        ]),
        selectedEnvironmentId: environmentId,
      }),
    ).toEqual({ environmentId: otherId, project: otherScratch, ready: true });
  });

  it("stays disabled while disconnected only when no cached scratch project exists yet", () => {
    expect(
      resolveNewTaskScratchOption({
        projects: [],
        environments: [{ environmentId, connectionState: "connecting" }],
        serverConfigs: new Map([[environmentId, { scratchWorkspaceRoot: "/scratch" }]]),
        selectedEnvironmentId: null,
      }),
    ).toEqual({ environmentId, ready: false });
  });
});

describe("resolveScratchDraftTarget", () => {
  const proId = EnvironmentId.make("pro");
  const vmId = EnvironmentId.make("turing-cloud");
  const proScratch = makeProject("pro-scratch", proId, {
    title: "No project",
    workspaceRoot: "/pro/scratch",
  });
  const vmScratch = makeProject("vm-scratch", vmId, {
    title: "No project",
    workspaceRoot: "/vm/scratch",
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("waits while catalog or shell caches are still loading", () => {
    expect(
      resolveScratchDraftTarget({
        projects: [proScratch],
        environments: [{ environmentId: proId, connectionState: "connected" }],
        serverConfigs: new Map([[proId, { scratchWorkspaceRoot: "/pro/scratch" }]]),
        threads: [],
        waitingForCatalog: true,
        hasConnectingEnvironment: false,
      }),
    ).toEqual({ kind: "waiting" });
  });

  it("returns the preferred default host's cached scratch project immediately even while connecting", () => {
    vi.stubEnv("EXPO_PUBLIC_T3_DEFAULT_THREAD_ENVIRONMENT_ID", vmId);
    expect(
      resolveScratchDraftTarget({
        projects: [proScratch, vmScratch],
        environments: [
          { environmentId: proId, connectionState: "connected" },
          { environmentId: vmId, connectionState: "connecting" },
        ],
        serverConfigs: new Map([
          [proId, { scratchWorkspaceRoot: "/pro/scratch" }],
          [vmId, { scratchWorkspaceRoot: "/vm/scratch" }],
        ]),
        threads: [{ environmentId: proId, updatedAt: "2026-12-20T09:00:00.000Z" }],
        waitingForCatalog: false,
        hasConnectingEnvironment: true,
      }),
    ).toEqual({ kind: "project", project: vmScratch });
  });

  it("picks the most recently active connected environment when no default host is set", () => {
    expect(
      resolveScratchDraftTarget({
        projects: [proScratch, vmScratch],
        environments: [
          { environmentId: proId, connectionState: "connected" },
          { environmentId: vmId, connectionState: "connected" },
        ],
        serverConfigs: new Map([
          [proId, { scratchWorkspaceRoot: "/pro/scratch" }],
          [vmId, { scratchWorkspaceRoot: "/vm/scratch" }],
        ]),
        threads: [
          { environmentId: proId, updatedAt: "2026-12-19T09:00:00.000Z" },
          { environmentId: vmId, updatedAt: "2026-12-20T09:00:00.000Z" },
        ],
        waitingForCatalog: false,
        hasConnectingEnvironment: false,
      }),
    ).toEqual({ kind: "project", project: vmScratch });
  });

  it("requests openScratch when a connected environment offers scratch without a cached project yet", () => {
    expect(
      resolveScratchDraftTarget({
        projects: [],
        environments: [{ environmentId: proId, connectionState: "connected" }],
        serverConfigs: new Map([[proId, { scratchWorkspaceRoot: "/pro/scratch" }]]),
        threads: [],
        waitingForCatalog: false,
        hasConnectingEnvironment: false,
      }),
    ).toEqual({ kind: "openScratch", environmentId: proId });
  });

  it("falls back to a cached offline scratch project once connections settle", () => {
    expect(
      resolveScratchDraftTarget({
        projects: [proScratch],
        environments: [{ environmentId: proId, connectionState: "offline" }],
        serverConfigs: new Map([[proId, { scratchWorkspaceRoot: "/pro/scratch" }]]),
        threads: [],
        waitingForCatalog: false,
        hasConnectingEnvironment: false,
      }),
    ).toEqual({ kind: "project", project: proScratch });
  });

  it("reports unavailable when settled with no scratch-capable environment", () => {
    expect(
      resolveScratchDraftTarget({
        projects: [],
        environments: [{ environmentId: proId, connectionState: "offline" }],
        serverConfigs: new Map(),
        threads: [],
        waitingForCatalog: false,
        hasConnectingEnvironment: false,
      }),
    ).toEqual({ kind: "unavailable" });
  });
});
