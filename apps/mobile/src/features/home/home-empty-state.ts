import * as Workspace from "@t3tools/client-runtime/state/workspace";

import { mSource } from "gt-react-native";
import type { WorkspaceState } from "../../state/workspaceModel";

// The fork's sad cat face on the "environment unavailable" state; HomeScreen passes it to EmptyState.
export type HomeEmptyState = Workspace.HomeEmptyState & { readonly face?: "sad" };

export function deriveHomeEmptyState(
  catalogState: WorkspaceState,
  projectCount: number,
  resolve = mSource,
): HomeEmptyState {
  return Workspace.deriveHomeEmptyState(catalogState, projectCount, resolve);
}
