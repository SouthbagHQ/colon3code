import {
  NonNegativeInt,
  type ProviderTurnId,
  type RunAttemptId,
  type ThreadId,
  TokenMetricsError,
  type TokenMetricsAggregate,
  type TokenMetricsModelAggregate,
  type TokenMetricsReport,
  type TokenMetricsResetInput,
  type TokenMetricsSample,
} from "@t3tools/contracts";
import type { TurnMetricItemSpan } from "@t3tools/shared/tokenMetrics";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

export class TokenMetrics extends Context.Service<
  TokenMetrics,
  {
    readonly record: (input: {
      readonly providerTurnId: ProviderTurnId;
      readonly threadId: ThreadId;
      readonly completedAt: DateTime.Utc;
      readonly sample: TokenMetricsSample;
    }) => Effect.Effect<void, TokenMetricsError>;
    readonly read: (threadId: ThreadId) => Effect.Effect<TokenMetricsReport, TokenMetricsError>;
    readonly readTurnMetricSource: (input: {
      readonly threadId: ThreadId;
      readonly runAttemptId: RunAttemptId;
      readonly providerTurnId: ProviderTurnId;
    }) => Effect.Effect<
      {
        readonly fallbackModel: string | undefined;
        readonly items: ReadonlyArray<TurnMetricItemSpan>;
      } | null,
      TokenMetricsError
    >;
    readonly reset: (input: TokenMetricsResetInput) => Effect.Effect<void, TokenMetricsError>;
  }
>()("t3/orchestration-v2/TokenMetrics") {}

const ALL_RESET_SCOPE = "all";
// The prefix keeps a thread id equal to "all" from sharing the global reset row.
const sessionResetScope = (threadId: ThreadId) => `session:${threadId}`;

const ModelAggregateRow = Schema.Struct({
  model: Schema.String,
  requests: NonNegativeInt,
  outputTokens: NonNegativeInt,
  durationMs: NonNegativeInt,
  throughputSamples: NonNegativeInt,
  ttftMs: NonNegativeInt,
  ttftSamples: NonNegativeInt,
});
type ModelAggregateRow = typeof ModelAggregateRow.Type;

const ResetRow = Schema.Struct({
  scope: Schema.String,
  resetAt: Schema.DateTimeUtcFromString,
});

const LastSampleRow = Schema.Struct({
  model: Schema.String,
  outputTokens: Schema.NullOr(NonNegativeInt),
  durationMs: Schema.NullOr(NonNegativeInt),
  ttftMs: Schema.NullOr(NonNegativeInt),
  completedAt: Schema.DateTimeUtcFromString,
});
type LastSampleRow = typeof LastSampleRow.Type;

const LifetimeSinceRow = Schema.Struct({
  since: Schema.NullOr(Schema.DateTimeUtcFromString),
});

const TurnMetricRunRow = Schema.Struct({
  runId: Schema.String,
  fallbackModel: Schema.NullOr(Schema.String),
});
type TurnMetricRunRow = typeof TurnMetricRunRow.Type;

// Turn item timestamps live in payload_json; only these three fields are read for metrics.
const TurnMetricItemRow = Schema.Struct({
  type: Schema.String,
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  completedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
});
type TurnMetricItemRow = typeof TurnMetricItemRow.Type;

function normalizedModel(model: string): string {
  return model.length > 0 ? model : "unknown";
}

function toModelAggregate(row: ModelAggregateRow): TokenMetricsModelAggregate {
  return {
    requests: row.requests,
    outputTokens: row.outputTokens,
    durationMs: row.durationMs,
    throughputSamples: row.throughputSamples,
    ttftMs: row.ttftMs,
    ttftSamples: row.ttftSamples,
  };
}

function toAggregate(rows: ReadonlyArray<ModelAggregateRow>): TokenMetricsAggregate {
  let requests = 0;
  let outputTokens = 0;
  let durationMs = 0;
  let throughputSamples = 0;
  let ttftMs = 0;
  let ttftSamples = 0;
  const models: Array<readonly [string, TokenMetricsModelAggregate]> = [];
  for (const row of rows) {
    const model = toModelAggregate(row);
    models.push([row.model, model]);
    requests += model.requests;
    outputTokens += model.outputTokens;
    durationMs += model.durationMs;
    throughputSamples += model.throughputSamples;
    ttftMs += model.ttftMs;
    ttftSamples += model.ttftSamples;
  }
  return {
    requests,
    outputTokens,
    durationMs,
    throughputSamples,
    ttftMs,
    ttftSamples,
    models: Object.fromEntries(models),
  };
}

function toLast(row: LastSampleRow): NonNullable<TokenMetricsReport["last"]> {
  return {
    model: row.model,
    ...(row.outputTokens === null ? {} : { outputTokens: row.outputTokens }),
    ...(row.durationMs === null ? {} : { durationMs: row.durationMs }),
    ...(row.ttftMs === null ? {} : { ttftMs: row.ttftMs }),
    completedAt: row.completedAt,
  };
}

