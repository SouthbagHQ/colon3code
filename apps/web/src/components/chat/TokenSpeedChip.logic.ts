import type {
  LiveRateItem,
  LiveRateObservation,
  LiveRateState,
} from "@t3tools/client-runtime/state/token-metrics";
import {
  orchestrationV2RunWorkStartedAt,
  type OrchestrationV2Run,
  type TokenMetricsAggregate,
  type TokenMetricsReport,
  type TokenMetricsSample,
} from "@t3tools/contracts";
import { aggregateAverages } from "@t3tools/shared/tokenMetrics";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

function formatRateValue(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0";
  if (rate >= 100) return String(Math.round(rate));
  const rounded = Math.round(rate * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatTokenSpeed(rate: number, resolve: MessageResolver = mSource): string {
  return resolve(msg`${{ rate: formatRateValue(rate) }} tok/s`);
}

export function formatLiveTokenSpeed(rate: number, resolve: MessageResolver = mSource): string {
  return resolve(msg`~${{ rate: formatRateValue(rate) }} tok/s`);
}

export function formatTokenDuration(
  durationMs: number,
  resolve: MessageResolver = mSource,
): string {
  const ms = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0);
  if (ms < 1_000) {
    return resolve(msg`${{ ms: String(Math.round(ms)) }}ms`);
  }
  const seconds = ms / 1_000;
  if (seconds < 10) {
    return resolve(msg`${{ seconds: seconds.toFixed(2) }}s`);
  }
  return resolve(msg`${{ seconds: seconds.toFixed(1) }}s`);
}

export function formatFirstToken(ttftMs: number, resolve: MessageResolver = mSource): string {
  return resolve(msg`time to first token: ${{ ttft: formatTokenDuration(ttftMs, resolve) }}`);
}

export function liveSpeedChipText(
  state: LiveRateState,
  resolve: MessageResolver = mSource,
): string | null {
  switch (state.status) {
    case "waiting":
      return resolve(msg("waiting for first token"));
    case "writing":
      return formatLiveTokenSpeed(state.rate, resolve);
    case "idle":
      return null;
  }
}

const ACTIVE_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

/** The structural projection fields a live observation reads. */
export interface LiveRateProjection {
  readonly runs: ReadonlyArray<{
    readonly id: string;
    readonly status: OrchestrationV2Run["status"];
    readonly workStartedAt?: DateTime.Utc | undefined;
    readonly startedAt: DateTime.Utc | null;
    readonly requestedAt: DateTime.Utc;
  }>;
  readonly attempts: ReadonlyArray<{ readonly id: string; readonly runId: string }>;
  readonly providerTurns: ReadonlyArray<{
    readonly id: string;
    readonly runAttemptId: string | null;
    readonly ordinal: number;
    readonly startedAt: DateTime.Utc | null;
  }>;
  readonly turnItems: ReadonlyArray<{
    readonly id: string;
    readonly runId: string | null;
    readonly type: string;
    readonly streaming?: boolean | undefined;
    readonly startedAt: DateTime.Utc | null;
    readonly text?: string | undefined;
    readonly markdown?: string | undefined;
  }>;
}

/**
 * Reads the active run's currently streaming text items from the projection. The chip calls this
 * on each second tick, so it stays current without the timeline subscribing to streamed text.
 */
export function buildLiveRateObservation(input: {
  readonly projection: LiveRateProjection;
  readonly now: number;
}): LiveRateObservation {
  const { projection, now } = input;
  const run = projection.runs.findLast((candidate) => ACTIVE_RUN_STATUSES.has(candidate.status));
  if (run === undefined) return { runId: null, now, items: [] };

  const attemptIds = new Set(
    projection.attempts.filter((attempt) => attempt.runId === run.id).map((attempt) => attempt.id),
  );
  let rootTurn: LiveRateProjection["providerTurns"][number] | undefined;
  for (const turn of projection.providerTurns) {
    if (turn.runAttemptId === null || !attemptIds.has(turn.runAttemptId)) continue;
    if (rootTurn === undefined || turn.ordinal < rootTurn.ordinal) rootTurn = turn;
  }
  const turnStartedAt = DateTime.toEpochMillis(
    rootTurn?.startedAt ?? orchestrationV2RunWorkStartedAt(run),
  );

  const items: LiveRateItem[] = [];
  for (const item of projection.turnItems) {
    if (item.runId !== run.id || item.streaming !== true) continue;
    if (
      item.type !== "assistant_message" &&
      item.type !== "reasoning" &&
      item.type !== "proposed_plan"
    ) {
      continue;
    }
    items.push({
      id: item.id,
      kind: item.type,
      textLength:
        item.type === "proposed_plan" ? (item.markdown?.length ?? 0) : (item.text?.length ?? 0),
      startedAt: item.startedAt === null ? null : DateTime.toEpochMillis(item.startedAt),
    });
  }
  return { runId: run.id, now, turnStartedAt, items };
}

export interface SpeedChipView {
  readonly text: string;
  readonly label: string;
  readonly tooltip: string | null;
}

function validTtftMs(ttftMs: number | undefined): number | undefined {
  return ttftMs !== undefined && Number.isFinite(ttftMs) && ttftMs >= 0 ? ttftMs : undefined;
}

function sampleThroughput(
  sample: Pick<TokenMetricsSample, "outputTokens" | "durationMs">,
): number | undefined {
  const tokens = sample.outputTokens;
  const durationMs = sample.durationMs;
  if (tokens === undefined || durationMs === undefined) return undefined;
  if (!Number.isFinite(tokens) || !Number.isFinite(durationMs)) return undefined;
  if (tokens <= 0 || durationMs <= 0) return undefined;
  return tokens / (durationMs / 1_000);
}

/**
 * The settled chip shows the reported token speed when it exists and falls back to the time to
 * first token. Missing usage is only named in the report; with neither value there is no chip.
 */
export function settledSpeedChipView(
  sample: TokenMetricsSample,
  resolve: MessageResolver = mSource,
): SpeedChipView | null {
  const ttftMs = validTtftMs(sample.ttftMs);
  const ttftLabel = ttftMs === undefined ? null : formatFirstToken(ttftMs, resolve);
  const throughput = sampleThroughput(sample);
  if (throughput !== undefined) {
    const text = formatTokenSpeed(throughput, resolve);
    return {
      text,
      label: ttftLabel === null ? text : resolve(msg`${{ speed: text }}, ${{ ttft: ttftLabel }}`),
      tooltip: ttftLabel,
    };
  }
  if (ttftMs !== undefined && ttftLabel !== null) {
    return {
      text: formatTokenDuration(ttftMs, resolve),
      label: ttftLabel,
      tooltip: ttftLabel,
    };
  }
  return null;
}

export interface TokenMetricsValueView {
  readonly rate: string;
  readonly ttft: string;
  readonly rateKnown: boolean;
  readonly ttftKnown: boolean;
}

export interface TokenMetricsSummaryRowView extends TokenMetricsValueView {
  readonly key: "last" | "session" | "lifetime";
  readonly label: string;
  readonly detail: string | null;
  readonly ariaLabel: string;
}

export interface TokenMetricsModelRowView extends TokenMetricsValueView {
  readonly model: string;
  readonly ariaLabel: string;
}

export interface TokenMetricsReportView {
  readonly empty: boolean;
  readonly summaryRows: readonly TokenMetricsSummaryRowView[];
  readonly sessionModels: readonly TokenMetricsModelRowView[];
  readonly lifetimeModels: readonly TokenMetricsModelRowView[];
}

function valueView(
  throughput: number | undefined,
  ttftMs: number | undefined,
  resolve: MessageResolver,
): TokenMetricsValueView {
  const ttft = validTtftMs(ttftMs);
  const rate =
    throughput !== undefined && Number.isFinite(throughput) && throughput > 0
      ? formatTokenSpeed(throughput, resolve)
      : undefined;
  const missing = resolve(msg("no reported usage"));
  return {
    rate: rate ?? missing,
    ttft: ttft === undefined ? missing : formatTokenDuration(ttft, resolve),
    rateKnown: rate !== undefined,
    ttftKnown: ttft !== undefined,
  };
}

function valuesAriaLabel(
  name: string,
  values: TokenMetricsValueView,
  resolve: MessageResolver,
): string {
  return resolve(
    msg`${{ name }}: ${{ speed: values.rate }}, time to first token ${{ ttft: values.ttft }}`,
  );
}

function formatLifetimeSince(
  since: DateTime.Utc | null,
  locale: string | undefined,
  resolve: MessageResolver = mSource,
): string | null {
  if (since === null) return null;
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(DateTime.toEpochMillis(since)));
  return resolve(msg`since ${{ date }}`);
}

