import { addSample, emptyAggregate } from "@t3tools/shared/tokenMetrics";
import type {
  TokenMetricsAggregate,
  TokenMetricsModelAggregate,
  TokenMetricsReport,
  TokenMetricsSample,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildLiveRateObservation,
  buildTokenMetricsReportView,
  formatFirstToken,
  formatLiveTokenSpeed,
  formatTokenDuration,
  formatTokenSpeed,
  liveSpeedChipText,
  settledSpeedChipView,
} from "./TokenSpeedChip.logic";

function modelAggregate(
  overrides: Partial<TokenMetricsModelAggregate>,
): TokenMetricsModelAggregate {
  return {
    requests: 1,
    outputTokens: 0,
    durationMs: 0,
    throughputSamples: 0,
    ttftMs: 0,
    ttftSamples: 0,
    ...overrides,
  };
}

function reportWith(overrides: Partial<TokenMetricsReport>): TokenMetricsReport {
  return {
    session: emptyAggregate(),
    lifetime: emptyAggregate(),
    lifetimeSince: null,
    last: null,
    ...overrides,
  };
}

function aggregateWith(
  models: Record<string, TokenMetricsModelAggregate>,
  overrides: Partial<TokenMetricsAggregate> = {},
): TokenMetricsAggregate {
  return {
    ...emptyAggregate(),
    requests: Object.values(models).reduce((sum, model) => sum + model.requests, 0),
    ...overrides,
    models,
  };
}

describe("token speed formatting", () => {
  it("formats rates as whole numbers at 100 or more and one decimal below, dropping .0", () => {
    expect(formatTokenSpeed(52)).toBe("52 tok/s");
    expect(formatTokenSpeed(48.34)).toBe("48.3 tok/s");
    expect(formatTokenSpeed(48.04)).toBe("48 tok/s");
    expect(formatTokenSpeed(99.96)).toBe("100 tok/s");
    expect(formatTokenSpeed(100.4)).toBe("100 tok/s");
    expect(formatTokenSpeed(123.7)).toBe("124 tok/s");
    expect(formatLiveTokenSpeed(48.34)).toBe("~48.3 tok/s");
  });

  it("formats durations in ms below a second, two decimals below 10s, one decimal above", () => {
    expect(formatTokenDuration(850)).toBe("850ms");
    expect(formatTokenDuration(1_420)).toBe("1.42s");
    expect(formatTokenDuration(12_300)).toBe("12.3s");
    expect(formatFirstToken(850)).toBe("time to first token: 850ms");
  });
});

describe("liveSpeedChipText", () => {
  it("shows waiting before content, a tilde rate while writing, and nothing when idle", () => {
    expect(liveSpeedChipText({ status: "waiting" })).toBe("waiting for first token");
    expect(liveSpeedChipText({ status: "writing", rate: 48.34 })).toBe("~48.3 tok/s");
    expect(liveSpeedChipText({ status: "idle" })).toBeNull();
  });
});

