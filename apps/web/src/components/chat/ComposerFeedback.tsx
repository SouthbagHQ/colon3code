import {
  codexFeedbackNotice,
  type CodexFeedbackSubmission,
} from "@t3tools/client-runtime/state/threads";
import { mSource, msg } from "gt-react";
import { MessageSquareIcon } from "~/icons";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import type { MessageResolver } from "../../i18n/messages";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export function feedbackBannerItem(
  submission: CodexFeedbackSubmission,
  onDismiss: () => void,
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem | null {
  const notice = codexFeedbackNotice(submission, resolve);
  if (!notice) return null;
  return {
    id: `feedback:${submission.id}`,
    variant:
      submission.status === "failed" ? "error" : submission.status === "sent" ? "success" : "info",
    icon: <MessageSquareIcon />,
    ...notice,
    actions:
      submission.status === "sent" ? (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            void writeTextToClipboard(submission.feedbackId, {
              target: "jippity feedback thread ID",
              unavailableMessage: msg(
                "Clipboard API is unavailable while copying Codex feedback thread ID.",
              ),
              failureMessage: msg("Failed to copy Codex feedback thread ID to the clipboard."),
            }).catch((error: unknown) => {
              toastManager.add({
                type: "error",
                title: resolve(msg("aw, couldn't copy the thread ID 3:")),
                description:
                  error instanceof Error ? error.message : resolve(msg("something went wrong.")),
              });
            });
          }}
        >
          {resolve(msg("copy ID"))}
        </Button>
      ) : undefined,
    ...(submission.status !== "uploading"
      ? { dismissLabel: resolve(msg("dismiss feedback notice")), onDismiss }
      : {}),
  };
}