function toTurnMetricItemSpan(row: TurnMetricItemRow): TurnMetricItemSpan {
  return {
    type: row.type,
    startedAt: row.startedAt === null ? null : DateTime.toEpochMillis(row.startedAt),
    completedAt: row.completedAt === null ? null : DateTime.toEpochMillis(row.completedAt),
  };
}

function laterCutoff(
  first: DateTime.Utc | undefined,
  second: DateTime.Utc | undefined,
): DateTime.Utc | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  return DateTime.toEpochMillis(first) >= DateTime.toEpochMillis(second) ? first : second;
}

const isTokenMetricsError = Schema.is(TokenMetricsError);
const mapStorageError =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((cause) =>
        isTokenMetricsError(cause) ? cause : new TokenMetricsError({ message, cause }),
      ),
    );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const selectResets = SqlSchema.findAll({
    Request: Schema.Struct({ sessionScope: Schema.String }),
    Result: ResetRow,
    execute: ({ sessionScope }) => sql`
      SELECT scope, reset_at AS "resetAt"
      FROM orchestration_v2_token_metrics_resets
      WHERE scope = ${ALL_RESET_SCOPE} OR scope = ${sessionScope}
    `,
  });

  const selectModelAggregates = SqlSchema.findAll({
    Request: Schema.Struct({
      threadId: Schema.optional(Schema.String),
      after: Schema.optional(Schema.String),
    }),
    Result: ModelAggregateRow,
    execute: (request) => sql`
      SELECT
        model,
        COUNT(*) AS requests,
        SUM(CASE WHEN output_tokens > 0 AND model_ms > 0 THEN output_tokens ELSE 0 END)
          AS "outputTokens",
        SUM(CASE WHEN output_tokens > 0 AND model_ms > 0 THEN model_ms ELSE 0 END)
          AS "durationMs",
        SUM(CASE WHEN output_tokens > 0 AND model_ms > 0 THEN 1 ELSE 0 END)
          AS "throughputSamples",
        SUM(CASE WHEN ttft_ms IS NOT NULL THEN ttft_ms ELSE 0 END) AS "ttftMs",
        SUM(CASE WHEN ttft_ms IS NOT NULL THEN 1 ELSE 0 END) AS "ttftSamples"
      FROM orchestration_v2_token_metrics_samples
      WHERE ${sql.and([
        ...(request.threadId === undefined ? [] : [sql`thread_id = ${request.threadId}`]),
        ...(request.after === undefined ? [] : [sql`completed_at > ${request.after}`]),
      ])}
      GROUP BY model
    `,
  });

  const findLastSample = SqlSchema.findOneOption({
    Request: Schema.Struct({
      threadId: Schema.String,
      after: Schema.optional(Schema.String),
    }),
    Result: LastSampleRow,
    execute: (request) => sql`
      SELECT
        model,
        output_tokens AS "outputTokens",
        model_ms AS "durationMs",
        ttft_ms AS "ttftMs",
        completed_at AS "completedAt"
      FROM orchestration_v2_token_metrics_samples
      WHERE ${sql.and([
        sql`thread_id = ${request.threadId}`,
        ...(request.after === undefined ? [] : [sql`completed_at > ${request.after}`]),
      ])}
      ORDER BY completed_at DESC, provider_turn_id DESC
      LIMIT 1
    `,
  });

  const findLifetimeSince = SqlSchema.findAll({
    Request: Schema.Struct({ after: Schema.optional(Schema.String) }),
    Result: LifetimeSinceRow,
    execute: (request) => sql`
      SELECT MIN(completed_at) AS since
      FROM orchestration_v2_token_metrics_samples
      WHERE ${request.after === undefined ? sql`1 = 1` : sql`completed_at > ${request.after}`}
    `,
  });

  const findActiveThread = SqlSchema.findOneOption({
    Request: Schema.Struct({ threadId: Schema.String }),
    Result: Schema.Struct({ threadId: Schema.String }),
    execute: (request) => sql`
      SELECT thread_id AS "threadId"
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${request.threadId} AND deleted_at IS NULL
      LIMIT 1
    `,
  });

  const findTurnMetricRun = SqlSchema.findOneOption({
    Request: Schema.Struct({ threadId: Schema.String, runAttemptId: Schema.String }),
    Result: TurnMetricRunRow,
    execute: (request) => sql`
      SELECT
        attempt.run_id AS "runId",
        json_extract(run.payload_json, '$.modelSelection.model') AS "fallbackModel"
      FROM orchestration_v2_projection_run_attempts AS attempt
      LEFT JOIN orchestration_v2_projection_runs AS run
        ON run.run_id = attempt.run_id AND run.thread_id = attempt.thread_id
      WHERE attempt.thread_id = ${request.threadId}
        AND attempt.attempt_id = ${request.runAttemptId}
      LIMIT 1
    `,
  });

  const findTurnMetricItemSpans = SqlSchema.findAll({
    Request: Schema.Struct({
      threadId: Schema.String,
      runId: Schema.String,
      providerTurnId: Schema.String,
    }),
    Result: TurnMetricItemRow,
    execute: (request) => sql`
      SELECT
        type,
        json_extract(payload_json, '$.startedAt') AS "startedAt",
        json_extract(payload_json, '$.completedAt') AS "completedAt"
      FROM orchestration_v2_projection_turn_items
        INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
      WHERE thread_id = ${request.threadId}
        AND run_id = ${request.runId}
        AND provider_turn_id = ${request.providerTurnId}
    `,
  });

  const record: TokenMetrics["Service"]["record"] = Effect.fn("TokenMetrics.record")(
    function* (input) {
      const completedAt = DateTime.formatIso(input.completedAt);
      yield* sql`
        INSERT INTO orchestration_v2_token_metrics_samples (
          provider_turn_id,
          thread_id,
          model,
          completed_at,
          output_tokens,
          model_ms,
          ttft_ms
        )
        VALUES (
          ${input.providerTurnId},
          ${input.threadId},
          ${normalizedModel(input.sample.model)},
          ${completedAt},
          ${input.sample.outputTokens ?? null},
          ${input.sample.durationMs ?? null},
          ${input.sample.ttftMs ?? null}
        )
        ON CONFLICT (provider_turn_id) DO UPDATE SET
          thread_id = excluded.thread_id,
          model = excluded.model,
          completed_at = excluded.completed_at,
          output_tokens = excluded.output_tokens,
          model_ms = excluded.model_ms,
          ttft_ms = excluded.ttft_ms
      `.pipe(mapStorageError("Failed to record token metrics sample."));
    },
  );

  const read: TokenMetrics["Service"]["read"] = Effect.fn("TokenMetrics.read")(
    function* (threadId) {
      const sessionScope = sessionResetScope(threadId);
      const resets = yield* selectResets({ sessionScope }).pipe(
        mapStorageError("Failed to read token metrics resets."),
      );
      const allReset = resets.find((row) => row.scope === ALL_RESET_SCOPE)?.resetAt;
      const sessionReset = resets.find((row) => row.scope === sessionScope)?.resetAt;
      const sessionCutoff = laterCutoff(allReset, sessionReset);
      const sessionAfter =
        sessionCutoff === undefined ? undefined : DateTime.formatIso(sessionCutoff);
      const lifetimeAfter = allReset === undefined ? undefined : DateTime.formatIso(allReset);

      const sessionRows = yield* selectModelAggregates({
        threadId,
        ...(sessionAfter === undefined ? {} : { after: sessionAfter }),
      }).pipe(mapStorageError("Failed to read session token metrics."));
      const lifetimeRows = yield* selectModelAggregates(
        lifetimeAfter === undefined ? {} : { after: lifetimeAfter },
      ).pipe(mapStorageError("Failed to read lifetime token metrics."));
      const last = yield* findLastSample({
        threadId,
        ...(sessionAfter === undefined ? {} : { after: sessionAfter }),
      }).pipe(
        Effect.map(Option.getOrNull),
        mapStorageError("Failed to read last token metrics sample."),
      );
      const lifetimeSinceRows = yield* findLifetimeSince(
        lifetimeAfter === undefined ? {} : { after: lifetimeAfter },
      ).pipe(mapStorageError("Failed to read token metrics lifetime start."));

      return {
        session: toAggregate(sessionRows),
        lifetime: toAggregate(lifetimeRows),
        lifetimeSince: lifetimeSinceRows[0]?.since ?? null,
        last: last === null ? null : toLast(last),
      };
    },
  );

  const readTurnMetricSource: TokenMetrics["Service"]["readTurnMetricSource"] = Effect.fn(
    "TokenMetrics.readTurnMetricSource",
  )(function* (input) {
    const run = yield* findTurnMetricRun({
      threadId: input.threadId,
      runAttemptId: input.runAttemptId,
    }).pipe(Effect.map(Option.getOrNull), mapStorageError("Failed to read turn metric run."));
    if (run === null) return null;
    const rows = yield* findTurnMetricItemSpans({
      threadId: input.threadId,
      runId: run.runId,
      providerTurnId: input.providerTurnId,
    }).pipe(mapStorageError("Failed to read turn metric items."));
    return {
      fallbackModel: run.fallbackModel ?? undefined,
      items: rows.map(toTurnMetricItemSpan),
    };
  });

  const reset: TokenMetrics["Service"]["reset"] = Effect.fn("TokenMetrics.reset")(
    function* (input) {
      if (input.scope === "session") {
        const thread = yield* findActiveThread({ threadId: input.threadId }).pipe(
          mapStorageError("Failed to check whether the thread exists."),
        );
        if (Option.isNone(thread)) {
          return yield* new TokenMetricsError({
            message: `Thread ${input.threadId} was not found.`,
          });
        }
      }
      const scope = input.scope === "all" ? ALL_RESET_SCOPE : sessionResetScope(input.threadId);
      const resetAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO orchestration_v2_token_metrics_resets (scope, reset_at)
        VALUES (${scope}, ${resetAt})
        ON CONFLICT (scope) DO UPDATE SET reset_at = excluded.reset_at
      `.pipe(mapStorageError("Failed to reset token metrics."));
    },
  );

  return TokenMetrics.of({ record, read, readTurnMetricSource, reset });
});

export const layer = Layer.effect(TokenMetrics, make);
