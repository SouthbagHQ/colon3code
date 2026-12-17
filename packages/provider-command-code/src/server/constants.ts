import type { OrchestrationV2ProviderCapabilities } from "@t3tools/contracts";
import { AcpProviderCapabilities } from "@t3tools/provider-acp/server/capabilities";

export const CommandCodeProviderCapabilities = {
  ...AcpProviderCapabilities,
  sessions: {
    ...AcpProviderCapabilities.sessions,
    supportsModelSwitchInSession: true,
  },
  tools: {
    ...AcpProviderCapabilities.tools,
    supportsMcpTools: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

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