function modelRows(
  aggregate: TokenMetricsAggregate,
  resolve: MessageResolver,
): TokenMetricsModelRowView[] {
  return Object.entries(aggregate.models)
    .sort(([leftModel, left], [rightModel, right]) => {
      const byRequests = right.requests - left.requests;
      if (byRequests !== 0) return byRequests;
      const byTokens = right.outputTokens - left.outputTokens;
      if (byTokens !== 0) return byTokens;
      return leftModel.localeCompare(rightModel);
    })
    .map(([model, modelAggregate]) => {
      const averages = aggregateAverages(modelAggregate);
      const values = valueView(averages.throughput, averages.ttftMs, resolve);
      return {
        model,
        ...values,
        ariaLabel: valuesAriaLabel(model, values, resolve),
      };
    });
}

function summaryRow(
  key: TokenMetricsSummaryRowView["key"],
  label: string,
  detail: string | null,
  throughput: number | undefined,
  ttftMs: number | undefined,
  resolve: MessageResolver,
): TokenMetricsSummaryRowView {
  const values = valueView(throughput, ttftMs, resolve);
  return {
    key,
    label,
    detail,
    ...values,
    ariaLabel: valuesAriaLabel(label, values, resolve),
  };
}

export function buildTokenMetricsReportView(
  report: TokenMetricsReport,
  resolve: MessageResolver = mSource,
  locale?: string,
): TokenMetricsReportView {
  const lastAverages =
    report.last === null
      ? { throughput: undefined, ttftMs: undefined }
      : { throughput: sampleThroughput(report.last), ttftMs: report.last.ttftMs };
  const sessionAverages = aggregateAverages(report.session);
  const lifetimeAverages = aggregateAverages(report.lifetime);

  const summaryRows: TokenMetricsSummaryRowView[] = [
    summaryRow(
      "last",
      resolve(msg({ context: "token speed report row" })`last turn`),
      null,
      lastAverages.throughput,
      lastAverages.ttftMs,
      resolve,
    ),
    summaryRow(
      "session",
      resolve(msg({ context: "token speed report row" })`this chat`),
      null,
      sessionAverages.throughput,
      sessionAverages.ttftMs,
      resolve,
    ),
    summaryRow(
      "lifetime",
      resolve(msg({ context: "token speed report row" })`lifetime`),
      formatLifetimeSince(report.lifetimeSince, locale, resolve),
      lifetimeAverages.throughput,
      lifetimeAverages.ttftMs,
      resolve,
    ),
  ];

  return {
    empty: report.last === null && report.session.requests === 0 && report.lifetime.requests === 0,
    summaryRows,
    sessionModels: modelRows(report.session, resolve),
    lifetimeModels: modelRows(report.lifetime, resolve),
  };
}
