import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  commandCodeUsageLimitResetAt,
  commandCodeUsageToLimits,
  isCommandCodeUsageLimitError,
  readCommandCodeUsageLimits,
} from "./usageLimits.ts";

const checkedAt = "2026-09-16T00:00:00.000Z";
const resetsAt = "2026-09-20T03:53:06.000Z";
const periodEnd = "2026-10-01T00:00:00.000Z";
const creditsBody = {
  credits: { monthlyCredits: 20, purchasedCredits: 0, freeCredits: 0 },
  windowLimits: {
    limited: true,
    fiveHour: { used: 25, cap: 100, resetAt: 1789876386000 },
    weekly: { used: 150, cap: 100, resetAt: 0 },
  },
};
const activePro = {
  data: { planId: "individual-pro-v1", status: "active", currentPeriodEnd: periodEnd },
};
const monthlyWindow = {
  id: "monthly",
  kind: "monthly",
  label: "Monthly",
  usedPercent: 75,
  resetsAt: periodEnd,
};

describe("Command Code usage limits", () => {
  it("maps credit windows with clamped percentages and epoch resets", () => {
    const limits = commandCodeUsageToLimits(
      {
        credits: {
          windowLimits: {
            limited: true,
            fiveHour: { used: 25, cap: 100, resetAt: 1789876386000 },
            daily: { used: 0, cap: 0, exceeded: true },
            weekly: { used: 150, cap: 100, resetAt: 0 },
          },
        },
      },
      checkedAt,
    );
    expect(limits.windows).toEqual([
      {
        id: "five_hour",
        kind: "session",
        label: "5-hour",
        windowDurationMins: 300,
        usedPercent: 25,
        resetsAt,
      },
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly",
        windowDurationMins: 10080,
        usedPercent: 100,
      },
      { id: "daily", kind: "other", label: "Daily", windowDurationMins: 1440, usedPercent: 100 },
    ]);
  });

  it("reports an exceeded window as full whatever its cap", () => {
    const limits = commandCodeUsageToLimits(
      {
        credits: {
          windowLimits: {
            limited: true,
            fiveHour: { used: 14.2, cap: 14, exceeded: true },
            daily: { used: 7, cap: 14, exceeded: false },
          },
        },
      },
      checkedAt,
    );
    expect(limits.windows.map((window) => [window.id, window.usedPercent])).toEqual([
      ["five_hour", 100],
      ["daily", 50],
    ]);
  });

  it("adds the monthly window from the plan table and period end", () => {
    const limits = commandCodeUsageToLimits(
      { credits: creditsBody, subscription: activePro },
      checkedAt,
    );
    expect(limits.windows.map((window) => window.id)).toEqual(["five_hour", "weekly", "monthly"]);
    expect(limits.windows.at(-1)).toEqual(monthlyWindow);
  });

  it("omits the monthly window for inactive or unknown plans", () => {
    const inactive = { data: { ...activePro.data, status: "canceled" } };
    const unknownPlan = { data: { ...activePro.data, planId: "enterprise-custom" } };
    for (const subscription of [inactive, unknownPlan, undefined]) {
      const limits = commandCodeUsageToLimits({ credits: creditsBody, subscription }, checkedAt);
      expect(limits.windows.map((window) => window.id)).toEqual(["five_hour", "weekly"]);
    }
  });

  it("keeps a monthly window for a subscriber whose windows are not limited", () => {
    const limits = commandCodeUsageToLimits(
      {
        credits: { credits: creditsBody.credits, windowLimits: { limited: false } },
        subscription: activePro,
      },
      checkedAt,
    );
    expect(limits.windows).toEqual([monthlyWindow]);
    expect(limits.unavailable).toBeUndefined();
  });

  it("reports an exhausted monthly window only when every balance is explicitly zero", () => {
    const zero = { monthlyCredits: 0, purchasedCredits: 0, freeCredits: 0 };
    const exhausted = commandCodeUsageToLimits(
      { credits: { credits: zero, windowLimits: { limited: false } }, subscription: activePro },
      checkedAt,
    );
    expect(exhausted.windows).toEqual([{ ...monthlyWindow, usedPercent: 100 }]);
    const missing = commandCodeUsageToLimits(
      {
        credits: { credits: { monthlyCredits: 0 }, windowLimits: { limited: false } },
        subscription: activePro,
      },
      checkedAt,
    );
    expect(missing.windows).toEqual([]);
  });

  it("reports accounts with neither windows nor a monthly plan as unsupported", () => {
    for (const credits of [
      { windowLimits: { limited: false, fiveHour: { used: 1, cap: 100 } } },
      {},
    ]) {
      const limits = commandCodeUsageToLimits({ credits }, checkedAt);
      expect(limits.windows).toEqual([]);
      expect(limits.unavailable?.reason).toBe("unsupported");
    }
  });

  it("reads the reset time from ACP error data or a plan-limit message", () => {
    expect(
      commandCodeUsageLimitResetAt({
        errorMessage: "Usage limit reached",
        data: { kind: "usage_limit", resetsAt },
      }),
    ).toBe(resetsAt);
    expect(
      commandCodeUsageLimitResetAt(
        new Error(`You hit the usage limit for your plan. It resets at ${resetsAt}.`),
      ),
    ).toBe(resetsAt);
  });

  it("classifies usage-limit errors and ignores unrelated ones", () => {
    expect(isCommandCodeUsageLimitError({ data: { kind: "usage_limit" } })).toBe(true);
    expect(isCommandCodeUsageLimitError({ errorMessage: "Usage limit for your plan" })).toBe(true);
    expect(isCommandCodeUsageLimitError({ errorMessage: "Not authenticated" })).toBe(false);
    expect(commandCodeUsageLimitResetAt({ errorMessage: "Not authenticated" })).toBeUndefined();
  });
});

