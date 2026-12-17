import * as HostProcess from "@t3tools/shared/HostProcess";
import type { CommandCodeSettings } from "../settings.ts";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpErrors from "effect-acp/errors";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";

const COMMAND_CODE_ACP_ARGS = ["acp"] as const;

/** Keeps the CLI from replacing itself while T3 runs it. */
export function commandCodeCliEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...environment, COMMANDCODE_SKIP_UPDATES: "1" };
}

/**
 * The default `cmd` is the Windows shell there, so Windows runs Command Code's
 * `cmdc` bin. Custom paths are used as configured.
 */
export function resolveCommandCodeBinary(
  binaryPath: string | null | undefined,
  platform: NodeJS.Platform,
): string {
  const configured = binaryPath || "cmd";
  return configured === "cmd" && platform === "win32" ? "cmdc" : configured;
}

export function buildCommandCodeAcpSpawnInput(
  settings: Pick<CommandCodeSettings, "binaryPath"> | null | undefined,
  cwd: string,
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): AcpSessionRuntime.AcpSpawnInput {
  return {
    command: resolveCommandCodeBinary(settings?.binaryPath, platform),
    args: [...COMMAND_CODE_ACP_ARGS],
    cwd,
    env: commandCodeCliEnvironment(environment),
  };
}

export interface CommandCodeAcpRuntimeInput extends Omit<
  AcpSessionRuntime.AcpSessionRuntimeOptions,
  "authMethodId" | "spawn"
> {
  readonly settings: Pick<CommandCodeSettings, "binaryPath"> | null | undefined;
  readonly environment?: NodeJS.ProcessEnv;
}

export const makeCommandCodeAcpRuntime = Effect.fn(
  "CommandCodeAcpSupport.makeCommandCodeAcpRuntime",
)(function* (
  input: CommandCodeAcpRuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
> {
  const { settings, environment, ...runtimeOptions } = input;
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...runtimeOptions,
      spawn: buildCommandCodeAcpSpawnInput(
        settings,
        input.cwd,
        environment ?? process.env,
        yield* HostProcess.Platform,
      ),
    }),
  );
  return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(Effect.provide(context));
});
