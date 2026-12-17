import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { CommandCodeSettings } from "./settings.ts";

// A rounded tile with a ">_" prompt cut out, so a monochrome icon still reads.
const TILE = "M5 0H19A5 5 0 0 1 24 5V19A5 5 0 0 1 19 24H5A5 5 0 0 1 0 19V5A5 5 0 0 1 5 0Z";
const CHEVRON = "M5.5 7H7.6L11.4 12L7.6 17H5.5L9.3 12Z";
const UNDERSCORE = "M13 15.5H18V17.5H13Z";

export const commandCodeClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("command-code"),
  label: "Command Code",
  featured: false,
  badgeLabel: "Early Access",
  settingsSchema: CommandCodeSettings,
  environmentFields: [
    {
      name: "COMMAND_CODE_API_KEY",
      label: "Command Code API key",
      description: "Optional. Signs in without `cmd login`.",
      placeholder: "Paste API key",
      sensitive: true,
    },
  ],
  icon: {
    viewBox: "0 0 24 24",
    fill: { light: "#111111", dark: "#F5F5F5" },
    paths: [{ d: `${TILE}${CHEVRON}${UNDERSCORE}`, fillRule: "evenodd" }],
  },
});
