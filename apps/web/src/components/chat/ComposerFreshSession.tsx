import { mSource, msg } from "gt-react";
import { EraserIcon } from "~/icons";

import type { MessageResolver } from "../../i18n/messages";

import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** Shown while `/clear` is armed; dismissing it keeps the current conversation. */
export function freshSessionBannerItem(
  onUndo: () => void,
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  return {
    id: "fresh-session",
    variant: "info",
    icon: <EraserIcon />,
    title: resolve(msg("your next message starts a fresh session")),
    description: resolve(msg("The agent won't see earlier messages in this thread.")),
    dismissLabel: resolve(msg("keep the current session")),
    onDismiss: onUndo,
  };
}
