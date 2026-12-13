import { msg, useGT, useMessages } from "gt-react";
import type { VoiceInputErrorCode } from "@t3tools/client-runtime/voice-input";
import { useNavigate } from "@tanstack/react-router";
import { CircleAlertIcon, XIcon } from "~/icons";

import { Button } from "../ui/button";
import { VoiceInputPill } from "./VoiceInputPill";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const VOICE_ERROR_LABELS: Readonly<Record<VoiceInputErrorCode, string>> = {
  "microphone-blocked": msg("mic blocked"),
  "microphone-missing": msg("no mic found"),
  "draft-unavailable": msg("draft unavailable"),
  "already-recording": msg("already recording"),
  unavailable: msg("voice input unavailable"),
  "still-transcribing": msg("still transcribing"),
  "language-unsupported": msg("language unsupported"),
  "start-failed": msg("couldn’t start"),
  interrupted: msg("recording interrupted"),
  "finish-failed": msg("couldn’t finish"),
  "transcription-failed": msg("transcription failed"),
  "draft-changed": msg("draft changed"),
  "no-speech": msg("no speech heard"),
  "microphone-failed": msg("mic failed"),
  "microphone-disconnected": msg("mic disconnected"),
};

export function VoiceInputErrorPill(props: {
  error: string | null;
  errorAction: "retry" | "settings" | null;
  errorCode?: VoiceInputErrorCode | undefined;
  disabled?: boolean;
  cancelShortcutLabel?: string | null;
  size?: "default" | "compact" | undefined;
  onRetry(): void;
  onDismiss(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const message = props.error ?? gt`voice input failed`;
  const openSettings = props.errorAction === "settings";
  const compact = props.size === "compact";
  const errorLabel = props.errorCode ? VOICE_ERROR_LABELS[props.errorCode] : undefined;
  const action = openSettings
    ? { label: gt`open voice settings`, text: gt`settings` }
    : props.errorCode === "transcription-failed"
      ? {
          label: gt`retry transcription`,
          text: gt({ context: "verb, retries transcription" })`retry`,
        }
      : { label: gt`record again`, text: gt`record again` };
  return (
    <VoiceInputPill tone="error" size={props.size}>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size={compact ? "icon-xs-pill" : "icon-sm-pill"}
            variant="ghost"
            aria-label={gt`dismiss voice input error`}
            onPointerDown={(event) => event.preventDefault()}
            onClick={props.onDismiss}
            className="shrink-0"
          >
            <XIcon />
          </Button>
        }
        label={
          props.cancelShortcutLabel
            ? gt`dismiss (${{ shortcut: props.cancelShortcutLabel }})`
            : gt`dismiss`
        }
      />
      <SharedTooltipTrigger
        render={
          <span
            tabIndex={0}
            role="status"
            aria-label={message}
            className="flex min-w-0 items-center gap-1.5 rounded-sm text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
        label={message}
      >
        <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{errorLabel ? m(errorLabel) : gt`voice input failed`}</span>
      </SharedTooltipTrigger>
      {props.errorAction ? (
        <Button
          type="button"
          size={compact ? "xs-pill" : "sm-pill"}
          variant="outline"
          aria-label={action.label}
          disabled={props.disabled}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            if (openSettings) {
              props.onDismiss();
              void navigate({ to: "/settings/voice" });
            } else {
              props.onRetry();
            }
          }}
          className="ms-auto shrink-0"
        >
          {action.text}
        </Button>
      ) : (
        <span aria-hidden className="w-1.5 shrink-0" />
      )}
    </VoiceInputPill>
  );
}
