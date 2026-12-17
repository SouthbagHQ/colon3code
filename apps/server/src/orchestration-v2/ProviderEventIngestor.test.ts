import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TokenMetricsError,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as TokenMetrics from "./TokenMetrics.ts";

const threadId = ThreadId.make("thread:ingest-plan");
const instanceId = ProviderInstanceId.make("acp");
const originRunId = RunId.make("run:ingest-plan:origin");
const laterRunId = RunId.make("run:ingest-plan:later");

const plan: OrchestrationV2PlanArtifact = {
  id: PlanId.make("plan:ingest-plan"),
  threadId,
  runId: originRunId,
  nodeId: NodeId.make("node:ingest-plan"),
  status: "active",
  kind: "todo_list",
  steps: [{ id: "1", text: "Count to three", status: "running" }],
};

const makeLayer = <E = never>(customTokenMetrics?: Layer.Layer<TokenMetrics.TokenMetrics, E>) => {
  const database = SqlitePersistence.layerMemory;
  const tokenMetricsLayer = customTokenMetrics ?? TokenMetrics.layer.pipe(Layer.provide(database));
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provide(database));
  const git = GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingest-plan-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return ProviderEventIngestor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        stores,
        EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database))),
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
        ProviderInstanceRegistry.layerEmpty,
        tokenMetricsLayer,
      ).pipe(Layer.provideMerge(git)),
    ),
  );
};

const layer = makeLayer();

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

const createThread = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:ingest-plan"),
          title: "Plan",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          branchPullRequest: null,
          activeOrderKey: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      },
    ],
  });
});

const metricsDriver = ProviderDriverKind.make("acp");
const metricsSessionId = ProviderSessionId.make("provider-session:ingest-metrics");
const metricsThreadId = ThreadId.make("thread:ingest-metrics");
const metricsRunId = RunId.make("run:ingest-metrics");
const metricsAttemptId = RunAttemptId.make("attempt:ingest-metrics:1");
const metricsProviderThreadId = ProviderThreadId.make("provider-thread:ingest-metrics");
const metricsProviderTurnId = ProviderTurnId.make("provider-turn:ingest-metrics");
const childProviderTurnId = ProviderTurnId.make("provider-turn:ingest-metrics:child");
const metricsNodeId = NodeId.make("node:ingest-metrics");
const metricsStart = DateTime.makeUnsafe("2026-12-17T10:00:00.000Z");
const metricsEnd = DateTime.makeUnsafe("2026-12-17T10:00:10.000Z");

const seedMetricsRun = Effect.gen(function* () {
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const eventId = () => idAllocator.allocate.event({ threadId: metricsThreadId });
  const run: OrchestrationV2Run = {
    id: metricsRunId,
    threadId: metricsThreadId,
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "run-model" },
    providerThreadId: metricsProviderThreadId,
    userMessageId: MessageId.make("message:ingest-metrics"),
    rootNodeId: metricsNodeId,
    activeAttemptId: metricsAttemptId,
    status: "running",
    requestedAt: metricsStart,
    startedAt: metricsStart,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const attempt: OrchestrationV2RunAttempt = {
    id: metricsAttemptId,
    runId: metricsRunId,
    attemptOrdinal: 1,
    rootNodeId: metricsNodeId,
    providerInstanceId: instanceId,
    providerThreadId: metricsProviderThreadId,
    providerTurnId: metricsProviderTurnId,
    reason: "initial",
    status: "running",
    startedAt: metricsStart,
    completedAt: null,
  };
  const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
    {
      id: yield* eventId(),
      type: "thread.created",
      threadId: metricsThreadId,
      occurredAt: metricsStart,
      payload: {
        createdBy: "user",
        creationSource: "web",
        id: metricsThreadId,
        projectId: ProjectId.make("project:ingest-metrics"),
        title: "Metrics",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "thread-model" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        branchPullRequest: null,
        activeOrderKey: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: metricsThreadId,
        },
        forkedFrom: null,
        createdAt: metricsStart,
        updatedAt: metricsStart,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
    },
    {
      id: yield* eventId(),
      type: "run.created",
      threadId: metricsThreadId,
      runId: metricsRunId,
      nodeId: metricsNodeId,
      occurredAt: metricsStart,
      payload: run,
    },
    {
      id: yield* eventId(),
      type: "run-attempt.created",
      threadId: metricsThreadId,
      runId: metricsRunId,
      nodeId: metricsNodeId,
      occurredAt: metricsStart,
      payload: attempt,
    },
  ];
  yield* eventSink.write({ events });
});

