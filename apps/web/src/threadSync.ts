import type { ThreadSyncPhase } from "@t3tools/client-runtime/state/threads";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "./i18n/messages";

export function threadSyncLabel(
  phase: ThreadSyncPhase,
  resolve: MessageResolver = mSource,
): string {
  switch (phase) {
    case "loading":
      return resolve(msg("loading messages…"));
    case "syncing":
      return resolve(msg("syncing messages…"));
    case "failed":
      return resolve(msg("could not sync messages"));
  }
}
