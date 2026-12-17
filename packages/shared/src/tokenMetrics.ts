import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
  TokenMetricsAggregate,
  TokenMetricsModelAggregate,
  TokenMetricsSample,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export const CHARS_PER_TOKEN = 4;
export const LIVE_WINDOW_MS = 2_000;
export const MIN_WINDOW_MS = 500;

export interface TurnMetricItemSpan {
  type: string;
  startedAt: number | null;
  completedAt: number | null;
}

type TurnItemType = OrchestrationV2TurnItem["type"];
type TurnItemCategory =
  | "model"
  | "tool"
  | "approval"
  | "user_input"
  | "subagent"
  | "compaction"
  | "other";

// New turn item types must be classified here rather than defaulting to model time.
const turnItemCategories = {
  assistant_message: "model",
  reasoning: "model",
  proposed_plan: "model",
  todo_list: "model",
  command_execution: "tool",
  file_change: "tool",
  file_search: "tool",
  web_search: "tool",
  dynamic_tool: "tool",
  approval_request: "approval",
  user_input_request: "user_input",
  subagent: "subagent",
  compaction: "compaction",
  notification: "other",
  user_message: "other",
  checkpoint: "other",
  run_interrupt_request: "other",
  run_interrupt_result: "other",
  system_notice: "other",
  error: "other",
  handoff: "other",
  fork: "other",
  thread_created: "other",
  secret_request: "other",
  link_request: "other",
  feedback_request: "other",
  handoff_request: "other",
} as const satisfies Record<TurnItemType, TurnItemCategory>;

const subtractedCategories: ReadonlySet<TurnItemCategory> = new Set([
  "tool",
  "approval",
  "user_input",
  "subagent",
  "compaction",
]);

function isTurnItemType(type: string): type is TurnItemType {
  return Object.hasOwn(turnItemCategories, type);
}

function turnItemCategory(type: string): TurnItemCategory {
  return isTurnItemType(type) ? turnItemCategories[type] : "other";
}

function modelName(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}

interface Interval {
  start: number;
  end: number;
}

function mergedCoveredMs(intervals: ReadonlyArray<Interval>): number {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  let covered = 0;
  let current: Interval | undefined;
  for (const interval of sorted) {
    if (current === undefined) {
      current = { ...interval };
    } else if (interval.start <= current.end) {
      current.end = Math.max(current.end, interval.end);
    } else {
      covered += current.end - current.start;
      current = { ...interval };
    }
  }
  if (current !== undefined) covered += current.end - current.start;
  return covered;
}

/**
 * Derives one settled sample from a root provider turn (`runAttemptId !== null`,
 * which callers filter before calling because it is outside the picked fields).
 */
export function deriveTurnMetricSample(input: {
  providerTurn: Pick<
    OrchestrationV2ProviderTurn,
    "status" | "startedAt" | "completedAt" | "turnTokenUsage" | "model"
  >;
  items: ReadonlyArray<TurnMetricItemSpan>;
  fallbackModel?: string;
}): TokenMetricsSample | null {
  const { providerTurn, items } = input;
  if (providerTurn.status !== "completed") return null;
  const usage = providerTurn.turnTokenUsage;
  if (usage?.localCommand === true) return null;

  const model = modelName(providerTurn.model) ?? modelName(input.fallbackModel) ?? "unknown";
  const outputTokens =
    usage?.usageStatus === "complete" && usage.outputTokens > 0 ? usage.outputTokens : undefined;
  const turnStart =
    providerTurn.startedAt === null ? null : DateTime.toEpochMillis(providerTurn.startedAt);
  const turnEnd =
    providerTurn.completedAt === null ? null : DateTime.toEpochMillis(providerTurn.completedAt);

  let durationMs: number | undefined;
  if (turnStart !== null && turnEnd !== null && items.length > 0) {
    const intervals: Interval[] = [];
    for (const item of items) {
      if (!subtractedCategories.has(turnItemCategory(item.type))) continue;
      if (item.startedAt === null || !Number.isFinite(item.startedAt)) continue;
      const rawEnd = item.completedAt ?? turnEnd;
      if (!Number.isFinite(rawEnd)) continue;
      const start = Math.max(turnStart, item.startedAt);
      const end = Math.min(turnEnd, rawEnd);
      if (end > start) intervals.push({ start, end });
    }
    durationMs = Math.max(0, Math.round(turnEnd - turnStart - mergedCoveredMs(intervals)));
  }

  let ttftMs: number | undefined;
  if (turnStart !== null) {
    let firstStart: number | undefined;
    for (const item of items) {
      if (item.startedAt === null || !Number.isFinite(item.startedAt)) continue;
      const category = turnItemCategory(item.type);
      if (category !== "model" && category !== "tool") continue;
      if (firstStart === undefined || item.startedAt < firstStart) firstStart = item.startedAt;
    }
    if (firstStart !== undefined) ttftMs = Math.max(0, Math.round(firstStart - turnStart));
  }

  return {
    model,
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(ttftMs === undefined ? {} : { ttftMs }),
  };
}

