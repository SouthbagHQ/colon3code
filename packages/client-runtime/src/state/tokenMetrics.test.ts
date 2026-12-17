import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  MessageId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type TokenMetricsReport,
  type TokenMetricsReportInput,
} from "@t3tools/contracts";
import { emptyAggregate } from "@t3tools/shared/tokenMetrics";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import { executeAtomQuery, squashAtomCommandFailure } from "./runtime.ts";
import {
  LiveRateSampler,
  createTokenMetricsEnvironmentAtoms,
  selectSettledTurnMetricSample,
  type TokenMetricsHistoryWindow,
} from "./tokenMetrics.ts";

const BASE = Date.parse("2026-12-17T10:00:00.000Z");
const at = (offsetMs: number) => DateTime.makeUnsafe(BASE + offsetMs);

describe("LiveRateSampler", () => {
  it("waits for the first token, then measures streamed growth", () => {
    const sampler = new LiveRateSampler();
    const run = (now: number, items: Parameters<LiveRateSampler["observe"]>[0]["items"]) =>
      sampler.observe({ runId: "run-1", now, items });

    expect(run(1_000, [])).toEqual({ status: "waiting" });
    expect(run(1_100, [{ id: "a", kind: "assistant_message", textLength: 400 }])).toEqual({
      status: "writing",
      rate: 200,
    });
    expect(run(1_300, [{ id: "a", kind: "assistant_message", textLength: 800 }])).toEqual({
      status: "writing",
      rate: 400,
    });
  });

  it("treats text already present on the first observation as a baseline, not a burst", () => {
    const sampler = new LiveRateSampler();
    expect(
      sampler.observe({
        runId: "run-1",
        now: 5_000,
        items: [{ id: "a", kind: "assistant_message", textLength: 4_000 }],
      }),
    ).toEqual({ status: "idle" });
    expect(
      sampler.observe({
        runId: "run-1",
        now: 5_100,
        items: [{ id: "a", kind: "assistant_message", textLength: 4_008 }],
      }),
    ).toEqual({ status: "writing", rate: 4 });
  });

  it("counts a new item's full text as growth and handles text replaced shorter", () => {
    const sampler = new LiveRateSampler();
    const observe = (
      now: number,
      items: ReadonlyArray<{ id: string; kind: string; textLength: number }>,
    ) => sampler.observe({ runId: "run-1", now, items });
    observe(1_000, []);
    observe(1_100, [{ id: "a", kind: "assistant_message", textLength: 400 }]);
    expect(
      observe(1_300, [
        { id: "a", kind: "assistant_message", textLength: 800 },
        { id: "b", kind: "reasoning", textLength: 40 },
      ]),
    ).toEqual({ status: "writing", rate: 420 });
    // Truncation down to 600 adds no negative characters and leaves 600 as the baseline.
    observe(1_400, [{ id: "a", kind: "assistant_message", textLength: 600 }]);
    expect(observe(1_500, [{ id: "a", kind: "assistant_message", textLength: 640 }])).toEqual({
      status: "writing",
      rate: 440,
    });
  });

  it("resets completely for a new run id", () => {
    const sampler = new LiveRateSampler();
    sampler.observe({ runId: "run-1", now: 1_000, items: [] });
    sampler.observe({
      runId: "run-1",
      now: 1_100,
      items: [{ id: "a", kind: "assistant_message", textLength: 400 }],
    });
    expect(
      sampler.observe({
        runId: "run-2",
        now: 1_500,
        items: [{ id: "a", kind: "assistant_message", textLength: 400 }],
      }),
    ).toEqual({ status: "idle" });
    expect(
      sampler.observe({
        runId: "run-2",
        now: 1_600,
        items: [{ id: "a", kind: "assistant_message", textLength: 404 }],
      }),
    ).toEqual({ status: "writing", rate: 2 });
  });

  it("goes idle while a tool runs and when nothing arrives within the live window", () => {
    const sampler = new LiveRateSampler();
    const observe = (
      now: number,
      items: ReadonlyArray<{ id: string; kind: string; textLength: number }>,
    ) => sampler.observe({ runId: "run-1", now, items });
    observe(1_000, []);
    observe(1_100, [{ id: "a", kind: "assistant_message", textLength: 400 }]);
    expect(observe(1_500, [])).toEqual({ status: "idle" });
    expect(observe(1_600, [{ id: "b", kind: "assistant_message", textLength: 80 }])).toMatchObject({
      status: "writing",
    });
    expect(
      observe(1_600 + 2_001, [{ id: "b", kind: "assistant_message", textLength: 80 }]),
    ).toEqual({
      status: "idle",
    });
  });

  it("prunes samples once they leave the rolling window", () => {
    const sampler = new LiveRateSampler();
    sampler.observe({ runId: "run-1", now: 1_000, items: [] });
    sampler.observe({
      runId: "run-1",
      now: 1_100,
      items: [{ id: "a", kind: "assistant_message", textLength: 400 }],
    });
    expect(sampler.samples).toHaveLength(1);
    sampler.observe({
      runId: "run-1",
      now: 3_101,
      items: [{ id: "a", kind: "assistant_message", textLength: 404 }],
    });
    expect(sampler.samples).toEqual([{ start: 1_100, end: 3_101, chars: 4 }]);
  });

  it("reports TTFT only from real item timestamps, never observation time", () => {
    const sampler = new LiveRateSampler();
    expect(
      sampler.observe({
        runId: "run-1",
        now: 5_000,
        items: [{ id: "a", kind: "assistant_message", textLength: 120, startedAt: 1_400 }],
        turnStartedAt: 1_000,
      }),
    ).toEqual({ status: "idle", ttftMs: 400 });

    const unknownItem = new LiveRateSampler();
    expect(
      unknownItem.observe({
        runId: "run-1",
        now: 5_000,
        items: [{ id: "a", kind: "assistant_message", textLength: 120 }],
      }),
    ).not.toHaveProperty("ttftMs");
    expect(
      unknownItem.observe({
        runId: "run-1",
        now: 5_100,
        items: [{ id: "a", kind: "assistant_message", textLength: 124, startedAt: 1_400 }],
      }),
    ).not.toHaveProperty("ttftMs");
  });

  it("remembers the earliest real item start across observations", () => {
    const sampler = new LiveRateSampler();
    expect(
      sampler.observe({
        runId: "run-1",
        now: 5_000,
        items: [],
        turnStartedAt: 1_000,
      }),
    ).toEqual({ status: "waiting" });
    expect(
      sampler.observe({
        runId: "run-1",
        now: 5_100,
        items: [{ id: "a", kind: "assistant_message", textLength: 40, startedAt: 1_450 }],
      }),
    ).toEqual({ status: "writing", rate: 20, ttftMs: 450 });
    expect(
      sampler.observe({
        runId: "run-1",
        now: 5_200,
        items: [{ id: "a", kind: "assistant_message", textLength: 40, startedAt: 1_450 }],
      }),
    ).toMatchObject({ ttftMs: 450 });
  });

  it("measures a steady 400 chars/s stream at 100 tok/s when observed at 1 Hz", () => {
    const sampler = new LiveRateSampler();
    const observe = (now: number) =>
      sampler.observe({
        runId: "run-1",
        now,
        items: [
          { id: "a", kind: "assistant_message", textLength: Math.round(400 * (now / 1_000)) },
        ],
      });
    expect(observe(0)).toEqual({ status: "waiting" });
    for (const now of [1_000, 2_000, 3_000, 4_000, 5_000]) {
      const state = observe(now);
      expect(state.status).toBe("writing");
      if (state.status === "writing") {
        expect(Math.abs(state.rate - 100) / 100).toBeLessThan(0.05);
      }
    }
  });

  it("measures the steady stream with jittery 950-1050 ms observations", () => {
    const sampler = new LiveRateSampler();
    const observe = (now: number) =>
      sampler.observe({
        runId: "run-1",
        now,
        items: [
          { id: "a", kind: "assistant_message", textLength: Math.round(400 * (now / 1_000)) },
        ],
      });
    expect(observe(0)).toEqual({ status: "waiting" });
    for (const now of [1_000, 1_950, 3_000, 4_050, 5_100, 6_050]) {
      const state = observe(now);
      expect(state.status).toBe("writing");
      if (state.status === "writing") {
        expect(Math.abs(state.rate - 100) / 100).toBeLessThan(0.05);
      }
    }
  });

  it("measures the steady stream when observed every 100 ms", () => {
    const sampler = new LiveRateSampler();
    const observe = (now: number) =>
      sampler.observe({
        runId: "run-1",
        now,
        items: [
          { id: "a", kind: "assistant_message", textLength: Math.round(400 * (now / 1_000)) },
        ],
      });
    expect(observe(0)).toEqual({ status: "waiting" });
    for (let now = 100; now <= 2_100; now += 100) {
      const state = observe(now);
      expect(state.status).toBe("writing");
      if (state.status === "writing" && now >= 500) {
        expect(Math.abs(state.rate - 100) / 100).toBeLessThan(0.05);
      }
    }
  });

  it("uses an item's startedAt for the first content inside the observation interval", () => {
    const sampler = new LiveRateSampler();
    expect(sampler.observe({ runId: "run-1", now: 0, items: [] })).toEqual({
      status: "waiting",
    });
    expect(
      sampler.observe({
        runId: "run-1",
        now: 2_000,
        items: [{ id: "a", kind: "assistant_message", textLength: 400, startedAt: 1_000 }],
      }),
    ).toEqual({ status: "writing", rate: 100 });
    expect(
      sampler.observe({
        runId: "run-1",
        now: 3_000,
        items: [{ id: "a", kind: "assistant_message", textLength: 800, startedAt: 1_000 }],
      }),
    ).toEqual({ status: "writing", rate: 100 });
  });

  it("ignores a startedAt from before the observation interval for first content", () => {
    const sampler = new LiveRateSampler();
    sampler.observe({ runId: "run-1", now: 1_000, items: [] });
    expect(
      sampler.observe({
        runId: "run-1",
        now: 2_000,
        items: [{ id: "a", kind: "assistant_message", textLength: 400, startedAt: 500 }],
      }),
    ).toEqual({ status: "writing", rate: 100 });
  });

  it("prorates a long gap between observations to the rolling window", () => {
    const sampler = new LiveRateSampler();
    expect(
      sampler.observe({
        runId: "run-1",
        now: 0,
        items: [{ id: "a", kind: "assistant_message", textLength: 0 }],
      }),
    ).toEqual({ status: "waiting" });
    const state = sampler.observe({
      runId: "run-1",
      now: 10_000,
      items: [{ id: "a", kind: "assistant_message", textLength: 4_000 }],
    });
    expect(state.status).toBe("writing");
    if (state.status === "writing") {
      expect(Math.abs(state.rate - 100) / 100).toBeLessThan(0.05);
    }
  });
});

