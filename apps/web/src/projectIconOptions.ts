import { ProjectMonogramText } from "@t3tools/contracts";
import { countProjectMonogramGraphemes } from "@t3tools/shared/projectMonogram";
import * as Schema from "effect/Schema";
import { msg, type Msg } from "gt-react";
import { lucideIconNames } from "./lib/lucideIconByName";
export { PROJECT_ICON_COLORS, projectIconColorClassName } from "./projectIconColors";

const isProjectMonogramText = Schema.is(ProjectMonogramText);

export const PROJECT_ICON_CATEGORIES: ReadonlyArray<{
  readonly label: string | Msg;
  readonly icons: ReadonlyArray<string>;
}> = [
  {
    label: msg({ context: "icon picker section" })`Work`,
    icons: [
      "briefcase",
      "kanban",
      "list-todo",
      "clipboard-list",
      "calendar",
      "target",
      "flag",
      "trophy",
      "presentation",
      "chart-line",
      "chart-pie",
      "users",
      "message-square",
      "mail",
      "inbox",
      "megaphone",
      "handshake",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Code`,
    icons: [
      "folder-code",
      "code-2",
      "terminal",
      "braces",
      "bug",
      "git-branch",
      "git-pull-request",
      "git-merge",
      "git-commit-horizontal",
      "server",
      "database",
      "cpu",
      "bot",
      "sparkles",
      "workflow",
      "blocks",
      "puzzle",
      "cloud-cog",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Files`,
    icons: [
      "folder",
      "folder-open",
      "folder-git-2",
      "file",
      "file-text",
      "file-code",
      "files",
      "archive",
      "book-open",
      "notebook-pen",
      "bookmark",
      "image",
      "paperclip",
      "package",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Status`,
    icons: [
      "circle-check",
      "circle-alert",
      "circle-dot",
      "clock",
      "hourglass",
      "timer",
      "eye",
      "shield-check",
      "lock",
      "flame",
      "zap",
      "star",
      "heart",
      "pin",
      "bell",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Objects`,
    icons: [
      "rocket",
      "wrench",
      "cog",
      "lightbulb",
      "flask-conical",
      "key",
      "palette",
      "pen-tool",
      "camera",
      "music",
      "gamepad-2",
      "gift",
      "coffee",
      "shopping-bag",
      "brain",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Places`,
    icons: [
      "globe-2",
      "cloud",
      "smartphone",
      "monitor",
      "layers-3",
      "house",
      "map",
      "compass",
      "plane",
      "leaf",
      "sun",
      "moon",
    ],
  },
];

const CATEGORY_ICONS = PROJECT_ICON_CATEGORIES.flatMap((category) => category.icons);

export const PROJECT_EMOJI_CATEGORIES: ReadonlyArray<{
  readonly label: string | Msg;
  readonly emojis: ReadonlyArray<{ readonly emoji: string; readonly label: string | Msg }>;
}> = [
  {
    label: msg({ context: "emoji picker section" })`Work and tech`,
    emojis: [
      { emoji: "💻", label: msg({ context: "emoji name, project icon" })`computer` },
      { emoji: "🖥️", label: msg({ context: "emoji name, project icon" })`desktop` },
      { emoji: "⌨️", label: msg({ context: "emoji name, project icon" })`keyboard` },
      { emoji: "📱", label: msg({ context: "emoji name, project icon" })`mobile` },
      { emoji: "🌐", label: msg({ context: "emoji name, project icon" })`web` },
      { emoji: "🤖", label: msg({ context: "emoji name, project icon" })`robot` },
      { emoji: "🧠", label: msg({ context: "emoji name, project icon" })`brain` },
      { emoji: "⚙️", label: msg({ context: "emoji name, project icon" })`gear` },
      { emoji: "🛠️", label: msg({ context: "emoji name, project icon" })`tools` },
      { emoji: "🧪", label: msg({ context: "emoji name, project icon" })`test tube` },
      { emoji: "🗄️", label: msg({ context: "emoji name, project icon" })`database` },
      { emoji: "☁️", label: msg({ context: "emoji name, project icon" })`cloud` },
      { emoji: "📦", label: msg({ context: "emoji name, project icon" })`package` },
      { emoji: "🔒", label: msg({ context: "emoji name, project icon" })`lock` },
    ],
  },
  {
    label: msg({ context: "emoji picker section" })`Ideas and status`,
    emojis: [
      { emoji: "🚀", label: msg({ context: "emoji name, project icon" })`rocket` },
      { emoji: "✨", label: msg({ context: "emoji name, project icon" })`sparkles` },
      { emoji: "⚡", label: msg({ context: "emoji name, project icon" })`lightning` },
      { emoji: "🔥", label: msg({ context: "emoji name, project icon" })`fire` },
      { emoji: "💡", label: msg({ context: "emoji name, project icon" })`idea` },
      { emoji: "🧩", label: msg({ context: "emoji name, project icon" })`puzzle` },
      { emoji: "📊", label: msg({ context: "emoji name, project icon" })`chart` },
      { emoji: "📚", label: msg({ context: "emoji name, project icon" })`books` },
    ],
  },
  {
    label: msg({ context: "emoji picker section" })`Fun and life`,
    emojis: [
      { emoji: "🎮", label: msg({ context: "emoji name, project icon" })`game` },
      { emoji: "🎵", label: msg({ context: "emoji name, project icon" })`music` },
      { emoji: "🎬", label: msg({ context: "emoji name, project icon" })`movie` },
      { emoji: "🖼️", label: msg({ context: "emoji name, project icon" })`picture` },
      { emoji: "🛍️", label: msg({ context: "emoji name, project icon" })`shopping` },
      { emoji: "🦄", label: msg({ context: "emoji name, project icon" })`unicorn` },
      { emoji: "🐙", label: msg({ context: "emoji name, project icon" })`octopus` },
      { emoji: "🌱", label: msg({ context: "emoji name, project icon" })`seedling` },
    ],
  },
];

export const PROJECT_EMOJIS = PROJECT_EMOJI_CATEGORIES.flatMap((category) => category.emojis);

export function filterProjectIconNames(query: string): ReadonlyArray<string> {
  const normalized = query.trim().toLowerCase().replaceAll(/\s+/g, "-");
  if (!normalized) return CATEGORY_ICONS;
  const matches: string[] = [];
  for (const name of lucideIconNames) {
    if (name.includes(normalized)) matches.push(name);
    if (matches.length === 60) break;
  }
  return matches;
}

// The server also rejects monograms longer than two graphemes (ProjectCommands.ts).
export function isValidProjectMonogram(text: string): boolean {
  if (!isProjectMonogramText(text)) return false;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return countProjectMonogramGraphemes(text, segmenter) <= 2;
}

export function firstEmoji(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(trimmed);
  const segment = segments[Symbol.iterator]().next().value?.segment;
  const isFlag = /^\p{Regional_Indicator}{2}$/u.test(segment ?? "");
  const isKeycap = /^[#*0-9]\uFE0F?\u20E3$/u.test(segment ?? "");
  if (!segment || (!/\p{Extended_Pictographic}/u.test(segment) && !isFlag && !isKeycap)) {
    return null;
  }
  return segment;
}