export function emptyAggregate(): TokenMetricsAggregate {
  return {
    requests: 0,
    outputTokens: 0,
    durationMs: 0,
    throughputSamples: 0,
    ttftMs: 0,
    ttftSamples: 0,
    models: {},
  };
}

export function addSample(
  aggregate: TokenMetricsAggregate,
  sample: TokenMetricsSample,
): TokenMetricsAggregate {
  const modelKey = sample.model.length > 0 ? sample.model : "unknown";
  const outputTokens =
    sample.outputTokens !== undefined &&
    Number.isFinite(sample.outputTokens) &&
    sample.outputTokens > 0
      ? sample.outputTokens
      : 0;
  const durationMs =
    sample.durationMs !== undefined && Number.isFinite(sample.durationMs) && sample.durationMs > 0
      ? sample.durationMs
      : 0;
  const countsThroughput = outputTokens > 0 && durationMs > 0;
  const addedOutputTokens = countsThroughput ? outputTokens : 0;
  const addedDurationMs = countsThroughput ? durationMs : 0;
  const addedThroughputSamples = countsThroughput ? 1 : 0;
  const ttftMs =
    sample.ttftMs !== undefined && Number.isFinite(sample.ttftMs) && sample.ttftMs >= 0
      ? sample.ttftMs
      : undefined;
  const addedTtftMs = ttftMs ?? 0;
  const addedTtftSamples = ttftMs === undefined ? 0 : 1;

  const previousModel = aggregate.models[modelKey];
  const nextModel: TokenMetricsModelAggregate = {
    requests: (previousModel?.requests ?? 0) + 1,
    outputTokens: (previousModel?.outputTokens ?? 0) + addedOutputTokens,
    durationMs: (previousModel?.durationMs ?? 0) + addedDurationMs,
    throughputSamples: (previousModel?.throughputSamples ?? 0) + addedThroughputSamples,
    ttftMs: (previousModel?.ttftMs ?? 0) + addedTtftMs,
    ttftSamples: (previousModel?.ttftSamples ?? 0) + addedTtftSamples,
  };
  return {
    requests: aggregate.requests + 1,
    outputTokens: aggregate.outputTokens + addedOutputTokens,
    durationMs: aggregate.durationMs + addedDurationMs,
    throughputSamples: aggregate.throughputSamples + addedThroughputSamples,
    ttftMs: aggregate.ttftMs + addedTtftMs,
    ttftSamples: aggregate.ttftSamples + addedTtftSamples,
    models: { ...aggregate.models, [modelKey]: nextModel },
  };
}

export function aggregateAverages(a: TokenMetricsModelAggregate): {
  throughput?: number;
  ttftMs?: number;
} {
  const throughput =
    a.throughputSamples > 0 && a.durationMs > 0
      ? a.outputTokens / (a.durationMs / 1_000)
      : undefined;
  const ttftMs = a.ttftSamples > 0 ? a.ttftMs / a.ttftSamples : undefined;
  return {
    ...(throughput === undefined ? {} : { throughput }),
    ...(ttftMs === undefined ? {} : { ttftMs }),
  };
}

/** Each sample's `chars` accrued over `[start, end]`, not as a running total. */
export function liveRate(
  samples: ReadonlyArray<{ start: number; end: number; chars: number }>,
  now: number,
): number {
  const windowStart = now - LIVE_WINDOW_MS;
  let chars = 0;
  let coveredMs = 0;
  for (const sample of samples) {
    const span = sample.end - sample.start;
    if (span <= 0 || sample.chars <= 0) continue;
    const start = Math.max(sample.start, windowStart);
    const end = Math.min(sample.end, now);
    const overlap = end - start;
    if (overlap <= 0) continue;
    chars += sample.chars * (overlap / span);
    coveredMs += overlap;
  }
  const elapsedMs = Math.max(coveredMs, MIN_WINDOW_MS);
  return chars / CHARS_PER_TOKEN / (elapsedMs / 1_000);
}
