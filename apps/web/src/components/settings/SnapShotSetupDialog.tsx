import { PermissionChecklist, PermissionContinueButton } from "../permissions/PermissionChecklist";
import { usePermissionStatus } from "../permissions/usePermissionStatus";
import {
  isModifierPairShortcut,
  type DesktopSnapShotSetupAction,
  type DesktopSnapShotState,
} from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { MacAccessibilityIcon, MacScreenRecordingIcon } from "../Icons";
import { CaptureShortcutConfig } from "./CaptureShortcutConfig";
import { Button } from "../ui/button";
import { Dialog, DialogDescription } from "../ui/dialog";
import { WizardSteps, WizardPopup, WizardHeader, WizardPanel, WizardFooter } from "../ui/wizard";
import {
  captureSetupAccessReady,
  captureSetupBackend,
  captureSetupCheckMessage,
  captureSetupDesktopName,
  captureSetupInitialStep,
  captureSetupShortcutReady,
  type CaptureSetupStep,
} from "./SnapShotSetupDialog.logic";
import { msg, T, useGT, useMessages } from "gt-react";

const SETUP_STEPS = [
  { id: "access", label: msg("access", { $context: "setup step: capture permissions" }) },
  { id: "shortcut", label: msg("shortcut", { $context: "setup step: keyboard shortcut" }) },
] as const;

const GNOME_ACCESS_COPY = {
  "not-installed": {
    title: msg("install the extension"),
    description: msg(
      "the :3 Code GNOME extension lets you grab other windows and bring them into your draft. sign out once after installing.",
    ),
  },
  "restart-required": {
    title: msg("extension installed"),
    description: msg(
      "save your work, then sign out and back in. your setup will be waiting right here ;3",
    ),
  },
  "update-required": {
    title: msg("update the extension"),
    description: msg(
      "install the update, then sign out and back in and we'll pick up from here :3",
    ),
  },
  "extensions-disabled": {
    title: msg("allow GNOME extensions"),
    description: msg("open GNOME extensions and turn on extensions, then let's check again :3"),
  },
  disabled: {
    title: msg("enable the extension"),
    description: msg("enable :3 Code SnapShots to start capturing windows."),
  },
  enabled: {
    title: msg("capture is ready, purr :3"),
    description: msg("next up, let's pick your shortcut :3"),
  },
  unsupported: {
    title: msg("aw, automatic capture isn't available here 3:"),
    description: msg("use take snapshot from the command palette to pick a window instead ^w^"),
  },
  error: {
    title: msg("hmm, couldn't set up the extension 3:"),
    description: msg("check :3 Code SnapShots in GNOME extensions, then try again."),
  },
};

