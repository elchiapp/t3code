import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

export type NewTaskDraftRouteParams = {
  readonly requestId?: string;
  readonly environmentId?: string | string[];
  readonly projectId?: string | string[];
  readonly scratch?: string | string[];
  readonly dictate?: string | string[];
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly title?: string | string[];
  readonly cloning?: string | string[];
  readonly draftId?: string | string[];
  readonly incomingShareId?: string | string[];
  /** The group the new thread joins, when the draft starts from a group heading. */
  readonly group?: ThreadGroup;
};

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function isScratchDraftShortcut(draft: NewTaskDraftRouteParams): boolean {
  return (
    firstParam(draft.scratch) === "1" &&
    !firstParam(draft.environmentId) &&
    !firstParam(draft.projectId) &&
    !firstParam(draft.draftId)
  );
}

export function isAutoDictateDraft(draft: NewTaskDraftRouteParams): boolean {
  const value = firstParam(draft.dictate);
  return value === "1" || value === "true";
}

export function isDraftThreadRoute(
  route:
    | {
        readonly name: string;
        readonly params?: object;
      }
    | undefined,
) {
  return (
    route?.name === "Thread" && Boolean((route.params as { draft?: unknown } | undefined)?.draft)
  );
}

export function submittedThreadParams(environmentId: string, threadId: string) {
  return { draft: undefined, environmentId, threadId };
}

export function draftRouteIdentity(draft: NewTaskDraftRouteParams): string {
  return JSON.stringify([
    draft.requestId,
    firstParam(draft.draftId),
    firstParam(draft.environmentId),
    firstParam(draft.projectId),
    firstParam(draft.scratch),
    firstParam(draft.dictate),
    draft.branch ?? null,
    draft.worktreePath ?? null,
    firstParam(draft.incomingShareId),
    draft.group?.id ?? null,
  ]);
}
