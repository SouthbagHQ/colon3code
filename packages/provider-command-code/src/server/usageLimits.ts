import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Hex from "effect/encoding/Hex";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

const CreditWindow = Schema.Struct({
  used: Schema.optional(Schema.Finite),
  cap: Schema.optional(Schema.Finite),
  exceeded: Schema.optional(Schema.Boolean),
  resetAt: Schema.optional(Schema.Finite),
});

const CommandCodeCreditsResponse = Schema.Struct({
  credits: Schema.optional(
    Schema.Struct({
      monthlyCredits: Schema.optional(Schema.Finite),
      purchasedCredits: Schema.optional(Schema.Finite),
      freeCredits: Schema.optional(Schema.Finite),
    }),
  ),
  windowLimits: Schema.optional(
    Schema.Struct({
      limited: Schema.optional(Schema.Boolean),
      fiveHour: Schema.optional(CreditWindow),
      daily: Schema.optional(CreditWindow),
      weekly: Schema.optional(CreditWindow),
    }),
  ),
});

const CommandCodeSubscriptionResponse = Schema.Struct({
  data: Schema.optional(
    Schema.Struct({
      planId: Schema.optional(Schema.String),
      status: Schema.optional(Schema.String),
      currentPeriodEnd: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
    }),
  ),
});

const CommandCodeWhoamiResponse = Schema.Struct({
  org: Schema.optional(Schema.Struct({ id: Schema.optional(Schema.String) })),
});

/** Monthly credit allowance per plan id prefix, as the installed CLI's `/usage` view has it. */
const PLAN_MONTHLY_CREDITS: Readonly<Record<string, number>> = {
  "individual-go": 10,
  "individual-go-v1": 10,
  "individual-goat": 70,
  "individual-pro": 30,
  "individual-pro-v1": 80,
  "individual-provider": 15,
  "individual-max": 150,
  "individual-ultra": 300,
  "teams-pro": 40,
};
const PLAN_ID_PREFIXES = Object.keys(PLAN_MONTHLY_CREDITS).sort((a, b) => b.length - a.length);

function planMonthlyCredits(planId: string): number | undefined {
  const normalized = planId.toLowerCase().replace(/_/g, "-");
  const prefix = PLAN_ID_PREFIXES.find((candidate) => normalized.startsWith(candidate));
  return prefix === undefined ? undefined : PLAN_MONTHLY_CREDITS[prefix];
}

const CREDIT_WINDOWS = [
  { key: "fiveHour", id: "five_hour", kind: "session", label: "5-hour", windowDurationMins: 300 },
  { key: "daily", id: "daily", kind: "other", label: "Daily", windowDurationMins: 1440 },
  { key: "weekly", id: "weekly", kind: "weekly", label: "Weekly", windowDurationMins: 10080 },
] as const;

const nonNegative = (value: number | undefined) => Math.max(0, value ?? 0);

/**
 * Mirrors the CLI's `/usage` monthly bar: the plan's monthly allowance plus purchased and
 * free credits is the pool, and whatever is no longer remaining counts as used.
 */
function monthlyWindow(
  credits: (typeof CommandCodeCreditsResponse.Type)["credits"],
  subscription: typeof CommandCodeSubscriptionResponse.Type | undefined,
): ServerProviderUsageWindow | undefined {
  const plan = subscription?.data;
  if (plan?.status !== "active") return undefined;
  const planTotal = planMonthlyCredits(plan.planId ?? "");
  if (planTotal === undefined || planTotal <= 0) return undefined;
  const monthly = nonNegative(credits?.monthlyCredits);
  const purchased = nonNegative(credits?.purchasedCredits);
  const free = nonNegative(credits?.freeCredits);
  const remaining = monthly + purchased + free;
  // The CLI only shows the bar when some credit balance is reported; an explicit zero is exhausted.
  const reportedZero =
    credits?.monthlyCredits === 0 && credits.purchasedCredits === 0 && credits.freeCredits === 0;
  if (remaining <= 0 && !reportedZero) return undefined;
  const pool = Math.max(planTotal, monthly) + purchased + free;
  const usedPercent = clampPercent(((pool - remaining) / pool) * 100);
  const periodEnd =
    plan.currentPeriodEnd === undefined ? undefined : DateTime.make(plan.currentPeriodEnd);
  const resetsAt =
    periodEnd && Option.isSome(periodEnd) ? DateTime.formatIso(periodEnd.value) : undefined;
  return {
    id: "monthly",
    kind: "monthly",
    label: "Monthly",
    usedPercent,
    ...(resetsAt ? { resetsAt } : {}),
  };
}

