import type { ProviderDriverKind } from "@t3tools/contracts";
import { T } from "gt-react";

/** What turning on usage access lets :3 Code read for this agent. Keep in step with its usage reader. */
export function UsageAccessReads({ driver }: { readonly driver: ProviderDriverKind }) {
  switch (driver) {
    case "claudeAgent":
      return (
        <T>
          Reads its session history, and its sign-in to match limits to your account and ask
          Anthropic for your reset credits.
        </T>
      );
    case "opencode":
      return <T>Reads its usage database, and its Go key to ask OpenCode for your Go limits.</T>;
    case "command-code":
      return (
        <T>
          Reads its API key from COMMAND_CODE_API_KEY or ~/.commandcode/auth.json, to ask Command
          Code for your 5-hour and weekly usage.
        </T>
      );
    case "antigravity":
      return <T>Reads its conversation history, and its sign-in to ask Google for your limits.</T>;
    case "cursor":
      return <T>Asks Grok Build for your account's usage, using the API key you gave :3 Code.</T>;
    default:
      return <T>Reads its session history.</T>;
  }
}
