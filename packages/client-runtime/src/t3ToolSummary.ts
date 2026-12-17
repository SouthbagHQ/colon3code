import { mSource, msg, plural, part } from "gt-i18n";
import type { M } from "gt-i18n";
import type { T3McpToolSummaryAction } from "@t3tools/shared/t3McpToolPresentation";

export interface T3ToolSummaryCall {
  readonly input: unknown;
  readonly output: unknown;
  readonly outcome: "completed" | "failed" | "unfinished";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function id(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

interface ToolResult {
  readonly data?: Record<string, unknown>;
  readonly failed: boolean;
}

function readResult(value: unknown, depth = 0): ToolResult {
  if (depth > 4) return { failed: false };
  if (typeof value === "string") {
    try {
      return readResult(JSON.parse(value), depth + 1);
    } catch {
      return { failed: false };
    }
  }
  if (Array.isArray(value)) {
    let data: ToolResult["data"];
    let failed = false;
    for (const block of value) {
      const record = asRecord(block);
      const text = record?.text ?? asRecord(record?.content)?.text;
      const result = readResult(asRecord(text)?.text ?? text, depth + 1);
      data ??= result.data;
      failed ||= result.failed;
    }
    return { ...(data ? { data } : {}), failed };
  }
  const record = asRecord(value);
  if (!record) return { failed: false };
  const failed =
    record.isError === true ||
    record.is_error === true ||
    (typeof record._tag === "string" && /(?:Error|Failure)$/.test(record._tag)) ||
    record.error != null;
  const content = record.structuredContent ?? record.content;
  if (content !== undefined) {
    const result = readResult(content, depth + 1);
    return { ...(result.data ? { data: result.data } : {}), failed: failed || result.failed };
  }
  return { data: record, failed };
}

function readInput(value: unknown): Record<string, unknown> | undefined {
  const input = readResult(value).data;
  // Historical Cursor items retain the MCP args envelope.
  return input && typeof input.toolName === "string" ? asRecord(input.args) : input;
}

/** MCP errors can be returned as data even when the provider completed the tool call. */
export function t3ToolResultIndicatesFailure(output: unknown): boolean {
  return readResult(output).failed;
}

// A row's static past-tense verb ("Opened a pull request") is wrong when the call reports another outcome.
export function t3ToolOutcomeLabel(
  action: T3McpToolSummaryAction,
  call: T3ToolSummaryCall,
  resolve: M = mSource,
): string | undefined {
  if (
    action !== "create-pr" &&
    action !== "merge-pr" &&
    action !== "write-pr-guides" &&
    action !== "ci-rerun"
  ) {
    return undefined;
  }
  const output = readResult(call.output).data;
  const contradicted =
    action === "create-pr"
      ? output?.created === false
      : action === "merge-pr"
        ? output?.state === undefined
          ? readInput(call.input)?.auto === true
          : output.state !== "merged"
        : action === "write-pr-guides"
          ? Array.isArray(output?.guides) &&
            output.guides.some((guide) => asRecord(guide)?.outcome === "failed")
          : Array.isArray(output?.checks) &&
            (output.checks.length === 0 ||
              output.checks.some((check) => asRecord(check)?.rerun !== true));
  return contradicted ? summarizeT3ToolCalls(action, [call], resolve).label : undefined;
}

function countEntities(ids: ReadonlyArray<string | undefined>): number {
  return (
    new Set(ids.filter((value) => value !== undefined)).size +
    ids.filter((value) => value === undefined).length
  );
}

/** One PR per single call; a batch counts what its result reports. Null when a count was lost. */
function pullRequestCount(
  calls: ReadonlyArray<{
    readonly input: Record<string, unknown> | undefined;
    readonly output: Record<string, unknown> | undefined;
  }>,
  countKey: "linkedCount" | "unlinkedCount",
): number | null {
  let count = 0;
  for (const call of calls) {
    const reported = call.output?.[countKey];
    if (typeof reported === "number") count += reported;
    else if (call.input?.url !== undefined || call.input?.number !== undefined) count += 1;
    // A batch result too large to compact loses its count, so the label drops the number.
    else return null;
  }
  return count;
}

export function summarizeT3ToolCalls(
  action: T3McpToolSummaryAction,
  calls: ReadonlyArray<T3ToolSummaryCall>,
  resolve: M = mSource,
): { label: string; failedCount: number } {
  const results = calls.map((call) => {
    const result = readResult(call.output);
    return {
      input: readInput(call.input),
      output: result.data,
      outcome: result.failed ? ("failed" as const) : call.outcome,
    };
  });
  const completed = results.filter((call) => call.outcome === "completed");
  let failedCount = results.filter((call) => call.outcome === "failed").length;
  const done = completed.length > 0;
  const selected = done ? completed : results;
  const entityIds = (key: string) =>
    selected.map((call) => id(call.output?.[key]) ?? id(call.input?.[key]));
  const projectIds = selected.map(
    (call) => id(call.output?.id) ?? id(call.output?.projectId) ?? id(call.input?.projectId),
  );
  const threadIds = selected.map(
    (call) =>
      id(call.output?.threadId) ??
      id(asRecord(call.output?.thread)?.threadId) ??
      id(call.input?.threadId),
  );
  // A name means one server per environment and project: the same name elsewhere is another.
  const mcpServerIds = selected.map((call) => {
    const name = id(call.input?.name);
    return name === undefined
      ? undefined
      : `${id(call.input?.environmentId) ?? ""}\n${id(call.input?.projectId) ?? ""}\n${name}`;
  });
  let label: string;
  switch (action) {
    case "delegate": {
      const count = countEntities(entityIds("taskId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`delegated ${{ count }} task`,
                other: part`delegated ${{ count }} tasks`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to delegate ${{ count }} task`,
                other: part`tried to delegate ${{ count }} tasks`,
              },
            )}`,
          );
      break;
    }
    case "thread-interrupt": {
      const count = countEntities(threadIds);
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`requested interrupts for ${{ count }} thread`,
                other: part`requested interrupts for ${{ count }} threads`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to interrupt ${{ count }} thread`,
                other: part`tried to interrupt ${{ count }} threads`,
              },
            )}`,
          );
      break;
    }
    case "workflow-stop": {
      const count = countEntities(entityIds("subagentId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`requested stops for ${{ count }} workflow`,
                other: part`requested stops for ${{ count }} workflows`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to stop ${{ count }} workflow`,
                other: part`tried to stop ${{ count }} workflows`,
              },
            )}`,
          );
      break;
    }
    case "task-cancel": {
      const count = countEntities(entityIds("taskId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`requested cancellation of ${{ count }} task`,
                other: part`requested cancellation of ${{ count }} tasks`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to cancel ${{ count }} task`,
                other: part`tried to cancel ${{ count }} tasks`,
              },
            )}`,
          );
      break;
    }
    case "schedule-create": {
      const count = countEntities(entityIds("scheduledTaskId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`scheduled ${{ count }} task`,
                other: part`scheduled ${{ count }} tasks`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to schedule ${{ count }} task`,
                other: part`tried to schedule ${{ count }} tasks`,
              },
            )}`,
          );
      break;
    }
    case "schedule-update": {
      const count = countEntities(entityIds("scheduledTaskId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`updated ${{ count }} scheduled task`,
                other: part`updated ${{ count }} scheduled tasks`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to update ${{ count }} scheduled task`,
                other: part`tried to update ${{ count }} scheduled tasks`,
              },
            )}`,
          );
      break;
    }
    case "schedule-delete": {
      const count = countEntities(entityIds("scheduledTaskId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`requested deletion of ${{ count }} scheduled task`,
                other: part`requested deletion of ${{ count }} scheduled tasks`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to delete ${{ count }} scheduled task`,
                other: part`tried to delete ${{ count }} scheduled tasks`,
              },
            )}`,
          );
      break;
    }
    case "schedule-run": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`requested ${{ count }} scheduled task run`,
                other: part`requested ${{ count }} scheduled task runs`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to request ${{ count }} scheduled task run`,
                other: part`tried to request ${{ count }} scheduled task runs`,
              },
            )}`,
          );
      break;
    }
    case "thread-fork": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`requested ${{ count }} thread fork`,
                other: part`requested ${{ count }} thread forks`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to request ${{ count }} thread fork`,
                other: part`tried to request ${{ count }} thread forks`,
              },
            )}`,
          );
      break;
    }
    case "thread-merge": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`requested ${{ count }} context merge`,
                other: part`requested ${{ count }} context merges`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to request ${{ count }} context merge`,
                other: part`tried to request ${{ count }} context merges`,
              },
            )}`,
          );
      break;
    }
    case "thread-update": {
      const count = countEntities(threadIds);
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`updated ${{ count }} thread`,
                other: part`updated ${{ count }} threads`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to update ${{ count }} thread`,
                other: part`tried to update ${{ count }} threads`,
              },
            )}`,
          );
      break;
    }
    case "queue-read": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`read ${{ count }} queued message`,
                other: part`read ${{ count }} queued messages`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to read ${{ count }} queued message`,
                other: part`tried to read ${{ count }} queued messages`,
              },
            )}`,
          );
      break;
    }
    case "queue-edit": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`edited ${{ count }} queued message`,
                other: part`edited ${{ count }} queued messages`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to edit ${{ count }} queued message`,
                other: part`tried to edit ${{ count }} queued messages`,
              },
            )}`,
          );
      break;
    }
    case "queue-cancel": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`requested cancellation of ${{ count }} queued run`,
                other: part`requested cancellation of ${{ count }} queued runs`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to cancel ${{ count }} queued run`,
                other: part`tried to cancel ${{ count }} queued runs`,
              },
            )}`,
          );
      break;
    }
    case "queue-reorder": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`reordered ${{ count }} queued run`,
                other: part`reordered ${{ count }} queued runs`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to reorder ${{ count }} queued run`,
                other: part`tried to reorder ${{ count }} queued runs`,
              },
            )}`,
          );
      break;
    }
    case "queue-steer": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`requested steering with ${{ count }} queued message`,
                other: part`requested steering with ${{ count }} queued messages`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to steer with ${{ count }} queued message`,
                other: part`tried to steer with ${{ count }} queued messages`,
              },
            )}`,
          );
      break;
    }
    case "question-read": {
      const count = countEntities(entityIds("requestId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`read ${{ count }} pending question request`,
                other: part`read ${{ count }} pending question requests`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to read ${{ count }} pending question request`,
                other: part`tried to read ${{ count }} pending question requests`,
              },
            )}`,
          );
      break;
    }
    case "question-respond": {
      const count = countEntities(entityIds("requestId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`answered ${{ count }} pending question request`,
                other: part`answered ${{ count }} pending question requests`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to answer ${{ count }} pending question request`,
                other: part`tried to answer ${{ count }} pending question requests`,
              },
            )}`,
          );
      break;
    }
    case "secret-request": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`asked for ${{ count }} secret`,
                other: part`asked for ${{ count }} secrets`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to ask for ${{ count }} secret`,
                other: part`tried to ask for ${{ count }} secrets`,
              },
            )}`,
          );
      break;
    }
    case "worktree-handoff": {
      const count = countEntities(entityIds("worktreePath"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`handed off to ${{ count }} worktree`,
                other: part`handed off to ${{ count }} worktrees`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to hand off to ${{ count }} worktree`,
                other: part`tried to hand off to ${{ count }} worktrees`,
              },
            )}`,
          );
      break;
    }
    case "project-read": {
      const count = countEntities(projectIds);
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`read ${{ count }} project`,
                other: part`read ${{ count }} projects`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to read ${{ count }} project`,
                other: part`tried to read ${{ count }} projects`,
              },
            )}`,
          );
      break;
    }
    case "project-create": {
      const count = countEntities(projectIds);
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`registered ${{ count }} project`,
                other: part`registered ${{ count }} projects`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to register ${{ count }} project`,
                other: part`tried to register ${{ count }} projects`,
              },
            )}`,
          );
      break;
    }
    case "project-update": {
      const count = countEntities(projectIds);
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`updated ${{ count }} project`,
                other: part`updated ${{ count }} projects`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to update ${{ count }} project`,
                other: part`tried to update ${{ count }} projects`,
              },
            )}`,
          );
      break;
    }
    case "project-delete": {
      const count = countEntities(projectIds);
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`deleted ${{ count }} project`,
                other: part`deleted ${{ count }} projects`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to delete ${{ count }} project`,
                other: part`tried to delete ${{ count }} projects`,
              },
            )}`,
          );
      break;
    }
    case "project-clone": {
      const count = countEntities(entityIds("cwd"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`cloned ${{ count }} repository`,
                other: part`cloned ${{ count }} repositories`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to clone ${{ count }} repository`,
                other: part`tried to clone ${{ count }} repositories`,
              },
            )}`,
          );
      break;
    }
    case "environment-link": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`asked to link ${{ count }} environment`,
                other: part`asked to link ${{ count }} environments`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to ask to link ${{ count }} environment`,
                other: part`tried to ask to link ${{ count }} environments`,
              },
            )}`,
          );
      break;
    }
    case "environment-unlink": {
      const count = countEntities(entityIds("environmentId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`forgot ${{ count }} linked environment`,
                other: part`forgot ${{ count }} linked environments`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to forget ${{ count }} linked environment`,
                other: part`tried to forget ${{ count }} linked environments`,
              },
            )}`,
          );
      break;
    }
    case "attachment-prepare": {
      const count = countEntities(entityIds("attachmentId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`prepared ${{ count }} attachment upload`,
                other: part`prepared ${{ count }} attachment uploads`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to prepare ${{ count }} attachment upload`,
                other: part`tried to prepare ${{ count }} attachment uploads`,
              },
            )}`,
          );
      break;
    }
    case "attachment-discard": {
      const count = countEntities(entityIds("attachmentId"));
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`discarded ${{ count }} pending attachment`,
                other: part`discarded ${{ count }} pending attachments`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to discard ${{ count }} pending attachment`,
                other: part`tried to discard ${{ count }} pending attachments`,
              },
            )}`,
          );
      break;
    }
    case "watch-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`watching ${{ count }} pull request`,
                other: part`watching ${{ count }} pull requests`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to watch ${{ count }} pull request`,
                other: part`tried to watch ${{ count }} pull requests`,
              },
            )}`,
          );
      break;
    }
    case "unwatch-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`stopped watching ${{ count }} pull request`,
                other: part`stopped watching ${{ count }} pull requests`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to stop watching ${{ count }} pull request`,
                other: part`tried to stop watching ${{ count }} pull requests`,
              },
            )}`,
          );
      break;
    }
    case "read-pr-guide": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`read ${{ count }} review guide`,
                other: part`read ${{ count }} review guides`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to read ${{ count }} review guide`,
                other: part`tried to read ${{ count }} review guides`,
              },
            )}`,
          );
      break;
    }
    case "list-issues": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`listed issues ${{ count }} time`,
                other: part`listed issues ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to list issues ${{ count }} time`,
                other: part`tried to list issues ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "read-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`read ${{ count }} issue`,
                other: part`read ${{ count }} issues`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to read ${{ count }} issue`,
                other: part`tried to read ${{ count }} issues`,
              },
            )}`,
          );
      break;
    }
    case "create-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`filed ${{ count }} issue`,
                other: part`filed ${{ count }} issues`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to file ${{ count }} issue`,
                other: part`tried to file ${{ count }} issues`,
              },
            )}`,
          );
      break;
    }
    case "comment-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`commented on ${{ count }} issue`,
                other: part`commented on ${{ count }} issues`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to comment on ${{ count }} issue`,
                other: part`tried to comment on ${{ count }} issues`,
              },
            )}`,
          );
      break;
    }
    case "set-issue-state": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`changed the state of ${{ count }} issue`,
                other: part`changed the state of ${{ count }} issues`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to change the state of ${{ count }} issue`,
                other: part`tried to change the state of ${{ count }} issues`,
              },
            )}`,
          );
      break;
    }
    case "link-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`linked ${{ count }} issue`,
                other: part`linked ${{ count }} issues`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to link ${{ count }} issue`,
                other: part`tried to link ${{ count }} issues`,
              },
            )}`,
          );
      break;
    }
    case "unlink-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`unlinked ${{ count }} issue`,
                other: part`unlinked ${{ count }} issues`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to unlink ${{ count }} issue`,
                other: part`tried to unlink ${{ count }} issues`,
              },
            )}`,
          );
      break;
    }
    case "list-thread-issues": {
      const count = selected.length;
      if (count === 1) {
        label = done
          ? resolve(msg("checked linked issues"))
          : resolve(msg("tried to check linked issues"));
      } else {
        label = done
          ? resolve(
              msg`${plural(
                { count },
                {
                  one: part`checked linked issues ${{ count }} time`,
                  other: part`checked linked issues ${{ count }} times`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`tried to check linked issues ${{ count }} time`,
                  other: part`tried to check linked issues ${{ count }} times`,
                },
              )}`,
            );
      }
      break;
    }
    case "html-preview": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`previewed ${{ count }} HTML page`,
                other: part`previewed ${{ count }} HTML pages`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to preview ${{ count }} HTML page`,
                other: part`tried to preview ${{ count }} HTML pages`,
              },
            )}`,
          );
      break;
    }
    case "html-render": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`rendered ${{ count }} HTML page`,
                other: part`rendered ${{ count }} HTML pages`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to render ${{ count }} HTML page`,
                other: part`tried to render ${{ count }} HTML pages`,
              },
            )}`,
          );
      break;
    }
    case "send-to-user": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`sent ${{ count }} message`,
                other: part`sent ${{ count }} messages`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to send ${{ count }} message`,
                other: part`tried to send ${{ count }} messages`,
              },
            )}`,
          );
      break;
    }
    // In on-request mode the user still decides whether to send, so this says "wrote", not "sent".
    case "feedback": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`Wrote ${{ count }} T3 feedback report`,
                other: part`Wrote ${{ count }} T3 feedback reports`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`Tried to write ${{ count }} T3 feedback report`,
                other: part`Tried to write ${{ count }} T3 feedback reports`,
              },
            )}`,
          );
      break;
    }
    case "tool-search": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`Searched T3 tools ${{ count }} time`,
                other: part`Searched T3 tools ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`Tried to search T3 tools ${{ count }} time`,
                other: part`Tried to search T3 tools ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "thread-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`listed threads ${{ count }} time`,
                other: part`listed threads ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to list threads ${{ count }} time`,
                other: part`tried to list threads ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "task-status": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`checked task status ${{ count }} time`,
                other: part`checked task status ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to check task status ${{ count }} time`,
                other: part`tried to check task status ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "background-wait": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`updated background waits ${{ count }} time`,
                other: part`updated background waits ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to update background waits ${{ count }} time`,
                other: part`tried to update background waits ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "schedule-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`listed scheduled tasks ${{ count }} time`,
                other: part`listed scheduled tasks ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to list scheduled tasks ${{ count }} time`,
                other: part`tried to list scheduled tasks ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "thread-configuration": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`checked thread configuration ${{ count }} time`,
                other: part`checked thread configuration ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to check thread configuration ${{ count }} time`,
                other: part`tried to check thread configuration ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "thread-configure": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`set thread model ${{ count }} time`,
                other: part`set thread model ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to set thread model ${{ count }} time`,
                other: part`tried to set thread model ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "thread-search": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`searched threads ${{ count }} time`,
                other: part`searched threads ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to search threads ${{ count }} time`,
                other: part`tried to search threads ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "thread-transfers": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`checked thread transfers ${{ count }} time`,
                other: part`checked thread transfers ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to check thread transfers ${{ count }} time`,
                other: part`tried to check thread transfers ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "thread-organize": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`organized threads ${{ count }} time`,
                other: part`organized threads ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to organize threads ${{ count }} time`,
                other: part`tried to organize threads ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "queue-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`listed queued messages ${{ count }} time`,
                other: part`listed queued messages ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to list queued messages ${{ count }} time`,
                other: part`tried to list queued messages ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "question-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`listed pending questions ${{ count }} time`,
                other: part`listed pending questions ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to list pending questions ${{ count }} time`,
                other: part`tried to list pending questions ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "worktree-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`listed workspace branches ${{ count }} time`,
                other: part`listed workspace branches ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to list workspace branches ${{ count }} time`,
                other: part`tried to list workspace branches ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "worktree-status": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`checked worktree status ${{ count }} time`,
                other: part`checked worktree status ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to check worktree status ${{ count }} time`,
                other: part`tried to check worktree status ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "project-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`listed projects ${{ count }} time`,
                other: part`listed projects ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to list projects ${{ count }} time`,
                other: part`tried to list projects ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "environment-read": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`checked environment preferences ${{ count }} time`,
                other: part`checked environment preferences ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to check environment preferences ${{ count }} time`,
                other: part`tried to check environment preferences ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "environment-update": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`updated environment preferences ${{ count }} time`,
                other: part`updated environment preferences ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to update environment preferences ${{ count }} time`,
                other: part`tried to update environment preferences ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "theme-read": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`checked themes ${{ count }} time`,
                other: part`checked themes ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to check themes ${{ count }} time`,
                other: part`tried to check themes ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "widget-set": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`Set a Home Screen widget ${{ count }} time`,
                other: part`Set Home Screen widgets ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`Tried to set a Home Screen widget ${{ count }} time`,
                other: part`Tried to set Home Screen widgets ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "widget-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`Listed Home Screen widgets ${{ count }} time`,
                other: part`Listed Home Screen widgets ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`Tried to list Home Screen widgets ${{ count }} time`,
                other: part`Tried to list Home Screen widgets ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "widget-delete": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`Deleted a Home Screen widget ${{ count }} time`,
                other: part`Deleted Home Screen widgets ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`Tried to delete a Home Screen widget ${{ count }} time`,
                other: part`Tried to delete Home Screen widgets ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "theme-set": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`set the theme ${{ count }} time`,
                other: part`set the theme ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to set the theme ${{ count }} time`,
                other: part`tried to set the theme ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "mcp-server-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`checked MCP servers ${{ count }} time`,
                other: part`checked MCP servers ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to check MCP servers ${{ count }} time`,
                other: part`tried to check MCP servers ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "mcp-server-update": {
      const count = countEntities(mcpServerIds);
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`set up ${{ count }} MCP server`,
                other: part`set up ${{ count }} MCP servers`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to set up ${{ count }} MCP server`,
                other: part`tried to set up ${{ count }} MCP servers`,
              },
            )}`,
          );
      break;
    }
    case "mcp-server-remove": {
      const count = countEntities(mcpServerIds);
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`Removed ${{ count }} MCP server`,
                other: part`Removed ${{ count }} MCP servers`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to remove ${{ count }} MCP server`,
                other: part`tried to remove ${{ count }} MCP servers`,
              },
            )}`,
          );
      break;
    }
    case "environment-links": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`listed linked environments ${{ count }} time`,
                other: part`listed linked environments ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to list linked environments ${{ count }} time`,
                other: part`tried to list linked environments ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "browser": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`used browser ${{ count }} time`,
                other: part`used browser ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to use browser ${{ count }} time`,
                other: part`tried to use browser ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "device": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`used device controls ${{ count }} time`,
                other: part`used device controls ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to use device controls ${{ count }} time`,
                other: part`tried to use device controls ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "capabilities": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`checked orchestration capabilities ${{ count }} time`,
                other: part`checked orchestration capabilities ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to check orchestration capabilities ${{ count }} time`,
                other: part`tried to check orchestration capabilities ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "thread-read": {
      if (threadIds.every((value) => value !== undefined)) {
        const count = new Set(threadIds).size;
        label = done
          ? resolve(
              msg`${plural(
                { count },
                {
                  one: part`read ${{ count }} thread`,
                  other: part`read ${{ count }} threads`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`tried to read ${{ count }} thread`,
                  other: part`tried to read ${{ count }} threads`,
                },
              )}`,
            );
      } else {
        const count = selected.length;
        label = done
          ? resolve(
              msg`${plural(
                { count },
                {
                  one: part`read threads ${{ count }} time`,
                  other: part`read threads ${{ count }} times`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`tried to read threads ${{ count }} time`,
                  other: part`tried to read threads ${{ count }} times`,
                },
              )}`,
            );
      }
      break;
    }
    case "thread-wait": {
      if (threadIds.every((value) => value !== undefined)) {
        const count = new Set(threadIds).size;
        label = done
          ? resolve(
              msg`${plural(
                { count },
                {
                  one: part`waited on ${{ count }} thread`,
                  other: part`waited on ${{ count }} threads`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`tried to wait on ${{ count }} thread`,
                  other: part`tried to wait on ${{ count }} threads`,
                },
              )}`,
            );
      } else {
        const count = selected.length;
        label = done
          ? resolve(
              msg`${plural(
                { count },
                {
                  one: part`waited on threads ${{ count }} time`,
                  other: part`waited on threads ${{ count }} times`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`tried to wait on threads ${{ count }} time`,
                  other: part`tried to wait on threads ${{ count }} times`,
                },
              )}`,
            );
      }
      break;
    }
    case "thread-send": {
      const messages = countEntities(selected.map((call) => id(call.output?.messageId)));
      const threads = new Set(threadIds).size;
      if (!threadIds.every((value) => value !== undefined)) {
        const count = messages;
        label = done
          ? resolve(
              msg`${plural(
                { count },
                {
                  one: part`sent ${{ count }} message`,
                  other: part`sent ${{ count }} messages`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`tried to send ${{ count }} message`,
                  other: part`tried to send ${{ count }} messages`,
                },
              )}`,
            );
      } else if (messages === threads && messages > 1) {
        label = done
          ? resolve(
              msg`${plural(
                { threads },
                {
                  one: part`sent messages to ${{ threads }} thread`,
                  other: part`sent messages to ${{ threads }} threads`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { threads },
                {
                  one: part`tried to send messages to ${{ threads }} thread`,
                  other: part`tried to send messages to ${{ threads }} threads`,
                },
              )}`,
            );
      } else {
        label = done
          ? resolve(
              msg`${plural(
                { messages },
                {
                  one: part`sent ${{ messages }} message to ${plural(
                    { threads },
                    {
                      one: part`${{ threads }} thread`,
                      other: part`${{ threads }} threads`,
                    },
                  )}`,
                  other: part`sent ${{ messages }} messages to ${plural(
                    { threads },
                    {
                      one: part`${{ threads }} thread`,
                      other: part`${{ threads }} threads`,
                    },
                  )}`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { messages },
                {
                  one: part`tried to send ${{ messages }} message to ${plural(
                    { threads },
                    {
                      one: part`${{ threads }} thread`,
                      other: part`${{ threads }} threads`,
                    },
                  )}`,
                  other: part`tried to send ${{ messages }} messages to ${plural(
                    { threads },
                    {
                      one: part`${{ threads }} thread`,
                      other: part`${{ threads }} threads`,
                    },
                  )}`,
                },
              )}`,
            );
      }
      break;
    }
    case "thread-create": {
      const createdIds: string[] = [];
      const resultsKnown =
        completed.length > 0 &&
        completed.every((call) => {
          const threads = Array.isArray(call.output?.threads) ? call.output.threads : [call.output];
          return threads.every((thread) => {
            const record = asRecord(thread);
            if (record?.status === "rolled_back") return true;
            const threadId = id(record?.threadId);
            if (!threadId) return false;
            createdIds.push(threadId);
            return true;
          });
        });
      if (resultsKnown) {
        const count = new Set(createdIds).size;
        label = resolve(
          msg`${plural(
            { count },
            {
              one: part`created ${{ count }} thread`,
              other: part`created ${{ count }} threads`,
            },
          )}`,
        );
      } else {
        const count = selected.length;
        label = resolve(
          msg`${plural(
            { count },
            {
              one: part`requested thread creation ${{ count }} time`,
              other: part`requested thread creation ${{ count }} times`,
            },
          )}`,
        );
      }
      break;
    }
    case "attachment-send": {
      const messages = new Map<string, (typeof selected)[number]>();
      selected.forEach((call, index) =>
        messages.set(id(call.output?.messageId) ?? `call-${index}`, call),
      );
      const attachments = [...messages.values()].reduce(
        (count, call) =>
          count + (Array.isArray(call.input?.attachments) ? call.input.attachments.length : 0),
        0,
      );
      const countsKnown = [...messages.values()].every(
        (call) => Array.isArray(call.input?.attachments) && call.input.attachments.length > 0,
      );
      const threads = new Set(threadIds).size;
      const count = selected.length;
      if (threadIds.every((value) => value !== undefined)) {
        label = countsKnown
          ? done
            ? resolve(
                msg`${plural(
                  { attachments },
                  {
                    one: part`sent ${{ attachments }} attachment to ${plural(
                      { threads },
                      {
                        one: part`${{ threads }} thread`,
                        other: part`${{ threads }} threads`,
                      },
                    )}`,
                    other: part`sent ${{ attachments }} attachments to ${plural(
                      { threads },
                      {
                        one: part`${{ threads }} thread`,
                        other: part`${{ threads }} threads`,
                      },
                    )}`,
                  },
                )}`,
              )
            : resolve(
                msg`${plural(
                  { attachments },
                  {
                    one: part`tried to send ${{ attachments }} attachment to ${plural(
                      { threads },
                      {
                        one: part`${{ threads }} thread`,
                        other: part`${{ threads }} threads`,
                      },
                    )}`,
                    other: part`tried to send ${{ attachments }} attachments to ${plural(
                      { threads },
                      {
                        one: part`${{ threads }} thread`,
                        other: part`${{ threads }} threads`,
                      },
                    )}`,
                  },
                )}`,
              )
          : done
            ? resolve(
                msg`${plural(
                  { count },
                  {
                    one: part`sent attachments to ${plural(
                      { threads },
                      {
                        one: part`${{ threads }} thread`,
                        other: part`${{ threads }} threads`,
                      },
                    )} ${{ count }} time`,
                    other: part`sent attachments to ${plural(
                      { threads },
                      {
                        one: part`${{ threads }} thread`,
                        other: part`${{ threads }} threads`,
                      },
                    )} ${{ count }} times`,
                  },
                )}`,
              )
            : resolve(
                msg`${plural(
                  { count },
                  {
                    one: part`tried to send attachments to ${plural(
                      { threads },
                      {
                        one: part`${{ threads }} thread`,
                        other: part`${{ threads }} threads`,
                      },
                    )} ${{ count }} time`,
                    other: part`tried to send attachments to ${plural(
                      { threads },
                      {
                        one: part`${{ threads }} thread`,
                        other: part`${{ threads }} threads`,
                      },
                    )} ${{ count }} times`,
                  },
                )}`,
              );
      } else {
        label = countsKnown
          ? done
            ? resolve(
                msg`${plural(
                  { attachments },
                  {
                    one: part`sent ${{ attachments }} attachment`,
                    other: part`sent ${{ attachments }} attachments`,
                  },
                )}`,
              )
            : resolve(
                msg`${plural(
                  { attachments },
                  {
                    one: part`tried to send ${{ attachments }} attachment`,
                    other: part`tried to send ${{ attachments }} attachments`,
                  },
                )}`,
              )
          : done
            ? resolve(
                msg`${plural(
                  { count },
                  {
                    one: part`sent attachments ${{ count }} time`,
                    other: part`sent attachments ${{ count }} times`,
                  },
                )}`,
              )
            : resolve(
                msg`${plural(
                  { count },
                  {
                    one: part`tried to send attachments ${{ count }} time`,
                    other: part`tried to send attachments ${{ count }} times`,
                  },
                )}`,
              );
      }
      break;
    }
    case "link-pr": {
      const count = pullRequestCount(selected, "linkedCount");
      if (count === null) {
        label = done
          ? resolve(msg("linked pull requests"))
          : resolve(msg("tried to link pull requests"));
      } else {
        label = done
          ? resolve(
              msg`${plural(
                { count },
                {
                  one: part`linked ${{ count }} pull request`,
                  other: part`linked ${{ count }} pull requests`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`tried to link ${{ count }} pull request`,
                  other: part`tried to link ${{ count }} pull requests`,
                },
              )}`,
            );
      }
      break;
    }
    case "unlink-pr": {
      const count = pullRequestCount(selected, "unlinkedCount");
      if (count === null) {
        label = done
          ? resolve(msg("unlinked pull requests"))
          : resolve(msg("tried to unlink pull requests"));
      } else {
        label = done
          ? resolve(
              msg`${plural(
                { count },
                {
                  one: part`unlinked ${{ count }} pull request`,
                  other: part`unlinked ${{ count }} pull requests`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`tried to unlink ${{ count }} pull request`,
                  other: part`tried to unlink ${{ count }} pull requests`,
                },
              )}`,
            );
      }
      break;
    }
    case "list-prs": {
      const count = selected.length;
      if (count === 1) {
        label = done
          ? resolve(msg("checked linked pull requests"))
          : resolve(msg("tried to check linked pull requests"));
      } else {
        label = done
          ? resolve(
              msg`${plural(
                { count },
                {
                  one: part`checked linked pull requests ${{ count }} time`,
                  other: part`checked linked pull requests ${{ count }} times`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { count },
                {
                  one: part`tried to check linked pull requests ${{ count }} time`,
                  other: part`tried to check linked pull requests ${{ count }} times`,
                },
              )}`,
            );
      }
      break;
    }
    case "write-pr-guides": {
      // One call writes many guides, and reports a refusal per guide rather than failing.
      const outcomes = selected.flatMap((call) =>
        Array.isArray(call.output?.guides)
          ? call.output.guides.map((guide) => asRecord(guide)?.outcome)
          : [],
      );
      const started = outcomes.filter((outcome) => outcome !== "failed").length;
      const failed = outcomes.length - started;
      failedCount += failed;
      if (outcomes.length === 0) {
        const count = selected.length;
        label =
          count === 1
            ? done
              ? resolve(msg("started writing review guides"))
              : resolve(msg("tried to start writing review guides"))
            : done
              ? resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`started writing review guides ${{ count }} time`,
                      other: part`started writing review guides ${{ count }} times`,
                    },
                  )}`,
                )
              : resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`tried to start writing review guides ${{ count }} time`,
                      other: part`tried to start writing review guides ${{ count }} times`,
                    },
                  )}`,
                );
      } else if (started === 0) {
        label = resolve(
          msg`${plural(
            { failed },
            {
              one: part`could not start ${{ failed }} review guide`,
              other: part`could not start ${{ failed }} review guides`,
            },
          )}`,
        );
      } else if (failed > 0) {
        label = done
          ? resolve(
              msg`${plural(
                { started },
                {
                  one: part`started ${{ started }} review guide, ${{ failed }} failed`,
                  other: part`started ${{ started }} review guides, ${{ failed }} failed`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { started },
                {
                  one: part`tried to start ${{ started }} review guide, ${{ failed }} failed`,
                  other: part`tried to start ${{ started }} review guides, ${{ failed }} failed`,
                },
              )}`,
            );
      } else {
        label = done
          ? resolve(
              msg`${plural(
                { started },
                {
                  one: part`started ${{ started }} review guide`,
                  other: part`started ${{ started }} review guides`,
                },
              )}`,
            )
          : resolve(
              msg`${plural(
                { started },
                {
                  one: part`tried to start ${{ started }} review guide`,
                  other: part`tried to start ${{ started }} review guides`,
                },
              )}`,
            );
      }
      break;
    }
    case "read-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`read ${{ count }} pull request`,
                other: part`read ${{ count }} pull requests`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to read ${{ count }} pull request`,
                other: part`tried to read ${{ count }} pull requests`,
              },
            )}`,
          );
      break;
    }
    case "list-repo-prs": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`listed pull requests ${{ count }} time`,
                other: part`listed pull requests ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to list pull requests ${{ count }} time`,
                other: part`tried to list pull requests ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "search-repo-prs": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                "=1": "searched pull requests",
                other: part`searched pull requests ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                "=1": "tried to search pull requests",
                other: part`tried to search pull requests ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "create-pr": {
      // An open PR for the branch is returned rather than duplicated.
      const existing = selected.filter((call) => call.output?.created === false).length;
      const opened = selected.length - existing;
      label = !done
        ? resolve(
            msg`${plural(
              { count: selected.length },
              {
                one: part`tried to open ${{ count: selected.length }} pull request`,
                other: part`tried to open ${{ count: selected.length }} pull requests`,
              },
            )}`,
          )
        : opened === 0
          ? resolve(
              msg`${plural(
                { count: existing },
                {
                  one: part`found ${{ count: existing }} open pull request`,
                  other: part`found ${{ count: existing }} open pull requests`,
                },
              )}`,
            )
          : existing === 0
            ? resolve(
                msg`${plural(
                  { count: opened },
                  {
                    one: part`opened ${{ count: opened }} pull request`,
                    other: part`opened ${{ count: opened }} pull requests`,
                  },
                )}`,
              )
            : resolve(
                msg`${plural(
                  { opened },
                  {
                    one: part`opened ${{ opened }} pull request, found ${{ existing }} open`,
                    other: part`opened ${{ opened }} pull requests, found ${{ existing }} open`,
                  },
                )}`,
              );
      break;
    }
    case "update-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`updated ${{ count }} pull request`,
                other: part`updated ${{ count }} pull requests`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to update ${{ count }} pull request`,
                other: part`tried to update ${{ count }} pull requests`,
              },
            )}`,
          );
      break;
    }
    case "respond-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`responded on pull requests ${{ count }} time`,
                other: part`responded on pull requests ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to respond on pull requests ${{ count }} time`,
                other: part`tried to respond on pull requests ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "merge-pr": {
      // Auto-merge and merge queues leave the PR open until it lands.
      const queued = selected.filter((call) =>
        call.output?.state === undefined
          ? call.input?.auto === true
          : call.output.state !== "merged",
      ).length;
      const merged = selected.length - queued;
      label = !done
        ? resolve(
            msg`${plural(
              { count: selected.length },
              {
                one: part`tried to merge ${{ count: selected.length }} pull request`,
                other: part`tried to merge ${{ count: selected.length }} pull requests`,
              },
            )}`,
          )
        : merged === 0
          ? resolve(
              msg`${plural(
                { count: queued },
                {
                  one: part`queued ${{ count: queued }} pull request to merge`,
                  other: part`queued ${{ count: queued }} pull requests to merge`,
                },
              )}`,
            )
          : queued === 0
            ? resolve(
                msg`${plural(
                  { count: merged },
                  {
                    one: part`merged ${{ count: merged }} pull request`,
                    other: part`merged ${{ count: merged }} pull requests`,
                  },
                )}`,
              )
            : resolve(
                msg`${plural(
                  { merged },
                  {
                    one: part`merged ${{ merged }} pull request, queued ${{ queued }}`,
                    other: part`merged ${{ merged }} pull requests, queued ${{ queued }}`,
                  },
                )}`,
              );
      break;
    }
    case "ci-logs": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`read CI logs ${{ count }} time`,
                other: part`read CI logs ${{ count }} times`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to read CI logs ${{ count }} time`,
                other: part`tried to read CI logs ${{ count }} times`,
              },
            )}`,
          );
      break;
    }
    case "ci-rerun": {
      // A host can refuse a check it cannot re-run, such as one outside its CI.
      const outcomes = selected.flatMap((call) =>
        Array.isArray(call.output?.checks)
          ? call.output.checks.map((check) => asRecord(check)?.rerun === true)
          : [],
      );
      const rerun = outcomes.filter(Boolean).length;
      const refused = outcomes.length - rerun;
      failedCount += refused;
      if (!done) {
        label = resolve(
          msg`${plural(
            { count: selected.length },
            {
              one: part`tried to re-run CI ${{ count: selected.length }} time`,
              other: part`tried to re-run CI ${{ count: selected.length }} times`,
            },
          )}`,
        );
      } else if (outcomes.length === 0) {
        // An empty list means no check had failed, so nothing was asked of the host.
        label = selected.some((call) => Array.isArray(call.output?.checks))
          ? resolve(msg("found no failed checks to re-run"))
          : resolve(
              msg`${plural(
                { count: selected.length },
                {
                  one: part`re-ran CI ${{ count: selected.length }} time`,
                  other: part`re-ran CI ${{ count: selected.length }} times`,
                },
              )}`,
            );
      } else if (rerun === 0) {
        label = resolve(
          msg`${plural(
            { count: refused },
            {
              one: part`could not re-run ${{ count: refused }} check`,
              other: part`could not re-run ${{ count: refused }} checks`,
            },
          )}`,
        );
      } else if (refused === 0) {
        label = resolve(
          msg`${plural(
            { count: rerun },
            {
              one: part`re-ran ${{ count: rerun }} check`,
              other: part`re-ran ${{ count: rerun }} checks`,
            },
          )}`,
        );
      } else {
        label = resolve(
          msg`${plural(
            { rerun },
            {
              one: part`re-ran ${{ rerun }} check, ${{ refused }} refused`,
              other: part`re-ran ${{ rerun }} checks, ${{ refused }} refused`,
            },
          )}`,
        );
      }
      break;
    }
    case "review-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg`${plural(
              { count },
              {
                one: part`reviewed ${{ count }} pull request`,
                other: part`reviewed ${{ count }} pull requests`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count },
              {
                one: part`tried to review ${{ count }} pull request`,
                other: part`tried to review ${{ count }} pull requests`,
              },
            )}`,
          );
      break;
    }
  }
  return { label, failedCount };
}
