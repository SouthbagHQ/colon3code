import { msg, plural, part } from "gt-react";

import { ensureClientSettingsHydrated, getClientSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";

let pendingConfirmations = 0;

/** Whether a terminal-close action is waiting on settings or user confirmation. */
export function isTerminalCloseConfirmPending(): boolean {
  return pendingConfirmations > 0;
}

export async function confirmTerminalClose(
  labels: readonly [string, ...string[]],
): Promise<boolean> {
  const localApi = readLocalApi();
  if (!localApi) return true;
  pendingConfirmations += 1;
  try {
    let shouldConfirm = true;
    try {
      await ensureClientSettingsHydrated();
      shouldConfirm = getClientSettings().confirmTerminalClose;
    } catch {
      // If saved settings cannot be read, keep the destructive confirmation.
    }
    if (!shouldConfirm) return true;
    return await localApi.dialogs.confirm(
      labels.length === 1
        ? [
            m(msg`close terminal "${{ label: labels[0] }}"?`),
            m(msg("this stops its running process and clears its history 3:")),
          ].join("\n")
        : [
            m(
              msg`close ${plural(
                { count: labels.length },
                {
                  one: part`${{ count: labels.length }} terminal`,
                  other: part`${{ count: labels.length }} terminals`,
                },
              )}?`,
            ),
            m(
              msg`this stops their running processes and clears their histories: ${{ labels: labels.map((label) => `"${label}"`).join(", ") }} 3:`,
            ),
          ].join("\n"),
      { variant: "destructive" },
    );
  } catch {
    return false;
  } finally {
    pendingConfirmations -= 1;
  }
}
