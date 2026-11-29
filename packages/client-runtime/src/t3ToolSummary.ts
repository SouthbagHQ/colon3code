import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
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
  resolve: MFunctionType = mFallback,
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
  resolve: MFunctionType = mFallback,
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
  let label: string;
  switch (action) {
    case "delegate": {
      const count = countEntities(entityIds("taskId"));
      label = done
        ? resolve(
            msg("{count, plural, one {delegated {count} task} other {delegated {count} tasks}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to delegate {count} task} other {tried to delegate {count} tasks}}",
              { count },
            ),
          );
      break;
    }
    case "thread-interrupt": {
      const count = countEntities(threadIds);
      label = done
        ? resolve(
            msg(
              "{count, plural, one {requested interrupts for {count} thread} other {requested interrupts for {count} threads}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to interrupt {count} thread} other {tried to interrupt {count} threads}}",
              { count },
            ),
          );
      break;
    }
    case "workflow-stop": {
      const count = countEntities(entityIds("subagentId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {requested stops for {count} workflow} other {requested stops for {count} workflows}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to stop {count} workflow} other {tried to stop {count} workflows}}",
              { count },
            ),
          );
      break;
    }
    case "task-cancel": {
      const count = countEntities(entityIds("taskId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {requested cancellation of {count} task} other {requested cancellation of {count} tasks}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to cancel {count} task} other {tried to cancel {count} tasks}}",
              { count },
            ),
          );
      break;
    }
    case "schedule-create": {
      const count = countEntities(entityIds("scheduledTaskId"));
      label = done
        ? resolve(
            msg("{count, plural, one {scheduled {count} task} other {scheduled {count} tasks}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to schedule {count} task} other {tried to schedule {count} tasks}}",
              { count },
            ),
          );
      break;
    }
    case "schedule-update": {
      const count = countEntities(entityIds("scheduledTaskId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {updated {count} scheduled task} other {updated {count} scheduled tasks}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to update {count} scheduled task} other {tried to update {count} scheduled tasks}}",
              { count },
            ),
          );
      break;
    }
    case "schedule-delete": {
      const count = countEntities(entityIds("scheduledTaskId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {requested deletion of {count} scheduled task} other {requested deletion of {count} scheduled tasks}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to delete {count} scheduled task} other {tried to delete {count} scheduled tasks}}",
              { count },
            ),
          );
      break;
    }
    case "schedule-run": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {requested {count} scheduled task run} other {requested {count} scheduled task runs}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to request {count} scheduled task run} other {tried to request {count} scheduled task runs}}",
              { count },
            ),
          );
      break;
    }
    case "thread-fork": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {requested {count} thread fork} other {requested {count} thread forks}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to request {count} thread fork} other {tried to request {count} thread forks}}",
              { count },
            ),
          );
      break;
    }
    case "thread-merge": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {requested {count} context merge} other {requested {count} context merges}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to request {count} context merge} other {tried to request {count} context merges}}",
              { count },
            ),
          );
      break;
    }
    case "thread-update": {
      const count = countEntities(threadIds);
      label = done
        ? resolve(
            msg("{count, plural, one {updated {count} thread} other {updated {count} threads}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to update {count} thread} other {tried to update {count} threads}}",
              { count },
            ),
          );
      break;
    }
    case "queue-read": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {read {count} queued message} other {read {count} queued messages}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to read {count} queued message} other {tried to read {count} queued messages}}",
              { count },
            ),
          );
      break;
    }
    case "queue-edit": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {edited {count} queued message} other {edited {count} queued messages}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to edit {count} queued message} other {tried to edit {count} queued messages}}",
              { count },
            ),
          );
      break;
    }
    case "queue-cancel": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {requested cancellation of {count} queued run} other {requested cancellation of {count} queued runs}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to cancel {count} queued run} other {tried to cancel {count} queued runs}}",
              { count },
            ),
          );
      break;
    }
    case "queue-reorder": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {reordered {count} queued run} other {reordered {count} queued runs}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to reorder {count} queued run} other {tried to reorder {count} queued runs}}",
              { count },
            ),
          );
      break;
    }
    case "queue-steer": {
      const count = countEntities(entityIds("queuedRunId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {requested steering with {count} queued message} other {requested steering with {count} queued messages}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to steer with {count} queued message} other {tried to steer with {count} queued messages}}",
              { count },
            ),
          );
      break;
    }
    case "question-read": {
      const count = countEntities(entityIds("requestId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {read {count} pending question request} other {read {count} pending question requests}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to read {count} pending question request} other {tried to read {count} pending question requests}}",
              { count },
            ),
          );
      break;
    }
    case "question-respond": {
      const count = countEntities(entityIds("requestId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {answered {count} pending question request} other {answered {count} pending question requests}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to answer {count} pending question request} other {tried to answer {count} pending question requests}}",
              { count },
            ),
          );
      break;
    }
    case "secret-request": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {asked for {count} secret} other {asked for {count} secrets}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to ask for {count} secret} other {tried to ask for {count} secrets}}",
              { count },
            ),
          );
      break;
    }
    case "worktree-handoff": {
      const count = countEntities(entityIds("worktreePath"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {handed off to {count} worktree} other {handed off to {count} worktrees}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to hand off to {count} worktree} other {tried to hand off to {count} worktrees}}",
              { count },
            ),
          );
      break;
    }
    case "project-read": {
      const count = countEntities(projectIds);
      label = done
        ? resolve(
            msg("{count, plural, one {read {count} project} other {read {count} projects}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to read {count} project} other {tried to read {count} projects}}",
              { count },
            ),
          );
      break;
    }
    case "project-create": {
      const count = countEntities(projectIds);
      label = done
        ? resolve(
            msg(
              "{count, plural, one {registered {count} project} other {registered {count} projects}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to register {count} project} other {tried to register {count} projects}}",
              { count },
            ),
          );
      break;
    }
    case "project-update": {
      const count = countEntities(projectIds);
      label = done
        ? resolve(
            msg("{count, plural, one {updated {count} project} other {updated {count} projects}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to update {count} project} other {tried to update {count} projects}}",
              { count },
            ),
          );
      break;
    }
    case "project-delete": {
      const count = countEntities(projectIds);
      label = done
        ? resolve(
            msg("{count, plural, one {deleted {count} project} other {deleted {count} projects}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to delete {count} project} other {tried to delete {count} projects}}",
              { count },
            ),
          );
      break;
    }
    case "project-clone": {
      const count = countEntities(entityIds("cwd"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {cloned {count} repository} other {cloned {count} repositories}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to clone {count} repository} other {tried to clone {count} repositories}}",
              { count },
            ),
          );
      break;
    }
    case "environment-link": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {asked to link {count} environment} other {asked to link {count} environments}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to ask to link {count} environment} other {tried to ask to link {count} environments}}",
              { count },
            ),
          );
      break;
    }
    case "environment-unlink": {
      const count = countEntities(entityIds("environmentId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {forgot {count} linked environment} other {forgot {count} linked environments}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to forget {count} linked environment} other {tried to forget {count} linked environments}}",
              { count },
            ),
          );
      break;
    }
    case "attachment-prepare": {
      const count = countEntities(entityIds("attachmentId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {prepared {count} attachment upload} other {prepared {count} attachment uploads}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to prepare {count} attachment upload} other {tried to prepare {count} attachment uploads}}",
              { count },
            ),
          );
      break;
    }
    case "attachment-discard": {
      const count = countEntities(entityIds("attachmentId"));
      label = done
        ? resolve(
            msg(
              "{count, plural, one {discarded {count} pending attachment} other {discarded {count} pending attachments}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to discard {count} pending attachment} other {tried to discard {count} pending attachments}}",
              { count },
            ),
          );
      break;
    }
    case "watch-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {watching {count} pull request} other {watching {count} pull requests}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to watch {count} pull request} other {tried to watch {count} pull requests}}",
              { count },
            ),
          );
      break;
    }
    case "unwatch-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {stopped watching {count} pull request} other {stopped watching {count} pull requests}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to stop watching {count} pull request} other {tried to stop watching {count} pull requests}}",
              { count },
            ),
          );
      break;
    }
    case "read-pr-guide": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {read {count} review guide} other {read {count} review guides}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to read {count} review guide} other {tried to read {count} review guides}}",
              { count },
            ),
          );
      break;
    }
    case "list-issues": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {listed issues {count} time} other {listed issues {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to list issues {count} time} other {tried to list issues {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "read-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg("{count, plural, one {read {count} issue} other {read {count} issues}}", { count }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to read {count} issue} other {tried to read {count} issues}}",
              { count },
            ),
          );
      break;
    }
    case "create-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg("{count, plural, one {filed {count} issue} other {filed {count} issues}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to file {count} issue} other {tried to file {count} issues}}",
              { count },
            ),
          );
      break;
    }
    case "comment-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {commented on {count} issue} other {commented on {count} issues}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to comment on {count} issue} other {tried to comment on {count} issues}}",
              { count },
            ),
          );
      break;
    }
    case "set-issue-state": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {changed the state of {count} issue} other {changed the state of {count} issues}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to change the state of {count} issue} other {tried to change the state of {count} issues}}",
              { count },
            ),
          );
      break;
    }
    case "link-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg("{count, plural, one {linked {count} issue} other {linked {count} issues}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to link {count} issue} other {tried to link {count} issues}}",
              { count },
            ),
          );
      break;
    }
    case "unlink-issue": {
      const count = selected.length;
      label = done
        ? resolve(
            msg("{count, plural, one {unlinked {count} issue} other {unlinked {count} issues}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to unlink {count} issue} other {tried to unlink {count} issues}}",
              { count },
            ),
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
              msg(
                "{count, plural, one {checked linked issues {count} time} other {checked linked issues {count} times}}",
                { count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, one {tried to check linked issues {count} time} other {tried to check linked issues {count} times}}",
                { count },
              ),
            );
      }
      break;
    }
    case "html-preview": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {previewed {count} HTML page} other {previewed {count} HTML pages}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to preview {count} HTML page} other {tried to preview {count} HTML pages}}",
              { count },
            ),
          );
      break;
    }
    case "html-render": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {rendered {count} HTML page} other {rendered {count} HTML pages}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to render {count} HTML page} other {tried to render {count} HTML pages}}",
              { count },
            ),
          );
      break;
    }
    case "send-to-user": {
      const count = selected.length;
      label = done
        ? resolve(
            msg("{count, plural, one {sent {count} message} other {sent {count} messages}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to send {count} message} other {tried to send {count} messages}}",
              { count },
            ),
          );
      break;
    }
    case "thread-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {listed threads {count} time} other {listed threads {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to list threads {count} time} other {tried to list threads {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "task-status": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {checked task status {count} time} other {checked task status {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to check task status {count} time} other {tried to check task status {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "background-wait": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {updated background waits {count} time} other {updated background waits {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to update background waits {count} time} other {tried to update background waits {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "schedule-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {listed scheduled tasks {count} time} other {listed scheduled tasks {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to list scheduled tasks {count} time} other {tried to list scheduled tasks {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "thread-configuration": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {checked thread configuration {count} time} other {checked thread configuration {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to check thread configuration {count} time} other {tried to check thread configuration {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "thread-configure": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {set thread model {count} time} other {set thread model {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to set thread model {count} time} other {tried to set thread model {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "thread-search": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {searched threads {count} time} other {searched threads {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to search threads {count} time} other {tried to search threads {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "thread-transfers": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {checked thread transfers {count} time} other {checked thread transfers {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to check thread transfers {count} time} other {tried to check thread transfers {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "thread-organize": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {organized threads {count} time} other {organized threads {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to organize threads {count} time} other {tried to organize threads {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "queue-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {listed queued messages {count} time} other {listed queued messages {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to list queued messages {count} time} other {tried to list queued messages {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "question-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {listed pending questions {count} time} other {listed pending questions {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to list pending questions {count} time} other {tried to list pending questions {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "worktree-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {listed workspace branches {count} time} other {listed workspace branches {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to list workspace branches {count} time} other {tried to list workspace branches {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "worktree-status": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {checked worktree status {count} time} other {checked worktree status {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to check worktree status {count} time} other {tried to check worktree status {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "project-list": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {listed projects {count} time} other {listed projects {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to list projects {count} time} other {tried to list projects {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "environment-read": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {checked environment preferences {count} time} other {checked environment preferences {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to check environment preferences {count} time} other {tried to check environment preferences {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "environment-update": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {updated environment preferences {count} time} other {updated environment preferences {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to update environment preferences {count} time} other {tried to update environment preferences {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "theme-read": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {checked themes {count} time} other {checked themes {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to check themes {count} time} other {tried to check themes {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "theme-set": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {set the theme {count} time} other {set the theme {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to set the theme {count} time} other {tried to set the theme {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "environment-links": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {listed linked environments {count} time} other {listed linked environments {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to list linked environments {count} time} other {tried to list linked environments {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "browser": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {used browser {count} time} other {used browser {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to use browser {count} time} other {tried to use browser {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "device": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {used device controls {count} time} other {used device controls {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to use device controls {count} time} other {tried to use device controls {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "capabilities": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {checked orchestration capabilities {count} time} other {checked orchestration capabilities {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to check orchestration capabilities {count} time} other {tried to check orchestration capabilities {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "thread-read": {
      if (threadIds.every((value) => value !== undefined)) {
        const count = new Set(threadIds).size;
        label = done
          ? resolve(
              msg("{count, plural, one {read {count} thread} other {read {count} threads}}", {
                count,
              }),
            )
          : resolve(
              msg(
                "{count, plural, one {tried to read {count} thread} other {tried to read {count} threads}}",
                { count },
              ),
            );
      } else {
        const count = selected.length;
        label = done
          ? resolve(
              msg(
                "{count, plural, one {read threads {count} time} other {read threads {count} times}}",
                { count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, one {tried to read threads {count} time} other {tried to read threads {count} times}}",
                { count },
              ),
            );
      }
      break;
    }
    case "thread-wait": {
      if (threadIds.every((value) => value !== undefined)) {
        const count = new Set(threadIds).size;
        label = done
          ? resolve(
              msg(
                "{count, plural, one {waited on {count} thread} other {waited on {count} threads}}",
                { count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, one {tried to wait on {count} thread} other {tried to wait on {count} threads}}",
                { count },
              ),
            );
      } else {
        const count = selected.length;
        label = done
          ? resolve(
              msg(
                "{count, plural, one {waited on threads {count} time} other {waited on threads {count} times}}",
                { count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, one {tried to wait on threads {count} time} other {tried to wait on threads {count} times}}",
                { count },
              ),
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
              msg("{count, plural, one {sent {count} message} other {sent {count} messages}}", {
                count,
              }),
            )
          : resolve(
              msg(
                "{count, plural, one {tried to send {count} message} other {tried to send {count} messages}}",
                { count },
              ),
            );
      } else if (messages === threads && messages > 1) {
        label = done
          ? resolve(
              msg(
                "{threads, plural, one {sent messages to {threads} thread} other {sent messages to {threads} threads}}",
                { threads },
              ),
            )
          : resolve(
              msg(
                "{threads, plural, one {tried to send messages to {threads} thread} other {tried to send messages to {threads} threads}}",
                { threads },
              ),
            );
      } else {
        label = done
          ? resolve(
              msg(
                "{messages, plural, one {sent {messages} message to {threads, plural, one {{threads} thread} other {{threads} threads}}} other {sent {messages} messages to {threads, plural, one {{threads} thread} other {{threads} threads}}}}",
                { messages, threads },
              ),
            )
          : resolve(
              msg(
                "{messages, plural, one {tried to send {messages} message to {threads, plural, one {{threads} thread} other {{threads} threads}}} other {tried to send {messages} messages to {threads, plural, one {{threads} thread} other {{threads} threads}}}}",
                { messages, threads },
              ),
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
          msg("{count, plural, one {created {count} thread} other {created {count} threads}}", {
            count,
          }),
        );
      } else {
        const count = selected.length;
        label = resolve(
          msg(
            "{count, plural, one {requested thread creation {count} time} other {requested thread creation {count} times}}",
            { count },
          ),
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
                msg(
                  "{attachments, plural, one {sent {attachments} attachment to {threads, plural, one {{threads} thread} other {{threads} threads}}} other {sent {attachments} attachments to {threads, plural, one {{threads} thread} other {{threads} threads}}}}",
                  { attachments, threads },
                ),
              )
            : resolve(
                msg(
                  "{attachments, plural, one {tried to send {attachments} attachment to {threads, plural, one {{threads} thread} other {{threads} threads}}} other {tried to send {attachments} attachments to {threads, plural, one {{threads} thread} other {{threads} threads}}}}",
                  { attachments, threads },
                ),
              )
          : done
            ? resolve(
                msg(
                  "{count, plural, one {sent attachments to {threads, plural, one {{threads} thread} other {{threads} threads}} {count} time} other {sent attachments to {threads, plural, one {{threads} thread} other {{threads} threads}} {count} times}}",
                  { threads, count },
                ),
              )
            : resolve(
                msg(
                  "{count, plural, one {tried to send attachments to {threads, plural, one {{threads} thread} other {{threads} threads}} {count} time} other {tried to send attachments to {threads, plural, one {{threads} thread} other {{threads} threads}} {count} times}}",
                  { threads, count },
                ),
              );
      } else {
        label = countsKnown
          ? done
            ? resolve(
                msg(
                  "{attachments, plural, one {sent {attachments} attachment} other {sent {attachments} attachments}}",
                  { attachments },
                ),
              )
            : resolve(
                msg(
                  "{attachments, plural, one {tried to send {attachments} attachment} other {tried to send {attachments} attachments}}",
                  { attachments },
                ),
              )
          : done
            ? resolve(
                msg(
                  "{count, plural, one {sent attachments {count} time} other {sent attachments {count} times}}",
                  { count },
                ),
              )
            : resolve(
                msg(
                  "{count, plural, one {tried to send attachments {count} time} other {tried to send attachments {count} times}}",
                  { count },
                ),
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
              msg(
                "{count, plural, one {linked {count} pull request} other {linked {count} pull requests}}",
                { count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, one {tried to link {count} pull request} other {tried to link {count} pull requests}}",
                { count },
              ),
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
              msg(
                "{count, plural, one {unlinked {count} pull request} other {unlinked {count} pull requests}}",
                { count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, one {tried to unlink {count} pull request} other {tried to unlink {count} pull requests}}",
                { count },
              ),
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
              msg(
                "{count, plural, one {checked linked pull requests {count} time} other {checked linked pull requests {count} times}}",
                { count },
              ),
            )
          : resolve(
              msg(
                "{count, plural, one {tried to check linked pull requests {count} time} other {tried to check linked pull requests {count} times}}",
                { count },
              ),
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
                  msg(
                    "{count, plural, one {started writing review guides {count} time} other {started writing review guides {count} times}}",
                    { count },
                  ),
                )
              : resolve(
                  msg(
                    "{count, plural, one {tried to start writing review guides {count} time} other {tried to start writing review guides {count} times}}",
                    { count },
                  ),
                );
      } else if (started === 0) {
        label = resolve(
          msg(
            "{failed, plural, one {could not start {failed} review guide} other {could not start {failed} review guides}}",
            { failed },
          ),
        );
      } else if (failed > 0) {
        label = done
          ? resolve(
              msg(
                "{started, plural, one {started {started} review guide, {failed} failed} other {started {started} review guides, {failed} failed}}",
                { started, failed },
              ),
            )
          : resolve(
              msg(
                "{started, plural, one {tried to start {started} review guide, {failed} failed} other {tried to start {started} review guides, {failed} failed}}",
                { started, failed },
              ),
            );
      } else {
        label = done
          ? resolve(
              msg(
                "{started, plural, one {started {started} review guide} other {started {started} review guides}}",
                { started },
              ),
            )
          : resolve(
              msg(
                "{started, plural, one {tried to start {started} review guide} other {tried to start {started} review guides}}",
                { started },
              ),
            );
      }
      break;
    }
    case "read-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {read {count} pull request} other {read {count} pull requests}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to read {count} pull request} other {tried to read {count} pull requests}}",
              { count },
            ),
          );
      break;
    }
    case "list-repo-prs": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {listed pull requests {count} time} other {listed pull requests {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to list pull requests {count} time} other {tried to list pull requests {count} times}}",
              { count },
            ),
          );
      break;
    }
    case "create-pr": {
      // An open PR for the branch is returned rather than duplicated.
      const existing = selected.filter((call) => call.output?.created === false).length;
      const opened = selected.length - existing;
      label = !done
        ? resolve(
            msg(
              "{count, plural, one {tried to open {count} pull request} other {tried to open {count} pull requests}}",
              { count: selected.length },
            ),
          )
        : opened === 0
          ? resolve(
              msg(
                "{count, plural, one {found {count} open pull request} other {found {count} open pull requests}}",
                { count: existing },
              ),
            )
          : existing === 0
            ? resolve(
                msg(
                  "{count, plural, one {opened {count} pull request} other {opened {count} pull requests}}",
                  { count: opened },
                ),
              )
            : resolve(
                msg(
                  "{opened, plural, one {opened {opened} pull request, found {existing} open} other {opened {opened} pull requests, found {existing} open}}",
                  { opened, existing },
                ),
              );
      break;
    }
    case "update-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {updated {count} pull request} other {updated {count} pull requests}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to update {count} pull request} other {tried to update {count} pull requests}}",
              { count },
            ),
          );
      break;
    }
    case "respond-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {responded on pull requests {count} time} other {responded on pull requests {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to respond on pull requests {count} time} other {tried to respond on pull requests {count} times}}",
              { count },
            ),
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
            msg(
              "{count, plural, one {tried to merge {count} pull request} other {tried to merge {count} pull requests}}",
              { count: selected.length },
            ),
          )
        : merged === 0
          ? resolve(
              msg(
                "{count, plural, one {queued {count} pull request to merge} other {queued {count} pull requests to merge}}",
                { count: queued },
              ),
            )
          : queued === 0
            ? resolve(
                msg(
                  "{count, plural, one {merged {count} pull request} other {merged {count} pull requests}}",
                  { count: merged },
                ),
              )
            : resolve(
                msg(
                  "{merged, plural, one {merged {merged} pull request, queued {queued}} other {merged {merged} pull requests, queued {queued}}}",
                  { merged, queued },
                ),
              );
      break;
    }
    case "ci-logs": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {read CI logs {count} time} other {read CI logs {count} times}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to read CI logs {count} time} other {tried to read CI logs {count} times}}",
              { count },
            ),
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
          msg(
            "{count, plural, one {tried to re-run CI {count} time} other {tried to re-run CI {count} times}}",
            { count: selected.length },
          ),
        );
      } else if (outcomes.length === 0) {
        // An empty list means no check had failed, so nothing was asked of the host.
        label = selected.some((call) => Array.isArray(call.output?.checks))
          ? resolve(msg("found no failed checks to re-run"))
          : resolve(
              msg("{count, plural, one {re-ran CI {count} time} other {re-ran CI {count} times}}", {
                count: selected.length,
              }),
            );
      } else if (rerun === 0) {
        label = resolve(
          msg(
            "{count, plural, one {could not re-run {count} check} other {could not re-run {count} checks}}",
            { count: refused },
          ),
        );
      } else if (refused === 0) {
        label = resolve(
          msg("{count, plural, one {re-ran {count} check} other {re-ran {count} checks}}", {
            count: rerun,
          }),
        );
      } else {
        label = resolve(
          msg(
            "{rerun, plural, one {re-ran {rerun} check, {refused} refused} other {re-ran {rerun} checks, {refused} refused}}",
            { rerun, refused },
          ),
        );
      }
      break;
    }
    case "review-pr": {
      const count = selected.length;
      label = done
        ? resolve(
            msg(
              "{count, plural, one {reviewed {count} pull request} other {reviewed {count} pull requests}}",
              { count },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {tried to review {count} pull request} other {tried to review {count} pull requests}}",
              { count },
            ),
          );
      break;
    }
  }
  return { label, failedCount };
}
