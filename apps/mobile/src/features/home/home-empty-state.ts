import * as Workspace from "@t3tools/client-runtime/state/workspace";

import { m } from "../../i18n/messages";
import type { WorkspaceState } from "../../state/workspaceModel";

// The fork's sad cat face on the "environment unavailable" state; HomeScreen passes it to EmptyState.
export type HomeEmptyState = Workspace.HomeEmptyState & { readonly face?: "sad" };

export function deriveHomeEmptyState(
  catalogState: WorkspaceState,
  projectCount: number,
  resolve = m,
): HomeEmptyState {
  return Workspace.deriveHomeEmptyState(catalogState, projectCount, resolve);
}
