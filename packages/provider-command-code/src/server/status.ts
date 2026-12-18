import { loadProviderModule } from "@t3tools/provider-core/server/lazyAdapter";
import { resolveProviderProbeTimeoutMs } from "@t3tools/provider-core/server/snapshotProbe";
import {
  type ModelCapabilities,
  ProviderDriverKind,
  type ProviderOptionDescriptor,
  type RuntimeMode,
  type ServerProviderAuth,
  type ServerProviderModel,
} from "@t3tools/contracts";
import type { CommandCodeSettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import { commandCodeCliEnvironment, resolveCommandCodeBinary } from "./constants.ts";
import {
  AUTH_PROBE_TIMEOUT_MS,
  buildSelectOptionDescriptor,
  buildServerProvider,
  isCommandMissingCause,
  parseCliVersionResult,
  type ProviderProbeResult,
  providerModelsFromSettings,
  type ServerProviderDraft,
  providerProbeEnvironment,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";

const COMMAND_CODE_DRIVER_KIND = ProviderDriverKind.make("command-code");
const COMMAND_CODE_PRESENTATION = {
  displayName: "Command Code",
  showInteractionModeToggle: true,
  supportedRuntimeModes: ["approval-required", "full-access"] as ReadonlyArray<RuntimeMode>,
} as const;
const COMMAND_CODE_DEFAULT_MODEL_SLUG = "default";
const COMMAND_CODE_EFFORT_LABELS = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
} as const;
const COMMAND_CODE_EFFORT_OPTION_DESCRIPTOR: ProviderOptionDescriptor = buildSelectOptionDescriptor(
  {
    id: "effort",
    label: "Effort",
    options: [
      { value: "default", label: "Default", isDefault: true },
      ...Object.entries(COMMAND_CODE_EFFORT_LABELS).map(([value, label]) => ({ value, label })),
    ],
  },
);
const COMMAND_CODE_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [COMMAND_CODE_EFFORT_OPTION_DESCRIPTOR],
});
const COMMAND_CODE_BUILT_IN_MODELS: ReadonlyArray<ServerProviderModel> = [
  {
    slug: COMMAND_CODE_DEFAULT_MODEL_SLUG,
    name: "Command Code default",
    isCustom: false,
    isDefault: true,
    capabilities: COMMAND_CODE_MODEL_CAPABILITIES,
  },
];
const COMMAND_CODE_PROBE_CLIENT_INFO = { name: "colon3-code-provider-probe", version: "0.0.0" };
const COMMAND_CODE_API_KEY_ENV = "COMMAND_CODE_API_KEY";
const VERSION_PROBE_TIMEOUT_MS = 10_000;
// `cmd acp` takes ~20 s to reach session/new.
const MODEL_PROBE_TIMEOUT_MS = 60_000;
const SEMVER = /\bv?(\d+\.\d+\.\d+)\b/;

const snapshot = (
  settings: CommandCodeSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
  listed: ReadonlyArray<ServerProviderModel> = COMMAND_CODE_BUILT_IN_MODELS,
): ServerProviderDraft => ({
  ...buildServerProvider({
    driver: COMMAND_CODE_DRIVER_KIND,
    presentation: COMMAND_CODE_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models: providerModelsFromSettings(
      listed,
      settings.customModels,
      COMMAND_CODE_MODEL_CAPABILITIES,
    ),
    probe,
  }),
  // Text generation has no Command Code backend; see `unsupportedTextGeneration`.
  supportsTextGeneration: false,
});

/**
 * The models a Command Code session advertises, with "default" first. The CLI
 * lists models only through a session, since `cmd --list-models` uses ids that
 * differ in case from the ones ACP accepts. Anything unusable keeps the built-in list.
 */
function commandCodeModelsFromSession(
  advertised: ReadonlyArray<{ readonly modelId: string; readonly name: string }> | undefined,
): ReadonlyArray<ServerProviderModel> | undefined {
  const available = (advertised ?? []).filter((model) => !model.modelId.startsWith("typesafe/jev"));
  if (available.length === 0) return undefined;
  return [
    ...COMMAND_CODE_BUILT_IN_MODELS,
    ...available.map((model) => ({
      slug: model.modelId,
      name: model.name,
      isCustom: false,
      capabilities: COMMAND_CODE_MODEL_CAPABILITIES,
    })),
  ];
}

