import type { ClientSettingsPatch, DesktopSnapShotState, SnapShotSound } from "@t3tools/contracts";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import {
  captureSetupBackend,
  captureSetupDesktopName,
  captureSetupAccessReady,
  captureSetupMacPermissionsReady,
} from "./SnapShotSetupDialog.logic";

export function snapShotStatus(
  state: DesktopSnapShotState | null,
  enabled: boolean,
  resolve: MessageResolver = mSource,
): string {
  if (!state) return resolve(msg("checking snapshots… ;3"));
  if (state.mode === "unavailable")
    return state.message ?? resolve(msg("hmm, not supported on this platform ;3"));
  if (!enabled) return resolve(msg("turn this on and we'll set up snapshots :3"));
  return snapShotSetupSummary(state, enabled, resolve);
}

function snapShotSetupSummary(
  state: DesktopSnapShotState,
  enabled: boolean,
  resolve: MessageResolver = mSource,
): string {
  if (state.message) return resolve(msg("capture needs a little attention ^w^"));
  if (state.linuxBackend === "hyprland" && state.hyprlandHelper?.status !== "ready")
    return state.hyprlandHelper?.status === "error"
      ? resolve(msg("check capture access in setup"))
      : resolve(msg("install the capture helper to continue"));
  if (captureSetupBackend(state) === "gnome" && state.gnomeExtension?.status !== "enabled")
    return resolve(msg("set up active-window snapshots"));
  if (captureSetupBackend(state) === "kde" && state.kdeHelper?.status !== "ready")
    return state.kdeHelper?.status === "error"
      ? resolve(msg("check capture access in setup"))
      : resolve(msg("install the capture helper to continue"));
  if (captureSetupBackend(state) === "picker")
    return resolve(msg("manual capture only: you'll choose a window each time"));
  if (!enabled) return resolve(msg("enable capture to continue"));
  if (state.shortcutPending)
    return state.linuxBackend === "hyprland"
      ? resolve(msg("connecting your shortcut…"))
      : resolve(msg("waiting for shortcut permission"));
  if (state.shortcutVerified) return resolve(msg("all set, ready to capture :3"));
  if (state.linuxBackend === "niri" && state.shortcutBinding)
    return resolve(msg("use your shortcut from another app"));
  if (state.linuxBackend === "hyprland" && state.shortcutActionRegistered)
    return resolve(msg("use your shortcut from another app"));
  if (state.shortcutRegistered)
    return state.shortcutLabel
      ? resolve(msg("all set, ready to capture :3"))
      : resolve(msg("shortcut saved, purr :3"));
  return resolve(msg("finish shortcut setup"));
}

export function snapShotShortcutStatus(
  state: DesktopSnapShotState | null,
  resolve: MessageResolver = mSource,
): string | null {
  if (!state) return null;
  if (state.linuxBackend === "hyprland") return state.shortcutMessage;
  if (state.shortcutPending)
    return resolve(msg("approve the shortcut permission prompt and we'll carry on :3"));
  if (state.shortcutRegistered)
    return state.mode === "portal" ? null : resolve(msg("shortcut saved, purr :3"));
  return state.shortcutMessage;
}

export function snapShotSetupButtonLabel(
  state: DesktopSnapShotState | null,
  resolve: MessageResolver = mSource,
): string {
  if (!state) return resolve(msg("continue setup"));
  if (captureSetupAccessReady(state)) return resolve(msg("manage capture"));
  const desktop = captureSetupDesktopName(state);
  return desktop ? resolve(msg`set up ${{ desktop }} capture`) : resolve(msg("continue setup"));
}

export function snapShotSetupComplete(
  state: DesktopSnapShotState | null,
  includeAccessibility: boolean,
): boolean {
  if (state?.windows) return true;
  return (
    state?.macPermissions !== undefined &&
    captureSetupAccessReady(state) &&
    captureSetupMacPermissionsReady(state, includeAccessibility) &&
    state.shortcutRegistered
  );
}

export type SnapShotSoundSelection = SnapShotSound | "off";

export function snapShotFeedbackUnavailableMessage(
  state: DesktopSnapShotState | null,
  resolve: MessageResolver = mSource,
): string | undefined {
  if (state?.mode !== "portal" || state.linuxFeedbackAvailable) return undefined;
  if (state.linuxBackend === "hyprland")
    return state.hyprlandHelper?.status === "ready"
      ? resolve(msg("aw, capture effects aren't available on this desktop :3"))
      : resolve(msg("install or update the capture helper to turn on effects :3"));
  if (state.linuxBackend === "niri")
    return resolve(msg("aw, capture effects aren't available on Niri :3"));
  if (state.linuxBackend === "kde")
    return state.kdeHelper?.status === "ready"
      ? resolve(msg("aw, capture effects aren't available on this desktop :3"))
      : resolve(msg("install or update the capture helper to turn on effects :3"));
  return state.linuxBackend === "gnome-extension"
    ? resolve(msg("update the GNOME extension, then sign out and back in to turn on effects ^w^"))
    : captureSetupBackend(state) === "gnome"
      ? resolve(msg("finish the extension setup to turn on effects :3"))
      : resolve(msg("aw, capture effects aren't available on this desktop :3"));
}

export function snapShotDescription(
  state: DesktopSnapShotState | null,
  resolve: MessageResolver = mSource,
): string {
  return state?.mode === "portal" && captureSetupBackend(state) === "picker"
    ? resolve(msg("automatic capture isn't available here, so you'll pick a window instead ^w^"))
    : resolve(msg("grab a window and tuck it into your current draft ;3"));
}

export function snapShotAccessibilityUnavailableMessage(
  state: DesktopSnapShotState | null,
  resolve: MessageResolver = mSource,
): string | undefined {
  if (state?.mode !== "portal") return undefined;
  if (state.linuxBackend === "picker" || state.linuxBackend === "screenshot-portal")
    return resolve(msg("this desktop only gives us a screenshot ^w^"));
  return undefined;
}

export function snapShotUnavailableMessage(
  hasBridge: boolean,
  resolve: MessageResolver = mSource,
): string | undefined {
  if (hasBridge) return undefined;
  return typeof window !== "undefined" && window.desktopBridge
    ? resolve(msg("update the desktop app and snapshots will be ready :3"))
    : resolve(msg("only available in the desktop app, sorry ;3"));
}

export function snapShotSoundPatch(sound: SnapShotSoundSelection): ClientSettingsPatch {
  return sound === "off"
    ? { snapShotPlaySound: false }
    : { snapShotPlaySound: true, snapShotSound: sound };
}

export function createRecordingRequestTracker() {
  let currentRequest: symbol | null = null;

  return {
    tryBegin() {
      if (currentRequest) return null;
      currentRequest = Symbol();
      return currentRequest;
    },
    isActive() {
      return currentRequest !== null;
    },
    clear() {
      currentRequest = null;
    },
    owns(request: symbol) {
      return currentRequest === request;
    },
  };
}