const ingestMetricsEvent = (event: ProviderAdapter.ProviderAdapterEvent) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    return yield* ingestor.ingestNormalized({
      providerSessionId: metricsSessionId,
      providerInstanceId: instanceId,
      threadId: metricsThreadId,
      runId: metricsRunId,
      nodeId: metricsNodeId,
      event,
    });
  });

const turnItemEvent = (
  turnItem: OrchestrationV2TurnItem,
): ProviderAdapter.ProviderAdapterEvent => ({
  type: "turn_item.updated",
  driver: metricsDriver,
  turnItem,
});

const turnUpdatedEvent = (
  providerTurn: OrchestrationV2ProviderTurn,
): ProviderAdapter.ProviderAdapterEvent => ({
  type: "provider_turn.updated",
  driver: metricsDriver,
  providerTurn,
});

const itemBase = (input: {
  readonly id: string;
  readonly ordinal: number;
  readonly status: OrchestrationV2TurnItem["status"];
  readonly providerTurnId?: ProviderTurnId;
  readonly startedAt: DateTime.Utc;
  readonly completedAt: DateTime.Utc | null;
}) => ({
  id: TurnItemId.make(input.id),
  threadId: metricsThreadId,
  runId: metricsRunId,
  nodeId: metricsNodeId,
  providerThreadId: metricsProviderThreadId,
  providerTurnId: input.providerTurnId ?? metricsProviderTurnId,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: input.ordinal,
  status: input.status,
  title: null,
  startedAt: input.startedAt,
  completedAt: input.completedAt,
  updatedAt: input.completedAt ?? input.startedAt,
});

const assistantItem: OrchestrationV2TurnItem = {
  ...itemBase({
    id: "item:ingest-metrics:assistant",
    ordinal: 1,
    status: "completed",
    startedAt: DateTime.makeUnsafe("2026-12-17T10:00:01.000Z"),
    completedAt: DateTime.makeUnsafe("2026-12-17T10:00:02.000Z"),
  }),
  type: "assistant_message",
  messageId: MessageId.make("message:ingest-metrics:assistant"),
  text: "Done.",
  streaming: false,
};

const toolItem: OrchestrationV2TurnItem = {
  ...itemBase({
    id: "item:ingest-metrics:tool",
    ordinal: 2,
    status: "completed",
    startedAt: DateTime.makeUnsafe("2026-12-17T10:00:03.000Z"),
    completedAt: DateTime.makeUnsafe("2026-12-17T10:00:06.000Z"),
  }),
  type: "command_execution",
  input: "make test",
};

const otherTurnToolItem: OrchestrationV2TurnItem = {
  ...itemBase({
    id: "item:ingest-metrics:other-turn-tool",
    ordinal: 3,
    status: "completed",
    providerTurnId: childProviderTurnId,
    startedAt: DateTime.makeUnsafe("2026-12-17T10:00:07.000Z"),
    completedAt: DateTime.makeUnsafe("2026-12-17T10:00:09.000Z"),
  }),
  type: "command_execution",
  input: "make build",
};

const completeUsage: Extract<TurnTokenUsage, { readonly usageStatus: "complete" }> = {
  usageScope: "main_agent",
  hasSubagents: false,
  usageStatus: "complete",
  inputTokens: 100,
  outputTokens: 40,
};

const rootTurnBase: OrchestrationV2ProviderTurn = {
  id: metricsProviderTurnId,
  providerThreadId: metricsProviderThreadId,
  nodeId: metricsNodeId,
  runAttemptId: metricsAttemptId,
  nativeTurnRef: null,
  ordinal: 1,
  status: "completed",
  startedAt: metricsStart,
  completedAt: metricsEnd,
};

const completedRootTurn = (input?: {
  readonly turnTokenUsage?: OrchestrationV2ProviderTurn["turnTokenUsage"];
}): OrchestrationV2ProviderTurn => ({
  ...rootTurnBase,
  ...(input?.turnTokenUsage === undefined ? {} : { turnTokenUsage: input.turnTokenUsage }),
});

