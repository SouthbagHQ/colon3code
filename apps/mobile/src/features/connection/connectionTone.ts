import { msg } from "gt-react-native";

import type { StatusTone } from "../../components/StatusPill";
import { m, type MessageResolver } from "../../i18n/messages";
import type { RemoteClientConnectionState } from "../../lib/connection";

export function connectionTone(
  state: RemoteClientConnectionState,
  awaitingApproval?: boolean,
  resolve: MessageResolver = m,
): StatusTone {
  if (state === "reconnecting" && awaitingApproval) {
    return {
      label: resolve(msg("waiting for approval")),
      pillClassName: "bg-update",
      textClassName: "text-update-foreground",
    };
  }
  switch (state) {
    case "connected":
      return {
        label: resolve(msg("connected", { $context: "connection status" })),
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "reconnecting":
      return {
        label: resolve(msg("reconnecting", { $context: "connection status" })),
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "connecting":
      return {
        label: resolve(msg("connecting", { $context: "connection status" })),
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      };
    case "unsupported":
      return {
        label: resolve(msg("client not supported")),
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
      };
    case "error":
      return {
        label: resolve(msg("connection failed")),
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "offline":
      return {
        label: resolve(msg("offline", { $context: "connection status" })),
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "available":
      return {
        label: resolve(msg("available", { $context: "connection status" })),
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
      };
  }
}
