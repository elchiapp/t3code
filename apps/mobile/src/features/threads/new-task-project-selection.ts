import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import {
  defaultThreadProject,
  type ProjectGroupingSettings,
  isPickableProjectMember,
  isRepositoryRootProject,
} from "@t3tools/client-runtime/state/project-grouping";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { repositoryGroupingKeyOf } from "@t3tools/contracts/environment";
import type { ServerConfig } from "@t3tools/contracts/server";
import { fileBasename, foldLatinDiacritics } from "@t3tools/shared/path";

import { defaultThreadHost } from "./default-thread-host";
import { scopedProjectKey } from "../../lib/scopedEntities";
import type { HomeProjectScope } from "../home/homeThreadList";

type ProjectRef = { readonly environmentId: string; readonly projectId: string };

type DraftProjectSelectionResolution =
  | { readonly kind: "preserve" }
  | { readonly kind: "select"; readonly project: EnvironmentProject }
  | { readonly kind: "pick" }
  | { readonly kind: "dismiss" };

function selectOpenProjectScopeMember(
  scope: HomeProjectScope,
  preferredEnvironmentId: EnvironmentId | null,
  connectedEnvironmentIds: ReadonlySet<EnvironmentId>,
  lastProject?: ProjectRef,
): EnvironmentProject | undefined {
  const open = scope.projects.filter(isPickableProjectMember);
  const preferred = defaultThreadHost();
  const target =
    preferred &&
    open.find(
      (project) =>
        project.environmentId === preferred && connectedEnvironmentIds.has(project.environmentId),
    );
  if (target)
    return (
      open.find(
        (project) => project.environmentId === preferred && isRepositoryRootProject(project),
      ) ?? target
    );
  const remembered =
    lastProject &&
    open.find(
      (project) =>
        project.environmentId === lastProject.environmentId && project.id === lastProject.projectId,
    );
  if (remembered) return remembered;

  const rank = (project: EnvironmentProject) =>
    project.environmentId === preferredEnvironmentId ? 0 : project === scope.representative ? 1 : 2;
  open.sort(
    (left, right) =>
      rank(left) - rank(right) ||
      Number(isRepositoryRootProject(right)) - Number(isRepositoryRootProject(left)),
  );
  return open.find((project) => connectedEnvironmentIds.has(project.environmentId)) ?? open[0];
}

/**
 * Picker scopes have an open copy; prefer a connected one, then the selected environment, with a
 * repository root ahead of a sub-folder.
 */
export function getProjectScopeSelectionTarget(
  scope: HomeProjectScope,
  preferredEnvironmentId: EnvironmentId | null,
  connectedEnvironmentIds: ReadonlySet<EnvironmentId>,
): EnvironmentProject {
  const project = selectOpenProjectScopeMember(
    scope,
    preferredEnvironmentId,
    connectedEnvironmentIds,
  );
  if (!project) throw new Error("A pickable project group must have an open workspace");
  return project;
}

export function filterProjectScopes(
  scopes: ReadonlyArray<HomeProjectScope>,
  searchText: string,
): ReadonlyArray<HomeProjectScope> {
  const fold = (text: string) => foldLatinDiacritics(text).toLowerCase();
  const query = fold(searchText.trim());
  if (!query) return scopes;
  return scopes.filter(
    (scope) =>
      fold(scope.title).includes(query) ||
      scope.projects.some(
        (project) =>
          fold(project.title).includes(query) || fold(project.workspaceRoot).includes(query),
      ),
  );
}