type TestItemKind = "user_message" | "assistant_message" | "command_execution" | "reasoning";

const v2ThreadId = ThreadId.make("thread-v2");

function run(id: string, ordinal = 1): OrchestrationV2Run {
  return {
    id: RunId.make(id),
    threadId: v2ThreadId,
    ordinal,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    providerThreadId: null,
    userMessageId: MessageId.make(`message-${id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: at(0),
    startedAt: at(0),
    completedAt: at(10_000),
    checkpointId: null,
    contextHandoffId: null,
  };
}

function attempt(id: string, runId: string): OrchestrationV2RunAttempt {
  return {
    id: RunAttemptId.make(id),
    runId: RunId.make(runId),
    attemptOrdinal: 1,
    rootNodeId: NodeId.make("node-root"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: ProviderThreadId.make("provider-thread"),
    providerTurnId: null,
    reason: "initial",
    status: "completed",
    startedAt: at(0),
    completedAt: at(10_000),
  };
}

function providerTurn(input: {
  readonly id: string;
  readonly runAttemptId: string | null;
  readonly ordinal: number;
  readonly status?: OrchestrationV2ProviderTurn["status"];
  readonly startedAt?: number | null;
  readonly completedAt?: number | null;
  readonly outputTokens?: number | undefined;
  readonly usageStatus?: "complete" | "partial" | "unavailable";
  readonly localCommand?: boolean;
  readonly model?: string;
}): OrchestrationV2ProviderTurn {
  const usageStatus = input.usageStatus ?? "complete";
  return {
    id: ProviderTurnId.make(input.id),
    providerThreadId: ProviderThreadId.make("provider-thread"),
    nodeId: NodeId.make("node-root"),
    runAttemptId: input.runAttemptId === null ? null : RunAttemptId.make(input.runAttemptId),
    nativeTurnRef: null,
    ordinal: input.ordinal,
    status: input.status ?? "completed",
    startedAt:
      input.startedAt === undefined ? at(0) : input.startedAt === null ? null : at(input.startedAt),
    completedAt:
      input.completedAt === undefined
        ? at(10_000)
        : input.completedAt === null
          ? null
          : at(input.completedAt),
    model: input.model ?? "claude-sonnet-test",
    turnTokenUsage:
      usageStatus === "complete"
        ? {
            usageScope: "main_agent",
            usageStatus,
            hasSubagents: false,
            inputTokens: 100,
            outputTokens: input.outputTokens ?? 500,
            ...(input.localCommand === true ? { localCommand: true } : {}),
          }
        : {
            usageScope: "main_agent",
            usageStatus,
            hasSubagents: false,
            ...(input.outputTokens === undefined ? {} : { outputTokens: input.outputTokens }),
            ...(input.localCommand === true ? { localCommand: true } : {}),
          },
  };
}

function item(input: {
  readonly id: string;
  readonly runId: string;
  readonly ordinal: number;
  readonly kind: TestItemKind;
  readonly providerTurnId?: string | null;
  readonly startedAt?: number | null;
  readonly completedAt?: number | null;
  readonly deferredWork?: { readonly itemCount: number; readonly lastOrdinal: number };
}): OrchestrationV2TurnItem {
  const base = {
    id: TurnItemId.make(input.id),
    threadId: v2ThreadId,
    runId: RunId.make(input.runId),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: input.providerTurnId == null ? null : ProviderTurnId.make(input.providerTurnId),
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: "completed",
    title: null,
    startedAt:
      input.startedAt === undefined ? null : input.startedAt === null ? null : at(input.startedAt),
    completedAt:
      input.completedAt === undefined
        ? null
        : input.completedAt === null
          ? null
          : at(input.completedAt),
    updatedAt: at(0),
    ...(input.deferredWork === undefined
      ? {}
      : {
          deferredWork: {
            cursor: "cursor",
            itemCount: input.deferredWork.itemCount,
            lastOrdinal: input.deferredWork.lastOrdinal,
          } as NonNullable<OrchestrationV2TurnItem["deferredWork"]>,
        }),
  };
  if (input.kind === "user_message") {
    return {
      ...base,
      type: "user_message",
      messageId: MessageId.make(`message-${input.runId}`),
      inputIntent: "turn_start",
      text: "hello",
      attachments: [],
    } as unknown as OrchestrationV2TurnItem;
  }
  if (input.kind === "assistant_message") {
    return {
      ...base,
      type: "assistant_message",
      messageId: MessageId.make(input.id),
      text: "answer",
      streaming: false,
    } as unknown as OrchestrationV2TurnItem;
  }
  if (input.kind === "reasoning") {
    return {
      ...base,
      type: "reasoning",
      text: "thinking",
      streaming: false,
    } as unknown as OrchestrationV2TurnItem;
  }
  return {
    ...base,
    type: "command_execution",
    input: "ls",
    output: "ok",
  } as unknown as OrchestrationV2TurnItem;
}

function projectionWith(input: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly visibleTurnItems?: ReadonlyArray<
    OrchestrationV2ThreadProjection["visibleTurnItems"][number]
  >;
}): Pick<
  OrchestrationV2ThreadProjection,
  "runs" | "attempts" | "providerTurns" | "turnItems" | "visibleTurnItems"
> {
  return {
    runs: input.runs,
    attempts: input.attempts,
    providerTurns: input.providerTurns,
    turnItems: input.turnItems,
    visibleTurnItems:
      input.visibleTurnItems ??
      input.turnItems.map((turnItem, position) => ({
        position,
        visibility: "local" as const,
        sourceThreadId: v2ThreadId,
        sourceItemId: turnItem.id,
        item: turnItem,
      })),
  };
}

const COMPLETE_HISTORY: TokenMetricsHistoryWindow = {
  hasMoreHistory: false,
  historyCursor: null,
};

describe("selectSettledTurnMetricSample", () => {
  it("selects only root provider turns of the run and matches items by providerTurnId", () => {
    const projection = projectionWith({
      runs: [run("run-1")],
      attempts: [attempt("attempt-1", "run-1")],
      providerTurns: [
        providerTurn({ id: "turn-root", runAttemptId: "attempt-1", ordinal: 1 }),
        providerTurn({
          id: "turn-child",
          runAttemptId: null,
          ordinal: 2,
          outputTokens: 9_999,
        }),
        providerTurn({
          id: "turn-other-run",
          runAttemptId: "attempt-other",
          ordinal: 3,
          outputTokens: 8_888,
        }),
      ],
      turnItems: [
        item({ id: "user", runId: "run-1", ordinal: 1, kind: "user_message" }),
        item({
          id: "reasoning",
          runId: "run-1",
          ordinal: 2,
          kind: "reasoning",
          providerTurnId: "turn-root",
          startedAt: 500,
          completedAt: 1_000,
        }),
        item({
          id: "tool",
          runId: "run-1",
          ordinal: 3,
          kind: "command_execution",
          providerTurnId: "turn-root",
          startedAt: 2_000,
          completedAt: 5_000,
        }),
        item({
          id: "answer",
          runId: "run-1",
          ordinal: 4,
          kind: "assistant_message",
          providerTurnId: "turn-root",
          startedAt: 5_500,
          completedAt: 9_000,
        }),
        item({
          id: "child",
          runId: "run-1",
          ordinal: 5,
          kind: "assistant_message",
          providerTurnId: "turn-child",
          startedAt: 0,
          completedAt: 1,
        }),
      ],
    });
    expect(
      selectSettledTurnMetricSample({
        projection,
        runId: RunId.make("run-1"),
        history: COMPLETE_HISTORY,
      }),
    ).toEqual({
      model: "claude-sonnet-test",
      outputTokens: 500,
      durationMs: 7_000,
      ttftMs: 500,
    });
  });

  it("returns the last derivable root provider turn by ordinal, unaffected by earlier turns", () => {
    const selectWith = (firstOutputTokens: number, firstModel: string) => {
      const projection = projectionWith({
        runs: [run("run-1")],
        attempts: [attempt("attempt-1", "run-1")],
        providerTurns: [
          providerTurn({
            id: "turn-2",
            runAttemptId: "attempt-1",
            ordinal: 2,
            outputTokens: 200,
            startedAt: 6_000,
            completedAt: 8_000,
            model: "later-model",
          }),
          providerTurn({
            id: "turn-1",
            runAttemptId: "attempt-1",
            ordinal: 1,
            outputTokens: firstOutputTokens,
            completedAt: 5_000,
            model: firstModel,
          }),
        ],
        turnItems: [
          item({ id: "user", runId: "run-1", ordinal: 1, kind: "user_message" }),
          item({
            id: "first",
            runId: "run-1",
            ordinal: 2,
            kind: "assistant_message",
            providerTurnId: "turn-1",
            startedAt: 1_000,
            completedAt: 3_000,
          }),
          item({
            id: "second",
            runId: "run-1",
            ordinal: 3,
            kind: "assistant_message",
            providerTurnId: "turn-2",
            startedAt: 7_000,
            completedAt: 8_000,
          }),
        ],
      });
      return selectSettledTurnMetricSample({
        projection,
        runId: RunId.make("run-1"),
        history: COMPLETE_HISTORY,
      });
    };
    const expected = {
      model: "later-model",
      outputTokens: 200,
      durationMs: 2_000,
      ttftMs: 1_000,
    };
    expect(selectWith(300, "claude-sonnet-test")).toEqual(expected);
    expect(selectWith(9_000, "earlier-model")).toEqual(expected);
  });

  it("skips non-completed and local-command turns when picking the last derivable turn", () => {
    const projection = projectionWith({
      runs: [run("run-1")],
      attempts: [attempt("attempt-1", "run-1")],
      providerTurns: [
        providerTurn({
          id: "turn-1",
          runAttemptId: "attempt-1",
          ordinal: 1,
          outputTokens: 300,
          completedAt: 5_000,
          model: "first-model",
        }),
        providerTurn({
          id: "turn-running",
          runAttemptId: "attempt-1",
          ordinal: 2,
          status: "running",
          outputTokens: 999,
        }),
        providerTurn({
          id: "turn-local",
          runAttemptId: "attempt-1",
          ordinal: 3,
          outputTokens: 777,
          localCommand: true,
        }),
      ],
      turnItems: [
        item({ id: "user", runId: "run-1", ordinal: 1, kind: "user_message" }),
        item({
          id: "first",
          runId: "run-1",
          ordinal: 2,
          kind: "assistant_message",
          providerTurnId: "turn-1",
          startedAt: 1_000,
          completedAt: 3_000,
        }),
      ],
    });
    expect(
      selectSettledTurnMetricSample({
        projection,
        runId: RunId.make("run-1"),
        history: COMPLETE_HISTORY,
      }),
    ).toEqual({
      model: "first-model",
      outputTokens: 300,
      durationMs: 5_000,
      ttftMs: 1_000,
    });
  });

  it("returns the last derivable turn's own fields and omits missing ones", () => {
    const partial = projectionWith({
      runs: [run("run-1")],
      attempts: [attempt("attempt-1", "run-1")],
      providerTurns: [
        providerTurn({ id: "turn-1", runAttemptId: "attempt-1", ordinal: 1, outputTokens: 300 }),
        providerTurn({
          id: "turn-2",
          runAttemptId: "attempt-1",
          ordinal: 2,
          outputTokens: undefined,
          usageStatus: "partial",
          startedAt: 6_000,
          completedAt: 8_000,
        }),
      ],
      turnItems: [
        item({ id: "user", runId: "run-1", ordinal: 1, kind: "user_message" }),
        item({
          id: "first",
          runId: "run-1",
          ordinal: 2,
          kind: "assistant_message",
          providerTurnId: "turn-1",
          startedAt: 1_000,
          completedAt: 3_000,
        }),
        item({
          id: "second",
          runId: "run-1",
          ordinal: 3,
          kind: "assistant_message",
          providerTurnId: "turn-2",
          startedAt: 7_000,
          completedAt: 8_000,
        }),
      ],
    });
    const sample = selectSettledTurnMetricSample({
      projection: partial,
      runId: RunId.make("run-1"),
      history: COMPLETE_HISTORY,
    });
    expect(sample).toEqual({ model: "claude-sonnet-test", durationMs: 2_000, ttftMs: 1_000 });
    expect(sample).not.toHaveProperty("outputTokens");
  });

  it("returns null when the projection history is incomplete for the run", () => {
    const base = projectionWith({
      runs: [run("run-1")],
      attempts: [attempt("attempt-1", "run-1")],
      providerTurns: [providerTurn({ id: "turn-1", runAttemptId: "attempt-1", ordinal: 1 })],
      turnItems: [
        item({ id: "user", runId: "run-1", ordinal: 10, kind: "user_message" }),
        item({
          id: "first",
          runId: "run-1",
          ordinal: 11,
          kind: "assistant_message",
          providerTurnId: "turn-1",
          startedAt: 1_000,
          completedAt: 3_000,
        }),
      ],
    });
    const select = (history: TokenMetricsHistoryWindow, projection = base) =>
      selectSettledTurnMetricSample({
        projection,
        runId: RunId.make("run-1"),
        history,
      });

    expect(
      select({
        hasMoreHistory: true,
        historyCursor: "older",
        topSeam: { ordinal: 10 },
      }),
    ).not.toBeNull();

    // The run began before the loaded window: its opening row is missing.
    const withoutOpening = projectionWith({
      runs: [run("run-1")],
      attempts: [attempt("attempt-1", "run-1")],
      providerTurns: [providerTurn({ id: "turn-1", runAttemptId: "attempt-1", ordinal: 1 })],
      turnItems: [
        item({
          id: "first",
          runId: "run-1",
          ordinal: 11,
          kind: "assistant_message",
          providerTurnId: "turn-1",
          startedAt: 1_000,
          completedAt: 3_000,
        }),
      ],
    });
    expect(
      select(
        { hasMoreHistory: true, historyCursor: "older", topSeam: { ordinal: 10 } },
        withoutOpening,
      ),
    ).toBeNull();

    // A gap straddles the run's loaded rows.
    expect(
      select({
        hasMoreHistory: false,
        historyCursor: null,
        gaps: [{ afterOrdinal: 10, ordinal: 12 }],
      }),
    ).toBeNull();
    // A gap entirely before the run does not affect it.
    expect(
      select({
        hasMoreHistory: false,
        historyCursor: null,
        gaps: [{ afterOrdinal: 1, ordinal: 9 }],
      }),
    ).not.toBeNull();

    // Hidden deferred work rows mean the run's items are incomplete.
    const deferred = projectionWith({
      runs: [run("run-1")],
      attempts: [attempt("attempt-1", "run-1")],
      providerTurns: [providerTurn({ id: "turn-1", runAttemptId: "attempt-1", ordinal: 1 })],
      turnItems: [
        item({ id: "user", runId: "run-1", ordinal: 10, kind: "user_message" }),
        item({
          id: "first",
          runId: "run-1",
          ordinal: 11,
          kind: "command_execution",
          providerTurnId: "turn-1",
          startedAt: 1_000,
          completedAt: 3_000,
          deferredWork: { itemCount: 4, lastOrdinal: 20 },
        }),
      ],
    });
    expect(select(COMPLETE_HISTORY, deferred)).toBeNull();
  });

  it("returns null for a run with no completed non-local root provider turn", () => {
    const projection = projectionWith({
      runs: [run("run-1")],
      attempts: [attempt("attempt-1", "run-1")],
      providerTurns: [
        providerTurn({
          id: "turn-running",
          runAttemptId: "attempt-1",
          ordinal: 1,
          status: "running",
        }),
        providerTurn({
          id: "turn-local",
          runAttemptId: "attempt-1",
          ordinal: 2,
          localCommand: true,
        }),
      ],
      turnItems: [item({ id: "user", runId: "run-1", ordinal: 1, kind: "user_message" })],
    });
    expect(
      selectSettledTurnMetricSample({
        projection,
        runId: RunId.make("run-1"),
        history: COMPLETE_HISTORY,
      }),
    ).toBeNull();
  });
});

const ENVIRONMENT_ID = EnvironmentId.make("environment-token-metrics");
const THREAD_ID = ThreadId.make("thread-token-metrics");
const TARGET = new PrimaryConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Token metrics environment",
  httpBaseUrl: "https://token-metrics.example.test",
  wsBaseUrl: "wss://token-metrics.example.test",
});

function report(requests: number): TokenMetricsReport {
  return {
    session: { ...emptyAggregate(), requests },
    lifetime: emptyAggregate(),
    lifetimeSince: null,
    last: null,
  };
}

const makeAtomsHarness = Effect.fn("TestTokenMetricsAtoms.makeHarness")(function* (
  client: WsRpcProtocolClient,
) {
  const session: RpcSession = {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: () => Stream.never,
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
      attempt: 1,
      generation: 1,
    }),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
  );
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  return {
    atoms: createTokenMetricsEnvironmentAtoms(runtime),
    registry,
    target: { environmentId: ENVIRONMENT_ID, input: { threadId: THREAD_ID } },
  };
});

describe("createTokenMetricsEnvironmentAtoms", () => {
  it.effect("fetches the report only when read and refreshes it on demand", () =>
    Effect.gen(function* () {
      let reads = 0;
      const inputs: TokenMetricsReportInput[] = [];
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.getTokenMetrics]: (input: TokenMetricsReportInput) =>
          Effect.sync(() => {
            reads += 1;
            inputs.push(input);
            return report(reads);
          }),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry, target } = yield* makeAtomsHarness(client);
      const query = atoms.report(target);
      expect(reads).toBe(0);

      const first = yield* Effect.promise(() => executeAtomQuery(registry, query));
      expect(first._tag).toBe("Success");
      expect(reads).toBe(1);
      expect(inputs).toEqual([{ threadId: THREAD_ID }]);
      if (first._tag === "Success") expect(first.value.session.requests).toBe(1);

      const refreshed = yield* Effect.promise(() =>
        executeAtomQuery(registry, query, { refresh: true }),
      );
      expect(refreshed._tag).toBe("Success");
      expect(reads).toBe(2);
      if (refreshed._tag === "Success") expect(refreshed.value.session.requests).toBe(2);
    }),
  );

  it.effect("surfaces an older server without the RPC as unavailable", () =>
    Effect.gen(function* () {
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.getTokenMetrics]: () =>
          Effect.die(`Unknown request tag: ${ORCHESTRATION_V2_WS_METHODS.getTokenMetrics}`),
        [ORCHESTRATION_V2_WS_METHODS.resetTokenMetrics]: () =>
          Effect.die(`Unknown request tag: ${ORCHESTRATION_V2_WS_METHODS.resetTokenMetrics}`),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry, target } = yield* makeAtomsHarness(client);
      expect(atoms.reset.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
      const read = yield* Effect.promise(() => executeAtomQuery(registry, atoms.report(target)));
      expect(read._tag).toBe("Failure");
      if (read._tag === "Failure") {
        expect(squashAtomCommandFailure(read)).toBeInstanceOf(EnvironmentRpcUnavailableError);
      }
    }),
  );

  it.effect("refreshes a mounted report through the helper", () =>
    Effect.gen(function* () {
      let reads = 0;
      const client = {
        [ORCHESTRATION_V2_WS_METHODS.getTokenMetrics]: () =>
          Effect.sync(() => {
            reads += 1;
            return report(reads);
          }),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry, target } = yield* makeAtomsHarness(client);
      const query = atoms.report(target);
      const refreshed = yield* Deferred.make<void>();
      const unsubscribe = registry.subscribe(
        query,
        (result) => {
          if (
            AsyncResult.isSuccess(result) &&
            !result.waiting &&
            result.value.session.requests === 2
          ) {
            Deferred.doneUnsafe(refreshed, Exit.void);
          }
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => unsubscribe()));
      registry.mount(query);
      const initial = yield* Effect.promise(() => executeAtomQuery(registry, query));
      expect(initial._tag).toBe("Success");
      expect(reads).toBe(1);
      atoms.refresh(registry, target);
      yield* Deferred.await(refreshed);
      expect(reads).toBeGreaterThanOrEqual(2);
    }),
  );
});
