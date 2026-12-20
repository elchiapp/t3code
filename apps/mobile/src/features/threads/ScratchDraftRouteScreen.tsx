import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";

import { LoadingScreen } from "../../components/LoadingScreen";
import { AppBar } from "../../components/ui/AppBar";
import * as Dialog from "../../components/ui/Dialog";
import { useProjects, useServerConfigs } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { shellCachesReadAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteConnectionStatus } from "../../state/use-remote-environment-registry";
import { useWorkspaceState } from "../../state/workspace";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { NewTaskDraftScreen } from "./NewTaskDraftScreen";
import { resolveScratchDraftTarget } from "./new-task-project-selection";
import { ThreadScreenFallback } from "./ThreadScreenHost";

type ResolvedScratchRef = {
  readonly environmentId: string;
  readonly projectId: string;
};

/**
 * Resolves a "No project" (scratch) quick-action launch directly into a draft composer
 * without routing through the project picker.
 */
export function ScratchDraftRouteScreen(props: {
  readonly requestId?: string;
  readonly autoDictate: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const goBack = useWorkspaceBackNavigation();
  const projects = useProjects();
  const serverConfigs = useServerConfigs();
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const shellCachesRead = useAtomValue(shellCachesReadAtom);
  const { state: catalogState } = useWorkspaceState();
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const [resolved, setResolved] = useState<ResolvedScratchRef | null>(null);
  const [failed, setFailed] = useState(false);
  const fallbackDispatchedRef = useRef(false);

  const hasConnectingEnvironment =
    catalogState.hasPendingShellSnapshot ||
    catalogState.connectingEnvironments.some(
      (environment) =>
        environment.connectionState === "connecting" || environment.connectionError === null,
    );

  const resolution =
    resolved !== null
      ? null
      : resolveScratchDraftTarget({
          projects,
          environments: connectedEnvironments,
          serverConfigs,
          threads,
          waitingForCatalog: catalogState.isLoadingConnections || !shellCachesRead,
          hasConnectingEnvironment,
        });

  if (resolved === null && resolution?.kind === "project") {
    setResolved({
      environmentId: String(resolution.project.environmentId),
      projectId: String(resolution.project.id),
    });
  }

  const openEnvironmentId =
    resolved === null && !failed && resolution?.kind === "openScratch"
      ? resolution.environmentId
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ensures the scratch workspace on the server when no cached scratch project exists yet
  useEffect(() => {
    if (openEnvironmentId === null) return;
    let cancelled = false;
    void openScratch({ environmentId: openEnvironmentId, input: {} }).then((result) => {
      if (cancelled) return;
      if (result._tag === "Success") {
        setResolved({
          environmentId: String(result.value.environmentId),
          projectId: String(result.value.id),
        });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          gt`Could not start without a project`,
          errorDisplayMessage(error, m) ??
            gt`The folder for threads without a project could not be created.`,
        );
      }
      setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [gt, m, openEnvironmentId, openScratch]);

  const unavailable = resolved === null && (failed || resolution?.kind === "unavailable");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- falls back to the project picker when no environment can open a scratch thread
  useEffect(() => {
    if (!unavailable || fallbackDispatchedRef.current) return;
    fallbackDispatchedRef.current = true;
    if (!failed && catalogState.hasConnections) {
      Dialog.alert(
        gt`Could not start without a project`,
        gt`No connected environment offers threads without a project.`,
      );
    }
    const frame = requestAnimationFrame(() => {
      navigation.dispatch(StackActions.replace("NewTaskProject"));
    });
    return () => cancelAnimationFrame(frame);
  }, [catalogState.hasConnections, failed, gt, navigation, unavailable]);

  if (resolved === null) {
    return (
      <ThreadScreenFallback header={<AppBar title={gt`New thread`} onBack={goBack} />}>
        <LoadingScreen message={gt`Starting thread…`} messagePlacement="above-spinner" embedded />
      </ThreadScreenFallback>
    );
  }

  return (
    <NewTaskDraftScreen
      initialProjectRef={resolved}
      requestId={props.requestId}
      autoDictate={props.autoDictate}
    />
  );
}
