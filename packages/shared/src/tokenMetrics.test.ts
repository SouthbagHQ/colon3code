import type { OrchestrationV2ProviderTurn, TokenMetricsSample } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  addSample,
  aggregateAverages,
  deriveTurnMetricSample,
  emptyAggregate,
  liveRate,
  type TurnMetricItemSpan,
} from "./tokenMetrics.ts";

const BASE = Date.parse("2026-12-17T10:00:00.000Z");
const at = (offsetMs: number) => DateTime.makeUnsafe(BASE + offsetMs);

type TurnInput = Pick<
  OrchestrationV2ProviderTurn,
  "status" | "startedAt" | "completedAt" | "turnTokenUsage" | "model"
>;

function turn(overrides: Partial<TurnInput> = {}): TurnInput {
  return {
    status: "completed",
    startedAt: at(0),
    completedAt: at(10_000),
    model: "claude-sonnet-test",
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      inputTokens: 100,
      outputTokens: 500,
    },
    ...overrides,
  };
}

function item(
  type: string,
  startedAt: number | null,
  completedAt: number | null,
): TurnMetricItemSpan {
  return {
    type,
    startedAt: startedAt === null ? null : BASE + startedAt,
    completedAt: completedAt === null ? null : BASE + completedAt,
  };
}

describe("deriveTurnMetricSample", () => {
  it.each(["pending", "running", "interrupted", "failed", "cancelled"] as const)(
    "returns null for a %s turn",
    (status) => {
      expect(
        deriveTurnMetricSample({
          providerTurn: turn({ status }),
          items: [item("assistant_message", 100, 200)],
        }),
      ).toBeNull();
    },
  );

  it("returns null for a local command turn", () => {
    expect(
      deriveTurnMetricSample({
        providerTurn: turn({
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 10,
            outputTokens: 50,
            localCommand: true,
          },
        }),
        items: [item("command_execution", 100, 200)],
      }),
    ).toBeNull();
  });

  it("outputs tokens only for complete positive usage", () => {
    const completeZero = deriveTurnMetricSample({
      providerTurn: turn({
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          inputTokens: 100,
          outputTokens: 0,
        },
      }),
      items: [],
    });
    const partial = deriveTurnMetricSample({
      providerTurn: turn({
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "partial",
          hasSubagents: false,
          outputTokens: 400,
        },
      }),
      items: [],
    });
    const unavailable = deriveTurnMetricSample({
      providerTurn: turn({
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "unavailable",
          hasSubagents: false,
          outputTokens: 400,
        },
      }),
      items: [],
    });

    expect(completeZero).toEqual({ model: "claude-sonnet-test" });
    expect(completeZero).not.toHaveProperty("outputTokens");
    expect(partial).toEqual({ model: "claude-sonnet-test" });
    expect(unavailable).toEqual({ model: "claude-sonnet-test" });
  });

  it("omits duration when there are no items", () => {
    const sample = deriveTurnMetricSample({ providerTurn: turn(), items: [] });
    expect(sample).toEqual({ model: "claude-sonnet-test", outputTokens: 500 });
    expect(sample).not.toHaveProperty("durationMs");
    expect(sample).not.toHaveProperty("ttftMs");
  });

  it("merges overlapping intervals and clips out-of-range intervals to the turn", () => {
    const sample = deriveTurnMetricSample({
      providerTurn: turn(),
      items: [
        item("web_search", -5_000, -1_000),
        item("command_execution", 1_000, 3_000),
        item("dynamic_tool", 2_500, 4_000),
        item("file_search", 12_000, 14_000),
        item("compaction", 9_000, 12_000),
      ],
    });
    // Union inside the turn: 1_000..4_000 plus 9_000..10_000.
    expect(sample).toEqual({
      model: "claude-sonnet-test",
      outputTokens: 500,
      durationMs: 6_000,
      ttftMs: 0,
    });
  });

  it("counts an unfinished tool item until the end of the turn", () => {
    const sample = deriveTurnMetricSample({
      providerTurn: turn(),
      items: [
        { type: "command_execution", startedAt: null, completedAt: BASE + 5_000 },
        item("command_execution", 2_000, null),
      ],
    });
    expect(sample).toEqual({
      model: "claude-sonnet-test",
      outputTokens: 500,
      durationMs: 2_000,
      ttftMs: 2_000,
    });
  });

  it("measures TTFT from the earliest model or tool item", () => {
    const sample = deriveTurnMetricSample({
      providerTurn: turn(),
      items: [
        item("user_message", 0, 100),
        item("approval_request", 50, 200),
        item("reasoning", 400, 900),
        item("assistant_message", 800, 1_500),
        item("command_execution", 1_200, 2_000),
      ],
    });
    // Subtracted: 50..200 and 1_200..2_000.
    expect(sample?.durationMs).toBe(9_050);
    expect(sample?.ttftMs).toBe(400);
  });

  it.each([
    ["assistant_message", 10_000, 1_000],
    ["reasoning", 10_000, 1_000],
    ["proposed_plan", 10_000, 1_000],
    ["todo_list", 10_000, 1_000],
    ["command_execution", 7_000, 1_000],
    ["file_change", 7_000, 1_000],
    ["file_search", 7_000, 1_000],
    ["web_search", 7_000, 1_000],
    ["dynamic_tool", 7_000, 1_000],
    ["approval_request", 7_000, undefined],
    ["user_input_request", 7_000, undefined],
    ["subagent", 7_000, undefined],
    ["compaction", 7_000, undefined],
    ["notification", 10_000, undefined],
    ["user_message", 10_000, undefined],
    ["checkpoint", 10_000, undefined],
    ["run_interrupt_request", 10_000, undefined],
    ["run_interrupt_result", 10_000, undefined],
    ["system_notice", 10_000, undefined],
    ["error", 10_000, undefined],
    ["handoff", 10_000, undefined],
    ["fork", 10_000, undefined],
    ["thread_created", 10_000, undefined],
    ["secret_request", 10_000, undefined],
    ["link_request", 10_000, undefined],
    ["feedback_request", 10_000, undefined],
    ["handoff_request", 10_000, undefined],
  ] as const)("classifies %s item time", (type, durationMs, ttftMs) => {
    const sample = deriveTurnMetricSample({
      providerTurn: turn(),
      items: [item(type, 1_000, 4_000)],
    });
    expect(sample?.durationMs).toBe(durationMs);
    expect(sample?.ttftMs).toBe(ttftMs);
  });

  it("falls back to the caller's model, then to unknown", () => {
    const { model: _model, ...withoutModel } = turn();
    expect(
      deriveTurnMetricSample({
        providerTurn: withoutModel,
        items: [],
        fallbackModel: "gpt-fallback",
      })?.model,
    ).toBe("gpt-fallback");
    expect(deriveTurnMetricSample({ providerTurn: withoutModel, items: [] })?.model).toBe(
      "unknown",
    );
  });
});