// Cached scratch projects open optimistically (just like regular project rows); only a brand-new
// scratch workspace that has never been created yet waits on a live connection for openScratch.
export function resolveNewTaskScratchOption(input: {
  readonly projects?: ReadonlyArray<EnvironmentProject>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly connectionState: EnvironmentConnectionPhase;
  }>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "scratchWorkspaceRoot">>;
  readonly selectedEnvironmentId: EnvironmentId | null;
}) {
  const cachedScratchFor = (environmentId: EnvironmentId) => {
    const scratchRoot = input.serverConfigs.get(environmentId)?.scratchWorkspaceRoot;
    return input.projects?.find(
      (project) =>
        project.environmentId === environmentId && isScratchProject(project, scratchRoot),
    );
  };
  const offering = input.environments.filter(
    (environment) =>
      (input.serverConfigs.get(environment.environmentId)?.scratchWorkspaceRoot ?? null) !== null ||
      cachedScratchFor(environment.environmentId) !== undefined,
  );
  const connected = offering.filter(
    (environment) =>
      availableScratchWorkspaceRoot(
        environment.connectionState,
        input.serverConfigs.get(environment.environmentId),
      ) !== null,
  );
  const cached = offering.filter(
    (environment) => cachedScratchFor(environment.environmentId) !== undefined,
  );
  const preferred = defaultThreadHost();
  const preferredConnectingCached = preferred
    ? cached.find(
        (candidate) =>
          candidate.environmentId === preferred && candidate.connectionState === "connecting",
      )
    : undefined;
  const ready = connected.length > 0 ? connected : cached;
  const candidates = ready.length > 0 ? ready : offering;
  const environment =
    connected.find((candidate) => candidate.environmentId === preferred) ??
    preferredConnectingCached ??
    candidates.find((candidate) => candidate.environmentId === input.selectedEnvironmentId) ??
    candidates.find((candidate) => candidate.environmentId === preferred) ??
    candidates[0];
  if (!environment) return null;
  const project = cachedScratchFor(environment.environmentId);
  const isConnected = connected.some(
    (candidate) => candidate.environmentId === environment.environmentId,
  );
  return {
    environmentId: environment.environmentId,
    ...(project ? { project } : {}),
    ready: isConnected || project !== undefined,
  };
}

export type ScratchDraftTargetResolution =
  | { readonly kind: "project"; readonly project: EnvironmentProject }
  | { readonly kind: "openScratch"; readonly environmentId: EnvironmentId }
  | { readonly kind: "waiting" }
  | { readonly kind: "unavailable" };

/**
 * Resolves the target "No project" (scratch) project for a direct scratch launch shortcut.
 * Uses a cached scratch project immediately when available, otherwise opens scratch on the
 * best connected environment, or waits while connections/caches are still hydrating.
 */
export function resolveScratchDraftTarget(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly connectionState: EnvironmentConnectionPhase;
  }>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "scratchWorkspaceRoot">>;
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly updatedAt: string;
  }>;
  readonly waitingForCatalog: boolean;
  readonly hasConnectingEnvironment: boolean;
}): ScratchDraftTargetResolution {
  if (input.waitingForCatalog) return { kind: "waiting" };

  const findScratchProject = (environmentId: EnvironmentId) => {
    const scratchRoot = input.serverConfigs.get(environmentId)?.scratchWorkspaceRoot;
    return input.projects.find(
      (project) =>
        project.environmentId === environmentId && isScratchProject(project, scratchRoot),
    );
  };

  const canOpenScratch = (environment: {
    readonly environmentId: EnvironmentId;
    readonly connectionState: EnvironmentConnectionPhase;
  }) =>
    availableScratchWorkspaceRoot(
      environment.connectionState,
      input.serverConfigs.get(environment.environmentId),
    ) !== null;

  const preferred = defaultThreadHost();
  const preferredEnv = preferred
    ? input.environments.find((environment) => environment.environmentId === preferred)
    : undefined;
  if (
    preferredEnv &&
    (preferredEnv.connectionState === "connected" || preferredEnv.connectionState === "connecting")
  ) {
    const cached = findScratchProject(preferredEnv.environmentId);
    if (cached) return { kind: "project", project: cached };
    if (canOpenScratch(preferredEnv)) {
      return { kind: "openScratch", environmentId: preferredEnv.environmentId };
    }
    if (preferredEnv.connectionState === "connecting") return { kind: "waiting" };
  }

  const latestActivity = new Map<EnvironmentId, string>();
  for (const thread of input.threads) {
    if (thread.updatedAt > (latestActivity.get(thread.environmentId) ?? "")) {
      latestActivity.set(thread.environmentId, thread.updatedAt);
    }
  }
  const ranked = [...input.environments].sort((left, right) => {
    const leftPreferred = left.environmentId === preferred ? 0 : 1;
    const rightPreferred = right.environmentId === preferred ? 0 : 1;
    if (leftPreferred !== rightPreferred) return leftPreferred - rightPreferred;
    const leftActivity = latestActivity.get(left.environmentId) ?? "";
    const rightActivity = latestActivity.get(right.environmentId) ?? "";
    return rightActivity.localeCompare(leftActivity);
  });

  for (const environment of ranked) {
    if (environment.connectionState !== "connected") continue;
    const cached = findScratchProject(environment.environmentId);
    if (cached) return { kind: "project", project: cached };
    if (canOpenScratch(environment)) {
      return { kind: "openScratch", environmentId: environment.environmentId };
    }
  }

  for (const environment of ranked) {
    if (environment.connectionState !== "connecting") continue;
    const cached = findScratchProject(environment.environmentId);
    if (cached) return { kind: "project", project: cached };
  }

  if (input.hasConnectingEnvironment) return { kind: "waiting" };

  for (const environment of ranked) {
    const cached = findScratchProject(environment.environmentId);
    if (cached) return { kind: "project", project: cached };
  }

  return { kind: "unavailable" };
}

