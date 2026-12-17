import {
  connectionStatusText,
  type EnvironmentConnectionPresentation,
} from "@t3tools/client-runtime/connection";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export interface SavedCloudEnvironmentConnectionPresentation {
  readonly buttonLabel: string;
  readonly statusText: string;
  readonly tone: "connected" | "connecting" | "error" | "idle";
}

/** Components pass `useMessages()` so the label follows a language switch. */
export function presentSavedCloudEnvironmentConnection(
  connection: EnvironmentConnectionPresentation,
  resolve: MessageResolver = mSource,
): SavedCloudEnvironmentConnectionPresentation {
  switch (connection.phase) {
    case "connected":
      return {
        buttonLabel: resolve(msg("connected")),
        statusText: connectionStatusText(connection, resolve),
        tone: "connected",
      };
    case "connecting":
      return {
        buttonLabel: resolve(msg("connecting…")),
        statusText: connectionStatusText(connection, resolve),
        tone: "connecting",
      };
    case "reconnecting":
      return {
        buttonLabel: connection.awaitingApproval
          ? resolve(msg("waiting for approval…"))
          : resolve(msg("reconnecting…")),
        statusText: connectionStatusText(connection, resolve),
        tone: "connecting",
      };
    case "unsupported":
      return {
        buttonLabel: resolve(msg("client not supported")),
        statusText: connectionStatusText(connection, resolve),
        tone: "idle",
      };
    case "error":
      return {
        buttonLabel: resolve(msg("connection failed")),
        statusText: connectionStatusText(connection, resolve),
        tone: "error",
      };
    case "offline":
      return {
        buttonLabel: resolve(msg("offline")),
        statusText: connectionStatusText(connection, resolve),
        tone: "idle",
      };
    case "available":
      return {
        buttonLabel: resolve(msg("not connected")),
        statusText: connectionStatusText(connection, resolve),
        tone: "idle",
      };
  }
}