/** Models from one probe, keyed by binary path and CLI version so a CLI upgrade re-probes. */
export interface CommandCodeProbedModelsEntry {
  readonly key: string;
  readonly models: ReadonlyArray<ServerProviderModel>;
}
export type CommandCodeProbedModels = Ref.Ref<Option.Option<CommandCodeProbedModelsEntry>>;

/**
 * Opens one ACP session to read its model list, then closes it. The probe runs
 * in the server's working directory and is scoped, so the CLI exits with it.
 */
const probeCommandCodeModels = Effect.fn("CommandCodeProvider.probeCommandCodeModels")(function* (
  settings: CommandCodeSettings,
  environment: NodeJS.ProcessEnv,
) {
  const { makeCommandCodeAcpRuntime } = yield* loadProviderModule(() => import("./acpSupport.ts"));
  const runtime = yield* makeCommandCodeAcpRuntime({
    settings,
    environment,
    cwd: yield* HostProcess.WorkingDirectory,
    clientInfo: COMMAND_CODE_PROBE_CLIENT_INFO,
  });
  const started = yield* runtime.start();
  yield* Effect.addFinalizer(() =>
    runtime.closeSession(started.sessionId).pipe(Effect.timeoutOption("2 seconds"), Effect.ignore),
  );
  return commandCodeModelsFromSession(started.sessionSetupResult.models?.availableModels);
}, Effect.scoped);

export const buildInitialCommandCodeProviderSnapshot = Effect.fn(
  "CommandCodeProvider.buildInitialCommandCodeProviderSnapshot",
)(function* (settings: CommandCodeSettings): Effect.fn.Return<ServerProviderDraft> {
  const now = yield* DateTime.now;
  return snapshot(settings, DateTime.formatIso(now), {
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
    message: settings.enabled
      ? "Checking Command Code CLI availability..."
      : "Command Code is disabled in :3 Code settings.",
  });
});

const runCommandCodeCli = Effect.fn("CommandCodeProvider.runCommandCodeCli")(function* (
  settings: CommandCodeSettings,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
) {
  const command = resolveCommandCodeBinary(settings.binaryPath, yield* HostProcess.Platform);
  const cliEnvironment = commandCodeCliEnvironment(environment);
  const spawnCommand = yield* resolveSpawnCommand(command, args, { env: cliEnvironment });
  return yield* spawnAndCollect(
    command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: cliEnvironment,
      shell: spawnCommand.shell,
    }),
  );
});

