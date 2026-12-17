import { useAtomValue } from "@effect/atom-react";
import { secondTick } from "@t3tools/client-runtime/clock";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import {
  LiveRateSampler,
  type LiveRateObservation,
} from "@t3tools/client-runtime/state/token-metrics";
import type { EnvironmentId, ThreadId, TokenMetricsSample } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, T, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { tokenMetricsEnvironment } from "~/state/tokenMetrics";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import {
  buildTokenMetricsReportView,
  liveSpeedChipText,
  settledSpeedChipView,
  type TokenMetricsModelRowView,
  type TokenMetricsReportView,
  type TokenMetricsSummaryRowView,
  type TokenMetricsValueView,
} from "./TokenSpeedChip.logic";

type ResetScope = "session" | "all";

interface ResetErrorState {
  readonly scope: ResetScope;
  readonly message: string;
}

const isEnvironmentRpcUnavailable = Schema.is(EnvironmentRpcUnavailableError);

function isUnavailableFailure(failure: unknown): boolean {
  return (
    isEnvironmentRpcUnavailable(failure) && failure.message.includes("not available on this server")
  );
}

interface TokenMetricsChipTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadRunning: boolean;
}

function useTokenSpeedChipController({
  environmentId,
  threadId,
  threadRunning,
}: TokenMetricsChipTarget) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [confirmResetAllOpen, setConfirmResetAllOpen] = useState(false);
  const [resetting, setResetting] = useState<ResetScope | null>(null);
  const [resetError, setResetError] = useState<ResetErrorState | null>(null);
  const resetCommand = useAtomCommand(tokenMetricsEnvironment.reset, {
    reportFailure: false,
  });
  const canReset = useAtomValue(tokenMetricsEnvironment.reset.permissionAtom(environmentId));

  const performReset = async (scope: ResetScope): Promise<boolean> => {
    if (threadRunning || resetting !== null || !canReset) return false;
    setResetting(scope);
    setResetError(null);
    const result = await resetCommand({
      environmentId,
      input: { scope, threadId },
    });
    setResetting(null);
    if (result._tag === "Failure") {
      setResetError({ scope, message: formatEnvironmentQueryError(result.cause, m) });
      return false;
    }
    return true;
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setResetError((current) => (current?.scope === "session" ? null : current));
    }
    setOpen(nextOpen);
  };

  const requestResetAll = () => {
    setResetError((current) => (current?.scope === "all" ? null : current));
    setOpen(false);
    setConfirmResetAllOpen(true);
  };

  const handleConfirmResetAllOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && resetting === "all") return;
    if (!nextOpen) {
      setResetError((current) => (current?.scope === "all" ? null : current));
    }
    setConfirmResetAllOpen(nextOpen);
  };

  const confirmResetAll = () => {
    void performReset("all").then((ok) => {
      if (!ok) return;
      setResetError(null);
      setConfirmResetAllOpen(false);
    });
  };

  return {
    open,
    handleOpenChange,
    requestResetAll,
    confirmResetAllOpen,
    handleConfirmResetAllOpenChange,
    confirmResetAll,
    performReset,
    resetting,
    resetError,
    canReset,
  };
}

function TokenMetricsMetricValues({ row }: { readonly row: TokenMetricsValueView }) {
  if (!row.rateKnown && !row.ttftKnown) {
    return <span className="col-span-2 text-end text-muted-foreground">{row.rate}</span>;
  }
  return (
    <>
      <span className={cn("whitespace-nowrap text-end", !row.rateKnown && "text-muted-foreground")}>
        {row.rate}
      </span>
      <span className={cn("whitespace-nowrap text-end", !row.ttftKnown && "text-muted-foreground")}>
        {row.ttft}
      </span>
    </>
  );
}

