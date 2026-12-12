// SPDX-License-Identifier: Apache-2.0
import { toEventSelector, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  accountsAbiForTests,
  canRelease,
  newArtistId,
  readRoleGrants,
  readSaleTerms,
  readSplit,
  vaultAddress,
  type LogSource,
  type Payee,
} from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { MockRevert, mockChain } from "./helpers/mockChain.js";
import { accessManagerAbi } from "../src/generated/abis/AccessManager.js";
import { assetAllowlistAbi } from "../src/generated/abis/AssetAllowlist.js";
import { englishAuctionAbi } from "../src/generated/abis/EnglishAuction.js";
import { splitLedgerAbi } from "../src/generated/abis/SplitLedger.js";
import { uniformEditionAuctionAbi } from "../src/generated/abis/UniformEditionAuction.js";

const a = instance.addresses;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const NOW = 1_800_000_000n;

describe("the terms a new sale runs under", () => {
  const allowlist: Address = "0x00000000000000000000000000000000000000A7";
  const chain = (openingBid: bigint) =>
    mockChain({
      chainId: instance.chainId,
      contracts: {
        [a.englishAuction]: {
          abi: englishAuctionAbi,
          functions: { allowlist: () => allowlist, config: () => ({ duration: 3600, extensionWindow: 900, incrementShare: 5000, refusalGas: 100000 }), RESTART_DELAY: () => 900 },
        },
        [allowlist]: { abi: assetAllowlistAbi, functions: { openingBid: () => openingBid, incrementFloor: () => 10n ** 15n, isActive: () => true } },
        [a.editionAuction]: { abi: uniformEditionAuctionAbi, functions: { CLOSE_OFFSET: () => 900 } },
        [a.independentEditionAuction]: { abi: uniformEditionAuctionAbi, functions: { CLOSE_OFFSET: () => 901 } },
      },
    });

  it("reads the opening bid from the auction's own allowlist, with the least raise and the timings", async () => {
    expect(await readSaleTerms(chain(5n * 10n ** 16n), instance)).toEqual({
      allowlist,
      ethActive: true,
      openingBid: 5n * 10n ** 16n,
      firstBidMinimum: 5n * 10n ** 16n,
      incrementFloor: 10n ** 15n,
      incrementShare: 5000,
      duration: 3600,
      extensionWindow: 900,
      restartDelay: 900,
      editionCloseOffset: { curated: 900, independent: 901 },
    });
  });

  it("a first bid is at least 1 wei when no opening bid is set, as the auction computes it", async () => {
    expect(await readSaleTerms(chain(0n), instance)).toMatchObject({ openingBid: 0n, firstBidMinimum: 1n });
  });
});

describe("a payee whose payout is paused", () => {
  const root: Address = "0x1e6078F7d688591823f77B0c1104D66aE1A442B5";
  const recorded: Address = "0x00000000000000000000000000000000000000A1";
  const artistId = newArtistId(root);
  const payees: Payee[] = [{ artistId, account: zeroAddress, share: 100_000 }];
  const wallet = vaultAddress(instance, payees);
  const chain = (accounts: { payoutAddress: () => Address; artist: () => unknown }) =>
    mockChain({
      chainId: instance.chainId,
      timestamp: NOW,
      contracts: {
        [a.splitLedger]: { abi: splitLedgerAbi, functions: { walletFor: () => wallet, releasable: () => 7n, released: () => 3n, markOf: () => [0n, 0n], isWallet: () => true } },
        [a.accounts]: { abi: accountsAbiForTests, functions: accounts },
      },
    });
  const identity = { root, payout: recorded, profileId: hash("01"), profileDocHash: hash("02") };

  it("is paid at its payout address when nothing is pending", async () => {
    const split = await readSplit(chain({ payoutAddress: () => recorded, artist: () => [identity, 0] }), instance, payees);
    expect(split.payees[0]).toMatchObject({ paidTo: recorded, payoutAddress: recorded, paused: null, heldFor: null, releasable: 7n, released: 3n });
    expect(canRelease(split.payees[0] as never, recorded)).toBe(true);
  });

  it("frozen: nobody is paid, and the share is held for the recorded payout address", async () => {
    const split = await readSplit(chain({ payoutAddress: () => zeroAddress, artist: () => [identity, Number(NOW) + 60] }), instance, payees);
    expect(split.payees[0]).toMatchObject({ paidTo: null, payoutAddress: null, paused: "frozen", heldFor: recorded });
    expect(canRelease(split.payees[0] as never, recorded)).toBe(false);
  });

  it("a change that moves the payout is pending: paused as changing", async () => {
    const split = await readSplit(chain({ payoutAddress: () => zeroAddress, artist: () => [identity, 0] }), instance, payees);
    expect(split.payees[0]).toMatchObject({ paidTo: null, paused: "changing", heldFor: recorded });
  });

  it("an account that does not exist yet is not paused: it has no payout at all", async () => {
    const unknown = () => {
      throw new MockRevert("UnknownArtist", [artistId]);
    };
    const split = await readSplit(chain({ payoutAddress: unknown, artist: unknown }), instance, payees);
    expect(split.payees[0]).toMatchObject({ paidTo: null, paused: null, heldFor: null });
  });
});

describe("role grants logged by the access manager", () => {
  it("are read from the RoleGranted events of the instance's access manager", async () => {
    const granted: Address = "0x00000000000000000000000000000000000000C3";
    const seen: { address: Address; topic: Hex }[] = [];
    const logSource: LogSource = (query) => {
      seen.push({ address: query.address, topic: toEventSelector(query.event) });
      return Promise.resolve([{ args: { roleId: 3n, account: granted, delay: 0, since: 1, newMember: true }, blockNumber: 12n, transactionHash: hash("77") }] as never);
    };
    const grants = await readRoleGrants(mockChain({ chainId: instance.chainId, contracts: {} }), instance, { logSource });
    expect(grants).toEqual([{ roleId: 3n, account: granted, newMember: true, blockNumber: 12n, transactionHash: hash("77") }]);
    const event = accessManagerAbi.find((entry) => entry.type === "event" && entry.name === "RoleGranted");
    expect(seen).toEqual([{ address: a.accessManager, topic: toEventSelector(event as never) }]);
  });
});
