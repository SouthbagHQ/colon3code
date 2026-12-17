import { assert, describe, it } from "@effect/vitest";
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
