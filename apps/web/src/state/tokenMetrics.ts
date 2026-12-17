import { createTokenMetricsEnvironmentAtoms } from "@t3tools/client-runtime/state/token-metrics";

import { connectionAtomRuntime } from "../connection/runtime";

export const tokenMetricsEnvironment = createTokenMetricsEnvironmentAtoms(connectionAtomRuntime);
