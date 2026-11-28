// SPDX-License-Identifier: Apache-2.0
import { BaseError, ContractFunctionRevertedError, type AbiEvent, type Address, type Client, type GetLogsReturnType } from "viem";
import { getBlock, getBlockNumber, getLogs } from "viem/actions";

import { StreamSdkError } from "../errors.js";
import type { StreamInstance } from "../instance.js";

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
 * checked against this computer's clock: if the two differ by more than a day the call throws
 * instead of producing a signature that lives far longer (or shorter) than asked. A local
 * fork whose clock was moved needs `allowClockDifference`.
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
 * Turns the clock check of `chainDeadline` off for the whole process. FOR LOCAL FORKS ONLY,
 * where tests move the chain's clock by days; never in a page or a script that signs for real.
 */
export function allowClockDifferenceForTests(allowed: boolean): void {
  clockDifferenceAllowed = allowed;
}

/** Whether `error` is a revert of the contract itself (not a network failure), optionally one named `errorName`. */
export function isContractRevert(error: unknown, errorName?: string): boolean {
  if (!(error instanceof BaseError)) return false;
  const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  if (!(revert instanceof ContractFunctionRevertedError)) return false;
  return errorName === undefined || revert.data?.errorName === errorName;
}

/** The name of the custom error a contract reverted with, or null when it is not a named revert. */
export function revertName(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  return revert instanceof ContractFunctionRevertedError ? (revert.data?.errorName ?? null) : null;
}

/** Runs a read and answers `fallback` when the contract reverts. Any other failure is thrown. */
export async function orOnRevert<T, F>(read: Promise<T>, fallback: F): Promise<T | F> {
  try {
    return await read;
  } catch (error) {
    if (isContractRevert(error)) return fallback;
    throw error;
  }
}

/**
 * Runs a log request, and again (up to three more times, a little later each time) when the
 * node answers that the range is beyond its head. A public RPC is many nodes: the one asked
 * for the logs can be a block behind the one that gave the block number.
 */
async function pastHeadRetried<T>(request: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      const text = error instanceof BaseError ? `${error.details} ${error.message}` : "";
      if (attempt === 3 || !/beyond current head|block range is in the future/i.test(text)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
}

/** How event scans are cut into block ranges. */
export interface LogScanOptions {
  /** The first block to scan. Default: the instance's start block. */
  readonly fromBlock?: bigint;
  /** The last block to scan. Default: the latest block. */
  readonly toBlock?: bigint;
  /** The most blocks per request. Public RPCs refuse wide ranges. Default: 40,000. */
  readonly blockWindow?: bigint;
}

/**
 * One event's logs from one contract, since the instance was deployed, fetched in block
 * windows so that public RPCs accept the requests. `args` filters by indexed arguments.
 */
export async function scanEvents<const TEvent extends AbiEvent>(
  client: Client,
  instance: StreamInstance,
  query: { readonly address: Address; readonly event: TEvent; readonly args?: Record<string, unknown> },
  options: LogScanOptions = {}
): Promise<GetLogsReturnType<TEvent, [TEvent], true>> {
  const window = options.blockWindow ?? 40_000n;
  // Asked fresh: viem remembers the block number for a few seconds, and a scan right after a
  // transaction must see that transaction's block.
  const last = options.toBlock ?? (await getBlockNumber(client, { cacheTime: 0 }));
  const logs: GetLogsReturnType<TEvent, [TEvent], true> = [];
  for (let from = options.fromBlock ?? instance.startBlock; from <= last; from += window) {
    const to = from + window - 1n > last ? last : from + window - 1n;
    const page = await pastHeadRetried(() =>
      getLogs(client, {
        address: query.address,
        event: query.event,
        args: query.args as never,
        fromBlock: from,
        toBlock: to,
        strict: true,
      })
    );
    logs.push(...(page as unknown as GetLogsReturnType<TEvent, [TEvent], true>));
  }
  return logs;
}