const CommandCodeStatus = Schema.fromJsonString(
  Schema.Struct({
    authenticated: Schema.Boolean,
    user: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const decodeCommandCodeStatus = Schema.decodeUnknownOption(CommandCodeStatus);

/**
 * Reads `cmd status --json`, one JSON line. Output that doesn't decode leaves the
 * sign-in state unknown rather than reporting a signed-out user.
 */
export function commandCodeAuthFromStatus(
  output: { readonly code: number; readonly stdout: string } | undefined,
  environment: NodeJS.ProcessEnv,
): ServerProviderAuth {
  if (output === undefined) return { status: "unknown" };
  const lastLine = output.stdout.trim().split("\n").at(-1) ?? "";
  const status = Option.getOrUndefined(decodeCommandCodeStatus(lastLine.trim()));
  if (status === undefined) return { status: "unknown" };
  if (!status.authenticated) return { status: "unauthenticated" };
  if (environment[COMMAND_CODE_API_KEY_ENV]?.trim()) {
    return { status: "authenticated", type: "api_key", label: "Command Code API key" };
  }
  return { status: "authenticated", label: status.user?.trim() || "Command Code account" };
}

/** `cmd --version` may print an update notice first, so the last version-looking line wins. */
export function commandCodeVersion(output: string): string | null {
  const versions = output.split(/\r?\n/).flatMap((line) => {
    const match = SEMVER.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });
  return versions.at(-1) ?? null;
}

export const checkCommandCodeProviderStatus = Effect.fn("checkCommandCodeProviderStatus")(
  function* (
    settings: CommandCodeSettings,
    environment: NodeJS.ProcessEnv,
    probedModels?: CommandCodeProbedModels,
  ): Effect.fn.Return<
    ServerProviderDraft,
    never,
    ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom
  > {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const command = resolveCommandCodeBinary(settings.binaryPath, yield* HostProcess.Platform);
    if (!settings.enabled) {
      return snapshot(settings, checkedAt, {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: "Command Code is disabled in :3 Code settings.",
      });
    }

    const probeEnvironment = providerProbeEnvironment(environment);
    const versionResult = yield* runCommandCodeCli(settings, ["--version"], probeEnvironment).pipe(
      Effect.timeoutOption(
        resolveProviderProbeTimeoutMs("command-code", VERSION_PROBE_TIMEOUT_MS, environment),
      ),
      Effect.result,
    );
    if (Result.isFailure(versionResult) || Option.isNone(versionResult.success)) {
      const missing =
        Result.isFailure(versionResult) && isCommandMissingCause(versionResult.failure);
      return snapshot(settings, checkedAt, {
        installed: !missing,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: missing
          ? `Command Code CLI (\`${command}\`) is not installed or not on PATH. Install it with \`npm i -g command-code\`.`
          : `Failed to run \`${command} --version\`.`,
      });
    }
    const versionOutput = versionResult.success.value;
    const version = parseCliVersionResult(versionOutput, commandCodeVersion);
    if (versionOutput.code !== 0) {
      return snapshot(settings, checkedAt, {
        installed: true,
        version,
        status: "error",
        auth: { status: "unknown" },
        message: "Command Code CLI is installed but failed to run.",
      });
    }

    const statusResult = yield* runCommandCodeCli(
      settings,
      ["status", "--json"],
      probeEnvironment,
    ).pipe(
      Effect.timeoutOption(
        resolveProviderProbeTimeoutMs("command-code", AUTH_PROBE_TIMEOUT_MS, environment),
      ),
      Effect.result,
    );
    const auth = commandCodeAuthFromStatus(
      Result.isSuccess(statusResult) ? Option.getOrUndefined(statusResult.success) : undefined,
      environment,
    );
    if (auth.status === "unauthenticated") {
      return snapshot(settings, checkedAt, {
        installed: true,
        version,
        status: "error",
        auth,
        message: "Command Code CLI is installed but not signed in. Run `cmd login`.",
      });
    }
    // A session needs a confirmed sign-in, so the model probe runs only then.
    const cacheKey = version === null ? undefined : `${command}\u0000${version}`;
    const cachedEntry =
      probedModels !== undefined && cacheKey !== undefined
        ? yield* Ref.get(probedModels)
        : Option.none();
    const cachedModels =
      Option.isSome(cachedEntry) && cachedEntry.value.key === cacheKey
        ? cachedEntry.value.models
        : undefined;
    const listed =
      auth.status !== "authenticated"
        ? undefined
        : (cachedModels ??
          (yield* probeCommandCodeModels(settings, probeEnvironment).pipe(
            Effect.timeoutOption(
              resolveProviderProbeTimeoutMs("command-code", MODEL_PROBE_TIMEOUT_MS, environment),
            ),
            Effect.map(Option.getOrUndefined),
            Effect.tap((models) =>
              models !== undefined && probedModels !== undefined && cacheKey !== undefined
                ? Ref.set(probedModels, Option.some({ key: cacheKey, models }))
                : Effect.void,
            ),
            Effect.orElseSucceed(() => undefined),
          )));
    return snapshot(
      settings,
      checkedAt,
      {
        installed: true,
        version,
        status: auth.status === "authenticated" ? "ready" : "warning",
        auth,
        ...(auth.status === "authenticated"
          ? {}
          : { message: "Could not confirm the Command Code sign-in. Run `cmd status` to check." }),
      },
      listed,
    );
  },
);
