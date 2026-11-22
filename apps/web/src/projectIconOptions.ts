import { ProjectMonogramText } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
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

export const PROJECT_EMOJIS: ReadonlyArray<{ readonly emoji: string; readonly label: string }> = [
  { emoji: "💻", label: msg("computer", { $context: "emoji name, project icon" }) },
  { emoji: "🛠️", label: msg("tools", { $context: "emoji name, project icon" }) },
  { emoji: "🚀", label: msg("rocket", { $context: "emoji name, project icon" }) },
  { emoji: "🤖", label: msg("robot", { $context: "emoji name, project icon" }) },
  { emoji: "✨", label: msg("sparkles", { $context: "emoji name, project icon" }) },
  { emoji: "⚡", label: msg("lightning", { $context: "emoji name, project icon" }) },
  { emoji: "🌐", label: msg("web", { $context: "emoji name, project icon" }) },
  { emoji: "📱", label: msg("mobile", { $context: "emoji name, project icon" }) },
  { emoji: "🖥️", label: msg("desktop", { $context: "emoji name, project icon" }) },
  { emoji: "⌨️", label: msg("keyboard", { $context: "emoji name, project icon" }) },
  { emoji: "⚙️", label: msg("gear", { $context: "emoji name, project icon" }) },
  { emoji: "🗄️", label: msg("database", { $context: "emoji name, project icon" }) },
  { emoji: "☁️", label: msg("cloud", { $context: "emoji name, project icon" }) },
  { emoji: "📦", label: msg("package", { $context: "emoji name, project icon" }) },
  { emoji: "📚", label: msg("books", { $context: "emoji name, project icon" }) },
  { emoji: "🧪", label: msg("test tube", { $context: "emoji name, project icon" }) },
  { emoji: "🔒", label: msg("lock", { $context: "emoji name, project icon" }) },
  { emoji: "🎮", label: msg("game", { $context: "emoji name, project icon" }) },
  { emoji: "🎵", label: msg("music", { $context: "emoji name, project icon" }) },
  { emoji: "🎬", label: msg("movie", { $context: "emoji name, project icon" }) },
  { emoji: "🖼️", label: msg("picture", { $context: "emoji name, project icon" }) },
  { emoji: "🛍️", label: msg("shopping", { $context: "emoji name, project icon" }) },
  { emoji: "🔥", label: msg("fire", { $context: "emoji name, project icon" }) },
  { emoji: "💡", label: msg("idea", { $context: "emoji name, project icon" }) },
  { emoji: "🧩", label: msg("puzzle", { $context: "emoji name, project icon" }) },
  { emoji: "📊", label: msg("chart", { $context: "emoji name, project icon" }) },
  { emoji: "🧠", label: msg("brain", { $context: "emoji name, project icon" }) },
  { emoji: "🦄", label: msg("unicorn", { $context: "emoji name, project icon" }) },
  { emoji: "🐙", label: msg("octopus", { $context: "emoji name, project icon" }) },
  { emoji: "🌱", label: msg("seedling", { $context: "emoji name, project icon" }) },
];

export function filterProjectIconNames(query: string): ReadonlyArray<string> {
  const normalized = query.trim().toLowerCase().replaceAll(/\s+/g, "-");
  if (!normalized) return POPULAR_PROJECT_ICONS;
  return lucideIconNames.filter((name) => name.includes(normalized)).slice(0, 60);
}

// The server also rejects monograms longer than two graphemes (ProjectCommands.ts).
export function isValidProjectMonogram(text: string): boolean {
  if (!isProjectMonogramText(text)) return false;
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text);
  return Array.from(segments).length <= 2;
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