describe("aggregates", () => {
  it("starts empty with no averages", () => {
    const aggregate = emptyAggregate();
    expect(aggregate).toEqual({
      requests: 0,
      outputTokens: 0,
      durationMs: 0,
      throughputSamples: 0,
      ttftMs: 0,
      ttftSamples: 0,
      models: {},
    });
    expect(aggregateAverages(aggregate)).toEqual({});
  });

  it("weights throughput by tokens and duration, ignoring rows without both", () => {
    const samples: ReadonlyArray<TokenMetricsSample> = [
      { model: "m1", outputTokens: 100, durationMs: 1_000, ttftMs: 100 },
      { model: "m1", outputTokens: 900, durationMs: 3_000, ttftMs: 300 },
      { model: "m1", outputTokens: 1_000 },
      { model: "m1", durationMs: 5_000 },
      { model: "m1", outputTokens: 0, durationMs: 1_000 },
      { model: "m2", outputTokens: 400, durationMs: 2_000, ttftMs: 0 },
    ];
    const empty = emptyAggregate();
    let aggregate = empty;
    for (const sample of samples) aggregate = addSample(aggregate, sample);

    expect(empty).toEqual(emptyAggregate());
    expect(aggregate).toEqual({
      requests: 6,
      outputTokens: 1_400,
      durationMs: 6_000,
      throughputSamples: 3,
      ttftMs: 400,
      ttftSamples: 3,
      models: {
        m1: {
          requests: 5,
          outputTokens: 1_000,
          durationMs: 4_000,
          throughputSamples: 2,
          ttftMs: 400,
          ttftSamples: 2,
        },
        m2: {
          requests: 1,
          outputTokens: 400,
          durationMs: 2_000,
          throughputSamples: 1,
          ttftMs: 0,
          ttftSamples: 1,
        },
      },
    });

    const total = aggregateAverages(aggregate);
    expect(total.throughput).toBeCloseTo(1_400 / 6);
    expect(total.ttftMs).toBeCloseTo(400 / 3);
    // Token-weighted over m1's two rows: 1_000 tokens / 4 s, not mean(100, 300) = 200.
    expect(aggregateAverages(aggregate.models.m1!)).toEqual({ throughput: 250, ttftMs: 200 });
    expect(aggregateAverages(aggregate.models.m2!)).toEqual({ throughput: 200, ttftMs: 0 });
  });
});