/** Pay-as-you-go accounts report no windows or plan, so they stay unsupported rather than probe-failed. */
export function commandCodeUsageToLimits(
  input: {
    readonly credits: typeof CommandCodeCreditsResponse.Type;
    readonly subscription?: typeof CommandCodeSubscriptionResponse.Type | undefined;
  },
  checkedAt: string,
) {
  const { credits: body, subscription } = input;
  const windows: ServerProviderUsageWindow[] = [];
  const limits = body.windowLimits;
  if (limits?.limited) {
    for (const { key, id, kind, label, windowDurationMins } of CREDIT_WINDOWS) {
      const window = limits[key];
      if (!window) continue;
      const used = window.used ?? 0;
      const cap = window.cap ?? 0;
      const usedPercent = window.exceeded ? 100 : cap > 0 ? (used / cap) * 100 : 0;
      const resetAt =
        window.resetAt !== undefined && window.resetAt > 0
          ? Option.getOrUndefined(DateTime.make(window.resetAt))
          : undefined;
      windows.push({
        id,
        kind,
        label,
        windowDurationMins,
        usedPercent: clampPercent(usedPercent),
        ...(resetAt ? { resetsAt: DateTime.formatIso(resetAt) } : {}),
      });
    }
  }
  const monthly = monthlyWindow(body.credits, subscription);
  if (monthly) windows.push(monthly);
  return windows.length > 0
    ? makeUsageLimits({ checkedAt, windows })
    : makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
}

const AuthFile = Schema.Struct({ apiKey: Schema.String });
const decodeAuthFile = Schema.decodeOption(Schema.fromJsonString(AuthFile));

const readStoredApiKey = Effect.fn("readCommandCodeStoredApiKey")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const contents = yield* fs
    .readFileString(path.join(home, ".commandcode", "auth.json"))
    .pipe(Effect.option);
  return (
    Option.getOrUndefined(Option.flatMap(contents, decodeAuthFile))?.apiKey.trim() || undefined
  );
});

export const readCommandCodeUsageLimits = Effect.fn("readCommandCodeUsageLimits")(function* (
  environment: NodeJS.ProcessEnv = process.env,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.gen(function* () {
    const home = environment.HOME || environment.USERPROFILE;
    const apiKey =
      environment.COMMAND_CODE_API_KEY?.trim() ||
      (home ? yield* readStoredApiKey(home) : undefined);
    if (!apiKey) return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });

    const baseUrl = (
      environment.COMMANDCODE_API_URL?.trim() || "https://api.commandcode.ai"
    ).replace(/\/$/, "");
    const client = yield* HttpClient.HttpClient;
    const send = (path: string, params: Record<string, string | undefined> = {}) => {
      const query = new URLSearchParams(
        Object.entries(params).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, value]],
        ),
      ).toString();
      return client
        .execute(
          HttpClientRequest.get(`${baseUrl}${path}${query ? `?${query}` : ""}`).pipe(
            HttpClientRequest.bearerToken(apiKey),
            HttpClientRequest.setHeaders({ "User-Agent": "cli" }),
          ),
        )
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
    };
    // Mirrors the CLI: whoami only supplies the org id, so a failed lookup just omits it.
    const orgId = yield* send("/alpha/whoami", { limits: "1" }).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(CommandCodeWhoamiResponse)),
      Effect.map((whoami) => whoami.org?.id),
      Effect.orElseSucceed(() => undefined),
    );
    const [credits, subscription] = yield* Effect.all(
      [
        send("/alpha/billing/credits", { orgId }).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(CommandCodeCreditsResponse)),
        ),
        send("/alpha/billing/subscriptions", { orgId }).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(CommandCodeSubscriptionResponse)),
          Effect.option,
        ),
      ],
      { concurrency: "unbounded" },
    );
    const digest = yield* Digest.Digest;
    const credentialFingerprint = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(`command-code\0${apiKey}`))
      .pipe(Effect.map(Hex.encode), Effect.orDie);
    return {
      ...commandCodeUsageToLimits(
        { credits, subscription: Option.getOrUndefined(subscription) },
        checkedAt,
      ),
      credentialFingerprint,
    };
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() =>
      makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Command Code could not read usage limits.",
      }),
    ),
  );
});

const USAGE_LIMIT_MESSAGE = /usage limit for your plan/i;
const NAMED_RESET =
  /\bresets at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/i;

const RpcError = Schema.Struct({
  message: Schema.optional(Schema.String),
  errorMessage: Schema.optional(Schema.String),
  data: Schema.optional(Schema.Unknown),
});
const RpcErrorData = Schema.Struct({
  kind: Schema.optional(Schema.String),
  resetsAt: Schema.optional(Schema.String),
});
const decodeRpcError = Schema.decodeUnknownOption(RpcError);
const decodeRpcErrorData = Schema.decodeUnknownOption(RpcErrorData);

/** ACP request errors carry `errorMessage`; plain Errors carry `message`. */
function commandCodeFailure(error: unknown) {
  const parsed = Option.getOrUndefined(decodeRpcError(error));
  return {
    message: parsed?.errorMessage ?? parsed?.message ?? "",
    data: Option.getOrUndefined(decodeRpcErrorData(parsed?.data)),
  };
}

const validIso = (value: string | undefined) =>
  value !== undefined && Number.isFinite(Date.parse(value)) ? value : undefined;

export function isCommandCodeUsageLimitError(error: unknown): boolean {
  const { message, data } = commandCodeFailure(error);
  return data?.kind === "usage_limit" || USAGE_LIMIT_MESSAGE.test(message);
}

export function commandCodeUsageLimitResetAt(error: unknown): string | undefined {
  const { message, data } = commandCodeFailure(error);
  const fromData = data?.kind === "usage_limit" ? validIso(data.resetsAt) : undefined;
  if (fromData || !USAGE_LIMIT_MESSAGE.test(message)) return fromData;
  return validIso(message.match(NAMED_RESET)?.[1]);
}
