import type { RelayClientDeviceRecord } from "@t3tools/contracts/relay";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { resolveHour12 } from "~/timestampFormat";

const NOTIFICATION_PREFERENCES = [
  ["notifyOnApproval", msg("approvals")],
  ["notifyOnInput", msg("input requests")],
  ["notifyOnCompletion", msg("completions")],
  ["notifyOnFailure", msg("failures")],
] as const satisfies ReadonlyArray<
  readonly [keyof RelayClientDeviceRecord["notifications"], string]
>;

export function mobileClientPlatformLabel(device: RelayClientDeviceRecord): string {
  const platform =
    device.platform === "android"
      ? "Android"
      : device.iosMajorVersion === null
        ? "iOS"
        : `iOS ${device.iosMajorVersion}`;
  return `${platform}${device.appVersion ? ` · :3 Code ${device.appVersion}` : ""}`;
}

/** Components pass `useMessages()` so the detail follows a language switch. */
export function mobileClientNotificationDetail(
  device: RelayClientDeviceRecord,
  resolve: MessageResolver = mSource,
): string {
  if (!device.notifications.enabled) {
    return resolve(msg("push notifications are off on this device :3"));
  }

  const enabledPreferences = NOTIFICATION_PREFERENCES.flatMap(([preference, label]) =>
    device.notifications[preference] ? [resolve(label)] : [],
  );
  return enabledPreferences.length > 0
    ? resolve(msg`alerts enabled for ${{ alerts: enabledPreferences.join(", ") }}.`)
    : resolve(msg("push notifications are on, but no alert types are picked yet ^w^"));
}

export function mobileClientUpdatedAtLabel(
  updatedAt: string,
  locale: string | undefined,
  timestampFormat: TimestampFormat,
  resolve: MessageResolver = mSource,
): string {
  const date = new Date(updatedAt);
  return Number.isNaN(date.getTime())
    ? resolve(msg("update time unavailable"))
    : resolve(
        msg`updated ${{
          date: new Intl.DateTimeFormat(locale, {
            dateStyle: "medium",
            timeStyle: "short",
            hour12: resolveHour12(timestampFormat),
          }).format(date),
        }}`,
      );
}
