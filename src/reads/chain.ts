// SPDX-License-Identifier: Apache-2.0
import { BaseError, ContractFunctionRevertedError, ExecutionRevertedError, toEventSelector, type AbiEvent, type Address, type Client, type GetLogsReturnType } from "viem";
import { getBlock, getBlockNumber, getLogs } from "viem/actions";

import { HistoryUnavailableError, StreamSdkError, revertName } from "../errors.js";

export { revertName };
import { assertInstanceChain, type StreamInstance } from "../instance.js";

/**
 * The chain's clock: the timestamp of the latest block, in Unix seconds.
 *
 * The contracts compare every deadline with `block.timestamp`. A deadline taken from the
 * computer's clock can already be over, or last far longer than meant, when that clock is wrong.
 */
export async function chainTime(client: Client): Promise<bigint> {
  const block = await getBlock(client, { blockTag: "latest" });
  return block.timestamp;
}

/** How far the chain's clock and this computer's may differ before a deadline is refused: one day. */
export const MAX_CLOCK_DIFFERENCE_SECONDS = 86_400;

/**
 * A signature deadline on the chain's clock: the latest block's time plus `lifetimeSeconds`.
 *
 * The block time comes from the RPC, and a deadline is part of what gets signed, so it is
 * checked against this computer's clock. If the two differ by more than a day, the call throws,
 * so no signature lives far longer or shorter than asked. A local fork whose clock was moved
 * needs the option `allowClockDifference`.
 */
export async function chainDeadline(client: Client, lifetimeSeconds: number, options: { readonly allowClockDifference?: boolean } = {}): Promise<bigint> {
  if (!Number.isSafeInteger(lifetimeSeconds) || lifetimeSeconds <= 0) {
    throw new RangeError("A deadline's lifetime is a positive whole number of seconds.");
  }
  const now = await chainTime(client);
  const local = BigInt(Math.floor(Date.now() / 1000));
  const difference = now > local ? now - local : local - now;
  if (!options.allowClockDifference && !clockDifferenceAllowed && difference > BigInt(MAX_CLOCK_DIFFERENCE_SECONDS)) {
    throw new StreamSdkError("CLOCK_MISMATCH", `The chain's clock, as the RPC reports it, and this computer's differ by ${difference} seconds. Refusing to set a signature deadline from it.`);
  }
  return now + BigInt(lifetimeSeconds);
}

let clockDifferenceAllowed = false;

/**
 * Turns the clock check of `chainDeadline` off for the whole process. For local forks only,
 * where tests move the chain's clock by days; never in a page or a script that signs for real.
 */
export function allowClockDifferenceForTests(allowed: boolean): void {
  clockDifferenceAllowed = allowed;
}

/**
 * Whether `error` is a revert of the contract itself (not a network failure), optionally one
 * named `errorName`: one name, or a list of names of which any one counts.
 *
 * A raw call that the node reports as "execution reverted" (viem's `ExecutionRevertedError`,
 * which carries no decoded name) counts when no name is asked for.
 */
export function isContractRevert(error: unknown, errorName?: string | readonly string[]): boolean {
  if (!(error instanceof BaseError)) return false;
  const names = errorName === undefined ? null : typeof errorName === "string" ? [errorName] : errorName;
  const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  if (revert instanceof ContractFunctionRevertedError) return names === null || (revert.data !== undefined && names.includes(revert.data.errorName));
  return names === null && error.walk((cause) => cause instanceof ExecutionRevertedError) !== null;
}

/**
 * Runs a read and answers `fallback` when the contract reverts. Any other failure is thrown.
 *
 * With `errorName` (one name, or a list of names), only a revert with one of those errors of the
 * contract answers `fallback`. A revert with another name, or one the node gives no data for, is
 * thrown: it does not say what the named error says.
 *
 * Pass the name wherever the contract names the error. A node can answer a failure of its own
 * in the shape of a revert with no data, and without a name that failure answers `fallback` too.
 */
export async function orOnRevert<T, F>(read: Promise<T>, fallback: F, errorName?: string | readonly string[]): Promise<T | F> {
  try {
    return await read;
  } catch (error) {
    if (isContractRevert(error, errorName)) return fallback;
    throw error;
  }
}