describe("buildLiveRateObservation", () => {
  const base = Date.parse("2026-12-17T10:00:00.000Z");
  const at = (offsetMs: number) => DateTime.makeUnsafe(base + offsetMs);
  const epoch = (offsetMs: number) => base + offsetMs;

  it("reads the active run's streaming text items and its first root provider turn start", () => {
    const observation = buildLiveRateObservation({
      now: 5000,
      projection: {
        runs: [
          {
            id: "run-old",
            status: "completed",
            requestedAt: at(0),
            startedAt: at(0),
          },
          {
            id: "run-active",
            status: "running",
            requestedAt: at(1000),
            startedAt: at(1200),
            workStartedAt: at(1500),
          },
        ],
        attempts: [{ id: "attempt-1", runId: "run-active" }],
        providerTurns: [
          { id: "turn-child", runAttemptId: null, ordinal: 0, startedAt: at(1600) },
          { id: "turn-root-2", runAttemptId: "attempt-1", ordinal: 2, startedAt: at(2500) },
          { id: "turn-root-1", runAttemptId: "attempt-1", ordinal: 1, startedAt: at(2000) },
        ],
        turnItems: [
          {
            id: "assistant",
            runId: "run-active",
            type: "assistant_message",
            streaming: true,
            text: "hello",
            startedAt: at(2100),
          },
          {
            id: "reasoning",
            runId: "run-active",
            type: "reasoning",
            streaming: true,
            text: "plan",
            startedAt: null,
          },
          {
            id: "plan",
            runId: "run-active",
            type: "proposed_plan",
            streaming: true,
            markdown: "# plan",
            startedAt: at(2300),
          },
          {
            id: "finished",
            runId: "run-active",
            type: "assistant_message",
            streaming: false,
            text: "old",
            startedAt: at(2000),
          },
          {
            id: "tool",
            runId: "run-active",
            type: "command_execution",
            streaming: true,
            startedAt: at(2200),
          },
          {
            id: "other-run",
            runId: "run-old",
            type: "assistant_message",
            streaming: true,
            text: "x",
            startedAt: at(100),
          },
        ],
      },
    });
    expect(observation).toEqual({
      runId: "run-active",
      now: 5000,
      turnStartedAt: epoch(2000),
      items: [
        {
          id: "assistant",
          kind: "assistant_message",
          textLength: 5,
          startedAt: epoch(2100),
        },
        { id: "reasoning", kind: "reasoning", textLength: 4, startedAt: null },
        { id: "plan", kind: "proposed_plan", textLength: 6, startedAt: epoch(2300) },
      ],
    });
  });

  it("falls back to the run's work start and reports no run when nothing is active", () => {
    const projection = {
      runs: [
        {
          id: "run-active",
          status: "starting" as const,
          requestedAt: at(900),
          startedAt: at(1000),
          workStartedAt: at(1200),
        },
      ],
      attempts: [],
      providerTurns: [{ id: "turn-child", runAttemptId: null, ordinal: 1, startedAt: at(1300) }],
      turnItems: [],
    };
    expect(buildLiveRateObservation({ now: 4000, projection })).toEqual({
      runId: "run-active",
      now: 4000,
      turnStartedAt: epoch(1200),
      items: [],
    });
    expect(
      buildLiveRateObservation({
        now: 4000,
        projection: {
          ...projection,
          runs: [{ ...projection.runs[0]!, status: "completed" }],
        },
      }),
    ).toEqual({ runId: null, now: 4000, items: [] });
  });
});

describe("settledSpeedChipView", () => {
  const sample = (overrides: Partial<TokenMetricsSample>): TokenMetricsSample => ({
    model: "claude-sonnet",
    ...overrides,
  });

  it("shows reported speed with TTFT in the tooltip and accessible label", () => {
    expect(
      settledSpeedChipView(sample({ outputTokens: 520, durationMs: 10_000, ttftMs: 850 })),
    ).toEqual({
      text: "52 tok/s",
      label: "52 tok/s, time to first token: 850ms",
      tooltip: "time to first token: 850ms",
    });
  });

  it("falls back to TTFT when there is no real token count and hides when neither is known", () => {
    expect(settledSpeedChipView(sample({ ttftMs: 850 }))).toEqual({
      text: "850ms",
      label: "time to first token: 850ms",
      tooltip: "time to first token: 850ms",
    });
    expect(
      settledSpeedChipView(sample({ outputTokens: 0, durationMs: 10_000, ttftMs: 850 })),
    ).toEqual({
      text: "850ms",
      label: "time to first token: 850ms",
      tooltip: "time to first token: 850ms",
    });
    expect(settledSpeedChipView(sample({ outputTokens: 520, durationMs: 0, ttftMs: 850 }))).toEqual(
      {
        text: "850ms",
        label: "time to first token: 850ms",
        tooltip: "time to first token: 850ms",
      },
    );
    expect(settledSpeedChipView(sample({ outputTokens: 520, durationMs: 10_000 }))).toEqual({
      text: "52 tok/s",
      label: "52 tok/s",
      tooltip: null,
    });
    expect(settledSpeedChipView(sample({}))).toBeNull();
  });
});