/** A workspace root's folder name on any host OS. Empty placeholder roots and drive roots have none. */
export function workspaceFolderName(workspaceRoot: string): string | null {
  return /^(?:[a-zA-Z]:)?[/\\]*$/.test(workspaceRoot) ? null : fileBasename(workspaceRoot);
}

export function resolveEnvironmentProjectMatch(
  projectsOnTarget: ReadonlyArray<EnvironmentProject>,
  selectedProject: EnvironmentProject | null,
): EnvironmentProject | null {
  const repositoryKey = selectedProject?.repositoryIdentity
    ? repositoryGroupingKeyOf(selectedProject.repositoryIdentity)
    : null;
  const workspaceBasename = selectedProject
    ? workspaceFolderName(selectedProject.workspaceRoot)
    : null;
  // Use weaker signals only when identity is unknown; different known repositories never match by basename or title.
  const isKnownMismatch = (project: EnvironmentProject) => {
    const projectKey = project.repositoryIdentity
      ? repositoryGroupingKeyOf(project.repositoryIdentity)
      : null;
    return repositoryKey !== null && projectKey !== null && projectKey !== repositoryKey;
  };
  return (
    (repositoryKey !== null
      ? projectsOnTarget.find(
          (project) =>
            (project.repositoryIdentity
              ? repositoryGroupingKeyOf(project.repositoryIdentity)
              : null) === repositoryKey,
        )
      : undefined) ??
    (workspaceBasename !== null
      ? projectsOnTarget.find(
          (project) =>
            !isKnownMismatch(project) &&
            workspaceFolderName(project.workspaceRoot) === workspaceBasename,
        )
      : undefined) ??
    (selectedProject !== null
      ? projectsOnTarget.find(
          (project) => !isKnownMismatch(project) && project.title === selectedProject.title,
        )
      : undefined) ??
    projectsOnTarget[0] ??
    null
  );
}

/** Both projects have a known repository identity, and it is the same one. */
export function isSameRepository(
  left: EnvironmentProject | null,
  right: EnvironmentProject | null,
): boolean {
  return (
    left?.repositoryIdentity != null &&
    right?.repositoryIdentity != null &&
    repositoryGroupingKeyOf(left.repositoryIdentity) ===
      repositoryGroupingKeyOf(right.repositoryIdentity)
  );
}