describe("ProviderEventIngestor plan updates", () => {
  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor token metrics", () => {
  it.effect("records one sample for a completed root turn with tool time excluded", () =>
    Effect.gen(function* () {
      yield* seedMetricsRun;
      yield* ingestMetricsEvent(turnItemEvent(assistantItem));
      yield* ingestMetricsEvent(turnItemEvent(toolItem));
      yield* ingestMetricsEvent(turnItemEvent(otherTurnToolItem));
      yield* ingestMetricsEvent(
        turnUpdatedEvent(completedRootTurn({ turnTokenUsage: completeUsage })),
      );

      const metrics = yield* TokenMetrics.TokenMetrics;
      const report = yield* metrics.read(metricsThreadId);
      assert.deepEqual(report.session, {
        requests: 1,
        outputTokens: 40,
        durationMs: 7_000,
        throughputSamples: 1,
        ttftMs: 1_000,
        ttftSamples: 1,
        models: {
          "run-model": {
            requests: 1,
            outputTokens: 40,
            durationMs: 7_000,
            throughputSamples: 1,
            ttftMs: 1_000,
            ttftSamples: 1,
          },
        },
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("counts replayed terminal events once and picks up late usage", () =>
    Effect.gen(function* () {
      yield* seedMetricsRun;
      yield* ingestMetricsEvent(turnItemEvent(assistantItem));
      yield* ingestMetricsEvent(turnItemEvent(toolItem));
      yield* ingestMetricsEvent(turnUpdatedEvent(completedRootTurn()));

      const metrics = yield* TokenMetrics.TokenMetrics;
      const beforeUsage = yield* metrics.read(metricsThreadId);
      assert.equal(beforeUsage.session.requests, 1);
      assert.equal(beforeUsage.session.outputTokens, 0);
      assert.isUndefined(beforeUsage.last?.outputTokens);

      const withUsage = turnUpdatedEvent(completedRootTurn({ turnTokenUsage: completeUsage }));
      yield* ingestMetricsEvent(withUsage);
      yield* ingestMetricsEvent(withUsage);

      const report = yield* metrics.read(metricsThreadId);
      assert.equal(report.session.requests, 1);
      assert.equal(report.session.outputTokens, 40);
      assert.equal(report.last?.outputTokens, 40);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("records nothing for interrupted turns and child turns", () =>
    Effect.gen(function* () {
      yield* seedMetricsRun;
      yield* ingestMetricsEvent(
        turnUpdatedEvent({
          ...rootTurnBase,
          status: "interrupted",
          turnTokenUsage: completeUsage,
        }),
      );
      yield* ingestMetricsEvent(
        turnUpdatedEvent({
          ...rootTurnBase,
          id: childProviderTurnId,
          ordinal: 2,
          runAttemptId: null,
          turnTokenUsage: completeUsage,
        }),
      );

      const metrics = yield* TokenMetrics.TokenMetrics;
      const report = yield* metrics.read(metricsThreadId);
      assert.equal(report.session.requests, 0);
      assert.isNull(report.last);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps ingesting when token metrics recording fails", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const failingMetrics = Layer.effect(
        TokenMetrics.TokenMetrics,
        Effect.map(Effect.service(TokenMetrics.TokenMetrics), (real) =>
          TokenMetrics.TokenMetrics.of({
            ...real,
            readTurnMetricSource: () => Effect.succeed({ fallbackModel: "run-model", items: [] }),
            record: () =>
              Ref.updateAndGet(attempts, (count) => count + 1).pipe(
                Effect.andThen(
                  Effect.fail(new TokenMetricsError({ message: "metrics store unavailable." })),
                ),
              ),
          }),
        ),
      );

      const testLayer = makeLayer(
        failingMetrics.pipe(
          Layer.provide(TokenMetrics.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
        ),
      );
      yield* Effect.gen(function* () {
        yield* seedMetricsRun;
        const stored = yield* ingestMetricsEvent(
          turnUpdatedEvent(completedRootTurn({ turnTokenUsage: completeUsage })),
        );
        assert.equal(stored.length, 1);
      }).pipe(Effect.provide(testLayer));

      assert.equal(yield* Ref.get(attempts), 1);
    }),
  );

  it.effect("lets interruption propagate out of token metrics recording", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const interruptedMetrics = Layer.effect(
        TokenMetrics.TokenMetrics,
        Effect.map(Effect.service(TokenMetrics.TokenMetrics), (real) =>
          TokenMetrics.TokenMetrics.of({
            ...real,
            readTurnMetricSource: () => Effect.succeed({ fallbackModel: "run-model", items: [] }),
            record: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
          }),
        ),
      );

      const testLayer = makeLayer(
        interruptedMetrics.pipe(
          Layer.provide(TokenMetrics.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
        ),
      );
      yield* Effect.gen(function* () {
        yield* seedMetricsRun;
        const recording = yield* ingestMetricsEvent(
          turnUpdatedEvent(completedRootTurn({ turnTokenUsage: completeUsage })),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(recording);
        assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(recording)));
      }).pipe(Effect.provide(testLayer));
    }),
  );
});
