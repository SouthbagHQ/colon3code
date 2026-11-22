import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";
import { isWorkspaceCatalogPending, type WorkspaceState } from "../../state/workspaceModel";

export interface HomeEmptyState {
  readonly title: string;
  readonly detail: string;
  readonly loading: boolean;
  readonly showsAddEnvironment: boolean;
  readonly face?: "sad";
}

export function deriveHomeEmptyState(
  catalogState: WorkspaceState,
  projectCount: number,
  resolve: MessageResolver = m,
): HomeEmptyState {
  const emptyState = deriveEmptyState(catalogState, projectCount, resolve);
  return {
    ...emptyState,
    showsAddEnvironment: !emptyState.loading && !catalogState.hasReadyEnvironment,
  };
}

function deriveEmptyState(
  catalogState: WorkspaceState,
  projectCount: number,
  resolve: MessageResolver,
): Omit<HomeEmptyState, "showsAddEnvironment"> {
  if (catalogState.isLoadingConnections) {
    return {
      title: resolve(msg("loading environments…")),
      detail: resolve(msg("checking the environments saved on this device :3")),
      loading: true,
    };
  }

  if (!catalogState.hasConnections) {
    return {
      title: resolve(msg("meow! no environments yet :3")),
      detail: resolve(
        msg("add an environment to load your projects and start coding together ^w^"),
      ),
      loading: false,
    };
  }

  if (
    (catalogState.connectionState === "available" ||
      catalogState.connectionState === "offline" ||
      catalogState.connectionState === "error" ||
      catalogState.connectionState === "unsupported") &&
    !catalogState.hasLoadedShellSnapshot
  ) {
    return {
      title:
        catalogState.connectionState === "unsupported"
          ? resolve(msg("Client not supported"))
          : resolve(msg("Environment unavailable")),
      detail:
        catalogState.connectionError ??
        resolve(
          msg(
            "the saved environment is offline. check the URL or start the environment, then retry.",
          ),
        ),
      loading: false,
      face: "sad",
    };
  }

  if (isWorkspaceCatalogPending(catalogState)) {
    return {
      title: catalogState.hasReadyEnvironment
        ? resolve(msg("loading threads…"))
        : resolve(msg("connecting to environment…")),
      detail: resolve(msg("loading projects and threads from the saved environment :3")),
      loading: true,
    };
  }

  if (projectCount === 0 && catalogState.hasLoadedShellSnapshot) {
    return {
      title: resolve(msg("no projects found :3")),
      detail: resolve(msg("the connected environment did not report any projects.")),
      loading: false,
    };
  }

  return {
    title: resolve(msg("nothing here yet :3")),
    detail: resolve(
      msg("Create a task to start a new coding runtime in one of your connected projects ^w^"),
    ),
    loading: false,
  };
}
