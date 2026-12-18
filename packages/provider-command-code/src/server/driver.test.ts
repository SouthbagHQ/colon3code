import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { CommandCodeDriver } from "./driver.ts";
import { buildCommandCodeAcpSpawnInput, resolveCommandCodeBinary } from "./acpSupport.ts";
import { commandCodeAuthFromStatus, commandCodeVersion } from "./status.ts";

describe("CommandCodeDriver", () => {
  // Output shapes from `cmd status --json` on Command Code CLI 1.94.0.
  it("reads the sign-in state from cmd status --json", () => {
    assert.deepEqual(
      commandCodeAuthFromStatus(
        { code: 0, stdout: '{"authenticated":false,"version":"1.94.0"}\n' },
        {},
      ),
      { status: "unauthenticated" },
    );
    assert.deepEqual(
      commandCodeAuthFromStatus(
        {
          code: 0,
          stdout:
            '{"authenticated":true,"version":"1.94.0","user":"kai","provider":"command-code"}\n',
        },
        {},
      ),
      { status: "authenticated", label: "kai" },
    );
    assert.deepEqual(
      commandCodeAuthFromStatus(
        { code: 0, stdout: '{"authenticated":true,"user":"kai"}\n' },
        { COMMAND_CODE_API_KEY: " key " },
      ),
      { status: "authenticated", type: "api_key", label: "Command Code API key" },
    );
    assert.deepEqual(commandCodeAuthFromStatus({ code: 1, stdout: "not json" }, {}), {
      status: "unknown",
    });
    assert.deepEqual(commandCodeAuthFromStatus(undefined, {}), { status: "unknown" });
  });

  it("takes the last version-looking line of cmd --version", () => {
    assert.strictEqual(commandCodeVersion("Updated 1.93.0 → 1.94.0\n1.94.0\n"), "1.94.0");
    assert.strictEqual(commandCodeVersion("1.94.0\n"), "1.94.0");
    assert.isNull(commandCodeVersion("no version here"));
  });

  it("resolves the default cmd to cmdc only on Windows", () => {
    const cases: ReadonlyArray<readonly [string | undefined, NodeJS.Platform, string]> = [
      ["cmd", "win32", "cmdc"],
      [undefined, "win32", "cmdc"],
      ["cmd", "linux", "cmd"],
      ["/opt/cmd", "win32", "/opt/cmd"],
    ];
    for (const [binaryPath, platform, expected] of cases) {
      assert.strictEqual(resolveCommandCodeBinary(binaryPath, platform), expected);
    }
  });

  it("spawns cmd acp with self-updates disabled", () => {
    assert.deepEqual(
      buildCommandCodeAcpSpawnInput({ binaryPath: "cmd" }, "/repo", { PATH: "/bin" }, "linux"),
      {
        command: "cmd",
        args: ["acp"],
        cwd: "/repo",
        env: { PATH: "/bin", COMMANDCODE_SKIP_UPDATES: "1" },
      },
    );
  });
});

const layerTest = TestProviderHost.layer({
  runBackgroundWork: false,
  settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: false },
}).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(ProviderLatestVersions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(NodeCrypto.layer),
);

const usageApi = HttpClient.make((request) => {
  const { pathname } = new URL(request.url);
  const body =
    pathname === "/alpha/billing/credits"
      ? { windowLimits: { limited: true, fiveHour: { used: 25, cap: 100 } } }
      : { data: {} };
  return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body)));
});

it.layer(layerTest)("CommandCodeDriver usage limits", (it) => {
  const createDriver = (usageAccess: boolean) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cmd-" });
      const binaryPath = path.join(directory, "cmd");
      yield* fileSystem.writeFileString(
        binaryPath,
        [
          "#!/bin/sh",
          'case "$1" in',
          '  --version) echo "1.94.0" ;;',
          '  status) echo \'{"authenticated":true,"version":"1.94.0","user":"kai"}\' ;;',
          "  *) exit 1 ;;",
          "esac",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      return yield* CommandCodeDriver.create({
        instanceId: ProviderInstanceId.make(`command-code-usage-${usageAccess}`),
        displayName: "Command Code",
        enabled: true,
        environment: [
          { name: "COMMAND_CODE_API_KEY", value: "test-key", sensitive: true },
          { name: "COMMANDCODE_API_URL", value: "https://api.example.test", sensitive: false },
        ],
        usageAccess: Effect.succeed(usageAccess),
        config: { ...CommandCodeDriver.defaultConfig(), binaryPath },
      }).pipe(Effect.provideService(HttpClient.HttpClient, usageApi));
    });

  it.effect("keeps the usage windows on the snapshot across refreshes", () =>
    Effect.gen(function* () {
      const instance = yield* createDriver(true);
      for (const refresh of [instance.snapshot.refresh, instance.snapshot.refresh]) {
        const limits = (yield* refresh).usageLimits;
        assert.deepEqual(
          limits?.windows.map((window) => [window.id, window.usedPercent]),
          [["five_hour", 25]],
        );
      }
    }),
  );

  it.effect("asks for usage access instead of dropping the limits", () =>
    Effect.gen(function* () {
      const instance = yield* createDriver(false);
      assert.isTrue((yield* instance.snapshot.refresh).usageLimits?.needsUsageAccess);
    }),
  );
});