function TokenMetricsSummaryTable({
  rows,
}: {
  readonly rows: readonly TokenMetricsSummaryRowView[];
}) {
  const m = useMessages();
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 gap-y-1.5">
      <div aria-hidden className="col-span-3 grid grid-cols-subgrid text-2xs text-muted-foreground">
        <span />
        <span className="text-end">{m(msg({ context: "token speed report column" })`speed`)}</span>
        <span className="text-end">
          {m(msg({ context: "token speed report column" })`first token`)}
        </span>
      </div>
      {rows.map((row) => (
        <div
          key={row.key}
          role="group"
          aria-label={row.ariaLabel}
          className="col-span-3 grid grid-cols-subgrid items-baseline gap-x-3"
        >
          <div className="min-w-0">
            <span className="block text-foreground">{row.label}</span>
            {row.detail === null ? null : (
              <span className="block text-2xs text-muted-foreground">{row.detail}</span>
            )}
          </div>
          <TokenMetricsMetricValues row={row} />
        </div>
      ))}
    </div>
  );
}

function TokenMetricsModelList({ rows }: { readonly rows: readonly TokenMetricsModelRowView[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {rows.map((row) => (
        <li
          key={row.model}
          aria-label={row.ariaLabel}
          className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3"
        >
          <span className="min-w-0 truncate text-foreground/85" dir="auto">
            {row.model}
          </span>
          <TokenMetricsMetricValues row={row} />
        </li>
      ))}
    </ul>
  );
}

function TokenMetricsModelSections({ view }: { readonly view: TokenMetricsReportView }) {
  const m = useMessages();
  if (view.sessionModels.length === 0 && view.lifetimeModels.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-1.5 border-t border-border/60 pt-2">
      <h3 className="text-2xs font-medium text-muted-foreground">{m(msg("by model"))}</h3>
      {view.sessionModels.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <h4 className="text-2xs font-medium text-muted-foreground">
            {m(msg({ context: "token speed report row" })`this chat`)}
          </h4>
          <TokenMetricsModelList rows={view.sessionModels} />
        </div>
      ) : null}
      {view.lifetimeModels.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <h4 className="text-2xs font-medium text-muted-foreground">
            {m(msg({ context: "token speed report row" })`lifetime`)}
          </h4>
          <TokenMetricsModelList rows={view.lifetimeModels} />
        </div>
      ) : null}
    </section>
  );
}