export function SnapShotSetupDialog({
  state,
  initialStep,
  wasEnabled,
  includeAccessibility,
  busy: actionBusy,
  error,
  shortcutInput,
  shortcutStatus,
  shortcutChanged,
  canSaveShortcut,
  onSaveShortcut,
  onEnable,
  onAction,
  onRefresh,
  onClose,
  onLeaveStep,
}: {
  state: DesktopSnapShotState;
  initialStep: CaptureSetupStep;
  wasEnabled: boolean;
  includeAccessibility: boolean;
  busy: boolean;
  error: string | null;
  shortcutInput: ReactNode;
  shortcutStatus: string | null | undefined;
  shortcutChanged: boolean;
  canSaveShortcut: boolean;
  onSaveShortcut: () => Promise<boolean>;
  onEnable: () => Promise<boolean>;
  onAction: (action: DesktopSnapShotSetupAction) => Promise<void>;
  onRefresh: () => Promise<DesktopSnapShotState | undefined>;
  onClose: (completed: boolean) => Promise<void>;
  onLeaveStep: () => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const [step, setStep] = useState(() => captureSetupInitialStep(state, initialStep));
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const [configBusy, setConfigBusy] = useState(false);
  const busy = actionBusy || checking || configBusy;
  const backend = captureSetupBackend(state);
  const configShortcut = backend === "niri" || backend === "hyprland";
  const desktop = captureSetupDesktopName(state);
  const extension = state.gnomeExtension;
  const helper = backend === "hyprland" ? state.hyprlandHelper : state.kdeHelper;
  const helperBackend = backend === "kde" || backend === "hyprland";
  const installHelper = backend === "hyprland" ? "install-hyprland-helper" : "install-kde-helper";
  const removeHelper = backend === "hyprland" ? "remove-hyprland-helper" : "remove-kde-helper";
  const accessReady = captureSetupAccessReady(state);
  const permissionStatus = usePermissionStatus(
    async () => {
      const refreshed = await onRefresh();
      if (!refreshed?.macPermissions) throw new Error("Permission status unavailable");
      return refreshed.macPermissions;
    },
    state.macPermissions ?? { screenRecording: false, accessibility: false },
    Boolean(state.macPermissions) && step === "access" && !busy,
  );
  const macPermissions = state.macPermissions ? permissionStatus.status : undefined;
  const macPermissionsReady =
    !macPermissions ||
    permissionStatus.isReady(
      includeAccessibility ? ["screenRecording", "accessibility"] : ["screenRecording"],
    );
  const shortcutReady = captureSetupShortcutReady(state, shortcutChanged);
  const install = extension?.status === "not-installed" || extension?.status === "update-required";
  const enable = extension?.status === "disabled";
  const changeStep = (next: CaptureSetupStep) => {
    onLeaveStep();
    setChecked(false);
    setStep(next);
  };
  const checkAgain = async () => {
    if (busy) return;
    setChecking(true);
    setChecked(false);
    const refreshed = await onRefresh().finally(() => setChecking(false));
    setChecked(refreshed !== undefined);
  };
  const accessCopy =
    state.message && !macPermissions
      ? {
          title: gt("let's try that again :3"),
          description: gt("hmm, couldn't check snapshots. try again to continue 3:"),
        }
      : backend === "gnome" && extension
        ? extension.status === "enabled" && !accessReady
          ? {
              title: gt("check capture access"),
              description: gt(
                "the extension isn't ready just yet. give it a moment and try again :3",
              ),
            }
          : {
              title: messages(GNOME_ACCESS_COPY[extension.status].title),
              description: messages(GNOME_ACCESS_COPY[extension.status].description),
            }
        : helperBackend
          ? helper?.status === "ready"
            ? {
                title: gt("capture is ready, purr :3"),
                description: gt("next up, let's pick your shortcut :3"),
              }
            : helper?.status === "error"
              ? {
                  title: gt("let's fix capture access :3"),
                  description: gt("try reinstalling the capture helper, then we'll check again :3"),
                }
              : {
                  title:
                    helper?.status === "update-required"
                      ? gt("update the capture helper")
                      : gt("allow snapshots"),
                  description: gt(
                    ":3 Code's capture helper lets you grab other apps and hop back to your draft. it's included with :3 Code.",
                  ),
                }
          : backend === "niri"
            ? {
                title: gt("capture is ready, purr :3"),
                description: gt("next up, let's pick your shortcut :3"),
              }
            : backend === "picker"
              ? {
                  title: gt("choose a window each time"),
                  description: gt(
                    "your desktop doesn't support automatic capture, so you'll pick the window to capture instead :3",
                  ),
                }
              : {
                  title: gt("allow snapshots"),
                  description:
                    backend === "portal"
                      ? gt("your desktop may ask for permission the first time you capture :3")
                      : macPermissions
                        ? macPermissionsReady
                          ? gt(
                              "let's test a snapshot of the current window. if macOS asks to bypass its window picker, choose Allow. the test image is tossed right after ^w^",
                            )
                          : gt("allow each permission, then let's continue ;3")
                        : gt("allow access when prompted and we can start capturing windows ;3"),
                };
  const title = step === "access" ? accessCopy.title : gt("choose your shortcut ^w^");
  const description =
    step === "access"
      ? accessCopy.description
      : configShortcut
        ? gt("click the shortcut, then press the keys you'd like ^w^")
        : state.mode === "portal"
          ? gt("pick your keys, then approve the permission prompt if asked :3")
          : gt("use both Shift keys, or record a shortcut of your own :3");
  const stepIndex = SETUP_STEPS.findIndex(({ id }) => id === step);
  const details = [
    ...new Set(
      [
        error,
        ...(step === "access"
          ? [
              state.message,
              backend === "gnome" &&
              (extension?.status === "error" || extension?.status === "unsupported")
                ? extension.message
                : null,
              helperBackend && helper?.status === "error" ? helper.message : null,
            ]
          : []),
      ].filter((detail) => detail !== null),
    ),
  ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) void onClose(false);
      }}
    >
      <WizardPopup showCloseButton={!busy}>
        <WizardHeader
          title={
            desktop ? gt("set up snapshots for {desktop}", { desktop }) : gt("set up snapshots")
          }
        >
          <WizardSteps
            steps={SETUP_STEPS.map((item) => messages(item.label))}
            currentStep={stepIndex}
            isStepDisabled={(index) => busy || index > stepIndex}
            onStepChange={(index) => {
              const next = SETUP_STEPS[index];
              if (next && next.id !== step) changeStep(next.id);
            }}
          />
        </WizardHeader>
        <WizardPanel>
          <div className="space-y-4 text-sm">
            <div className="space-y-2" aria-live="polite">
              <h3 className="flex items-center gap-2 font-medium">{title}</h3>
              <DialogDescription>{description}</DialogDescription>
            </div>
            {step === "access" ? (
              <>
                <p
                  role="status"
                  aria-atomic="true"
                  className={
                    checked && !busy && !error ? "text-xs text-muted-foreground" : "sr-only"
                  }
                >
                  {checked && !busy && !error ? captureSetupCheckMessage(state, messages) : null}
                </p>
                {macPermissions ? (
                  <PermissionChecklist
                    busy={busy}
                    permissions={[
                      {
                        id: "screenRecording",
                        icon: <MacScreenRecordingIcon className="size-8 shrink-0 drop-shadow-sm" />,
                        title: gt("screen recording"),
                        description: gt("grab the window you're using :3"),
                        granted: macPermissions.screenRecording,
                        onAllow: () => void onAction("allow-screen-recording"),
                      },
                      {
                        id: "accessibility",
                        icon: <MacAccessibilityIcon className="size-8 shrink-0 drop-shadow-sm" />,
                        title: gt("accessibility"),
                        description: includeAccessibility
                          ? gt("grab text and controls from the captured app too ;3")
                          : gt("optional: grab text and controls from the captured app too :3"),
                        granted: macPermissions.accessibility,
                        onAllow: () => void onAction("allow-accessibility"),
                      },
                    ]}
                  />
                ) : null}
                {permissionStatus.error && macPermissions ? (
                  <p role="status" className="text-xs text-muted-foreground">
                    {permissionStatus.error}
                  </p>
                ) : null}
                {helperBackend && helper?.status === "error" ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void onAction(installHelper)}
                  >
                    <T>reinstall helper</T>
                  </Button>
                ) : null}
              </>
            ) : configShortcut ? (
              <CaptureShortcutConfig
                state={state}
                disabled={actionBusy || checking || !accessReady}
                onBusyChange={setConfigBusy}
                onSaved={onRefresh}
                onComplete={() => onClose(true)}
              />
            ) : (
              <div className="space-y-3">
                {shortcutInput}
                {shortcutStatus ? (
                  <p className="text-xs text-muted-foreground" role="status">
                    {shortcutStatus}
                  </p>
                ) : null}
                {!shortcutChanged &&
                !state.shortcutRegistered &&
                !state.shortcutPending &&
                state.shortcutCanRetry !== false &&
                !isModifierPairShortcut(state.shortcut) ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void onAction("retry-shortcut")}
                  >
                    {state.mode === "portal" ? gt("shortcut permissions") : gt("try again")}
                  </Button>
                ) : null}
              </div>
            )}
            {step === "shortcut" && !accessReady ? (
              <p role="alert" className="text-destructive">
                <T>hmm, capture needs a little attention. go back to check access 3:</T>
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-destructive">
                <T>aw, couldn't finish this step. try again or peek at advanced for help 3:</T>
              </p>
            ) : null}
            {details.length > 0 || (step === "access" && (backend === "gnome" || helperBackend)) ? (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  <T>advanced</T>
                </summary>
                <div className="mt-3 space-y-3">
                  {details.map((detail) => (
                    <p key={detail} className="break-words">
                      {detail}
                    </p>
                  ))}
                  {step === "access" && (backend === "gnome" || helperBackend) ? (
                    <p>
                      <T>included with :3 Code. no download needed.</T>
                    </p>
                  ) : null}
                  {step === "access" && backend === "gnome" && extension?.status === "enabled" ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void onAction("disable-extension")}
                    >
                      <T>disable extension</T>
                    </Button>
                  ) : null}
                  {step === "access" && helperBackend && helper?.status !== "not-installed" ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void onAction(removeHelper)}
                    >
                      <T>remove capture helper</T>
                    </Button>
                  ) : null}
                </div>
              </details>
            ) : null}
          </div>
        </WizardPanel>
        <WizardFooter>
          {step !== "access" ? (
            <Button variant="ghost" disabled={busy} onClick={() => changeStep("access")}>
              <T>back</T>
            </Button>
          ) : null}
          <Button variant="ghost" disabled={busy} onClick={() => void onClose(false)}>
            {wasEnabled ? gt("close") : gt("finish later")}
          </Button>
          {step === "access" ? (
            helperBackend && !accessReady && helper?.status !== "ready" ? (
              <Button
                disabled={busy}
                aria-busy={busy}
                onClick={() =>
                  void (helper?.status === "error" ? checkAgain() : onAction(installHelper))
                }
              >
                {checking
                  ? gt("checking…")
                  : busy
                    ? gt("installing…")
                    : helper?.status === "error"
                      ? gt("check again")
                      : helper?.status === "update-required"
                        ? gt("update helper")
                        : gt("install helper")}
              </Button>
            ) : backend === "gnome" && !accessReady && extension?.status !== "enabled" ? (
              <Button
                disabled={busy}
                aria-busy={checking}
                onClick={() =>
                  void (install
                    ? onAction("install-extension")
                    : enable
                      ? onAction("enable-extension")
                      : checkAgain())
                }
              >
                {checking
                  ? gt("checking…")
                  : busy
                    ? install
                      ? gt("installing…")
                      : enable
                        ? gt("enabling…")
                        : gt("working…")
                    : install
                      ? extension?.status === "update-required"
                        ? gt("update extension")
                        : gt("install extension")
                      : enable
                        ? gt("enable extension")
                        : gt("check again")}
              </Button>
            ) : (
              <PermissionContinueButton
                ready={macPermissionsReady}
                busy={busy}
                onClick={async () => {
                  if (await onEnable()) changeStep("shortcut");
                }}
              >
                {busy
                  ? gt("working…")
                  : macPermissions
                    ? gt("test capture and continue")
                    : backend === "direct"
                      ? gt("allow capture")
                      : !accessReady && !macPermissions
                        ? gt("try again")
                        : gt("continue")}
              </PermissionContinueButton>
            )
          ) : !configShortcut ? (
            <Button
              disabled={
                busy || !accessReady || (shortcutChanged ? !canSaveShortcut : !shortcutReady)
              }
              onClick={async () => {
                if (!shortcutChanged || (await onSaveShortcut())) await onClose(true);
              }}
            >
              {busy ? gt("saving…") : shortcutChanged ? gt("save and finish") : gt("done")}
            </Button>
          ) : null}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
