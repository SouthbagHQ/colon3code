import {
  ORCHESTRATION_V2_WS_METHODS,
  type EnvironmentId,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ThreadProjection,
  type RunId,
  type TokenMetricsReportInput,
  type TokenMetricsSample,
} from "@t3tools/contracts";
import {
  deriveTurnMetricSample,
  LIVE_WINDOW_MS,
  liveRate,
  type TurnMetricItemSpan,
} from "@t3tools/shared/tokenMetrics";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { EnvironmentRpcUnavailableError, requestGuarded } from "../rpc/client.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export interface LiveRateItem {
  readonly id: string;
  readonly kind: string;
  readonly textLength: number;
  /**
   * Epoch milliseconds from the item record (`startedAt`), when known. TTFT is never inferred
   * from when the client started observing.
   */
  readonly startedAt?: number | null | undefined;
}

export interface LiveRateObservation {
  readonly runId: string | null;
  readonly now: number;
  readonly items: ReadonlyArray<LiveRateItem>;
  /** Epoch milliseconds when the run's turn started, from the projection. */
  readonly turnStartedAt?: number | null | undefined;
}

export interface LiveRateSample {
  readonly start: number;
  readonly end: number;
  readonly chars: number;
}

export type LiveRateState =
  | { readonly status: "waiting"; readonly ttftMs?: number }
  | { readonly status: "writing"; readonly rate: number; readonly ttftMs?: number }
  | { readonly status: "idle"; readonly ttftMs?: number };

function finiteNumber(value: number | null | undefined): number | undefined {
  return value !== null && value !== undefined && Number.isFinite(value) ? value : undefined;
}

