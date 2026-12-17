import { memo } from "react";

import { TokenSpeedChip } from "./TokenSpeedChip";

/** Keeps row context updates from re-rendering the live chip and re-arming its second tick. */
export const TokenSpeedChipSlot = memo(TokenSpeedChip);