const readWith = (
  environment: NodeJS.ProcessEnv,
  respond: (request: HttpClientRequest.HttpClientRequest) => Response,
) =>
  readCommandCodeUsageLimits(environment).pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, respond(request))),
      ),
    ),
  );

const healthyApi = (request: HttpClientRequest.HttpClientRequest) => {
  const { pathname } = new URL(request.url);
  if (pathname === "/alpha/whoami") return Response.json({ org: { id: "org_1" } });
  if (pathname === "/alpha/billing/credits") return Response.json(creditsBody);
  if (pathname === "/alpha/billing/subscriptions") return Response.json(activePro);
  return Response.json({ error: "not found" }, { status: 404 });
};

const unexpectedRequest = () => {
  throw new Error("Command Code usage must not call the API without a key");
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Command Code usage probe", (it) => {
  it.effect("probes whoami, credits and subscriptions with the env key", () =>
    Effect.gen(function* () {
      const requests: Array<readonly [string, string | undefined, string | undefined]> = [];
      const limits = yield* readWith(
        {
          COMMAND_CODE_API_KEY: " env-key ",
          COMMANDCODE_API_URL: "https://api.example.test/",
        },
        (request) => {
          requests.push([
            request.url,
            request.headers.authorization,
            request.headers["user-agent"],
          ]);
          return healthyApi(request);
        },
      );
      expect(requests).toHaveLength(3);
      expect(requests).toEqual(
        expect.arrayContaining([
          ["https://api.example.test/alpha/whoami?limits=1", "Bearer env-key", "cli"],
          ["https://api.example.test/alpha/billing/credits?orgId=org_1", "Bearer env-key", "cli"],
          [
            "https://api.example.test/alpha/billing/subscriptions?orgId=org_1",
            "Bearer env-key",
            "cli",
          ],
        ]),
      );
      expect(limits.windows.map((window) => [window.id, window.usedPercent])).toEqual([
        ["five_hour", 25],
        ["weekly", 100],
        ["monthly", 75],
      ]);
      expect(limits.credentialFingerprint).toMatch(/^[0-9a-f]{64}$/);
    }),
  );

  it.effect("keeps credit windows when subscriptions fail and omits orgId when whoami fails", () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const limits = yield* readWith({ COMMAND_CODE_API_KEY: "env-key" }, (request) => {
        requests.push(request.url);
        const { pathname } = new URL(request.url);
        if (pathname === "/alpha/whoami" || pathname === "/alpha/billing/subscriptions") {
          return Response.json({ error: "unavailable" }, { status: 500 });
        }
        return healthyApi(request);
      });
      expect(requests.filter((url) => url.includes("/alpha/billing/credits"))).toEqual([
        "https://api.commandcode.ai/alpha/billing/credits",
      ]);
      expect(limits.windows.map((window) => window.id)).toEqual(["five_hour", "weekly"]);
    }),
  );

  it.effect("reads auth.json unless COMMAND_CODE_API_KEY is set", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(home, ".commandcode"));
      yield* fs.writeFileString(
        path.join(home, ".commandcode", "auth.json"),
        JSON.stringify({ apiKey: "file-key" }),
      );
      const authorizations: Array<string | undefined> = [];
      const respond = (request: HttpClientRequest.HttpClientRequest) => {
        authorizations.push(request.headers.authorization);
        return healthyApi(request);
      };
      yield* readWith({ HOME: home }, respond);
      yield* readWith({ HOME: home, COMMAND_CODE_API_KEY: "env-key" }, respond);
      expect(authorizations).toEqual(expect.arrayContaining(["Bearer file-key", "Bearer env-key"]));
      expect(
        authorizations.every((value) => value === "Bearer file-key" || value === "Bearer env-key"),
      ).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("reports a rejected probe as probeFailed", () =>
    Effect.gen(function* () {
      const limits = yield* readWith({ COMMAND_CODE_API_KEY: "env-key" }, () =>
        Response.json({ error: "unauthorized" }, { status: 401 }),
      );
      expect(limits.windows).toEqual([]);
      expect(limits.unavailable).toEqual({
        reason: "probeFailed",
        message: "Command Code could not read usage limits.",
      });
    }),
  );

  it.effect("reports no key as unsupported without calling the API", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const limits = yield* readWith({ HOME: home }, unexpectedRequest);
      expect(limits.unavailable?.reason).toBe("unsupported");
    }).pipe(Effect.scoped),
  );
});
