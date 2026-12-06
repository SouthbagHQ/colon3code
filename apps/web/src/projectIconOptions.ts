import { ProjectMonogramText } from "@t3tools/contracts";
import { countProjectMonogramGraphemes } from "@t3tools/shared/projectMonogram";
import * as Schema from "effect/Schema";
import { msg, type Msg } from "gt-react";
import { lucideIconNames } from "./lib/lucideIconByName";
export { PROJECT_ICON_COLORS, projectIconColorClassName } from "./projectIconColors";

const isProjectMonogramText = Schema.is(ProjectMonogramText);

const POPULAR_PROJECT_ICONS: ReadonlyArray<string> = [
  "folder-code",
  "code-2",
  "terminal",
  "globe-2",
  "server",
  "database",
  "bot",
  "sparkles",
  "smartphone",
  "monitor",
  "cloud-cog",
  "package",
  "book-open",
  "flask-conical",
  "shield-check",
  "rocket",
  "gamepad-2",
  "music",
  "image",
  "shopping-bag",
  "git-branch",
  "workflow",
  "wrench",
  "layers-3",
];

export const PROJECT_EMOJIS: ReadonlyArray<{
  readonly emoji: string;
  readonly label: string | Msg;
}> = [
  { emoji: "💻", label: msg({ context: "emoji name, project icon" })`computer` },
  { emoji: "🛠️", label: msg({ context: "emoji name, project icon" })`tools` },
  { emoji: "🚀", label: msg({ context: "emoji name, project icon" })`rocket` },
  { emoji: "🤖", label: msg({ context: "emoji name, project icon" })`robot` },
  { emoji: "✨", label: msg({ context: "emoji name, project icon" })`sparkles` },
  { emoji: "⚡", label: msg({ context: "emoji name, project icon" })`lightning` },
  { emoji: "🌐", label: msg({ context: "emoji name, project icon" })`web` },
  { emoji: "📱", label: msg({ context: "emoji name, project icon" })`mobile` },
  { emoji: "🖥️", label: msg({ context: "emoji name, project icon" })`desktop` },
  { emoji: "⌨️", label: msg({ context: "emoji name, project icon" })`keyboard` },
  { emoji: "⚙️", label: msg({ context: "emoji name, project icon" })`gear` },
  { emoji: "🗄️", label: msg({ context: "emoji name, project icon" })`database` },
  { emoji: "☁️", label: msg({ context: "emoji name, project icon" })`cloud` },
  { emoji: "📦", label: msg({ context: "emoji name, project icon" })`package` },
  { emoji: "📚", label: msg({ context: "emoji name, project icon" })`books` },
  { emoji: "🧪", label: msg({ context: "emoji name, project icon" })`test tube` },
  { emoji: "🔒", label: msg({ context: "emoji name, project icon" })`lock` },
  { emoji: "🎮", label: msg({ context: "emoji name, project icon" })`game` },
  { emoji: "🎵", label: msg({ context: "emoji name, project icon" })`music` },
  { emoji: "🎬", label: msg({ context: "emoji name, project icon" })`movie` },
  { emoji: "🖼️", label: msg({ context: "emoji name, project icon" })`picture` },
  { emoji: "🛍️", label: msg({ context: "emoji name, project icon" })`shopping` },
  { emoji: "🔥", label: msg({ context: "emoji name, project icon" })`fire` },
  { emoji: "💡", label: msg({ context: "emoji name, project icon" })`idea` },
  { emoji: "🧩", label: msg({ context: "emoji name, project icon" })`puzzle` },
  { emoji: "📊", label: msg({ context: "emoji name, project icon" })`chart` },
  { emoji: "🧠", label: msg({ context: "emoji name, project icon" })`brain` },
  { emoji: "🦄", label: msg({ context: "emoji name, project icon" })`unicorn` },
  { emoji: "🐙", label: msg({ context: "emoji name, project icon" })`octopus` },
  { emoji: "🌱", label: msg({ context: "emoji name, project icon" })`seedling` },
];

export function filterProjectIconNames(query: string): ReadonlyArray<string> {
  const normalized = query.trim().toLowerCase().replaceAll(/\s+/g, "-");
  if (!normalized) return POPULAR_PROJECT_ICONS;
  return lucideIconNames.filter((name) => name.includes(normalized)).slice(0, 60);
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
