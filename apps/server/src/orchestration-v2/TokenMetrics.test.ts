import { assert, describe, it } from "@effect/vitest";
import {
  ProviderTurnId,
  ThreadId,
  TokenMetricsError,
  type TokenMetricsReport,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as TokenMetrics from "./TokenMetrics.ts";

const metricsService = Effect.service(TokenMetrics.TokenMetrics).pipe(
  Effect.provide(TokenMetrics.layer),
);
const layerTest = SqlitePersistence.layerMemory;

const at = (iso: string): DateTime.Utc => DateTime.makeUnsafe(iso);
const thread = (id: string) => ThreadId.make(id);

const recordTurn = (
  metrics: TokenMetrics.TokenMetrics["Service"],
  input: {
    readonly providerTurnId: string;
    readonly threadId: ThreadId;
    readonly completedAt: DateTime.Utc;
    readonly model: string;
    readonly outputTokens?: number;
    readonly durationMs?: number;
    readonly ttftMs?: number;
  },
) =>
  metrics.record({
    providerTurnId: ProviderTurnId.make(input.providerTurnId),
    threadId: input.threadId,
    completedAt: input.completedAt,
    sample: {
      model: input.model,
      ...(input.outputTokens === undefined ? {} : { outputTokens: input.outputTokens }),
      ...(input.durationMs === undefined ? {} : { durationMs: input.durationMs }),
      ...(input.ttftMs === undefined ? {} : { ttftMs: input.ttftMs }),
    },
  });

const seedThread = (threadId: ThreadId, options?: { readonly deletedAt?: string }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const timestamp = "2026-12-17T09:00:00.000Z";
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, deleted_at, payload_json
      ) VALUES (
        ${threadId}, 'project:token-metrics', ${threadId}, 'codex', 'full-access', 'default',
        ${timestamp}, ${timestamp}, ${options?.deletedAt ?? null}, '{}'
      )
    `;
  });

const lastIso = (report: TokenMetricsReport) =>
  report.last === null ? null : DateTime.formatIso(report.last.completedAt);
const sinceIso = (report: TokenMetricsReport) =>
  report.lifetimeSince === null ? null : DateTime.formatIso(report.lifetimeSince);

describe("TokenMetrics", () => {
  it.effect("records a provider turn once and keeps samples without a thread foreign key", () =>
    Effect.gen(function* () {
      const metrics = yield* metricsService;
      const sql = yield* SqlClient.SqlClient;
      const threadId = thread("thread:duplicate");
      const turn = {
        providerTurnId: "turn:duplicate",
        threadId,
        completedAt: at("2026-12-17T10:00:00.000Z"),
        model: "model-a",
        outputTokens: 120,
        durationMs: 1_500,
        ttftMs: 250,
      };

      yield* recordTurn(metrics, turn);
      yield* recordTurn(metrics, turn);

      const report = yield* metrics.read(threadId);
      assert.deepEqual(report.session, {
        requests: 1,
        outputTokens: 120,
        durationMs: 1_500,
        throughputSamples: 1,
        ttftMs: 250,
        ttftSamples: 1,
        models: {
          "model-a": {
            requests: 1,
            outputTokens: 120,
            durationMs: 1_500,
            throughputSamples: 1,
            ttftMs: 250,
            ttftSamples: 1,
          },
        },
      });
      assert.deepEqual(report.lifetime, report.session);
      assert.equal(sinceIso(report), "2026-12-17T10:00:00.000Z");
      assert.equal(lastIso(report), "2026-12-17T10:00:00.000Z");
      assert.equal(report.last?.model, "model-a");
      assert.deepEqual(
        yield* sql`PRAGMA foreign_key_list(orchestration_v2_token_metrics_samples)`,
        [],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "sums tokens and duration only for throughput rows while ttft counts every present value",
    () =>
      Effect.gen(function* () {
        const metrics = yield* metricsService;
        const threadId = thread("thread:weights");

        yield* recordTurn(metrics, {
          providerTurnId: "turn:w1",
          threadId,
          completedAt: at("2026-12-17T10:00:00.000Z"),
          model: "alpha",
          outputTokens: 300,
          durationMs: 1_000,
          ttftMs: 200,
        });
        yield* recordTurn(metrics, {
          providerTurnId: "turn:w2",
          threadId,
          completedAt: at("2026-12-17T10:01:00.000Z"),
          model: "alpha",
          outputTokens: 100,
          ttftMs: 50,
        });
        yield* recordTurn(metrics, {
          providerTurnId: "turn:w3",
          threadId,
          completedAt: at("2026-12-17T10:02:00.000Z"),
          model: "beta",
          durationMs: 500,
        });
        yield* recordTurn(metrics, {
          providerTurnId: "turn:w4",
          threadId,
          completedAt: at("2026-12-17T10:03:00.000Z"),
          model: "beta",
          outputTokens: 50,
          durationMs: 500,
          ttftMs: 0,
        });
        yield* recordTurn(metrics, {
          providerTurnId: "turn:w5",
          threadId,
          completedAt: at("2026-12-17T10:04:00.000Z"),
          model: "beta",
          outputTokens: 0,
          durationMs: 1_000,
        });

        const report = yield* metrics.read(threadId);
        assert.deepEqual(report.session, {
          requests: 5,
          outputTokens: 350,
          durationMs: 1_500,
          throughputSamples: 2,
          ttftMs: 250,
          ttftSamples: 3,
          models: {
            alpha: {
              requests: 2,
              outputTokens: 300,
              durationMs: 1_000,
              throughputSamples: 1,
              ttftMs: 250,
              ttftSamples: 2,
            },
            beta: {
              requests: 3,
              outputTokens: 50,
              durationMs: 500,
              throughputSamples: 1,
              ttftMs: 0,
              ttftSamples: 1,
            },
          },
        });
        assert.equal(report.last?.model, "beta");
        assert.equal(report.last?.outputTokens, 0);
        assert.equal(report.last?.durationMs, 1_000);
        assert.isUndefined(report.last?.ttftMs);
        assert.equal(lastIso(report), "2026-12-17T10:04:00.000Z");
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps per-thread sessions and last separate while lifetime spans every thread", () =>
    Effect.gen(function* () {
      const metrics = yield* metricsService;
      const first = thread("thread:first");
      const second = thread("thread:second");

      yield* recordTurn(metrics, {
        providerTurnId: "turn:first-1",
        threadId: first,
        completedAt: at("2026-12-17T10:00:00.000Z"),
        model: "x",
        outputTokens: 100,
        durationMs: 1_000,
        ttftMs: 100,
      });
      yield* recordTurn(metrics, {
        providerTurnId: "turn:first-2",
        threadId: first,
        completedAt: at("2026-12-17T10:02:00.000Z"),
        model: "y",
        outputTokens: 200,
        durationMs: 2_000,
      });
      yield* recordTurn(metrics, {
        providerTurnId: "turn:second-1",
        threadId: second,
        completedAt: at("2026-12-17T10:03:00.000Z"),
        model: "x",
        outputTokens: 50,
        durationMs: 500,
      });

      const firstReport = yield* metrics.read(first);
      assert.equal(firstReport.session.requests, 2);
      assert.equal(firstReport.session.outputTokens, 300);
      assert.equal(firstReport.session.durationMs, 3_000);
      assert.deepEqual(firstReport.session.models, {
        x: {
          requests: 1,
          outputTokens: 100,
          durationMs: 1_000,
          throughputSamples: 1,
          ttftMs: 100,
          ttftSamples: 1,
        },
        y: {
          requests: 1,
          outputTokens: 200,
          durationMs: 2_000,
          throughputSamples: 1,
          ttftMs: 0,
          ttftSamples: 0,
        },
      });
      assert.equal(firstReport.last?.model, "y");
      assert.equal(lastIso(firstReport), "2026-12-17T10:02:00.000Z");
      assert.equal(firstReport.lifetime.requests, 3);
      assert.equal(firstReport.lifetime.outputTokens, 350);
      assert.equal(firstReport.lifetime.durationMs, 3_500);
      assert.equal(firstReport.lifetime.models.x?.requests, 2);
      assert.equal(firstReport.lifetime.models.y?.requests, 1);
      assert.equal(sinceIso(firstReport), "2026-12-17T10:00:00.000Z");

      const secondReport = yield* metrics.read(second);
      assert.equal(secondReport.session.requests, 1);
      assert.equal(secondReport.session.outputTokens, 50);
      assert.equal(secondReport.last?.model, "x");
      assert.equal(lastIso(secondReport), "2026-12-17T10:03:00.000Z");
      assert.equal(secondReport.lifetime.requests, 3);
      assert.equal(sinceIso(secondReport), "2026-12-17T10:00:00.000Z");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "keeps lifetime rows after a session reset while hiding session and last at the cutoff",
    () =>
      Effect.gen(function* () {
        const metrics = yield* metricsService;
        const threadId = thread("thread:session-reset");
        yield* seedThread(threadId);

        yield* recordTurn(metrics, {
          providerTurnId: "turn:reset-1",
          threadId,
          completedAt: at("2026-12-17T10:00:00.000Z"),
          model: "alpha",
          outputTokens: 100,
          durationMs: 1_000,
          ttftMs: 100,
        });
        yield* TestClock.setTime(Date.parse("2026-12-17T10:01:00.000Z"));
        yield* metrics.reset({ scope: "session", threadId });
        yield* recordTurn(metrics, {
          providerTurnId: "turn:reset-cutoff",
          threadId,
          completedAt: at("2026-12-17T10:01:00.000Z"),
          model: "beta",
          outputTokens: 50,
          durationMs: 500,
        });
        yield* recordTurn(metrics, {
          providerTurnId: "turn:reset-2",
          threadId,
          completedAt: at("2026-12-17T10:02:00.000Z"),
          model: "alpha",
          outputTokens: 200,
          durationMs: 2_000,
        });

        const report = yield* metrics.read(threadId);
        assert.equal(report.session.requests, 1);
        assert.equal(report.session.outputTokens, 200);
        assert.equal(report.session.durationMs, 2_000);
        assert.deepEqual(Object.keys(report.session.models), ["alpha"]);
        assert.equal(report.last?.model, "alpha");
        assert.equal(lastIso(report), "2026-12-17T10:02:00.000Z");
        assert.equal(report.lifetime.requests, 3);
        assert.equal(report.lifetime.outputTokens, 350);
        assert.equal(report.lifetime.durationMs, 3_500);
        assert.deepEqual(Object.keys(report.lifetime.models).toSorted(), ["alpha", "beta"]);
        assert.equal(sinceIso(report), "2026-12-17T10:00:00.000Z");
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "clears session and lifetime for every thread on an all reset and keeps later rows",
    () =>
      Effect.gen(function* () {
        const metrics = yield* metricsService;
        const first = thread("thread:all-reset-first");
        const second = thread("thread:all-reset-second");

        yield* recordTurn(metrics, {
          providerTurnId: "turn:all-reset-1",
          threadId: first,
          completedAt: at("2026-12-17T10:00:00.000Z"),
          model: "x",
          outputTokens: 100,
          durationMs: 1_000,
        });
        yield* recordTurn(metrics, {
          providerTurnId: "turn:all-reset-2",
          threadId: second,
          completedAt: at("2026-12-17T10:01:00.000Z"),
          model: "y",
          outputTokens: 50,
          durationMs: 500,
        });
        yield* TestClock.setTime(Date.parse("2026-12-17T10:02:00.000Z"));
        yield* metrics.reset({ scope: "all", threadId: first });
        yield* recordTurn(metrics, {
          providerTurnId: "turn:all-reset-cutoff",
          threadId: first,
          completedAt: at("2026-12-17T10:02:00.000Z"),
          model: "x",
          outputTokens: 10,
          durationMs: 100,
        });

        for (const threadId of [first, second]) {
          const cleared = yield* metrics.read(threadId);
          assert.equal(cleared.session.requests, 0);
          assert.equal(cleared.lifetime.requests, 0);
          assert.deepEqual(cleared.session.models, {});
          assert.deepEqual(cleared.lifetime.models, {});
          assert.isNull(cleared.lifetimeSince);
          assert.isNull(cleared.last);
        }

        yield* recordTurn(metrics, {
          providerTurnId: "turn:all-reset-3",
          threadId: first,
          completedAt: at("2026-12-17T10:03:00.000Z"),
          model: "z",
          outputTokens: 300,
          durationMs: 3_000,
          ttftMs: 30,
        });
        yield* recordTurn(metrics, {
          providerTurnId: "turn:all-reset-4",
          threadId: second,
          completedAt: at("2026-12-17T10:04:00.000Z"),
          model: "z",
          outputTokens: 400,
          durationMs: 4_000,
        });

        const firstReport = yield* metrics.read(first);
        assert.equal(firstReport.session.requests, 1);
        assert.equal(firstReport.session.models.z?.requests, 1);
        assert.equal(lastIso(firstReport), "2026-12-17T10:03:00.000Z");
        assert.equal(firstReport.lifetime.requests, 2);
        assert.equal(firstReport.lifetime.outputTokens, 700);
        assert.equal(firstReport.lifetime.durationMs, 7_000);
        assert.equal(sinceIso(firstReport), "2026-12-17T10:03:00.000Z");

        const secondReport = yield* metrics.read(second);
        assert.equal(secondReport.session.requests, 1);
        assert.equal(lastIso(secondReport), "2026-12-17T10:04:00.000Z");
        assert.equal(secondReport.lifetime.requests, 2);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps a thread id of all from sharing the global reset scope", () =>
    Effect.gen(function* () {
      const metrics = yield* metricsService;
      const allThread = thread("all");
      const other = thread("thread:not-all");
      yield* seedThread(allThread);

      yield* recordTurn(metrics, {
        providerTurnId: "turn:collision-a0",
        threadId: allThread,
        completedAt: at("2026-12-17T10:00:00.000Z"),
        model: "x",
        outputTokens: 10,
        durationMs: 100,
      });
      yield* recordTurn(metrics, {
        providerTurnId: "turn:collision-b0",
        threadId: other,
        completedAt: at("2026-12-17T10:00:00.000Z"),
        model: "x",
        outputTokens: 20,
        durationMs: 200,
      });
      yield* TestClock.setTime(Date.parse("2026-12-17T10:01:00.000Z"));
      yield* metrics.reset({ scope: "session", threadId: allThread });
      yield* recordTurn(metrics, {
        providerTurnId: "turn:collision-a1",
        threadId: allThread,
        completedAt: at("2026-12-17T10:02:00.000Z"),
        model: "x",
        outputTokens: 30,
        durationMs: 300,
      });
      yield* recordTurn(metrics, {
        providerTurnId: "turn:collision-b1",
        threadId: other,
        completedAt: at("2026-12-17T10:02:00.000Z"),
        model: "y",
        outputTokens: 40,
        durationMs: 400,
      });

      const allAfterSessionReset = yield* metrics.read(allThread);
      assert.equal(allAfterSessionReset.session.requests, 1);
      assert.equal(allAfterSessionReset.last?.model, "x");
      assert.equal(allAfterSessionReset.lifetime.requests, 4);
      const otherAfterSessionReset = yield* metrics.read(other);
      assert.equal(otherAfterSessionReset.session.requests, 2);
      assert.equal(otherAfterSessionReset.lifetime.requests, 4);

      yield* TestClock.setTime(Date.parse("2026-12-17T10:03:00.000Z"));
      yield* metrics.reset({ scope: "all", threadId: other });
      yield* recordTurn(metrics, {
        providerTurnId: "turn:collision-a2",
        threadId: allThread,
        completedAt: at("2026-12-17T10:04:00.000Z"),
        model: "x",
        outputTokens: 50,
        durationMs: 500,
      });
      yield* recordTurn(metrics, {
        providerTurnId: "turn:collision-b2",
        threadId: other,
        completedAt: at("2026-12-17T10:04:00.000Z"),
        model: "y",
        outputTokens: 60,
        durationMs: 600,
      });

      // A later session reset on the thread named "all" must not move the global cutoff.
      yield* TestClock.setTime(Date.parse("2026-12-17T10:06:00.000Z"));
      yield* metrics.reset({ scope: "session", threadId: allThread });

      const otherAfterAllReset = yield* metrics.read(other);
      assert.equal(otherAfterAllReset.session.requests, 1);
      assert.equal(otherAfterAllReset.lifetime.requests, 2);
      assert.equal(lastIso(otherAfterAllReset), "2026-12-17T10:04:00.000Z");

      const allAfterAllReset = yield* metrics.read(allThread);
      assert.equal(allAfterAllReset.session.requests, 0);
      assert.isNull(allAfterAllReset.last);
      assert.equal(allAfterAllReset.lifetime.requests, 2);
      assert.equal(sinceIso(allAfterAllReset), "2026-12-17T10:04:00.000Z");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "rejects a session reset for a missing or deleted thread without writing a reset row",
    () =>
      Effect.gen(function* () {
        const metrics = yield* metricsService;
        const sql = yield* SqlClient.SqlClient;
        const deleted = thread("thread:deleted-reset");
        yield* seedThread(deleted, { deletedAt: "2026-12-17T09:30:00.000Z" });

        for (const threadId of [thread("thread:missing-reset"), deleted]) {
          const error = yield* metrics.reset({ scope: "session", threadId }).pipe(Effect.flip);
          assert.instanceOf(error, TokenMetricsError);
          assert.equal(error.message, `Thread ${threadId} was not found.`);
        }

        const rows = yield* sql`SELECT scope FROM orchestration_v2_token_metrics_resets`;
        assert.deepEqual(rows, []);
      }).pipe(Effect.provide(layerTest)),
  );
});