function TokenSpeedReportContent({
  environmentId,
  threadId,
  threadRunning,
  canReset,
  resetting,
  resetError,
  onResetSession,
  onRequestResetAll,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadRunning: boolean;
  readonly canReset: boolean;
  readonly resetting: ResetScope | null;
  readonly resetError: ResetErrorState | null;
  readonly onResetSession: () => void;
  readonly onRequestResetAll: () => void;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const query = useEnvironmentQuery(
    tokenMetricsEnvironment.report({ environmentId, input: { threadId } }),
    m,
  );
  const { data, error, failure, refresh } = query;
  const wasRunning = useRef(threadRunning);
  // oxlint-disable-next-line colon3code/no-unreasoned-state-sync -- refreshes the open report when the thread stops running so the settled turn shows up without reopening
  useEffect(() => {
    const previous = wasRunning.current;
    wasRunning.current = threadRunning;
    if (previous && !threadRunning) refresh();
  }, [threadRunning, refresh]);

  const unavailable = failure !== null && isUnavailableFailure(failure);
  const sessionResetError = resetError?.scope === "session" ? resetError.message : null;
  const canRunReset = canReset && !threadRunning && resetting === null;

  const header = (
    <PopoverTitle>
      <T>token speed</T>
    </PopoverTitle>
  );

  if (data === null) {
    if (error !== null) {
      return (
        <div className="flex min-w-0 flex-col gap-2">
          {header}
          {unavailable ? (
            <p className="text-muted-foreground">
              <T>token speed is not available on this server :3</T>
            </p>
          ) : (
            <>
              <p className="text-foreground">
                <T>couldn't load token speed 3:</T>
              </p>
              <p className="text-muted-foreground wrap-anywhere">{error}</p>
              <div>
                <Button type="button" size="xs" variant="outline" onClick={refresh}>
                  <T>try again</T>
                </Button>
              </div>
            </>
          )}
        </div>
      );
    }
    return (
      <div className="flex min-w-0 flex-col gap-2">
        {header}
        <div className="flex items-center gap-2 text-muted-foreground">
          <Spinner aria-hidden size="sm" tone="muted" />
          <T>loading…</T>
        </div>
      </div>
    );
  }

  const view = buildTokenMetricsReportView(data, m, locale);
  return (
    <div className="flex min-w-0 flex-col gap-2.5 text-xs">
      {header}
      {error !== null ? (
        <div className="flex flex-col items-start gap-1 text-muted-foreground">
          <span className="text-foreground">
            <T>couldn't refresh token speed 3:</T>
          </span>
          <span className="wrap-anywhere">{error}</span>
          <Button type="button" size="xs" variant="outline" onClick={refresh}>
            <T>try again</T>
          </Button>
        </div>
      ) : null}
      {view.empty ? (
        <p className="text-muted-foreground">
          <T>no token speed numbers yet :3</T>
        </p>
      ) : (
        <>
          <TokenMetricsSummaryTable rows={view.summaryRows} />
          <TokenMetricsModelSections view={view} />
        </>
      )}
      <p className="border-t border-border/60 pt-2 text-2xs leading-relaxed text-muted-foreground">
        <T>Live speed is an estimate; final speeds use reported tokens and leave out tool time.</T>
      </p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Button
          type="button"
          size="micro"
          variant="ghost-muted"
          disabled={!canRunReset || view.empty}
          aria-busy={resetting === "session"}
          onClick={onResetSession}
        >
          <T>reset this chat</T>
        </Button>
        <Button
          type="button"
          size="micro"
          variant="ghost-destructive"
          disabled={!canRunReset || view.empty}
          onClick={onRequestResetAll}
        >
          <T>reset all</T>
        </Button>
      </div>
      {sessionResetError !== null ? (
        <p role="alert" className="text-destructive wrap-anywhere">
          {sessionResetError}
        </p>
      ) : null}
    </div>
  );
}

function TokenSpeedPopoverBody({
  open,
  environmentId,
  threadId,
  threadRunning,
  canReset,
  resetting,
  resetError,
  onResetSession,
  onRequestResetAll,
}: TokenMetricsChipTarget & {
  readonly open: boolean;
  readonly canReset: boolean;
  readonly resetting: ResetScope | null;
  readonly resetError: ResetErrorState | null;
  readonly onResetSession: () => void;
  readonly onRequestResetAll: () => void;
}) {
  if (!open) return null;
  return (
    <PopoverPopup side="bottom" align="start" width="md" padding="compact">
      <TokenSpeedReportContent
        environmentId={environmentId}
        threadId={threadId}
        threadRunning={threadRunning}
        canReset={canReset}
        resetting={resetting}
        resetError={resetError}
        onResetSession={onResetSession}
        onRequestResetAll={onRequestResetAll}
      />
    </PopoverPopup>
  );
}

function ResetAllTokenSpeedDialog({
  open,
  threadRunning,
  canReset,
  resetting,
  error,
  onOpenChange,
  onConfirm,
}: {
  readonly open: boolean;
  readonly threadRunning: boolean;
  readonly canReset: boolean;
  readonly resetting: ResetScope | null;
  readonly error: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}) {
  const busy = resetting === "all";
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>reset all token speed numbers?</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              This clears the recorded token speed numbers for every chat, including this one. It
              can't be undone.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error === null ? null : (
          <p role="alert" className="px-6 pb-4 text-sm text-destructive wrap-anywhere">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogClose disabled={busy} render={<Button variant="outline" disabled={busy} />}>
            <T>cancel</T>
          </AlertDialogClose>
          <Button
            type="button"
            variant="destructive"
            disabled={busy || threadRunning || !canReset}
            aria-busy={busy}
            onClick={onConfirm}
          >
            <T>reset all</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export type TokenSpeedChipProps =
  | (TokenMetricsChipTarget & {
      readonly variant: "live";
      /** Reads the current live observation on mount and on each shared second tick. */
      readonly getObservation: () => LiveRateObservation;
    })
  | (TokenMetricsChipTarget & {
      readonly variant: "settled";
      readonly sample: TokenMetricsSample;
    });

export function TokenSpeedChip(props: TokenSpeedChipProps) {
  if (props.variant === "live") return <LiveTokenSpeedChip {...props} />;
  return <SettledTokenSpeedChip {...props} />;
}

function LiveTokenSpeedChip({
  environmentId,
  threadId,
  threadRunning,
  getObservation,
}: Extract<TokenSpeedChipProps, { readonly variant: "live" }>) {
  const m = useMessages();
  const [sampler] = useState(() => new LiveRateSampler());
  const controller = useTokenSpeedChipController({ environmentId, threadId, threadRunning });
  const writeRate = (node: HTMLButtonElement) => {
    const text = liveSpeedChipText(sampler.observe(getObservation()), m);
    if (text === null) {
      node.hidden = true;
      if (node.textContent !== "") node.textContent = "";
      return;
    }
    node.hidden = false;
    if (node.textContent !== text) node.textContent = text;
  };
  const triggerRef = (node: HTMLButtonElement | null) => {
    if (node === null) return;
    writeRate(node);
    return secondTick.subscribe(() => writeRate(node));
  };
  return (
    <Popover open={controller.open} onOpenChange={controller.handleOpenChange}>
      <span className="contents tabular-nums">
        <PopoverTrigger render={<Button ref={triggerRef} variant="ghost-muted" size="micro" />} />
      </span>
      <TokenSpeedPopoverBody
        open={controller.open}
        environmentId={environmentId}
        threadId={threadId}
        threadRunning={threadRunning}
        canReset={controller.canReset}
        resetting={controller.resetting}
        resetError={controller.resetError}
        onResetSession={() => void controller.performReset("session")}
        onRequestResetAll={controller.requestResetAll}
      />
      <ResetAllTokenSpeedDialog
        open={controller.confirmResetAllOpen}
        threadRunning={threadRunning}
        canReset={controller.canReset}
        resetting={controller.resetting}
        error={controller.resetError?.scope === "all" ? controller.resetError.message : null}
        onOpenChange={controller.handleConfirmResetAllOpenChange}
        onConfirm={controller.confirmResetAll}
      />
    </Popover>
  );
}

function SettledTokenSpeedChip({
  environmentId,
  threadId,
  threadRunning,
  sample,
}: Extract<TokenSpeedChipProps, { readonly variant: "settled" }>) {
  const m = useMessages();
  const controller = useTokenSpeedChipController({ environmentId, threadId, threadRunning });
  const view = settledSpeedChipView(sample, m);
  if (view === null) return null;
  return (
    <Popover open={controller.open} onOpenChange={controller.handleOpenChange}>
      <span className="contents tabular-nums">
        {view.tooltip === null ? (
          <PopoverTrigger
            render={<Button variant="ghost-muted" size="micro" aria-label={view.label} />}
          >
            {view.text}
          </PopoverTrigger>
        ) : (
          <SharedTooltipTrigger
            side="top"
            label={view.tooltip}
            render={
              <PopoverTrigger
                render={<Button variant="ghost-muted" size="micro" aria-label={view.label} />}
              />
            }
          >
            {view.text}
          </SharedTooltipTrigger>
        )}
      </span>
      <TokenSpeedPopoverBody
        open={controller.open}
        environmentId={environmentId}
        threadId={threadId}
        threadRunning={threadRunning}
        canReset={controller.canReset}
        resetting={controller.resetting}
        resetError={controller.resetError}
        onResetSession={() => void controller.performReset("session")}
        onRequestResetAll={controller.requestResetAll}
      />
      <ResetAllTokenSpeedDialog
        open={controller.confirmResetAllOpen}
        threadRunning={threadRunning}
        canReset={controller.canReset}
        resetting={controller.resetting}
        error={controller.resetError?.scope === "all" ? controller.resetError.message : null}
        onOpenChange={controller.handleConfirmResetAllOpenChange}
        onConfirm={controller.confirmResetAll}
      />
    </Popover>
  );
}
