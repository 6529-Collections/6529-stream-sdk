// SPDX-License-Identifier: Apache-2.0
import { getAddress, zeroAddress, type Address } from "viem";
import { describe, expect, it } from "vitest";

import { splitLedgerAbi } from "../src/generated/abis/SplitLedger.js";
import { streamDirectory6529Abi } from "../src/generated/abis/StreamDirectory6529.js";
import { readSplit, vaultAddress, type Payee } from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { mockChain, type MockCall } from "./helpers/mockChain.js";

/**
 * Anyone can mark a payee's releasable share (`SplitLedger.mark`). If the payee has not
 * released up to the marked level once the unclaimed period has passed, anyone can send the
 * rest of it to the network (`forfeit`). `readSplit` shows a mark that runs, and when it is due.
 */

const a = instance.addresses;
const address = (byte: string): Address => getAddress(`0x${byte.repeat(20)}`);
const payees: Payee[] = [
  { artistId: 0n, account: address("a1"), share: 60_000 },
  { artistId: 0n, account: address("b2"), share: 40_000 },
];
const wallet = vaultAddress(instance, payees);
const PERIOD = 180 * 86_400;
const MARKED_AT = 1_700_000_000n;
const RELEASED = 3n;

/** A ledger with the marks given by payee index, whose resolver answers the unclaimed period. */
function chain(marks: Record<number, readonly [bigint, bigint]>, resolver: Address = a.streamDirectory) {
  const calls: MockCall[] = [];
  const markArgs: unknown[][] = [];
  const client = mockChain({
    chainId: instance.chainId,
    calls,
    contracts: {
      [a.splitLedger]: {
        abi: splitLedgerAbi,
        functions: {
          walletFor: () => wallet,
          isWallet: () => true,
          releasable: () => 7n,
          released: () => RELEASED,
          markOf: (...args: [Address, Address, bigint]) => {
            markArgs.push(args);
            return marks[Number(args[2])] ?? [0n, 0n];
          },
          resolver: () => resolver,
        },
      },
      [resolver]: { abi: streamDirectory6529Abi, functions: { unclaimedPeriod: () => PERIOD } },
    },
  });
  return { client, calls, markArgs };
}

describe("a mark on a payee's share", () => {
  it("is null for a share nobody marked, and the unclaimed period is not asked", async () => {
    const { client, calls, markArgs } = chain({});
    const split = await readSplit(client, instance, payees);
    expect(split.payees.map((payee) => payee.mark)).toEqual([null, null]);
    // The mark is read for ETH, for each payee of this vault.
    expect(markArgs).toEqual([
      [wallet, zeroAddress, 0n],
      [wallet, zeroAddress, 1n],
    ]);
    expect(calls.map((call) => call.functionName)).not.toContain("unclaimedPeriod");
  });

  it("comes with the time it is due and what is left to release", async () => {
    const { client } = chain({ 1: [10n, MARKED_AT] });
    const split = await readSplit(client, instance, payees);
    expect(split.payees[0]?.mark).toBeNull();
    expect(split.payees[1]?.mark).toEqual({ target: 10n, markedAt: MARKED_AT, dueAt: MARKED_AT + BigInt(PERIOD), remaining: 10n - RELEASED });
  });

  it("no longer runs once the payee has released up to it", async () => {
    const { client, calls } = chain({ 0: [RELEASED, MARKED_AT] });
    const split = await readSplit(client, instance, payees);
    expect(split.payees[0]?.mark).toBeNull();
    expect(calls.map((call) => call.functionName)).not.toContain("unclaimedPeriod");
  });

  it("takes the period from the resolver the ledger names, as the ledger does at a forfeit", async () => {
    const resolver = address("d7");
    const { client, calls } = chain({ 0: [10n, MARKED_AT], 1: [20n, MARKED_AT + 5n] }, resolver);
    const split = await readSplit(client, instance, payees);
    expect(split.payees.map((payee) => payee.mark?.dueAt)).toEqual([MARKED_AT + BigInt(PERIOD), MARKED_AT + 5n + BigInt(PERIOD)]);
    // Asked once, of the ledger's resolver, for both marks.
    expect(calls.filter((call) => call.functionName === "unclaimedPeriod").map((call) => getAddress(call.to))).toEqual([resolver]);
  });
});