/** Whether a provider's error says the range is past its head: one of its nodes is a block behind another. */
function isPastHead(error: unknown): boolean {
  return error instanceof BaseError && /beyond current head|block range is in the future/i.test(`${error.details} ${error.message}`);
}

/** Whether a provider's error says it has pruned the history asked for (EIP-4444: code 4444). */
function isPrunedHistory(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  if (error.walk((cause) => (cause as { code?: unknown } | null)?.code === 4444) !== null) return true;
  return /pruned history|history (is )?(unavailable|pruned)/i.test(`${error.details} ${error.message}`);
}

/**
 * Runs one log request, and again (up to three more times, a little later each time) when
 * the answer is one that another node of the same provider may not give. A public RPC is many
 * nodes: the one asked for the logs can be a block behind the one that gave the block number,
 * and the nodes differ in how much history they keep. A provider that still says it has pruned
 * the range gets a `HistoryUnavailableError`.
 */
async function logsRetried<T>(fromBlock: bigint, toBlock: bigint, request: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      const pruned = isPrunedHistory(error);
      if (attempt === 3 || !(pruned || isPastHead(error))) {
        if (pruned) throw new HistoryUnavailableError(fromBlock, toBlock, { cause: error });
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
}

/** The logs of one event, as viem decodes them (`strict`: every argument present). */
export type EventLogs<TEvent extends AbiEvent = AbiEvent> = GetLogsReturnType<TEvent, [TEvent], true>;

/** One event query of a read, as a log source receives it. */
export interface LogQuery<TEvent extends AbiEvent = AbiEvent> {
  readonly chainId: number;
  readonly address: Address;
  readonly event: TEvent;
  /** The indexed arguments the logs must have, by name; undefined for every log of the event. */
  readonly args: Record<string, unknown> | undefined;
  /** The first block the read wants. */
  readonly fromBlock: bigint;
  /** The last block the read wants; null for "up to the latest block", which is what every read of this library asks unless the caller fixed `toBlock`. */
  readonly toBlock: bigint | null;
}

/** What a scan of the chain answers: the logs, and the last block it covered. */
export interface ScannedLogs<TEvent extends AbiEvent = AbiEvent> {
  readonly logs: EventLogs<TEvent>;
  readonly toBlock: bigint;
}

/**
 * Answers the event queries of a read in place of a fresh scan of the chain: a cache, an
 * indexer, or logs the page holds already. `scan` fetches from the chain, the whole query or
 * the block range given, with the same windows, retries and errors as a read without a
 * source; a source that has part of the answer asks `scan` only for the rest.
 *
 * What a source returns is trusted like the RPC's own answer. It must be every matching log
 * of the range in chain order, decoded as viem's `getLogs` decodes them.
 */
export type LogSource = <TEvent extends AbiEvent>(
  query: LogQuery<TEvent>,
  scan: (range?: { readonly fromBlock?: bigint; readonly toBlock?: bigint }) => Promise<ScannedLogs<TEvent>>
) => Promise<EventLogs<TEvent>>;

/** How event scans are cut into block ranges, and where the logs come from. */
export interface LogScanOptions {
  /** The first block to scan. Default: the instance's start block. */
  readonly fromBlock?: bigint;
  /** The last block to scan. Default: the latest block. */
  readonly toBlock?: bigint;
  /** The most blocks per request. Public RPCs refuse wide ranges. Default: 40,000. */
  readonly blockWindow?: bigint;
  /**
   * A second client for the log requests (`eth_getLogs` and the block number they scan up
   * to): an RPC that keeps the full log history, while the read's own client serves the
   * current state. It must be on the instance's chain. Default: the read's client.
   */
  readonly logClient?: Client;
  /**
   * Answers the read's event queries in place of a scan from the instance's start block on
   * every call: `createLogCache()`, or a source of your own.
   */
  readonly logSource?: LogSource;
}

/**
 * One event's logs from one contract, since the instance was deployed, fetched in block
 * windows so that public RPCs accept the requests. `args` filters by indexed arguments.
 *
 * With `options.logSource` the source answers, and scans only what it asks for; with
 * `options.logClient` the log requests go to that client. The client that is scanned must be on
 * the instance's chain, or the call throws a `WrongChainError`.
 *
 * The provider must serve logs back to the first block scanned. One that has pruned them
 * (EIP-4444, error 4444) gets a `HistoryUnavailableError` (`HISTORY_UNAVAILABLE`).
 */
export async function scanEvents<const TEvent extends AbiEvent>(
  client: Client,
  instance: StreamInstance,
  query: { readonly address: Address; readonly event: TEvent; readonly args?: Record<string, unknown> },
  options: LogScanOptions = {}
): Promise<EventLogs<TEvent>> {
  const logClient = options.logClient ?? client;
  // Whichever client is scanned: an empty answer from another chain would read as "no events".
  await assertInstanceChain(logClient, instance);
  const window = options.blockWindow ?? 40_000n;
  const first = options.fromBlock ?? instance.startBlock;
  const scan = async (range: { readonly fromBlock?: bigint; readonly toBlock?: bigint } = {}): Promise<ScannedLogs<TEvent>> => {
    // Asked fresh: viem remembers the block number for a few seconds, and a scan right after a
    // transaction must see that transaction's block.
    const last = range.toBlock ?? options.toBlock ?? (await getBlockNumber(logClient, { cacheTime: 0 }));
    const logs: EventLogs<TEvent> = [];
    for (let from = range.fromBlock ?? first; from <= last; from += window) {
      const to = from + window - 1n > last ? last : from + window - 1n;
      const page = await logsRetried(from, to, () =>
        getLogs(logClient, {
          address: query.address,
          event: query.event,
          args: query.args as never,
          fromBlock: from,
          toBlock: to,
          strict: true,
        })
      );
      logs.push(...(page as unknown as EventLogs<TEvent>));
    }
    return { logs, toBlock: last };
  };
  if (!options.logSource) return (await scan()).logs;
  return options.logSource({ chainId: instance.chainId, address: query.address, event: query.event, args: query.args, fromBlock: first, toBlock: options.toBlock ?? null }, scan);
}

/** A log source that remembers what it scanned. */
export type LogCache = LogSource & {
  /** Forgets everything. */
  readonly clear: () => void;
};

/**
 * A log source that keeps each event query's logs in memory and, the next time, scans only
 * the blocks since. Pass one cache as `logSource` to every read.
 *
 * A page that reads many works, or the same work again, then asks the RPC for the new blocks
 * and not for the whole history.
 *
 * - The last `recheckBlocks` blocks (default 12) are scanned again each time, so a log from
 *   a block that was replaced is dropped. Raise it for a chain with deeper reorganizations.
 * - A query with a fixed `toBlock` is not cached.
 * - Nothing is evicted and nothing is stored outside memory: one cache per page session, or
 *   call `clear()`.
 */
export function createLogCache(settings: { readonly recheckBlocks?: number } = {}): LogCache {
  const recheck = BigInt(settings.recheckBlocks ?? 12);
  const entries = new Map<string, Promise<{ readonly logs: EventLogs; readonly through: bigint }>>();
  const source = async <TEvent extends AbiEvent>(
    query: LogQuery<TEvent>,
    scan: (range?: { readonly fromBlock?: bigint; readonly toBlock?: bigint }) => Promise<ScannedLogs<TEvent>>
  ): Promise<EventLogs<TEvent>> => {
    if (query.toBlock !== null) return (await scan()).logs;
    const key = [
      query.chainId,
      query.address.toLowerCase(),
      toEventSelector(query.event),
      JSON.stringify(query.args ?? {}, (_, value: unknown) => (typeof value === "bigint" ? `${value}n` : value)),
      query.fromBlock,
    ].join(":");
    const before = entries.get(key);
    const next = (async () => {
      // A scan that failed last time is not remembered: start over.
      const kept = before ? await before.catch(() => null) : null;
      if (!kept) {
        const scanned = await scan();
        return { logs: scanned.logs as unknown as EventLogs, through: scanned.toBlock };
      }
      const from = kept.through - recheck + 1n > query.fromBlock ? kept.through - recheck + 1n : query.fromBlock;
      const scanned = await scan({ fromBlock: from });
      return { logs: [...kept.logs.filter((log) => log.blockNumber < from), ...(scanned.logs as unknown as EventLogs)], through: scanned.toBlock };
    })();
    entries.set(key, next);
    return (await next).logs as unknown as EventLogs<TEvent>;
  };
  return Object.assign(source, {
    clear: () => {
      entries.clear();
    },
  });
}