export function resolveDraftProjectSelection(
  selectedProjectKey: string | null,
  projects: ReadonlyArray<EnvironmentProject>,
  projectScopes: ReadonlyArray<HomeProjectScope>,
  draft: {
    readonly incomingShareId: string | undefined;
    /** The draft's first project picker closed and the draft is showing again. */
    readonly pickerClosed: boolean;
    readonly useLastProject?: boolean | undefined;
    readonly lastProject?: ProjectRef | undefined;
  },
): DraftProjectSelectionResolution {
  const hasExplicitProjectSelection =
    selectedProjectKey !== null &&
    projects.some(
      (project) => scopedProjectKey(project.environmentId, project.id) === selectedProjectKey,
    );
  if (hasExplicitProjectSelection) {
    return { kind: "preserve" };
  }
  // A share draft holds content the user sent here, so cancelling the picker must not drop it.
  if (draft.pickerClosed && selectedProjectKey === null && draft.incomingShareId === undefined) {
    return { kind: "dismiss" };
  }

  if (draft.incomingShareId === undefined) {
    return { kind: "pick" };
  }
  const last =
    draft.useLastProject === false
      ? undefined
      : projects.find(
          (project) =>
            project.environmentId === draft.lastProject?.environmentId &&
            project.id === draft.lastProject.projectId &&
            project.archivedAt == null,
        );
  if (last) {
    return { kind: "select", project: last };
  }
  const onlyScope = projectScopes.length === 1 ? projectScopes[0] : null;
  return onlyScope ? { kind: "select", project: onlyScope.representative } : { kind: "pick" };
}

/** The live copy of the thread list's filtered project a new thread starts in: the remembered one if it is a copy. */
export function newTaskFilteredProject(
  scope: HomeProjectScope,
  preferredEnvironmentId: EnvironmentId | null,
  connectedEnvironmentIds: ReadonlySet<EnvironmentId>,
  lastProject: ProjectRef | undefined,
): ProjectRef | undefined {
  const project = selectOpenProjectScopeMember(
    scope,
    preferredEnvironmentId,
    connectedEnvironmentIds,
    lastProject,
  );
  return project && { environmentId: project.environmentId, projectId: project.id };
}

/** The thread list's environment filter as the list reads it: a removed or disabled host's reads as all. */
export function newTaskListEnvironmentId(
  environmentId: EnvironmentId | null | undefined,
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly isEnabled: boolean;
  }>,
) {
  return (
    environments.find((env) => env.environmentId === environmentId && env.isEnabled)
      ?.environmentId ?? null
  );
}

export function newTaskDestination(options: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly requestId: string;
  readonly routing?: {
    readonly settings: ProjectGroupingSettings;
    readonly connectedIds: ReadonlyArray<EnvironmentId>;
  };
  readonly useLastProject: boolean | undefined;
  readonly currentProject: ProjectRef | undefined;
  readonly filteredProject: ProjectRef | undefined;
  readonly lastProject: ProjectRef | undefined;
  /** Moves the pick off a machine that cannot run a thread. */
  readonly onReadyMachine: (project: EnvironmentProject) => EnvironmentProject;
}) {
  const find = (ref: ProjectRef | undefined) =>
    ref &&
    options.projects.find(
      (project) => project.environmentId === ref.environmentId && project.id === ref.projectId,
    );
  // A remembered project that was archived since opens the picker; the current one still wins.
  const last = find(options.lastProject);
  const source =
    options.useLastProject === false
      ? undefined
      : (find(options.currentProject) ??
        find(options.filteredProject) ??
        (last?.archivedAt == null ? last : undefined));
  const picked =
    source && options.routing
      ? defaultThreadProject(
          source,
          options.projects,
          options.routing.settings,
          defaultThreadHost(),
          options.routing.connectedIds,
        )
      : source;
  const project = picked && options.onReadyMachine(picked);
  return project
    ? {
        draft: {
          requestId: options.requestId,
          environmentId: String(project.environmentId),
          projectId: String(project.id),
        },
      }
    : { draft: { requestId: options.requestId } };
}