describe("buildTokenMetricsReportView", () => {
  const session = addSample(
    addSample(
      addSample(emptyAggregate(), {
        model: "alpha",
        outputTokens: 1_000,
        durationMs: 20_000,
        ttftMs: 850,
      }),
      { model: "beta", outputTokens: 500, durationMs: 10_000, ttftMs: 450 },
    ),
    { model: "no-usage" },
  );
  const lifetime = addSample(session, {
    model: "gamma",
    outputTokens: 300,
    durationMs: 6_000,
    ttftMs: 1_200,
  });
  const report: TokenMetricsReport = {
    session,
    lifetime,
    lifetimeSince: DateTime.makeUnsafe("2026-09-01T00:00:00.000Z"),
    last: {
      model: "alpha",
      outputTokens: 260,
      durationMs: 5_000,
      ttftMs: 850,
      completedAt: DateTime.makeUnsafe("2026-09-04T12:00:00.000Z"),
    },
  };

  it("builds last, this chat, and lifetime rows with lifetime start date", () => {
    const view = buildTokenMetricsReportView(report, undefined, "en-US");
    expect(view.empty).toBe(false);
    expect(
      view.summaryRows.map((row) => ({
        key: row.key,
        label: row.label,
        detail: row.detail,
        rate: row.rate,
        ttft: row.ttft,
      })),
    ).toEqual([
      { key: "last", label: "last turn", detail: null, rate: "52 tok/s", ttft: "850ms" },
      { key: "session", label: "this chat", detail: null, rate: "50 tok/s", ttft: "650ms" },
      {
        key: "lifetime",
        label: "lifetime",
        detail: "since Sep 1, 2026",
        rate: "50 tok/s",
        ttft: "833ms",
      },
    ]);
    expect(view.summaryRows[0]?.ariaLabel).toBe("last turn: 52 tok/s, time to first token 850ms");
  });

  it("orders per-model rows and labels missing usage", () => {
    const view = buildTokenMetricsReportView(report, undefined, "en-US");
    expect(view.sessionModels.map((row) => row.model)).toEqual(["alpha", "beta", "no-usage"]);
    expect(view.sessionModels[0]).toMatchObject({ rate: "50 tok/s", ttft: "850ms" });
    expect(view.sessionModels[2]).toMatchObject({
      rate: "no reported usage",
      ttft: "no reported usage",
      rateKnown: false,
      ttftKnown: false,
    });
    expect(view.lifetimeModels.map((row) => row.model)).toEqual([
      "alpha",
      "beta",
      "gamma",
      "no-usage",
    ]);
  });

  it("sorts by requests, then output tokens, then model name", () => {
    const session = aggregateWith(
      {
        zeta: modelAggregate({
          requests: 1,
          outputTokens: 900,
          durationMs: 3_000,
          throughputSamples: 1,
          ttftMs: 100,
          ttftSamples: 1,
        }),
        alpha: modelAggregate({
          requests: 2,
          outputTokens: 100,
          durationMs: 4_000,
          throughputSamples: 2,
          ttftMs: 200,
          ttftSamples: 2,
        }),
        beta: modelAggregate({
          requests: 1,
          outputTokens: 900,
          durationMs: 3_000,
          throughputSamples: 1,
          ttftMs: 100,
          ttftSamples: 1,
        }),
      },
      { requests: 4, outputTokens: 1_900, durationMs: 10_000, throughputSamples: 4 },
    );
    const view = buildTokenMetricsReportView(reportWith({ session }));
    expect(view.sessionModels.map((row) => row.model)).toEqual(["alpha", "beta", "zeta"]);
    expect(view.sessionModels[0]?.rate).toBe("25 tok/s");
  });

  it("reads missing usage in summary rows and marks an empty report", () => {
    const view = buildTokenMetricsReportView(
      reportWith({
        last: {
          model: "alpha",
          completedAt: DateTime.makeUnsafe("2026-09-04T12:00:00.000Z"),
        },
      }),
      undefined,
      "en-US",
    );
    expect(view.empty).toBe(false);
    expect(view.summaryRows[0]).toMatchObject({
      key: "last",
      rate: "no reported usage",
      ttft: "no reported usage",
      rateKnown: false,
      ttftKnown: false,
    });

    const empty = buildTokenMetricsReportView(reportWith({}));
    expect(empty.empty).toBe(true);
    expect(empty.summaryRows.map((row) => row.rate)).toEqual([
      "no reported usage",
      "no reported usage",
      "no reported usage",
    ]);
    expect(empty.lifetimeModels).toEqual([]);
  });
});
