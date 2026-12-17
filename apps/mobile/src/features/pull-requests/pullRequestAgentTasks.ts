import type { PullRequestAgentTask } from "@t3tools/client-runtime/pull-request-agent-tasks";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { MenuAction } from "@react-native-menu/menu";
import type { PullRequestDetail, PullRequestLinkedThreadsResult } from "@t3tools/contracts";
import { mSource, msg, select } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import { changeRequestTermKind } from "../../lib/changeRequestTerm";

export function pullRequestAgentThreadActions(
  threads: PullRequestLinkedThreadsResult["threads"],
  task: PullRequestAgentTask,
  canAsk: boolean,
  resolve: MessageResolver = mSource,
): MenuAction[] {
  const active: MenuAction[] = [];
  const settled: MenuAction[] = [];
  for (const thread of threads) {
    const action = {
      id: `${task}:${thread.id}`,
      title: thread.title,
      subtitle: thread.archivedAt
        ? resolve(msg("archived thread"))
        : thread.settled
          ? resolve(msg("settled thread"))
          : resolve(msg("continue thread")),
      image: "bubble.left.and.bubble.right",
      attributes: { disabled: task !== "ask" && Boolean(thread.archivedAt) },
    };
    (thread.settled ? settled : active).push(action);
  }
  return [
    ...(canAsk
      ? [{ id: `${task}:new`, title: resolve(msg("start a new thread")), image: "plus" }]
      : []),
    ...active,
    ...(settled.length
      ? [{ id: `${task}:settled`, title: resolve(msg("settled threads")), subactions: settled }]
      : []),
  ];
}

export function pullRequestAgentActions(
  pr: PullRequestDetail,
  canWatch: boolean,
  resolve: MessageResolver = mSource,
) {
  const term = changeRequestTermKind(sourceControlClients.get(pr.provider).changeRequest);
  return [
    {
      task: "ask",
      title: resolve(msg("ask a question")),
      icon: "bubble.left.and.text.bubble.right",
      disabled: false,
    },
    {
      task: "explain",
      title: resolve(
        msg`explain this ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}`,
      ),
      icon: "book",
      disabled: false,
    },
    {
      task: "feedback",
      title: resolve(msg("address feedback")),
      icon: "wrench.and.screwdriver",
      disabled: pr.state !== "open",
    },
    {
      task: "conflicts",
      title: resolve(msg("resolve conflicts")),
      icon: "arrow.triangle.branch",
      disabled: pr.state !== "open" || pr.mergeability !== "conflicting",
    },
    {
      task: "watch",
      title: resolve(
        msg`watch ${select({ term }, { mr: "MR", cr: "change request", other: "PR" })}`,
      ),
      icon: "eye",
      disabled: pr.state !== "open" || !canWatch,
    },
  ] as const;
}
