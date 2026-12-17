import { memo } from "react";

import { TokenSpeedChip } from "./TokenSpeedChip";

/** Keeps composer re-renders, such as typing, from re-rendering the chip and re-arming its tick. */
export const TokenSpeedChipSlot = memo(TokenSpeedChip);
