// SPDX-License-Identifier: Apache-2.0
import type { Hex } from "viem";

import { IncompleteActionError } from "../errors.js";

/** What an action of several transactions has done so far, kept so that a failure can report it. */
export interface Progress {
  /** The action's name, as it is exported. */
  readonly action: string;
  /** The hashes of the action's transactions mined so far, in order. */
  readonly transactions: Hex[];
  /** The contract function being sent now, or null while the action reads between two transactions. */
  step: string | null;
  /** What the action is working on now: a file ID and a chunk index, a sale ID. */
  context: Record<string, unknown>;
}

/**
 * Runs an action that sends several transactions. A failure after its first mined transaction
 * is thrown as an `IncompleteActionError` that carries the hashes mined so far, with the
 * failure as its cause. A failure before that is thrown as it is: nothing was mined that the
 * caller could lose track of.
 */
export async function tracked<T>(progress: Progress, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (progress.transactions.length === 0) throw error;
    throw new IncompleteActionError({ action: progress.action, transactions: [...progress.transactions], failedStep: progress.step, context: { ...progress.context } }, error);
  }
}