function textLength(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

interface BaselineText {
  readonly kind: string;
  readonly length: number;
}

/**
 * Tracks one active run's streamed character growth. Text already present on the first
 * observation of a run is a baseline, not a burst, and changing `runId` clears everything.
 */
export class LiveRateSampler {
  private runId: string | null | undefined = undefined;
  private observed = false;
  private readonly baseline = new Map<string, BaselineText>();
  private samplesInternal: Array<LiveRateSample> = [];
  private lastObservedAt: number | undefined;
  private lastContentAt: number | undefined;
  private sawContent = false;
  private earliestItemStartedAt: number | undefined;
  private turnStartedAt: number | undefined;

  get samples(): ReadonlyArray<LiveRateSample> {
    return this.samplesInternal;
  }

  observe(observation: LiveRateObservation): LiveRateState {
    const { now, runId, items } = observation;
    if (runId !== this.runId) this.reset(runId);
    if (runId === null) return { status: "idle" };

    const startedAt = finiteNumber(observation.turnStartedAt);
    if (startedAt !== undefined) this.turnStartedAt = startedAt;
    for (const item of items) {
      const itemStartedAt = finiteNumber(item.startedAt);
      if (
        itemStartedAt !== undefined &&
        (this.earliestItemStartedAt === undefined || itemStartedAt < this.earliestItemStartedAt)
      ) {
        this.earliestItemStartedAt = itemStartedAt;
      }
    }

    if (!this.observed) {
      this.observed = true;
      for (const item of items) {
        const length = textLength(item.textLength);
        this.baseline.set(item.id, { kind: item.kind, length });
        if (length > 0) {
          this.sawContent = true;
          this.lastContentAt = now;
        }
      }
    } else {
      let growth = 0;
      let earliestGrowthStartedAt: number | undefined;
      const noteGrowthStart = (value: number | undefined): void => {
        if (
          value !== undefined &&
          (earliestGrowthStartedAt === undefined || value < earliestGrowthStartedAt)
        ) {
          earliestGrowthStartedAt = value;
        }
      };
      for (const item of items) {
        const length = textLength(item.textLength);
        const previous = this.baseline.get(item.id);
        if (previous !== undefined && previous.kind === item.kind) {
          if (length > previous.length) {
            growth += length - previous.length;
            noteGrowthStart(finiteNumber(item.startedAt));
          }
          this.baseline.set(item.id, { kind: item.kind, length });
        } else {
          if (length > 0) {
            growth += length;
            noteGrowthStart(finiteNumber(item.startedAt));
          }
          this.baseline.set(item.id, { kind: item.kind, length });
        }
      }
      if (growth > 0) {
        let start = this.lastObservedAt ?? now;
        if (!this.sawContent) {
          const itemStartedAt = earliestGrowthStartedAt;
          if (itemStartedAt !== undefined && itemStartedAt >= start && itemStartedAt <= now) {
            start = itemStartedAt;
          }
        }
        this.samplesInternal.push({ start, end: now, chars: growth });
        this.sawContent = true;
        this.lastContentAt = now;
      }
      const cutoff = now - LIVE_WINDOW_MS;
      if (this.samplesInternal.some((sample) => sample.end < cutoff)) {
        this.samplesInternal = this.samplesInternal.filter((sample) => sample.end >= cutoff);
      }
    }
    this.lastObservedAt = now;

    const ttft = this.ttftMs();
    const ttftField = ttft === undefined ? {} : { ttftMs: ttft };
    if (!this.sawContent) return { status: "waiting", ...ttftField };
    const visibleText = items.some((item) => textLength(item.textLength) > 0);
    if (
      !visibleText ||
      this.lastContentAt === undefined ||
      now - this.lastContentAt > LIVE_WINDOW_MS
    ) {
      return { status: "idle", ...ttftField };
    }
    const rate = liveRate(this.samplesInternal, now);
    if (rate <= 0) return { status: "idle", ...ttftField };
    return { status: "writing", rate, ...ttftField };
  }

  private reset(runId: string | null): void {
    this.runId = runId;
    this.observed = false;
    this.baseline.clear();
    this.samplesInternal = [];
    this.lastObservedAt = undefined;
    this.lastContentAt = undefined;
    this.sawContent = false;
    this.earliestItemStartedAt = undefined;
    this.turnStartedAt = undefined;
  }

  private ttftMs(): number | undefined {
    if (this.turnStartedAt === undefined || this.earliestItemStartedAt === undefined) {
      return undefined;
    }
    return Math.max(0, Math.round(this.earliestItemStartedAt - this.turnStartedAt));
  }
}

export interface TokenMetricsHistoryWindow {
  readonly hasMoreHistory: boolean;
  readonly historyCursor: string | null;
  readonly topSeam?: { readonly ordinal: number } | undefined;
  readonly gaps?:
    | ReadonlyArray<{ readonly afterOrdinal: number; readonly ordinal: number }>
    | undefined;
}

export interface SelectSettledTurnMetricSampleInput {
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "attempts" | "providerTurns" | "turnItems" | "visibleTurnItems"
  >;
  readonly runId: RunId;
  readonly history: TokenMetricsHistoryWindow;
  readonly fallbackModel?: string;
}

function runHistoryComplete(input: {
  readonly projection: SelectSettledTurnMetricSampleInput["projection"];
  readonly runId: RunId;
  readonly userMessageId: string;
  readonly runItems: ReadonlyArray<OrchestrationV2ThreadProjection["turnItems"][number]>;
  readonly rootTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly history: TokenMetricsHistoryWindow;
}): boolean {
  const { projection, runId, userMessageId, runItems, rootTurns, history } = input;
  const visibleIds = new Set(rootTurns.map((turn) => turn.id));
  const relevantItems = projection.turnItems.filter(
    (item) =>
      item.runId === runId || (item.providerTurnId !== null && visibleIds.has(item.providerTurnId)),
  );
  for (const item of relevantItems) {
    if (
      item.deferredWork !== undefined &&
      (item.deferredWork.itemCount > 1 || item.deferredWork.lastOrdinal > item.ordinal)
    ) {
      return false;
    }
  }

  const hasTopHistory =
    history.hasMoreHistory || history.historyCursor !== null || history.topSeam !== undefined;
  const gaps = history.gaps ?? [];
  if (!hasTopHistory && gaps.length === 0) return true;
  if (runItems.length === 0) return false;

  const opening = projection.turnItems.find(
    (item) =>
      item.runId === runId && item.type === "user_message" && item.messageId === userMessageId,
  );
  if (opening === undefined) return false;
  const openingOrdinal = opening.ordinal;
  const maxOrdinal = Math.max(...runItems.map((item) => item.ordinal));

  if (hasTopHistory) {
    const boundary =
      history.topSeam?.ordinal ??
      projection.visibleTurnItems.reduce<number | undefined>(
        (oldest, row) =>
          oldest === undefined || row.item.ordinal < oldest ? row.item.ordinal : oldest,
        undefined,
      );
    if (boundary === undefined || openingOrdinal < boundary) return false;
  }
  for (const gap of gaps) {
    if (openingOrdinal < gap.ordinal && maxOrdinal > gap.afterOrdinal) return false;
  }
  return true;
}

/**
 * Returns the run's settled sample from its last root provider turn (by ordinal) that derives one.
 * Non-completed and local-command turns are skipped, matching the server's per-turn samples, and
 * returns null for incomplete history or deferred work rows rather than a partial sample.
 */
export function selectSettledTurnMetricSample(
  input: SelectSettledTurnMetricSampleInput,
): TokenMetricsSample | null {
  const { projection, runId, history } = input;
  const run = projection.runs.find((candidate) => candidate.id === runId);
  if (run === undefined) return null;
  const attemptIds = new Set(
    projection.attempts.filter((attempt) => attempt.runId === runId).map((attempt) => attempt.id),
  );
  const rootTurns = projection.providerTurns
    .filter((turn) => turn.runAttemptId !== null && attemptIds.has(turn.runAttemptId))
    .sort((left, right) => left.ordinal - right.ordinal);
  if (rootTurns.length === 0) return null;

  const runItems = projection.turnItems.filter((item) => item.runId === runId);
  if (
    !runHistoryComplete({
      projection,
      runId,
      userMessageId: run.userMessageId,
      runItems,
      rootTurns,
      history,
    })
  ) {
    return null;
  }

  for (const turn of [...rootTurns].reverse()) {
    const items: TurnMetricItemSpan[] = projection.turnItems
      .filter((item) => item.providerTurnId === turn.id)
      .map((item) => ({
        type: item.type,
        startedAt: item.startedAt === null ? null : DateTime.toEpochMillis(item.startedAt),
        completedAt: item.completedAt === null ? null : DateTime.toEpochMillis(item.completedAt),
      }));
    const sample = deriveTurnMetricSample({
      providerTurn: {
        status: turn.status,
        startedAt: turn.startedAt,
        completedAt: turn.completedAt,
        ...(turn.turnTokenUsage === undefined ? {} : { turnTokenUsage: turn.turnTokenUsage }),
        ...(turn.model === undefined ? {} : { model: turn.model }),
      },
      items,
      ...(input.fallbackModel === undefined ? {} : { fallbackModel: input.fallbackModel }),
    });
    if (sample !== null) return sample;
  }
  return null;
}

function messageOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.message;
  if (typeof value === "object" && value !== null && "message" in value) {
    return typeof value.message === "string" ? value.message : undefined;
  }
  return undefined;
}

