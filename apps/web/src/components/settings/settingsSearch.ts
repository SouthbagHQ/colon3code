import { HOSTED_APP_CHANNEL } from "~/branding";
import { isElectron } from "~/env";
import { isMacPlatform, isWindowsPlatform, normalizeSearchText } from "~/lib/utils";
import { STATIC_KEYBINDING_COMMANDS, type KeybindingCommand } from "@t3tools/contracts";
import type { EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  sourceControlClients,
  type SourceControlDefinition,
} from "@t3tools/client-runtime/source-control-clients";
import { DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";
import * as Schema from "effect/Schema";
import { mSource, msg, useMessages, type Msg } from "gt-react";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { writeLocalStorageValue } from "../../hooks/useLocalStorage";
import type { MessageResolver } from "../../i18n/messages";
import { commandLabel } from "./KeybindingsSettings.logic";
import type { ResolvedSettingsScope } from "./settingsScope";

export type SettingsPath =
  | "/settings/projects"
  | "/settings/general"
  | "/settings/diagnostics"
  | "/settings/voice"
  | "/settings/appearance"
  | "/settings/chat"
  | "/settings/diffs"
  | "/settings/keybindings"
  | "/settings/snap-shot"
  | "/settings/providers"
  | "/settings/tools"
  | "/settings/threads"
  | "/settings/browser"
  | "/settings/devices"
  | "/settings/scheduled-tasks"
  | "/settings/source-control"
  | "/settings/worktrees"
  | "/settings/connections"
  | "/settings/access"
  | "/settings/secrets"
  | "/settings/maintenance"
  | "/settings/labs"
  | "/settings/about"
  | "/settings/archived";

export type SettingsSearchScope =
  | "environment"
  | "environment-defaults"
  | "project-defaults"
  | "project"
  | "checkout"
  | "connections";

export interface SettingsSearchItem {
  readonly id: string;
  readonly title: string | Msg;
  readonly to: SettingsPath;
  readonly targetId?: string;
  readonly keybindingCommand?: KeybindingCommand;
  readonly searchTerms?: ReadonlyArray<string | Msg>;
  readonly scope?: SettingsSearchScope;
  readonly desktopOnly?: boolean;
  readonly macOnly?: boolean;
  readonly windowsOnly?: boolean;
  readonly releaseChannelOnly?: boolean;
  readonly secretProvidersOnly?: boolean;
  /** Shown when Tools is available on a connected environment. */
  readonly mcpGatewayOnly?: boolean;
  readonly cloudOnly?: boolean;
  readonly environmentOnly?: boolean;
  readonly providerSettingsOnly?: boolean;
  readonly localBackendManagementOnly?: boolean;
  readonly localEnvironmentOnly?: boolean;
  readonly primaryEnvironmentOnly?: boolean;
  readonly wslAvailableOnly?: boolean;
  readonly managedTunnelOnly?: boolean;
  readonly peerLinksOnly?: boolean;
  readonly fastWorktreeCheckoutOnly?: boolean;
  readonly agentFeedbackOnly?: boolean;
  readonly textGeneratorsOnly?: boolean;
  readonly secondary?: boolean;
  readonly requiresThreadAutoSettlement?: boolean;
}

export interface SettingsSearchAvailability {
  readonly localEnvironmentDisabled?: boolean;
  readonly hasCloudPublicConfig: boolean;
  readonly hasEnvironment: boolean;
  readonly hasProviderSettingsEnvironment: boolean;
  readonly canManageLocalBackend: boolean;
  readonly isWslSettingsRowVisible: boolean;
  readonly hasThreadAutoSettlement: boolean;
  readonly managedTunnelActive?: boolean;
  readonly hasPeerLinkHost?: boolean;
  readonly hasFastWorktreeCheckoutEnvironment?: boolean;
  readonly hasAgentFeedbackEnvironment?: boolean;
  /** An environment without a provider allow-list, which hides text generators. */
  readonly hasTextGeneratorsEnvironment?: boolean;
  readonly hasPrimaryEnvironment?: boolean;
  readonly hasSecretProvidersEnvironment?: boolean;
  readonly hasMcpGatewayEnvironment?: boolean;
}

export const SETTINGS_SECTION_LABELS: Readonly<Record<SettingsPath, string>> = {
  "/settings/diagnostics": msg("diagnostics"),
  "/settings/projects": msg("projects"),
  "/settings/general": msg("general"),
  "/settings/appearance": msg("appearance"),
  "/settings/chat": msg("chat"),
  "/settings/diffs": msg("diffs & pull requests"),
  "/settings/keybindings": msg("keybindings"),
  "/settings/snap-shot": msg("snapShots"),
  "/settings/providers": msg("providers"),
  "/settings/threads": msg("threads"),
  "/settings/browser": msg("browser"),
  "/settings/devices": msg("devices"),
  "/settings/scheduled-tasks": msg("scheduled tasks"),
  "/settings/tools": msg("Tools"),
  "/settings/source-control": msg("source control & issues"),
  "/settings/worktrees": msg("worktrees"),
  "/settings/connections": msg("environments"),
  "/settings/access": msg("sharing & access"),
  "/settings/secrets": msg("secrets"),
  "/settings/maintenance": msg("maintenance"),
  "/settings/labs": msg("labs"),
  "/settings/about": msg("about"),
  "/settings/voice": msg("voice"),
  "/settings/archived": msg("archive"),
};

/** Sidebar labels; an entry of its own lets a translator shorten one below its page title. */
export const SETTINGS_NAV_LABELS: Readonly<Record<SettingsPath, string | Msg>> = {
  ...SETTINGS_SECTION_LABELS,
  "/settings/source-control": msg({ context: "settings navigation item" })`source control & issues`,
  "/settings/access": msg({ context: "settings navigation item" })`sharing & access`,
};

type SettingsNavGroup = {
  readonly heading: string;
  readonly headingHidden?: true;
  readonly paths: ReadonlyArray<SettingsPath>;
};

/** Sidebar order. A group with a hidden heading is set apart on screen by space alone. */
const ALL_SETTINGS_NAV_GROUPS: ReadonlyArray<SettingsNavGroup> = [
  {
    heading: msg("preferences"),
    headingHidden: true,
    paths: [
      "/settings/general",
      "/settings/appearance",
      "/settings/chat",
      "/settings/diffs",
      "/settings/keybindings",
      "/settings/voice",
      "/settings/snap-shot",
    ],
  },
  {
    heading: msg("agents"),
    paths: [
      "/settings/providers",
      "/settings/tools",
      "/settings/threads",
      "/settings/browser",
      "/settings/devices",
      "/settings/scheduled-tasks",
    ],
  },
  {
    heading: msg("code"),
    paths: ["/settings/projects", "/settings/source-control", "/settings/worktrees"],
  },
  {
    heading: msg("connections"),
    paths: ["/settings/connections", "/settings/access", "/settings/secrets"],
  },
  {
    heading: msg("more"),
    headingHidden: true,
    paths: ["/settings/maintenance", "/settings/labs", "/settings/about", "/settings/archived"],
  },
];

/**
 * Sidebar groups. Secrets shows only when some environment's server enables secret providers, and
 * Tools when an environment has MCP servers to manage or the Labs gateway on.
 */
export function settingsNavGroups(
  hasSecretProvidersEnvironment: boolean,
  hasMcpGatewayEnvironment: boolean,
) {
  return NAV_GROUPS_BY_AVAILABILITY[
    `${hasSecretProvidersEnvironment ? 1 : 0}${hasMcpGatewayEnvironment ? 1 : 0}`
  ]!;
}

const navGroupsWithout = (hidden: ReadonlySet<string>) =>
  ALL_SETTINGS_NAV_GROUPS.map((group) => ({
    ...group,
    paths: group.paths.filter((path) => !hidden.has(path)),
  }));

/** Built once per combination, so the sidebar gets a stable list. */
const NAV_GROUPS_BY_AVAILABILITY: Readonly<Record<string, ReturnType<typeof navGroupsWithout>>> = {
  "11": navGroupsWithout(new Set()),
  "10": navGroupsWithout(new Set(["/settings/tools"])),
  "01": navGroupsWithout(new Set(["/settings/secrets"])),
  "00": navGroupsWithout(new Set(["/settings/secrets", "/settings/tools"])),
};

export function keybindingSearchAnchorId<Command extends KeybindingCommand>(command: Command) {
  return `keybinding-${command}` as const;
}

const untranslated = ((message) => message) as MessageResolver;

const KEYBINDING_SEARCH_ITEMS = STATIC_KEYBINDING_COMMANDS.toSorted((left, right) =>
  commandLabel(left).localeCompare(commandLabel(right)),
).map((command) => {
  const defaultKeys = DEFAULT_KEYBINDINGS.filter((binding) => binding.command === command).map(
    (binding) => binding.key,
  );
  return {
    id: keybindingSearchAnchorId(command),
    title: commandLabel(command, untranslated),
    to: "/settings/keybindings" as const,
    keybindingCommand: command,
    searchTerms: [command, ...defaultKeys],
    secondary: true,
  };
});

export function sourceControlHostSettingsSearchId(kind: string) {
  return `source-control-host-${kind}` as const;
}

/** Each host's own settings: its accounts and token, or the fields of its settings form. */
function sourceControlHostSearchItems(
  definitions: ReadonlyArray<SourceControlDefinition>,
): ReadonlyArray<
  SettingsSearchItem & { readonly id: ReturnType<typeof sourceControlHostSettingsSearchId> }
> {
  return definitions.flatMap((definition) => {
    if (!definition.settings) return [];
    const names = [definition.label, ...(definition.searchKeywords ?? [])].join(" ");
    const { credentials } = definition;
    return [
      {
        id: sourceControlHostSettingsSearchId(definition.kind),
        title: credentials
          ? msg`${{ label: definition.label }} accounts and token`
          : msg`${{ label: definition.label }} credentials`,
        to: "/settings/source-control" as const,
        searchTerms: [
          credentials
            ? `${names} ${credentials.cliName} account login user host switch multiple accounts disable sign in token personal access token pat api key credential${credentials.accountRules ? " owner organization org work company per repository" : ""}`
            : `${names} ${Object.keys(definition.settings.fields).join(" ")} token credentials sign in`,
        ],
        environmentOnly: true,
        scope: "environment-defaults" as const,
      },
    ];
  });
}

/** For settings that apply to every host. */
const SOURCE_CONTROL_HOST_LABELS = sourceControlClients.definitions
  .map((definition) => definition.label)
  .join(" ");
const SOURCE_CONTROL_HOST_TERMS = sourceControlClients.definitions
  .flatMap((definition) => [definition.label, ...(definition.searchKeywords ?? [])])
  .join(" ");

const SETTINGS_SEARCH_ITEMS = [
  {
    id: "storage-worktree-keep-when",
    targetId: "storage-worktrees",
    title: msg("keep worktrees with local changes"),
    to: "/settings/worktrees",
    scope: "project-defaults",
    searchTerms: [
      msg(
        "any local files uncommitted changes edited tracked files ignored env build output cleanup",
      ),
    ],
  },
  {
    id: "storage-delete-now",
    title: msg("delete now"),
    to: "/settings/maintenance",
    scope: "environment-defaults",
    searchTerms: [msg("storage cleanup run now results report removed kept failed")],
  },
  {
    id: "storage-worktrees",
    title: msg("worktree cleanup"),
    to: "/settings/worktrees",
    scope: "project-defaults",
    searchTerms: [
      msg("automatic worktree cleanup"),
      msg("Delete worktrees with deleted threads"),
      msg("delete merged worktrees"),
      msg("delete inactive worktrees"),
      msg("delete settled worktrees"),
      msg("delete unchanged worktrees"),
      msg(
        "disk storage automatic delete deleted archived threads old inactive merged settled unchanged worktrees retention days project inherit off custom",
      ),
    ],
  },
  {
    id: "storage-worktrees-location",
    title: msg("worktree location"),
    to: "/settings/worktrees",
    scope: "environment-defaults",
    searchTerms: [
      msg({ context: "settings section about creating worktrees" })`creation`,
      msg("worktree location folder directory path drive external disk"),
    ],
  },
  {
    id: "storage-artifacts",
    title: msg("artifacts and logs"),
    to: "/settings/maintenance",
    scope: "environment-defaults",
    searchTerms: [
      msg(
        "disk storage delete old browser artifacts screenshots captures rotated logs cleanup retention",
      ),
    ],
  },
  {
    id: "project-defaults",
    title: msg("project defaults and overrides"),
    to: "/settings/threads",
    scope: "project-defaults",
    searchTerms: [msg("model workspace environments projects inheritance checkout")],
  },
  {
    id: "project-overview",
    title: msg("project overview"),
    to: "/settings/projects",
    searchTerms: [
      msg("Pin"),
      msg("Pinned projects come first in project pickers."),
      msg("name icon emoji image checkout remove delete"),
    ],
  },
  {
    id: "default-model",
    title: msg("default model"),
    to: "/settings/threads",
    scope: "project-defaults",
    searchTerms: [msg("new thread project provider reasoning effort")],
  },
  {
    id: "fallback-model",
    title: msg("fallback model"),
    to: "/settings/threads",
    scope: "environment-defaults",
    searchTerms: [msg("fallback agent provider out of usage new threads")],
    environmentOnly: true,
  },
  {
    id: "default-permissions",
    title: msg("permissions"),
    to: "/settings/threads",
    scope: "project-defaults",
    searchTerms: [
      msg("new thread default runtime mode supervised approvals auto accept edits full access"),
    ],
  },
  {
    id: "color-scheme",
    title: msg("color scheme"),
    to: "/settings/appearance",
    searchTerms: [msg("appearance light dark system mode")],
    targetId: "appearance",
  },
  {
    id: "theme",
    title: msg("themes"),
    to: "/settings/appearance",
    searchTerms: [msg("appearance colors palette custom import")],
    targetId: "appearance",
  },
  {
    // Prefixed because the slider control already owns the `appearance-contrast` id.
    id: "setting-appearance-contrast",
    title: msg("contrast"),
    to: "/settings/appearance",
    searchTerms: [msg("colors borders interface")],
  },
  {
    // Prefixed because the slider control already owns the `glass-opacity` id.
    id: "setting-glass-opacity",
    title: msg("glass opacity"),
    to: "/settings/appearance",
    searchTerms: [msg("transparent transparency solid menus dialogs composer")],
  },
  {
    id: "diff-color-scheme",
    title: msg("diff colors"),
    to: "/settings/diffs",
    searchTerms: [
      msg("red green blue orange additions deletions changes counts palette colorblind"),
    ],
  },
  {
    id: "chat-width",
    title: msg("chat width"),
    to: "/settings/appearance",
    searchTerms: [msg("wide full width column layout messages composer monitor")],
  },
  {
    id: "html-preview-width",
    title: msg("HTML preview width"),
    to: "/settings/appearance",
    searchTerms: [msg("wide full width inline page render chart dashboard artifact centered")],
  },
  {
    id: "thread-details-items",
    title: msg("thread details"),
    to: "/settings/appearance",
    searchTerms: [
      msg(
        "customize show hide panel card environment editor scripts branch pull request git changes servers automations lineage usage limits 5 hour weekly quota tokens context window",
      ),
    ],
  },
  {
    id: "sidebar-row-layout",
    title: msg("Sidebar thread rows"),
    to: "/settings/appearance",
    searchTerms: [
      msg(
        "customize layout sidebar thread row card line branch worktree environment machine project pull request issues terminals agents hide move",
      ),
    ],
  },
  {
    id: "effort-display",
    title: msg("effort display"),
    to: "/settings/appearance",
    searchTerms: [msg("reasoning effort thinking bars graph word label level composer")],
  },
  {
    id: "math-rendering",
    title: msg("render math"),
    to: "/settings/appearance",
    searchTerms: [msg("latex tex katex equations formulas markdown")],
  },
  {
    id: "token-metrics",
    title: msg("show token speed"),
    to: "/settings/appearance",
    searchTerms: [msg("tokens per second tps tok/s speed time to first token ttft throughput")],
  },
  {
    id: "panel-animations",
    title: msg("panel animations"),
    to: "/settings/appearance",
  },
  {
    id: "environment-identification",
    title: msg("environment identification"),
    to: "/settings/appearance",
    searchTerms: [msg("dev nightly latest channel artwork pill label hide none")],
  },
  {
    id: "interface-font",
    title: msg("interface font"),
    to: "/settings/appearance",
    searchTerms: [msg("typography family size system sans")],
  },
  {
    id: "prompt-font",
    title: msg("prompt font"),
    to: "/settings/appearance",
    searchTerms: [msg("typography family size composer input")],
  },
  {
    id: "code-font",
    title: msg("code font"),
    to: "/settings/appearance",
    searchTerms: [msg("typography family size monospace code blocks diffs file previews")],
  },
  {
    id: "terminal-font",
    title: msg("terminal font"),
    to: "/settings/appearance",
    searchTerms: [msg("typography family size monospace output")],
  },
  {
    id: "separate-fonts",
    title: msg("separate fonts"),
    to: "/settings/appearance",
    searchTerms: [msg("typography advanced prompt code terminal font family size individually")],
  },
  {
    id: "font-smoothing",
    title: msg("font smoothing"),
    to: "/settings/appearance",
    searchTerms: [msg("typography text grayscale anti aliasing macos thin")],
    macOnly: true,
  },
  {
    id: "word-wrap",
    title: msg("word wrap"),
    to: "/settings/appearance",
    searchTerms: [msg("long lines code blocks diffs file previews")],
  },
  {
    id: "composer-context",
    title: msg("composer context"),
    to: "/settings/appearance",
  },
  {
    id: "shared-panel-width",
    title: msg("Shared panel width"),
    to: "/settings/appearance",
    searchTerms: [msg("right side panel diff changes browser resize size every all threads")],
  },
  {
    id: "project-grouping",
    title: msg("project grouping"),
    to: "/settings/general",
    searchTerms: [msg("combine matching repositories environments sidebar")],
  },
  {
    id: "navigation-entries",
    title: msg("navigation entries"),
    to: "/settings/general",
    searchTerms: [msg("hide show sidebar tabs pull requests issues usage")],
  },
  {
    id: "project-order",
    title: msg("project order"),
    to: "/settings/general",
    searchTerms: [msg("sort projects sidebar manual created recent")],
  },
  {
    id: "snooze-options",
    title: msg("snooze options"),
    to: "/settings/threads",
    searchTerms: [msg("snooze presets times later tonight tomorrow next week remind")],
    environmentOnly: true,
    scope: "environment-defaults",
  },
  {
    id: "snooze-limited-threads",
    title: msg("snooze until limits reset"),
    to: "/settings/threads",
    searchTerms: [msg("usage quota rate limit reset wake recover continue")],
  },
  {
    id: "auto-resume-limited-threads",
    title: msg("resume after usage limits"),
    to: "/settings/threads",
    searchTerms: [msg("usage quota rate limit reset recover continue")],
  },
  {
    id: "working-shelf",
    title: msg("working section"),
    to: "/settings/general",
    searchTerms: [msg("hide fold running monitoring threads inbox sidebar shelf")],
  },
  {
    id: "boring-sidebar",
    title: msg("boring sidebar (group by project)"),
    to: "/settings/labs",
    searchTerms: [msg("beta folders project tree classic sidebar")],
  },
  {
    id: "thread-groups",
    title: msg("thread groups"),
    to: "/settings/labs",
    scope: "environment-defaults",
    searchTerms: [
      msg(
        "beta group related threads sidebar machines add to group move to group organize by topic projects forks subagents",
      ),
    ],
  },
  {
    id: "thread-group-tint",
    title: msg("group color background"),
    to: "/settings/labs",
    searchTerms: [msg("beta thread group tint colour background highlight sidebar")],
  },
  {
    id: "boring-sidebar-multiline",
    title: msg("two-line folder rows"),
    to: "/settings/labs",
    // Shown inside the boring sidebar row only while it is on, so search lands on the parent.
    targetId: "boring-sidebar",
    searchTerms: [msg("beta boring sidebar folder rows multiline branch pull request details")],
  },
  {
    id: "broadcast-mode",
    title: msg("Broadcast mode"),
    to: "/settings/labs",
    searchTerms: [msg("streaming screen sharing privacy secrets")],
  },
  {
    id: "thread-popout-windows",
    title: msg("thread pop-out windows"),
    to: "/settings/labs",
    searchTerms: [msg("beta popout pop out detach floating standalone thread window")],
    desktopOnly: true,
  },

  {
    id: "open-threads-at-last-user-message",
    title: msg("open threads at your last message"),
    to: "/settings/chat",
    searchTerms: [msg("scroll position anchor jump bottom end last message reply start reading")],
  },
  {
    id: "tool-call-visibility",
    title: msg("tool calls in chat"),
    to: "/settings/chat",
    searchTerms: [
      msg(
        "hide tool calls commands edits searches work log activity quiet chat zen final answers only",
      ),
    ],
  },
  {
    id: "screen-reader-announcements",
    title: msg("screen reader announcements"),
    to: "/settings/chat",
    searchTerms: [
      msg(
        "accessibility a11y screen reader nvda jaws voiceover orca narrator speech announce read aloud messages activity steps",
      ),
    ],
  },
  {
    id: "screen-reader-window-title",
    title: msg("screen reader window title"),
    to: "/settings/chat",
    searchTerms: [
      msg(
        "accessibility a11y screen reader nvda jaws voiceover orca narrator window title tab title alt tab taskbar thread status order working approval",
      ),
    ],
  },
  {
    id: "guest-links",
    title: msg("guest links"),
    to: "/settings/labs",
    scope: "environment-defaults",
    searchTerms: [msg("beta share guest invite link teammate watch t3 connect tunnel")],
  },
  {
    id: "workflows-beta",
    title: msg("Workflows"),
    to: "/settings/labs",
    scope: "environment-defaults",
    searchTerms: [msg("beta workflow durable runs automation steps schedule webhook folder")],
  },
  {
    id: "workflow-skipped-runs",
    title: msg("Skipped runs kept"),
    to: "/settings/labs",
    // Shown only while workflows are on, so search lands on the switch that turns them on.
    targetId: "workflows-beta",
    scope: "environment-defaults",
    searchTerms: [msg("workflow history retention delete old skipped runs webhook")],
  },
  {
    id: "background-compaction-beta",
    title: msg("background compaction"),
    to: "/settings/labs",
    scope: "environment-defaults",
    searchTerms: [
      msg("beta compact compaction context window summarize pause codex claude pi opencode"),
    ],
  },
  {
    id: "mcp-gateway-beta",
    title: msg("MCP gateway"),
    to: "/settings/labs",
    scope: "environment-defaults",
    searchTerms: [msg("beta mcp server gateway sign in oauth token claude codex connector proxy")],
  },
  {
    id: "simlock-hosts",
    title: msg("Simlock device hosts (alpha)"),
    to: "/settings/labs",
    scope: "environment-defaults",
    searchTerms: [
      msg("beta alpha simlock callstack simulator emulator ios android pool lease gateway"),
    ],
  },
  {
    id: "worktree-fast-checkout",
    title: msg("fast worktree checkout"),
    to: "/settings/labs",
    scope: "environment",
    fastWorktreeCheckoutOnly: true,
    searchTerms: [msg("beta fast worktree checkout clone apfs copy-on-write cache macos speed")],
  },
  {
    id: "voice-transcription-destination",
    title: msg("transcribe with"),
    to: "/settings/voice",
    searchTerms: [
      msg(
        "send microphone audio dictation destination speech voice stt transcription environment machine consent privacy cloud OpenAI Grok OpenRouter",
      ),
    ],
  },
  {
    id: "read-aloud",
    title: msg("Read aloud"),
    to: "/settings/voice",
    searchTerms: [
      msg("tts text to speech speak read aloud Grok OpenRouter ElevenLabs voice playback"),
    ],
  },
  {
    id: "voice-microphone",
    title: msg("microphone"),
    to: "/settings/voice",
    searchTerms: [msg("mic input audio device order priority preferred")],
  },
  {
    id: "dictation-shortcut-mode",
    title: msg("dictation shortcut"),
    to: "/settings/voice",
    searchTerms: [msg("speech voice keyboard hotkey hold toggle auto")],
  },
  {
    id: "speech-language",
    title: msg("transcription language"),
    to: "/settings/voice",
    searchTerms: [msg("speech voice translate english auto detect")],
  },
  {
    id: "speech-dictionary",
    title: msg("dictionary"),
    to: "/settings/voice",
    searchTerms: [
      msg("Your dictionary"),
      msg("speech voice transcription vocabulary names glossary alias"),
    ],
  },
  {
    id: "speech-project-dictionary",
    title: msg("project dictionary"),
    to: "/settings/voice",
    scope: "project-defaults",
    searchTerms: [
      msg("shared dictionary"),
      msg("speech voice transcription vocabulary shared dictionary team environment glossary"),
    ],
  },
  {
    id: "speech-post-processing-model",
    title: msg("cleanup model"),
    to: "/settings/voice",
    scope: "environment",
    searchTerms: [msg("speech voice transcript cleanup provider model post-processing")],
  },
  {
    id: "speech-correction-word",
    title: msg("correction cue"),
    to: "/settings/voice",
    searchTerms: [msg("speech voice cleanup sorry scratch that fix mistake")],
  },
  {
    id: "speech-silence-filtering",
    title: msg("silence filtering"),
    to: "/settings/voice",
    searchTerms: [msg("voice speech vad silero pauses noise")],
  },
  {
    id: "remove-filler-words",
    title: msg("remove filler words"),
    to: "/settings/voice",
    searchTerms: [msg("voice speech transcription hesitation um uh cleanup")],
  },
  {
    id: "speech-post-processing",
    title: msg("clean up transcripts"),
    to: "/settings/voice",
    searchTerms: [
      msg("Cleanup"),
      msg("speech transcription polish clean provider prompt post-processing"),
    ],
  },
  {
    id: "voice-raw-audio",
    title: msg("raw audio"),
    to: "/settings/voice",
    searchTerms: [
      msg("Attach a recording instead of transcribing it when the model supports audio."),
    ],
  },
  {
    id: "speech-models",
    title: msg("transcription models"),
    to: "/settings/voice",
    searchTerms: [
      msg(
        "speech voice stt download whisper parakeet canary moonshine accuracy speed benchmark languages",
      ),
    ],
  },
  {
    id: "speech-hardware",
    title: msg("transcription hardware and model unloading"),
    to: "/settings/voice",
    searchTerms: [msg("speech voice stt advanced gpu cpu acceleration memory unload idle")],
  },
  {
    id: "speech-streaming",
    title: msg("streaming transcription"),
    to: "/settings/voice",
    searchTerms: [
      msg("speech voice stt advanced native live preview batch after stopping slow lag"),
    ],
  },
  {
    id: "microphone-test",
    title: msg("test microphone"),
    to: "/settings/voice",
    searchTerms: [msg("test mic audio playback loopback record input level")],
  },
  {
    id: "transcription-test",
    title: msg("test model"),
    to: "/settings/voice",
    searchTerms: [msg("test voice speech model transcription recognition")],
  },
  {
    id: "auto-settle-inactive-threads",
    title: msg("auto-settle inactive threads"),
    to: "/settings/threads",
    searchTerms: [msg("sidebar inactivity days no activity automatically")],
    requiresThreadAutoSettlement: true,
    scope: "project-defaults",
  },
  {
    id: "compact-idle-threads",
    title: msg("compact idle threads"),
    to: "/settings/providers",
    scope: "environment-defaults",
    searchTerms: [msg("claude context compaction idle cache tokens usage summary resume")],
  },
  {
    id: "auto-settle-merged-threads",
    title: msg("auto-settle merged threads"),
    to: "/settings/threads",
    searchTerms: [msg("pull request merge closed automatically sidebar")],
    requiresThreadAutoSettlement: true,
    scope: "project-defaults",
  },
  {
    id: "keep-threads-with-pull-requests",
    title: msg("keep threads with a PR"),
    to: "/settings/threads",
    targetId: "auto-settle-inactive-threads",
    searchTerms: [msg("pull request inactivity auto-settle merge close sidebar")],
    requiresThreadAutoSettlement: true,
    scope: "project-defaults",
  },
  {
    id: "days-before-auto-settle",
    title: msg("days of inactivity before auto-settle"),
    to: "/settings/threads",
    targetId: "auto-settle-inactive-threads",
    searchTerms: [msg("thread timeout activity sidebar")],
    requiresThreadAutoSettlement: true,
    scope: "project-defaults",
  },
  {
    id: "thread-notifications",
    title: msg("thread notifications"),
    to: "/settings/general",
    searchTerms: [msg("notification sound alert completion input approval desktop")],
  },
  {
    id: "in-app-notifications",
    title: msg("in-app notifications"),
    to: "/settings/general",
    searchTerms: [msg("notification toast popup completion input approval failure")],
  },
  {
    id: "language",
    title: msg("language"),
    to: "/settings/general",
    searchTerms: [
      msg(
        "locale translation english deutsch german español spanish français french português portuguese brasil brazilian chinese 中文 japanese 日本語 korean 한국어 russian русский swedish svenska sprache idioma langue 语言 言語 언어 язык",
      ),
    ],
  },
  {
    id: "usage-limits-show-used",
    title: msg("show usage consumed"),
    to: "/settings/general",
    searchTerms: [msg("usage limits bars direction used remaining quota percent")],
  },
  {
    id: "time-format",
    title: msg("time format"),
    to: "/settings/general",
    searchTerms: [msg("timestamp clock locale system browser os 12 hour 24 hour")],
  },
  {
    id: "response-streaming",
    title: msg("response streaming"),
    to: "/settings/threads",
    scope: "project-defaults",
    searchTerms: [msg("output token paragraph buffered wait turn legacy")],
  },
  {
    id: "hide-whitespace-changes",
    title: msg("hide whitespace changes"),
    to: "/settings/diffs",
    searchTerms: [msg("diff ignore spaces edits default")],
  },
  {
    id: "default-diff-file-state",
    title: msg("default diff file state"),
    to: "/settings/diffs",
    searchTerms: [msg("collapsed expanded collapse expand files pull request pr code tab")],
  },
  {
    id: "diff-layout",
    title: msg("diff layout"),
    to: "/settings/diffs",
    searchTerms: [msg("stacked split side by side unified inline view")],
  },
  {
    id: "proactive-panels",
    title: msg("open subagents, pull requests, and changes panels proactively"),
    to: "/settings/diffs",
    searchTerms: [
      msg(
        "proactive automatically open subagents agents diff pull request pr right panel agent completion",
      ),
    ],
  },
  {
    id: "skills-in-slash-menu",
    title: msg("show skills in slash menu"),
    to: "/settings/chat",
    searchTerms: [msg("command menu dollar $ slash /")],
  },
  {
    id: "composer-rich-text",
    title: msg("rich text composer"),
    to: "/settings/chat",
    searchTerms: [msg("composer rich text tiptap bold italic markdown styled wysiwyg")],
  },
  {
    id: "send-shortcut",
    title: msg("send shortcut"),
    to: "/settings/chat",
    searchTerms: [msg("enter return command ctrl multiline prompt new line composer")],
  },
  {
    id: "resize-image-attachments",
    title: msg("resize image attachments"),
    to: "/settings/chat",
    searchTerms: [
      msg("downscale scale 2000px original full resolution photo screenshot upload composer"),
    ],
  },
  {
    id: "follow-up-behavior",
    title: msg("follow-up behavior"),
    to: "/settings/chat",
    searchTerms: [
      msg("follow-ups"),
      msg("queue steer running turn send default behavior composer"),
    ],
  },
  {
    id: "side-thread-open-target",
    title: msg("open subagents and side chats in"),
    to: "/settings/chat",
    searchTerms: [
      msg(
        "subagent side chat linked thread click right panel side panel main view command ctrl middle click",
      ),
    ],
  },
  {
    id: "provider-update-checks",
    title: msg("provider update checks"),
    to: "/settings/maintenance",
    searchTerms: [
      msg(
        "installed cli versions newer available codex claude cursor grok fx kiro opencode southbag code",
      ),
    ],
    scope: "environment-defaults",
  },
  {
    id: "continue-threads-after-server-update",
    title: msg("continue threads after restarts"),
    to: "/settings/maintenance",
    scope: "project-defaults",
    searchTerms: [
      msg(
        "resume running active interrupted work restart reboot machine crash desktop update automatically",
      ),
    ],
  },
  {
    id: "keep-awake-while-agents-work",
    title: msg("keep awake while agents work"),
    to: "/settings/maintenance",
    scope: "environment-defaults",
    searchTerms: [msg("caffeinate sleep prevent stay awake power laptop lid inhibit")],
  },
  {
    id: "background-activity",
    title: msg("background activity"),
    to: "/settings/maintenance",
    scope: "environment-defaults",
    searchTerms: [
      msg(
        "balanced performance battery saver advanced git fetch provider health refresh host power monitor idle policy",
      ),
    ],
  },
  {
    id: "new-threads",
    title: msg("new threads"),
    to: "/settings/threads",
    scope: "project-defaults",
    searchTerms: [msg("default workspace mode draft local worktree")],
  },
  {
    id: "worktree-submodules",
    title: msg("submodules"),
    to: "/settings/worktrees",
    scope: "project-defaults",
    searchTerms: [
      msg({ context: "settings section about creating worktrees" })`creation`,
      msg("git submodule init recursive top-level none worktree t3.json"),
    ],
  },
  {
    id: "start-from-origin",
    title: msg("start from remote"),
    to: "/settings/worktrees",
    scope: "project-defaults",
    searchTerms: [
      msg({ context: "settings section about creating worktrees" })`creation`,
      msg("new worktrees start remote origin latest fetched branch local"),
    ],
  },
  {
    id: "add-project-starts-in",
    title: msg("add project starts in"),
    to: "/settings/threads",
    scope: "environment-defaults",
    searchTerms: [msg("new projects"), msg("base directory folder browser path home")],
  },
  {
    id: "ghq-clone-layout",
    title: msg("clone into host folders"),
    to: "/settings/threads",
    scope: "environment-defaults",
    searchTerms: [
      msg("new projects"),
      msg("ghq clone destination host owner repository root layout"),
    ],
  },
  {
    id: "unpin-confirmation",
    title: msg("unpin confirmation"),
    to: "/settings/general",
    searchTerms: [msg("confirmations"), msg("ask before thread pinned section")],
  },
  {
    id: "archive-confirmation",
    title: msg("archive confirmation"),
    to: "/settings/general",
    searchTerms: [msg("confirmations"), msg("ask before thread second click inline action")],
  },
  {
    id: "delete-confirmation",
    title: msg("delete confirmation"),
    to: "/settings/general",
    searchTerms: [msg("confirmations"), msg("ask before thread chat history")],
  },
  {
    id: "terminal-close-confirmation",
    title: msg("Terminal close confirmation"),
    to: "/settings/general",
    searchTerms: [msg("confirmations"), "ask before delete stop process shell console history"],
  },
  {
    id: "quit-confirmation",
    title: msg("quit shortcut"),
    to: "/settings/general",
    searchTerms: [
      msg("confirmations"),
      msg("confirmation desktop app exit direct hold double click press twice"),
    ],
    desktopOnly: true,
  },
  {
    id: "text-generation-model",
    title: msg("text generation model"),
    to: "/settings/threads",
    scope: "project-defaults",
    searchTerms: [msg("generated thread titles source control content default provider")],
  },
  {
    id: "prompt-suggestions",
    title: msg("suggest next prompt"),
    to: "/settings/threads",
    scope: "environment-defaults",
    searchTerms: [
      msg(
        "tab complete autocomplete completion predict next prompt message claude codex ghost text",
      ),
    ],
  },
  {
    id: "thread-title-instructions",
    title: msg("thread title instructions"),
    to: "/settings/threads",
    scope: "project-defaults",
    searchTerms: [msg("generated thread titles prompt custom style naming rename regenerate")],
  },
  {
    id: "app-version",
    title: msg("version"),
    to: "/settings/about",
    searchTerms: [msg("about check for updates download install upgrade release")],
  },
  {
    id: "update-track",
    title: msg("update track"),
    to: "/settings/about",
    searchTerms: [msg("release channel stable latest nightly prerelease")],
    releaseChannelOnly: true,
  },
  {
    id: "cli-command",
    title: msg("t3 command"),
    to: "/settings/about",
    searchTerms: [msg("cli terminal shell path install command line")],
    desktopOnly: true,
  },
  {
    id: "mobile-app",
    title: msg("mobile app"),
    to: "/settings/about",
    searchTerms: [msg("phone tablet iPhone iPad iOS Android App Store Google Play QR")],
  },
  {
    id: "welcome-page",
    title: msg("welcome page"),
    to: "/settings/about",
    primaryEnvironmentOnly: true,
    searchTerms: [msg("onboarding setup first run getting started agents import projects")],
  },
  {
    id: "privacy-policy",
    title: msg("privacy policy"),
    to: "/settings/about",
    searchTerms: [msg("legal"), msg("telemetry analytics usage data tracking legal opt out")],
  },
  {
    id: "telemetry-export",
    title: msg("OpenTelemetry export"),
    to: "/settings/diagnostics",
    targetId: "telemetry-export",
    scope: "environment",
    searchTerms: [msg("OTel OTLP telemetry export endpoints logs traces metrics Grafana")],
  },
  {
    id: "diagnostics",
    title: msg("diagnostics"),
    to: "/settings/maintenance",
    searchTerms: [
      msg("logs traces processes resource history failures spans cpu memory"),
      msg("Live Processes"),
      msg("Latest Failures"),
      msg("Most Common Failures"),
      msg("Slowest Spans"),
      msg("Top Span Names"),
      msg("resource monitor"),
      msg("host & collection"),
      msg("resource timeline"),
      msg("live process tree"),
      msg("instrumented application I/O"),
    ],
  },
  {
    id: "agent-feedback",
    title: msg("Agent feedback"),
    to: "/settings/maintenance",
    scope: "environment-defaults",
    agentFeedbackOnly: true,
    searchTerms: [
      msg("report bug problem t3 team send feedback agents tools automatic when i ask"),
    ],
  },
  {
    id: "open-source-licenses",
    title: msg("open source licenses"),
    to: "/settings/about",
    searchTerms: [msg("legal"), msg("Third-party notices")],
  },
  {
    id: "keybindings",
    title: msg("keybindings"),
    to: "/settings/keybindings",
    searchTerms: [msg("keyboard shortcuts hotkeys commands bindings json")],
  },
  ...KEYBINDING_SEARCH_ITEMS,
  {
    id: "snap-shot-enabled",
    title: msg("snapShots"),
    searchTerms: [msg("window capture screenshot")],
    to: "/settings/snap-shot",
  },
  {
    id: "snap-shot-accessibility",
    title: msg("include app text"),
    to: "/settings/snap-shot",
    targetId: "snap-shot-enabled",
    searchTerms: [
      msg("capture accessibility data text UI structure elements privacy omit agent context"),
    ],
  },
  {
    id: "snap-shot-shortcut",
    title: msg("capture shortcut"),
    to: "/settings/snap-shot",
    targetId: "snap-shot-enabled",
  },
  {
    id: "snap-shot-sound",
    title: msg("capture sound"),
    to: "/settings/snap-shot",
    targetId: "snap-shot-enabled",
  },
  {
    id: "snap-shot-flash",
    title: msg("capture flash"),
    to: "/settings/snap-shot",
    targetId: "snap-shot-enabled",
  },
  {
    id: "snap-shot-animations",
    title: msg("capture animations"),
    to: "/settings/snap-shot",
    targetId: "snap-shot-enabled",
  },
  {
    id: "providers",
    title: msg("providers"),
    to: "/settings/providers",
    searchTerms: [
      msg("ChatGPT account"),
      msg(
        "agents cli codex claude cursor grok fx kiro opencode antigravity southbag code kevin google sign in sign out install subscription instances authentication api key models configuration binary path config directory codex_home shadow home endpoint arguments environment variables display name accent color custom favorite hidden auto compact native sessions import resume",
      ),
    ],
  },
  {
    id: "usage-providers",
    title: msg("usage providers"),
    to: "/settings/providers",
    searchTerms: [
      msg(
        "usage sources CLIProxyAPI CLI proxy hub quota subscription limits management key add remove",
      ),
    ],
    providerSettingsOnly: true,
  },
  {
    id: "text-generators",
    title: msg("text generators"),
    to: "/settings/providers",
    searchTerms: [
      msg(
        "model api api key openai openrouter anthropic ollama lm studio custom endpoint base url thread titles commit messages",
      ),
    ],
    providerSettingsOnly: true,
    textGeneratorsOnly: true,
  },
  {
    id: "provider-auto-update",
    title: msg("automatically update provider CLIs"),
    to: "/settings/providers",
    providerSettingsOnly: true,
  },
  {
    id: "provider-health-check-interval",
    title: msg("health check interval"),
    to: "/settings/providers",
    searchTerms: [
      msg("refresh availability versions auth state models background probes seconds off"),
    ],
    providerSettingsOnly: true,
  },
  {
    id: "scheduled-tasks",
    title: msg("scheduled tasks"),
    to: "/settings/scheduled-tasks",
  },
  {
    id: "mcp-servers",
    title: msg("MCP servers"),
    to: "/settings/tools",
    scope: "environment",
    mcpGatewayOnly: true,
    // One entry: Found in your agents is hidden from connections that can't add servers.
    searchTerms: [
      msg("tools mcp server add edit remove sign in sign out oauth gateway connector token revoke"),
      msg("import mcp servers claude codex grok cursor kiro antigravity config"),
    ],
  },
  {
    id: "agent-browser-access",
    title: msg("agent browser access"),
    to: "/settings/browser",
    scope: "project-defaults",
    searchTerms: [msg("allow disable enable open drive preview tools sessions project override")],
  },
  {
    id: "device-sources",
    title: msg("device sources"),
    to: "/settings/devices",
    searchTerms: [
      msg(
        "device hosts ssh remote mac mini identity key connection eas expo cloud simlock pool gateway local simulators",
      ),
    ],
  },
  {
    id: "agent-device-access",
    title: msg("agents can use devices"),
    to: "/settings/devices",
    targetId: "devices",
    searchTerms: [msg("allow simulator emulator ios android drive tools sessions")],
  },
  {
    id: "device-hub",
    title: msg("use devices"),
    to: "/settings/devices",
    targetId: "devices",
    searchTerms: [msg("device hub simulator emulator ios android install start version")],
  },
  {
    id: "device-platform-support",
    title: msg("local simulators"),
    to: "/settings/devices",
    targetId: "device-sources",
    searchTerms: [msg("simulator support xcode android studio sdk avd runtime")],
  },
  {
    id: "browser-profiles",
    title: msg("browser profiles"),
    to: "/settings/browser",
    targetId: "browser",
    searchTerms: [msg("browsing")],
  },
  {
    id: "browser-default-profile",
    title: msg("default browser profile"),
    to: "/settings/browser",
    targetId: "browser-profiles",
  },
  {
    id: "browser-default-viewport",
    title: msg("default browser viewport"),
    to: "/settings/browser",
    searchTerms: [msg("preview size width height device desktop mobile rotate")],
  },
  {
    id: "browser-default-zoom",
    title: msg("default browser zoom"),
    to: "/settings/browser",
    searchTerms: [msg("preview page scale tabs percent")],
  },
  {
    id: "browser-default-appearance",
    title: msg("default browser appearance"),
    to: "/settings/browser",
    searchTerms: [msg("preview color scheme light dark system os")],
  },
  {
    id: "browser-recording-frame-rate",
    title: msg("browser recording frame rate"),
    to: "/settings/browser",
  },
  {
    id: "browser-recording-key-presses",
    title: msg("show key presses in recordings"),
    to: "/settings/browser",
    searchTerms: [msg("browser preview keyboard shortcuts keystrokes overlay capture")],
  },
  {
    id: "browser-recording-mouse-presses",
    title: msg("show mouse presses in recordings"),
    to: "/settings/browser",
    searchTerms: [msg("browser preview clicks buttons drag overlay capture")],
  },
  {
    id: "browser-link-target",
    title: msg("open links in"),
    to: "/settings/browser",
    searchTerms: [msg("links default browser in-app browser external open")],
  },
  {
    id: "browser-search-engine",
    title: msg("search engine"),
    to: "/settings/browser",
    searchTerms: [msg("address bar duckduckgo google bing brave kagi ecosia custom url")],
  },
  {
    id: "pull-request-links-open-in-app",
    title: msg("open pull requests in :3 Code"),
    to: "/settings/diffs",
    searchTerms: [
      `pr commit links ${SOURCE_CONTROL_HOST_LABELS} browser external click default pull request view panel`,
    ],
  },
  {
    id: "browser-auto-show-floating-preview",
    title: msg("auto-show floating preview"),
    to: "/settings/browser",
    searchTerms: [msg("agent opens browser device simulator pop into view hide")],
  },
  {
    id: "automatic-pull",
    title: msg("automatically pull"),
    to: "/settings/source-control",
    scope: "project-defaults",
    searchTerms: [msg("auto pull default branch current checkout fast forward upstream")],
  },
  {
    id: "remove-agent-credits-on-merge",
    title: msg("remove agent credits when merging"),
    to: "/settings/source-control",
    scope: "project-defaults",
    searchTerms: [
      `pull request ${SOURCE_CONTROL_HOST_LABELS} squash co-authored-by attribution claude codex generated`,
    ],
  },
  {
    id: "pull-request-merge-method",
    title: msg("default merge method"),
    to: "/settings/source-control",
    scope: "project-defaults",
    searchTerms: [msg("pull request merge squash rebase last selected")],
  },
  {
    id: "issue-trackers",
    title: msg("issue trackers"),
    to: "/settings/source-control",
    scope: "environment-defaults",
    searchTerms: [msg("linear jira issues tracker team api key connect bind project")],
  },
  {
    id: "source-control",
    title: msg("source control"),
    to: "/settings/source-control",
    scope: "environment-defaults",
    searchTerms: [
      msg("Version Control"),
      msg("server environment"),
      `version control git ${SOURCE_CONTROL_HOST_TERMS} hosting integrations credentials scan server environment`,
    ],
  },
  {
    id: "git-fetch-interval",
    title: msg("Git fetch interval"),
    to: "/settings/maintenance",
    targetId: "background-activity",
    searchTerms: [
      msg("automatic remote branch refresh background credentials security keys seconds off"),
    ],
    environmentOnly: true,
    scope: "environment-defaults",
  },
  {
    id: "worktree-branch-naming",
    title: msg("worktree branch naming"),
    to: "/settings/worktrees",
    searchTerms: [
      msg("branches"),
      msg("static semantic prefix custom prompt instructions feat fix refactor chore"),
    ],
    environmentOnly: true,
    scope: "project-defaults",
  },
  ...sourceControlHostSearchItems(sourceControlClients.definitions),
  {
    id: "source-control-writing-style",
    title: msg("commit and pull request writing"),
    to: "/settings/source-control",
    searchTerms: [
      msg("commits & pull requests"),
      msg(
        "repository conventions conventional commits custom instructions commit messages change pr pull request merge request titles descriptions body style prompt write my own",
      ),
    ],
    environmentOnly: true,
    scope: "project-defaults",
  },
  {
    id: "follow-change-request-templates",
    title: msg("follow pull request templates"),
    to: "/settings/source-control",
    searchTerms: [
      msg("commits & pull requests"),
      msg("repository pr pull request merge request change request description structure"),
    ],
    environmentOnly: true,
    scope: "project-defaults",
  },
  {
    id: "source-control-writer-model",
    title: msg("source control writer model"),
    to: "/settings/source-control",
    searchTerms: [
      msg("commits & pull requests"),
      msg("override generated commit change request pr titles descriptions branch bookmark"),
    ],
    environmentOnly: true,
    scope: "project-defaults",
  },
  {
    id: "review-guides",
    title: msg("review guides (beta)"),
    to: "/settings/source-control",
    searchTerms: [
      msg("commits & pull requests"),
      msg("pull request pr guided review guide tour beta experimental"),
    ],
    environmentOnly: true,
  },
  {
    id: "review-guide-model",
    title: msg("review guide model"),
    to: "/settings/source-control",
    // Hidden until review guides are on, so a search lands on the switch that shows it.
    targetId: "review-guides",
    searchTerms: [msg("pull request pr guided review guide brief maintainer")],
    environmentOnly: true,
    scope: "project-defaults",
  },
  {
    id: "review-guide-instructions",
    title: msg("review guide instructions"),
    to: "/settings/source-control",
    targetId: "review-guides",
    searchTerms: [msg("pull request pr guided review guide preferences taste prompt custom")],
    environmentOnly: true,
    scope: "project-defaults",
  },
  {
    id: "project-actions",
    title: msg("actions"),
    to: "/settings/projects",
    scope: "project-defaults",
    searchTerms: [msg("commands scripts setup run dev server checkout worktree t3.json import")],
  },
  {
    id: "project-repositories",
    title: msg("repositories"),
    to: "/settings/projects",
    searchTerms: [msg("tracked folders multi repo workspace code-workspace rescan add folder")],
  },
  {
    id: "environment-icon",
    title: msg("environment icon"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [msg("machine glyph sidebar mac mini studio laptop desktop server cloud vm")],
  },
  {
    id: "local-environment",
    title: msg("local environment"),
    to: "/settings/connections",
    searchTerms: [msg("turn off on disable enable local server agents remote only restart")],
    desktopOnly: true,
  },
  {
    id: "network-access",
    title: msg("network access"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [msg("expose backend remote pairing local machine interfaces host restart")],
    localBackendManagementOnly: true,
  },
  {
    id: "tailscale-https",
    title: msg("Tailscale HTTPS"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [msg("serve magicdns endpoint remote secure network")],
    desktopOnly: true,
    localBackendManagementOnly: true,
  },
  {
    id: "wsl-backend",
    title: msg("WSL backend"),
    to: "/settings/access",
    searchTerms: [
      msg(
        "windows subsystem linux distro second server projects stop windows backend restart wsl only",
      ),
    ],
    desktopOnly: true,
    windowsOnly: true,
    localBackendManagementOnly: true,
    wslAvailableOnly: true,
  },
  {
    id: "t3-connect",
    localEnvironmentOnly: true,
    title: msg("T3 Connect"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [msg("managed tunnel cloud other devices remote tunnels limit t3 chat")],
    desktopOnly: true,
    cloudOnly: true,
  },
  {
    id: "mcp-url",
    localEnvironmentOnly: true,
    title: msg("MCP URL"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [msg("outside agents chatgpt claude codex hosted bot oauth server address copy")],
  },
  {
    id: "connect-device-approval",
    title: msg("require approval for new devices"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [
      msg("t3 connect devices approve deny trust revoke pairing code security account"),
    ],
    cloudOnly: true,
    managedTunnelOnly: true,
  },
  {
    id: "hold-webhooks-while-offline",
    localEnvironmentOnly: true,
    title: msg("hold webhooks while offline"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [msg("webhook automations offline queue mailbox t3 connect")],
    cloudOnly: true,
    managedTunnelOnly: true,
  },
  {
    id: "publish-agent-activity",
    localEnvironmentOnly: true,
    title: msg("publish agent activity"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [msg("mobile push notifications live activities cloud tunnel")],
    cloudOnly: true,
  },
  {
    id: "preview-tunnel",
    title: msg("preview tunnel"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [
      msg("localhost loopback port forwarding open on this device browser tabs stream security"),
    ],
  },
  {
    id: "connections-environment",
    title: msg("this machine"),
    to: "/settings/access",
    searchTerms: [
      msg(
        "connections server backend local remote access administrative permissions scope pairing links qr code authorized clients sessions revoke endpoint",
      ),
    ],
  },
  {
    id: "linked-environments",
    peerLinksOnly: true,
    title: msg("linked environments"),
    to: "/settings/connections",
    targetId: "linked-environments",
    searchTerms: [msg("link peer another machine vps agents work there handoff pairing code")],
  },
  {
    id: "remote-environments",
    title: msg("environments"),
    to: "/settings/connections",
    searchTerms: [msg("add pair backend host code ssh config agent tunnel saved t3 connect")],
  },
  {
    id: "load-balancing",
    title: msg("load balancing"),
    to: "/settings/connections",
    searchTerms: [
      msg(
        "automatic machine environment resources cpu memory capacity preference weight shared projects",
      ),
    ],
  },
  {
    id: "pull-request-routing",
    title: msg("pull request sharing"),
    to: "/settings/connections",
    searchTerms: [
      `pull request routing trusted environments shared credentials permissions read actions source control ${SOURCE_CONTROL_HOST_LABELS}`,
    ],
  },
  {
    id: "secret-providers",
    title: msg("secret providers"),
    to: "/settings/secrets",
    searchTerms: [msg("1password vault credentials api key")],
    secretProvidersOnly: true,
  },
  {
    id: "secret-providers-add",
    title: msg("add secret provider"),
    to: "/settings/secrets",
    targetId: "secret-providers",
    searchTerms: [msg("new 1password vault op cli account")],
    secretProvidersOnly: true,
  },
  {
    id: "archive",
    title: msg("archived threads"),
    to: "/settings/archived",
    searchTerms: [msg("restore reopen deleted history projects")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;

export type SettingsSearchItemId = (typeof SETTINGS_SEARCH_ITEMS)[number]["id"];

const SEARCH_ITEMS_BY_ID = new Map(SETTINGS_SEARCH_ITEMS.map((item) => [item.id, item] as const));

const SETTINGS_CATEGORY_SCOPES: Readonly<Record<SettingsPath, SettingsSearchScope | null>> = {
  "/settings/diagnostics": "environment",
  "/settings/projects": "project",
  "/settings/general": null,
  "/settings/voice": null,
  "/settings/appearance": null,
  "/settings/chat": null,
  "/settings/diffs": null,
  "/settings/snap-shot": null,
  "/settings/keybindings": null,
  "/settings/providers": null,
  "/settings/threads": null,
  "/settings/browser": null,
  "/settings/devices": null,
  "/settings/source-control": "environment-defaults",
  "/settings/worktrees": "project-defaults",
  "/settings/connections": "connections",
  "/settings/access": "connections",
  "/settings/secrets": null,
  "/settings/scheduled-tasks": null,
  "/settings/tools": null,
  "/settings/maintenance": null,
  "/settings/labs": null,
  "/settings/about": null,
  "/settings/archived": "project-defaults",
};

const RENAMED_SETTINGS_PATHS: ReadonlyMap<string, SettingsPath> = new Map([
  ["/settings/integrations", "/settings/browser"],
  ["/settings/storage", "/settings/maintenance"],
  ["/settings/beta", "/settings/labs"],
]);
const SPLIT_SETTINGS_PATHS: ReadonlySet<string> = new Set([
  "/settings/general",
  "/settings/appearance",
  "/settings/source-control",
  "/settings/connections",
  ...RENAMED_SETTINGS_PATHS.keys(),
]);
// Section anchors that moved but are not search results themselves.
const MOVED_SECTION_ANCHORS: ReadonlyMap<string, SettingsPath> = new Map([
  ["authorized-clients", "/settings/access"],
  ["text-generation", "/settings/threads"],
  ["about", "/settings/about"],
]);

/** Where an old settings link now lives. Its anchor finds the page its row moved to. */
export function movedSettingsPath(pathname: string, hash: string): SettingsPath | null {
  if (!SPLIT_SETTINGS_PATHS.has(pathname)) return null;
  const items: readonly SettingsSearchItem[] = SETTINGS_SEARCH_ITEMS;
  const anchored = hash
    ? (items.find((item) => item.id === hash) ?? items.find((item) => item.targetId === hash))
    : undefined;
  const to =
    anchored?.to ?? MOVED_SECTION_ANCHORS.get(hash) ?? RENAMED_SETTINGS_PATHS.get(pathname) ?? null;
  return to === pathname ? null : to;
}

export function getSettingsSearchTargetScope(targetId: string) {
  const items: readonly SettingsSearchItem[] = SETTINGS_SEARCH_ITEMS;
  const item =
    items.find((candidate) => candidate.id === targetId) ??
    items.find((candidate) => candidate.targetId === targetId);
  return item
    ? {
        title: item.title,
        scope: item.scope ?? SETTINGS_CATEGORY_SCOPES[item.to],
        ...(item.requiresThreadAutoSettlement ? { requiresThreadAutoSettlement: true } : {}),
        ...(item.agentFeedbackOnly ? { agentFeedbackOnly: true } : {}),
      }
    : null;
}

interface AutoSettlementSearchEnvironment {
  readonly environmentId: EnvironmentId;
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
  readonly serverConfig: object | null;
}

export function getThreadAutoSettlementSearchAvailability(
  environments: readonly AutoSettlementSearchEnvironment[],
  scope?: Pick<ResolvedSettingsScope, "kind" | "environmentIds">,
) {
  const connected = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig !== null,
  );
  const eligibleEnvironmentIds = connected.map((environment) => environment.environmentId);
  const selected = connected.filter((environment) =>
    scope?.environmentIds.includes(environment.environmentId),
  );
  return {
    eligibleEnvironmentIds,
    isTargetAvailable:
      scope !== undefined &&
      scope.kind !== "unavailable" &&
      selected.length > 0 &&
      selected.every((environment) => eligibleEnvironmentIds.includes(environment.environmentId)),
  };
}

export function isSettingsSearchScopeAvailable(
  requiredScope: SettingsSearchScope | null,
  scopeKind: ResolvedSettingsScope["kind"],
): boolean {
  switch (requiredScope) {
    case null:
    case "connections":
      return true;
    case "environment":
    case "checkout":
      return requiredScope === scopeKind;
    case "project":
      return scopeKind === "project" || scopeKind === "checkout";
    case "environment-defaults":
      return scopeKind === "environment" || scopeKind === "all";
    case "project-defaults":
      return (
        scopeKind === "environment" ||
        scopeKind === "all" ||
        scopeKind === "project" ||
        scopeKind === "checkout"
      );
  }
}

function searchableSetting(id: SettingsSearchItemId): {
  readonly id: string;
  readonly title: string | Msg;
} {
  const { id: anchorId, title } = SEARCH_ITEMS_BY_ID.get(id)!;
  return { id: anchorId, title };
}

/** `searchableSetting` with its title in the active language, for spreading onto a row. */
export function useSearchableSetting() {
  const m = useMessages();
  return (id: SettingsSearchItemId) => {
    const setting = searchableSetting(id);
    return { ...setting, title: m(setting.title) };
  };
}

export function filterAvailableSettingsSearchItems(
  availability: SettingsSearchAvailability,
): ReadonlyArray<SettingsSearchItem> {
  const items: ReadonlyArray<SettingsSearchItem> = SETTINGS_SEARCH_ITEMS;
  return items.filter(
    (item) =>
      (!item.cloudOnly || availability.hasCloudPublicConfig) &&
      (!item.environmentOnly || availability.hasEnvironment) &&
      (!item.providerSettingsOnly || availability.hasProviderSettingsEnvironment) &&
      (!item.localBackendManagementOnly || availability.canManageLocalBackend) &&
      (!item.localEnvironmentOnly || !availability.localEnvironmentDisabled) &&
      (!item.primaryEnvironmentOnly || availability.hasPrimaryEnvironment === true) &&
      (!item.wslAvailableOnly || availability.isWslSettingsRowVisible) &&
      (!item.requiresThreadAutoSettlement || availability.hasThreadAutoSettlement) &&
      (!item.managedTunnelOnly || availability.managedTunnelActive === true) &&
      (!item.peerLinksOnly || availability.hasPeerLinkHost === true) &&
      (!item.fastWorktreeCheckoutOnly ||
        availability.hasFastWorktreeCheckoutEnvironment === true) &&
      (!item.agentFeedbackOnly || availability.hasAgentFeedbackEnvironment === true) &&
      (!item.textGeneratorsOnly || availability.hasTextGeneratorsEnvironment === true) &&
      (!item.secretProvidersOnly || availability.hasSecretProvidersEnvironment === true) &&
      (!item.mcpGatewayOnly || availability.hasMcpGatewayEnvironment === true),
  );
}

/** The settings that exist on this platform and app channel. */
export function settingsForThisPlatform(
  items: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsSearchItem> {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  return items.filter(
    (item) =>
      (isElectron || item.desktopOnly !== true) &&
      (!item.releaseChannelOnly || isElectron || HOSTED_APP_CHANNEL !== null) &&
      (!item.macOnly || isMacPlatform(platform)) &&
      (!item.windowsOnly || isWindowsPlatform(platform)),
  );
}

function titleMatchRank(title: string, query: string, queryTokens: ReadonlyArray<string>): number {
  if (title === query) return 5;
  if (title.startsWith(query)) return 4;
  if (title.includes(query)) return 3;
  return queryTokens.every((token) => title.includes(token)) ? 2 : 0;
}

export function searchSettings(
  query: string,
  items: ReadonlyArray<SettingsSearchItem> = SETTINGS_SEARCH_ITEMS,
  translate: (message: string | Msg) => string = mSource,
): ReadonlyArray<SettingsSearchItem> {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return [];
  const queryTokens = normalizedQuery.split(" ");

  return settingsForThisPlatform(items)
    .flatMap((item, index) => {
      const title = normalizeSearchText(mSource(item.title));
      // The title as displayed, so search also works in the active language.
      const displayedTitle = normalizeSearchText(translate(item.title));
      const navLabel = SETTINGS_NAV_LABELS[item.to];
      const displayedNavLabel = translate(navLabel);
      const fields = [
        title,
        normalizeSearchText(SETTINGS_SECTION_LABELS[item.to]),
        displayedTitle,
        normalizeSearchText(translate(SETTINGS_SECTION_LABELS[item.to])),
        normalizeSearchText(displayedNavLabel),
        ...(item.searchTerms ?? []).map((term) => normalizeSearchText(mSource(term))),
        ...(item.searchTerms ?? []).map((term) => normalizeSearchText(translate(term))),
      ];
      if (!queryTokens.every((token) => fields.some((field) => field.includes(token)))) return [];

      const rank = Math.max(
        titleMatchRank(title, normalizedQuery, queryTokens),
        titleMatchRank(displayedTitle, normalizedQuery, queryTokens),
        fields.some((field) => field.includes(normalizedQuery)) ? 1 : 0,
      );
      return [{ item, index, rank }];
    })
    .toSorted(
      (left, right) =>
        Number(left.item.secondary ?? false) - Number(right.item.secondary ?? false) ||
        right.rank - left.rank ||
        left.index - right.index,
    )
    .map(({ item }) => item);
}

// These rows only exist with separate fonts on, so a search jump to one turns them on.
const ADVANCED_TYPOGRAPHY_TARGET_IDS: ReadonlySet<string> = new Set([
  "prompt-font",
  "terminal-font",
]);

export function isAdvancedTypographyTarget(targetId: string): boolean {
  return ADVANCED_TYPOGRAPHY_TARGET_IDS.has(targetId);
}

/**
 * Opens the persisted section a search result lives in before jumping to it, so
 * its row is mounted to scroll to. The terminal reads the same flag, so it must
 * stay on after the jump.
 */
export function revealSettingsSearchTarget(targetId: string): void {
  if (isAdvancedTypographyTarget(targetId)) {
    writeLocalStorageValue(TYPOGRAPHY_ADVANCED_STORAGE_KEY, true, false, Schema.Boolean);
  }
}
