import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  selectSettledTurnMetricSample,
  type TokenMetricsHistoryWindow,
} from "@t3tools/client-runtime/state/token-metrics";
import type { OrchestrationV2ThreadProjection, ScopedThreadRef } from "@t3tools/contracts";
import { memo } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadProjection, useThreadHistory } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { buildLiveRateObservation } from "./TokenSpeedChip.logic";
import { TokenSpeedChipSlot } from "./TokenSpeedChipSlot";

function historyWindowOf(history: ReturnType<typeof useThreadHistory>): TokenMetricsHistoryWindow {
  return {
    hasMoreHistory: history.hasMoreHistory,
    historyCursor: history.historyCursor,
    ...(history.topSeam === undefined ? {} : { topSeam: { ordinal: history.topSeam.ordinal } }),
    ...(history.gaps === undefined
      ? {}
      : {
          gaps: history.gaps.map((gap) => ({
            afterOrdinal: gap.afterOrdinal,
            ordinal: gap.ordinal,
          })),
        }),
  };
}

/** The thread's latest reply that derives a settled sample, matching the server's per-turn rows. */
function latestSettledSample(
  projection: OrchestrationV2ThreadProjection,
  history: TokenMetricsHistoryWindow,
): ReturnType<typeof selectSettledTurnMetricSample> {
  const runs = [...projection.runs].sort((left, right) => right.ordinal - left.ordinal);
  for (const run of runs) {
    const sample = selectSettledTurnMetricSample({
      projection,
      runId: run.id,
      history,
      fallbackModel: run.modelSelection.model,
    });
    if (sample !== null) return sample;
  }
  return null;
}

export interface ComposerTokenSpeedChipProps {
  readonly threadRef: ScopedThreadRef | null;
  readonly threadRunning: boolean;
  readonly enabled: boolean;
}

/**
 * Token speed beside the composer's send button: the live rate while the thread runs, the last
 * reply's settled rate otherwise. Clicking it opens the same report as before.
 */
export const ComposerTokenSpeedChip = memo(function ComposerTokenSpeedChip({
  threadRef,
  threadRunning,
  enabled,
}: ComposerTokenSpeedChipProps) {
  const quietProjection = useQuietThreadProjection(threadRef);
  const threadHistory = useThreadHistory(threadRef);
  const getLiveRateObservation = useStableCallback(() => {
    if (threadRef === null) return { runId: null, now: Date.now(), items: [] };
    const now = toServerClock(threadRef.environmentId, Date.now());
    const projection =
      appAtomRegistry.get(environmentThreadDetails.threadAtom(threadRef))?.projection ?? null;
    return projection === null
      ? { runId: null, now, items: [] }
      : buildLiveRateObservation({ projection, now });
  });

  if (!enabled || threadRef === null) return null;

  if (threadRunning) {
    return (
      <TokenSpeedChipSlot
        variant="live"
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        threadRunning
        getObservation={getLiveRateObservation}
      />
    );
  }

  if (quietProjection === null) return null;
  const projection =
    appAtomRegistry.get(environmentThreadDetails.threadAtom(threadRef))?.projection ?? null;
  if (projection === null) return null;
  const sample = latestSettledSample(projection, historyWindowOf(threadHistory));
  if (sample === null) return null;
  return (
    <TokenSpeedChipSlot
      variant="settled"
      sample={sample}
      environmentId={threadRef.environmentId}
      threadId={threadRef.threadId}
      threadRunning={false}
    />
  );
});