function mentionsUnknownTag(value: unknown, needle: string, seen = new Set<unknown>()): boolean {
  if (typeof value === "string") return value.includes(needle);
  if (value === null || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  const record = value as Record<string, unknown>;
  const message = messageOf(record);
  if (message?.includes(needle) === true) return true;
  return (
    mentionsUnknownTag(record.defect, needle, seen) ||
    mentionsUnknownTag(record.cause, needle, seen) ||
    mentionsUnknownTag(record.reason, needle, seen)
  );
}

function isUnknownRpcTagCause<E>(cause: Cause.Cause<E>, tag: string): boolean {
  const needle = `Unknown request tag: ${tag}`;
  return cause.reasons.some((reason) => {
    if (reason._tag === "Die") return mentionsUnknownTag(reason.defect, needle);
    if (reason._tag === "Fail") return mentionsUnknownTag(reason.error, needle);
    return false;
  });
}

const unavailableOnUnknownTag = Effect.fn("TokenMetrics.unavailableOnUnknownTag")(function* <
  A,
  E,
  R,
>(
  tag: string,
  effect: Effect.Effect<A, E, R>,
): Effect.fn.Return<
  A,
  E | EnvironmentRpcUnavailableError,
  R | EnvironmentSupervisor.EnvironmentSupervisor
> {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  return yield* effect.pipe(
    Effect.catchCauseIf(
      (cause) => isUnknownRpcTagCause(cause, tag),
      () =>
        Effect.fail(
          new EnvironmentRpcUnavailableError({
            environmentId: supervisor.target.environmentId,
            message: "Token metrics are not available on this server.",
          }),
        ),
    ),
  );
});

export interface TokenMetricsReportTarget {
  readonly environmentId: EnvironmentId;
  readonly input: TokenMetricsReportInput;
}

export function createTokenMetricsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const revision = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-data:token-metrics:revision:${environmentId}`),
    ),
  );
  const report = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:orchestration:token-metrics",
    tag: ORCHESTRATION_V2_WS_METHODS.getTokenMetrics,
    // Opening the report always asks the server; cached data is only a placeholder.
    staleTimeMs: 0,
    refreshTrigger: ({ environmentId }) => revision(environmentId),
    execute: (input) =>
      unavailableOnUnknownTag(
        ORCHESTRATION_V2_WS_METHODS.getTokenMetrics,
        requestGuarded(ORCHESTRATION_V2_WS_METHODS.getTokenMetrics, input),
      ),
  });
  const reset = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:orchestration:reset-token-metrics",
    tag: ORCHESTRATION_V2_WS_METHODS.resetTokenMetrics,
    execute: (input) =>
      unavailableOnUnknownTag(
        ORCHESTRATION_V2_WS_METHODS.resetTokenMetrics,
        requestGuarded(ORCHESTRATION_V2_WS_METHODS.resetTokenMetrics, input),
      ),
    onSuccess: ({ environmentId }, registry) =>
      Effect.sync(() => {
        registry.update(revision(environmentId), (count) => count + 1);
      }),
  });
  const refresh = (registry: AtomRegistry.AtomRegistry, target: TokenMetricsReportTarget): void => {
    registry.refresh(report(target));
  };
  return { report, reset, refresh };
}
