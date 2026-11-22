import type { PullRequestInvolvement, PullRequestListState } from "@t3tools/contracts";
import {
  CalendarArrowDownIcon,
  CalendarArrowUpIcon,
  ClockIcon,
  EyeIcon,
  LayersIcon,
  ListChecksIcon,
  Maximize2Icon,
  Minimize2Icon,
  PenLineIcon,
  UserLockIcon,
} from "~/icons";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import type { PullRequestFilterOption } from "./PullRequestListFilters";
import type { PullRequestListSort } from "./pullRequestListPreferences";
import { PullRequestGlyph } from "./pullRequestIcons";

export const INVOLVEMENT_TABS = [
  { value: "all", label: msg("all", { $context: "pull request filter" }), Icon: LayersIcon },
  {
    value: "reviewing",
    label: msg("reviewing", { $context: "pull request filter" }),
    Icon: EyeIcon,
  },
  {
    value: "authored",
    label: msg("authored", { $context: "pull request filter" }),
    Icon: PenLineIcon,
  },
] as const satisfies ReadonlyArray<PullRequestFilterOption<PullRequestInvolvement>>;

export const STATE_TABS = [
  { value: "all", label: msg("all", { $context: "pull request filter" }), Icon: LayersIcon },
  {
    value: "open",
    label: msg("open", { $context: "pull request state" }),
    Icon: PullRequestGlyph.pullRequest,
  },
  {
    value: "closed",
    label: msg("closed", { $context: "pull request state" }),
    Icon: PullRequestGlyph.closed,
  },
  {
    value: "merged",
    label: msg("merged", { $context: "pull request state" }),
    Icon: PullRequestGlyph.merged,
  },
] as const satisfies ReadonlyArray<PullRequestFilterOption<PullRequestListState>>;

export const SORT_OPTIONS = [
  { value: "ready", label: msg("merge readiness"), Icon: ListChecksIcon },
  { value: "blocked", label: msg("blocked on me"), Icon: UserLockIcon },
  { value: "updated", label: msg("recently updated"), Icon: ClockIcon },
  { value: "newest", label: msg("newest shown"), Icon: CalendarArrowDownIcon },
  { value: "oldest", label: msg("oldest shown"), Icon: CalendarArrowUpIcon },
  { value: "largest", label: msg("largest shown"), Icon: Maximize2Icon },
  { value: "smallest", label: msg("smallest shown"), Icon: Minimize2Icon },
] as const satisfies ReadonlyArray<PullRequestFilterOption<PullRequestListSort>>;

/** Static option tables hold `msg()` labels; components resolve them with `useMessages()`. */
export function resolveFilterOptions<Option extends { readonly label: string }>(
  options: ReadonlyArray<Option>,
  resolve: MessageResolver,
): Option[] {
  return options.map((option) => ({ ...option, label: resolve(option.label) }));
}
