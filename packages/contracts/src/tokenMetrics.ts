import * as Schema from "effect/Schema";
import { NonNegativeInt, ThreadId } from "./baseSchemas.ts";

export const TokenMetricsModelAggregate = Schema.Struct({
  requests: NonNegativeInt,
  outputTokens: NonNegativeInt,
  durationMs: NonNegativeInt,
  throughputSamples: NonNegativeInt,
  ttftMs: NonNegativeInt,
  ttftSamples: NonNegativeInt,
});
export type TokenMetricsModelAggregate = typeof TokenMetricsModelAggregate.Type;

export const TokenMetricsAggregate = Schema.Struct({
  ...TokenMetricsModelAggregate.fields,
  models: Schema.Record(Schema.String, TokenMetricsModelAggregate),
});
export type TokenMetricsAggregate = typeof TokenMetricsAggregate.Type;

export const TokenMetricsSample = Schema.Struct({
  model: Schema.String,
  outputTokens: Schema.optional(NonNegativeInt),
  durationMs: Schema.optional(NonNegativeInt),
  ttftMs: Schema.optional(NonNegativeInt),
});
export type TokenMetricsSample = typeof TokenMetricsSample.Type;

export const TokenMetricsReportInput = Schema.Struct({ threadId: ThreadId });
export type TokenMetricsReportInput = typeof TokenMetricsReportInput.Type;

export const TokenMetricsReport = Schema.Struct({
  session: TokenMetricsAggregate,
  lifetime: TokenMetricsAggregate,
  lifetimeSince: Schema.NullOr(Schema.DateTimeUtc),
  last: Schema.NullOr(
    Schema.Struct({ ...TokenMetricsSample.fields, completedAt: Schema.DateTimeUtc }),
  ),
});
export type TokenMetricsReport = typeof TokenMetricsReport.Type;

export const TokenMetricsResetInput = Schema.Struct({
  scope: Schema.Literals(["session", "all"]),
  threadId: ThreadId,
});
export type TokenMetricsResetInput = typeof TokenMetricsResetInput.Type;

export class TokenMetricsError extends Schema.TaggedError<TokenMetricsError>()(
  "TokenMetricsError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
