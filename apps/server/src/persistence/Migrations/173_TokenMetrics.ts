import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// :3 Code shipped this as migration 137, then 161, before upstream used those ids; databases that ran it
// already have these tables, so every statement is idempotent.
// Samples deliberately have no foreign key to threads: lifetime totals outlive thread deletion.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_token_metrics_samples (
      provider_turn_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      model TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      output_tokens INTEGER,
      model_ms INTEGER,
      ttft_ms INTEGER
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_token_metrics_samples_thread_completed_idx
    ON orchestration_v2_token_metrics_samples(thread_id, completed_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_token_metrics_samples_completed_idx
    ON orchestration_v2_token_metrics_samples(completed_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_token_metrics_resets (
      scope TEXT PRIMARY KEY,
      reset_at TEXT NOT NULL
    )
  `;
});