describe("liveRate", () => {
  const STREAM_CHARS_PER_SECOND = 400;

  function streamSamples(times: ReadonlyArray<number>) {
    return times.slice(1).map((end, index) => {
      const start = times[index]!;
      return { start, end, chars: (STREAM_CHARS_PER_SECOND * (end - start)) / 1_000 };
    });
  }

  function expectNearHundredTokensPerSecond(rate: number): void {
    expect(Math.abs(rate - 100) / 100).toBeLessThan(0.05);
  }

  it("measures a steady 400 chars/s stream at 1 Hz", () => {
    const samples = streamSamples([1_000, 2_000, 3_000, 4_000, 5_000]);
    expectNearHundredTokensPerSecond(liveRate(samples, 5_000));
  });

  it("measures the same stream with jittery 950-1050 ms ticks", () => {
    const samples = streamSamples([0, 1_000, 1_950, 3_000, 4_050, 5_100, 6_050]);
    expectNearHundredTokensPerSecond(liveRate(samples, 6_050));
  });

  it("measures the same stream observed every 100 ms", () => {
    const times = Array.from({ length: 22 }, (_, index) => index * 100);
    const samples = streamSamples(times);
    expectNearHundredTokensPerSecond(liveRate(samples, 2_100));
  });

  it("measures first growth over its real interval instead of the 500 ms floor", () => {
    expectNearHundredTokensPerSecond(liveRate([{ start: 4_000, end: 5_000, chars: 400 }], 5_000));
    expect(liveRate([{ start: 4_500, end: 5_000, chars: 200 }], 5_000)).toBe(100);
  });

  it("applies the 500 ms floor only to short covered intervals", () => {
    expect(liveRate([{ start: 9_800, end: 10_000, chars: 100 }], 10_000)).toBe(50);
  });

  it("prorates a sample spanning a long gap to the rolling window", () => {
    expectNearHundredTokensPerSecond(liveRate([{ start: 0, end: 10_000, chars: 4_000 }], 10_000));
    expectNearHundredTokensPerSecond(
      liveRate(
        [
          { start: 1_000, end: 11_000, chars: 4_000 },
          { start: 11_000, end: 12_000, chars: 400 },
        ],
        12_000,
      ),
    );
  });

  it("drops intervals outside the rolling window and excludes the boundary", () => {
    expect(liveRate([{ start: 7_000, end: 8_000, chars: 400 }], 10_000)).toBe(0);
    expectNearHundredTokensPerSecond(
      liveRate(
        [
          { start: 1_000, end: 2_000, chars: 400 },
          { start: 2_000, end: 3_000, chars: 400 },
          { start: 3_000, end: 4_000, chars: 400 },
        ],
        4_000,
      ),
    );
  });
});
