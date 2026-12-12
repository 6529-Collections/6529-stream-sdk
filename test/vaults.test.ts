// SPDX-License-Identifier: Apache-2.0
import { encodeAbiParameters, encodeEventTopics, getAbiItem, getAddress, toHex, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { economicsResolverAbi } from "../src/generated/abis/EconomicsResolver.js";
import { englishAuctionAbi } from "../src/generated/abis/EnglishAuction.js";
import { splitLedgerAbi } from "../src/generated/abis/SplitLedger.js";
import { streamTermsAbi } from "../src/generated/abis/StreamTerms.js";
import {
  collectRoyalties,
  createVault,
  readEarlierRoyaltyVaults,
  readRoyaltyVault,
  readSplit,
  releaseFromVault,
  releaseFromVaultTo,
  releaseSigned,
  royaltyPayees,
  streamAbiForTests,
  vaultAddress,
  type LogSource,
  type Payee,
  type StreamClients,
} from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { minedRpc, rpcLog } from "./helpers/mined.js";
import { MockRevert, mockChain } from "./helpers/mockChain.js";
import { chainOnlyWallet, testAccount } from "./helpers/wallet.js";

/**
 * A sale started on the auction itself (`startWithBid`) creates no vault. The proceeds and the
 * royalties are still paid to the two addresses, and the ledger refuses every release from an
 * address it has not created a vault at, with `WalletNotDeployed`.
 */

const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const address = (byte: string): Address => getAddress(`0x${byte.repeat(20)}`);
const a = instance.addresses;
const ledger = a.splitLedger;

const artist = address("a1");
const network = address("fe");
const FEE_SHARE = 10_000;
/** The seller vault: one payee named by a fixed address, so anyone can send its release. */
const sellerPayees: readonly Payee[] = [{ artistId: 0n, account: artist, share: 100_000 }];
const sellerVault = vaultAddress(instance, sellerPayees);
const royaltyList = royaltyPayees(sellerVault, network, FEE_SHARE);
const royaltyVault = vaultAddress(instance, royaltyList);
const sellerIndex = royaltyList.findIndex((payee) => payee.account === sellerVault);

const CREATED: Hex = hash("c1");
const RELEASED: Hex = hash("e1");
const WAITING = 5n;

/** The ledger's `Released` for payee `payee` of `wallet`, as a log of the release transaction. */
const releasedLog = (wallet: Address, payee: number, account: Address) =>
  rpcLog(RELEASED, ledger, {
    topics: encodeEventTopics({ abi: splitLedgerAbi, eventName: "Released", args: { wallet, asset: zeroAddress, recipient: account } }) as Hex[],
    data: encodeAbiParameters([{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }], [BigInt(payee), account, WAITING, 100n]),
  });

/**
 * A ledger that knows the vaults in `created`, with `WAITING` wei due to every payee, and a
 * sender that mines what it is handed: `createWallet` adds its vault to `created`.
 */
function setup(
  options: {
    created?: readonly Address[];
    due?: bigint;
    feeShare?: bigint;
    walletCreated?: readonly unknown[];
    refuseSecondSend?: boolean;
    releaseLogs?: readonly unknown[];
    ledgerNetwork?: Address;
    productRecipient?: Address;
    createdMeanwhile?: boolean;
    saleSeller?: Address;
    /** The royalty receiver `workOf` answers. Default: the royalty vault at `FEE_SHARE`. */
    receiver?: Address;
    /** Decoded logs a log source answers, by event name. `WalletCreated` comes from `walletCreated`. */
    events?: Record<string, readonly unknown[]>;
    /** Raw logs the node answers `eth_getLogs` with, by the address asked. The chain's head is then past the instance's start block. */
    rawLogs?: Record<Address, readonly unknown[]>;
  } = {}
) {
  const created = new Set((options.created ?? []).map((vault) => vault.toLowerCase()));
  const due = options.due ?? WAITING;
  const asked: string[] = [];
  const requests: { readonly functionName: string; readonly args: readonly unknown[] }[] = [];
  const queries: { readonly address: Address; readonly event: string; readonly args: unknown }[] = [];
  /** The address of each `eth_getLogs` request the node was sent. */
  const scanned: Address[] = [];
  const mined = minedRpc({ to: ledger, logs: (sent) => (sent === RELEASED ? (options.releaseLogs ?? [releasedLog(sellerVault, 0, artist)]) : []) });
  let polls = 0n;
  const releasing = (payees: readonly Payee[]) => {
    const vault = vaultAddress(instance, payees);
    if (due === 0n) throw new MockRevert("NothingToRelease", [zeroAddress, 0n]);
    if (!created.has(vault.toLowerCase())) {
      // With `createdMeanwhile`, another transaction creates the vault right after this answer.
      if (options.createdMeanwhile) created.add(vault.toLowerCase());
      throw new MockRevert("WalletNotDeployed", [vault]);
    }
    return due;
  };
  const logSource: LogSource = (query) => {
    queries.push({ address: query.address, event: query.event.name, args: query.args });
    return Promise.resolve((query.event.name === "WalletCreated" ? (options.walletCreated ?? []) : (options.events?.[query.event.name] ?? [])) as never);
  };
  const clients: StreamClients = {
    public: mockChain({
      chainId: instance.chainId,
      pollingInterval: 20,
      contracts: {
        [ledger]: {
          abi: splitLedgerAbi,
          functions: {
            isWallet: (vault: Address) => created.has(vault.toLowerCase()),
            walletFor: (payees: readonly Payee[]) => vaultAddress(instance, payees),
            // `releasable` does not look at whether the vault exists.
            releasable: () => due,
            released: () => 0n,
            markOf: () => [0n, 0n],
            network: () => options.ledgerNetwork ?? network,
            createWallet: (payees: readonly Payee[]) => vaultAddress(instance, payees),
            release: releasing,
            releaseTo: releasing,
            releaseWithAuthorization: releasing,
          },
        },
        [a.stream]: {
          abi: streamAbiForTests,
          functions: {
            workOf: () => ({ itemHash: hash("aa"), artistId: 1n, collectionId: 1, serial: 1, kind: 0, seedPolicy: 0, outcome: 1, royaltyReceiver: options.receiver ?? royaltyVault, royaltyRate: 6_529, royaltyRateLocked: false, seed: hash("00") }),
          },
        },
        [a.economics]: { abi: economicsResolverAbi, functions: { networkFeeRecipient: () => options.productRecipient ?? network } },
        [a.englishAuction]: {
          abi: englishAuctionAbi,
          functions: {
            // The sale's record stays after it settled: the seller vault and the network's share it was started with.
            auction: () => ({ token: a.stream, tokenId: 1n, seller: options.saleSeller ?? sellerVault, feeShare: options.feeShare ?? BigInt(FEE_SHARE), bidder: artist, recipient: artist, bid: 1n, endTime: 1n, pausedAt: 0n, state: 4 }),
          },
        },
      },
      rpc: {
        ...mined,
        ...(options.rawLogs ? { eth_blockNumber: () => toHex(instance.startBlock + 16n + polls++) } : {}),
        eth_getLogs: ([filter]: [{ address: Address }]) => {
          scanned.push(getAddress(filter.address));
          return options.rawLogs?.[getAddress(filter.address)] ?? [];
        },
      },
    }),
    wallet: chainOnlyWallet(instance.chainId),
    sendTransaction: (request) => {
      asked.push(request.functionName);
      requests.push({ functionName: request.functionName, args: request.args });
      if (request.functionName === "createWallet") {
        created.add(vaultAddress(instance, request.args[0] as readonly Payee[]).toLowerCase());
        return Promise.resolve(CREATED);
      }
      if (options.refuseSecondSend) return Promise.reject(new Error("the sender stopped"));
      return Promise.resolve(RELEASED);
    },
  };
  return { clients, asked, requests, queries, scanned, logSource };
}

describe("a vault nobody has created", () => {
  it("readSplit says whether the ledger has created the vault", async () => {
    expect((await readSplit(setup().clients.public, instance, sellerPayees)).created).toBe(false);
    expect((await readSplit(setup({ created: [sellerVault] }).clients.public, instance, sellerPayees)).created).toBe(true);
  });

  it("createVault creates it, and sends nothing for a vault that exists", async () => {
    const fresh = setup();
    expect(await createVault(fresh.clients, instance, { payees: sellerPayees })).toMatchObject({ vault: sellerVault, sent: { hash: CREATED } });
    expect(fresh.asked).toEqual(["createWallet"]);
    const existing = setup({ created: [sellerVault] });
    expect(await createVault(existing.clients, instance, { payees: sellerPayees })).toEqual({ vault: sellerVault, sent: null });
    expect(existing.asked).toEqual([]);
  });

  it("releaseFromVault creates the vault first, then pays the payee", async () => {
    const { clients, asked } = setup();
    const paid = await releaseFromVault(clients, instance, { payees: sellerPayees, index: 0 });
    expect(asked).toEqual(["createWallet", "release"]);
    expect(paid).toMatchObject({ hash: RELEASED, amount: WAITING, vaultCreated: { hash: CREATED } });
  });

  it("a vault that exists is released from as before, in one transaction", async () => {
    const { clients, asked } = setup({ created: [sellerVault] });
    const paid = await releaseFromVault(clients, instance, { payees: sellerPayees, index: 0 });
    expect(asked).toEqual(["release"]);
    expect(paid).toMatchObject({ hash: RELEASED, amount: WAITING, vaultCreated: null });
  });

  it("no vault is created for a release the ledger refuses for another reason", async () => {
    const { clients, asked } = setup({ due: 0n });
    await expect(releaseFromVault(clients, instance, { payees: sellerPayees, index: 0 })).rejects.toMatchObject({ name: "ContractFunctionExecutionError" });
    expect(asked).toEqual([]);
  });

  it("releaseFromVaultTo and releaseSigned create the vault first too", async () => {
    const to = setup();
    const own: readonly Payee[] = [{ artistId: 0n, account: testAccount.address, share: 100_000 }];
    expect(await releaseFromVaultTo(to.clients, instance, { payees: own, index: 0, recipient: artist })).toMatchObject({ hash: RELEASED, vaultCreated: { hash: CREATED } });
    expect(to.asked).toEqual(["createWallet", "releaseTo"]);

    const signed = setup();
    const authorization = { wallet: sellerVault, asset: zeroAddress, payee: 0n, account: artist, recipient: artist, amount: 1n, nonce: 1n, deadline: 2n };
    expect(await releaseSigned(signed.clients, instance, { authorization, signature: `0x${"11".repeat(65)}`, payees: sellerPayees })).toMatchObject({ hash: RELEASED, vaultCreated: { hash: CREATED } });
    expect(signed.asked).toEqual(["createWallet", "releaseWithAuthorization"]);
  });

  it("a vault that another transaction created in the meantime is released from, and not created again", async () => {
    const { clients, asked } = setup({ createdMeanwhile: true });
    const paid = await releaseFromVault(clients, instance, { payees: sellerPayees, index: 0 });
    expect(asked).toEqual(["release"]);
    expect(paid).toMatchObject({ hash: RELEASED, amount: WAITING, vaultCreated: null });
  });

  it("a release that fails after the vault was created keeps the creation's transaction", async () => {
    const { clients, asked } = setup({ refuseSecondSend: true });
    const error: unknown = await releaseFromVault(clients, instance, { payees: sellerPayees, index: 0 }).catch((caught: unknown) => caught);
    expect(asked).toEqual(["createWallet", "release"]);
    expect(error).toMatchObject({ code: "ACTION_INCOMPLETE", action: "releaseFromVault", transactions: [CREATED], failedStep: "release" });
  });
});

describe("a royalty vault nobody has created", () => {
  it("readRoyaltyVault rebuilds its payees from the work's sale and the ledger's network", async () => {
    const { clients, logSource } = setup();
    const vault = await readRoyaltyVault(clients.public, instance, { tokenId: 1n }, { logSource });
    expect(vault.receiver).toBe(royaltyVault);
    expect(vault.split).toMatchObject({ wallet: royaltyVault, created: false });
    expect(vault.split?.payees.map((payee) => payee.listed)).toEqual(royaltyList);
    expect(vault.sellerShare).toMatchObject({ index: sellerIndex, account: sellerVault, releasable: WAITING });
  });

  it("takes the fee recipient of the product when the network vault of the ledger is another address", async () => {
    const { clients, logSource } = setup({ ledgerNetwork: address("fd") });
    const vault = await readRoyaltyVault(clients.public, instance, { tokenId: 1n }, { logSource });
    expect(vault.split?.payees.map((payee) => payee.listed)).toEqual(royaltyList);
    expect(vault.sellerShare?.account).toBe(sellerVault);
  });

  it("answers no vault when neither fee recipient derives the receiver's address", async () => {
    const { clients, logSource } = setup({ ledgerNetwork: address("fd"), productRecipient: address("fc") });
    expect(await readRoyaltyVault(clients.public, instance, { tokenId: 1n }, { logSource })).toEqual({ receiver: royaltyVault, split: null, sellerShare: null });
  });

  it("answers no vault for a fee recipient that can be no payee: the zero address, the ledger itself", async () => {
    // No payee list is built with such a recipient, so no vault address is asked for one.
    const { clients, logSource } = setup({ ledgerNetwork: zeroAddress, productRecipient: ledger });
    expect(await readRoyaltyVault(clients.public, instance, { tokenId: 1n }, { logSource })).toEqual({ receiver: royaltyVault, split: null, sellerShare: null });
  });

  it("answers no vault when the sale's terms do not derive the receiver's address", async () => {
    const { clients, logSource } = setup({ feeShare: 12_345n });
    expect(await readRoyaltyVault(clients.public, instance, { tokenId: 1n }, { logSource })).toEqual({ receiver: royaltyVault, split: null, sellerShare: null });
  });

  it("collectRoyalties creates the royalty vault, then moves the seller vault's part on", async () => {
    const { clients, asked } = setup({ releaseLogs: [releasedLog(royaltyVault, sellerIndex, sellerVault)] });
    const moved = await collectRoyalties(clients, instance, { tokenId: 1n });
    expect(asked).toEqual(["createWallet", "release"]);
    expect(moved).toMatchObject({ hash: RELEASED, amount: WAITING, vaultCreated: { hash: CREATED } });
  });

  it("a royalty vault that exists names its seller vault also while that one is not created", async () => {
    const walletCreated = [{ blockNumber: 5n, logIndex: 0, transactionHash: hash("d5"), args: { wallet: royaltyVault, configHash: hash("01"), salt: hash("00"), payees: royaltyList } }];
    const { clients, logSource } = setup({ created: [royaltyVault], walletCreated });
    const vault = await readRoyaltyVault(clients.public, instance, { tokenId: 1n }, { logSource });
    expect(vault.split).toMatchObject({ wallet: royaltyVault, created: true });
    expect(vault.sellerShare).toMatchObject({ index: sellerIndex, account: sellerVault });
  });

  it("the seller vault is the one the sale names, also when the fee recipient is a vault of the ledger itself", async () => {
    const walletCreated = [{ blockNumber: 5n, logIndex: 0, transactionHash: hash("d5"), args: { wallet: royaltyVault, configHash: hash("01"), salt: hash("00"), payees: royaltyList } }];
    // The seller vault is not created, and the fee recipient is: being a vault does not say which payee is the seller.
    const { clients, logSource } = setup({ created: [royaltyVault, network], walletCreated });
    const vault = await readRoyaltyVault(clients.public, instance, { tokenId: 1n }, { logSource });
    expect(vault.sellerShare).toMatchObject({ index: sellerIndex, account: sellerVault });
  });

  it("answers no seller share when the work's sale names neither payee of the vault", async () => {
    const walletCreated = [{ blockNumber: 5n, logIndex: 0, transactionHash: hash("d5"), args: { wallet: royaltyVault, configHash: hash("01"), salt: hash("00"), payees: royaltyList } }];
    // Only the fee recipient is a vault of the ledger. With no sale that alone would name it the seller.
    const { clients, logSource } = setup({ created: [royaltyVault, network], walletCreated, saleSeller: address("b2") });
    expect(await readRoyaltyVault(clients.public, instance, { tokenId: 1n }, { logSource })).toEqual({ receiver: royaltyVault, split: null, sellerShare: null });
  });
});

/**
 * `StreamTerms.lowerFeeShare` moves a work's royalty receiver to a new vault. What the vault
 * before it holds stays there, and the work's current receiver no longer names it.
 */
describe("the royalty vaults a work had before the network's share was lowered", () => {
  const LOWER = 5_000;
  const lowerList = royaltyPayees(sellerVault, network, LOWER);
  const lowerVault = vaultAddress(instance, lowerList);
  const facts = (overrides: Record<string, unknown> = {}) => ({
    itemHash: hash("aa"),
    contentHash: hash("ab"),
    artistId: 1n,
    collectionId: 1n,
    kind: 0,
    seedPolicy: 0,
    seed: hash("00"),
    royaltyReceiver: royaltyVault,
    royaltyRate: 6_529,
    packageRoot: hash("00"),
    mediaHash: hash("ac"),
    recordFileId: hash("ad"),
    seller: sellerVault,
    ...overrides,
  });
  const minted = (overrides: Record<string, unknown> = {}) => [
    { blockNumber: 5n, logIndex: 0, transactionHash: hash("f0"), args: { tokenId: 1n, collectionId: 1n, artistId: 1n, minter: a.englishAuction, serial: 1, facts: facts(overrides) } },
  ];
  const lowering = (blockNumber: bigint, previous: number, share: number, receiver: Address) => ({
    blockNumber,
    logIndex: 0,
    transactionHash: hash(blockNumber === 20n ? "f1" : "f2"),
    args: { token: a.stream, tokenId: 1n, previous, share, receiver },
  });
  /** The share was lowered twice: from 10% to 5%, then to nothing, which makes the seller vault the receiver. */
  const twice = [lowering(20n, FEE_SHARE, LOWER, lowerVault), lowering(30n, LOWER, 0, sellerVault)];

  it("answers none for a work whose share was never lowered, and asks only the terms module's event", async () => {
    const { clients, logSource, queries } = setup();
    expect(await readEarlierRoyaltyVaults(clients.public, instance, { tokenId: 1n }, { logSource })).toEqual([]);
    expect(queries).toEqual([{ address: a.streamTerms, event: "FeeShareLowered", args: { token: a.stream, tokenId: 1n } }]);
  });

  it("lists each earlier vault, oldest first, with its payees and what waits there", async () => {
    const { clients, logSource } = setup({ receiver: sellerVault, created: [lowerVault], events: { FeeShareLowered: twice, WorkMinted: minted() } });
    const earlier = await readEarlierRoyaltyVaults(clients.public, instance, { tokenId: 1n }, { logSource });
    expect(earlier).toHaveLength(2);
    expect(earlier[0]).toMatchObject({
      receiver: royaltyVault,
      feeShare: FEE_SHARE,
      loweredTo: { feeShare: LOWER, receiver: lowerVault, blockNumber: 20n, transactionHash: hash("f1") },
      // Nobody created the vault of the mint: the sale was started on the auction itself.
      split: { wallet: royaltyVault, created: false },
      sellerShare: { index: sellerIndex, account: sellerVault, releasable: WAITING },
    });
    expect(earlier[0]?.split.payees.map((payee) => payee.listed)).toEqual(royaltyList);
    expect(earlier[1]).toMatchObject({
      receiver: lowerVault,
      feeShare: LOWER,
      loweredTo: { feeShare: 0, receiver: sellerVault, blockNumber: 30n, transactionHash: hash("f2") },
      split: { wallet: lowerVault, created: true },
      sellerShare: { account: sellerVault, releasable: WAITING },
    });
    expect(earlier[1]?.split.payees.map((payee) => payee.listed)).toEqual(lowerList);
  });

  it("answers no payee list that does not derive the addresses the chain names", async () => {
    const read = (events: Record<string, readonly unknown[]>) => {
      const { clients, logSource } = setup({ events });
      return readEarlierRoyaltyVaults(clients.public, instance, { tokenId: 1n }, { logSource });
    };
    const mismatch = { code: "MISMATCH" };
    // The mint names another royalty receiver than the seller and the first share derive.
    await expect(read({ FeeShareLowered: twice, WorkMinted: minted({ royaltyReceiver: address("c9") }) })).rejects.toMatchObject(mismatch);
    // The mint names another seller vault.
    await expect(read({ FeeShareLowered: twice, WorkMinted: minted({ seller: address("b2") }) })).rejects.toMatchObject(mismatch);
    // The second lowering starts from a share the first did not set.
    await expect(read({ FeeShareLowered: [twice[0], lowering(30n, 6_000, 0, sellerVault)], WorkMinted: minted() })).rejects.toMatchObject(mismatch);
    // A share that gives no payee list.
    await expect(read({ FeeShareLowered: [lowering(20n, 100_000, LOWER, lowerVault)], WorkMinted: minted() })).rejects.toMatchObject(mismatch);
    // No mint event of the token.
    await expect(read({ FeeShareLowered: twice })).rejects.toMatchObject(mismatch);
  });

  describe("collectRoyalties", () => {
    const mintedEvent = getAbiItem({ abi: streamAbiForTests, name: "WorkMinted" });
    /** The same two events as a node answers them. */
    const rawLogs = {
      [a.streamTerms]: [
        rpcLog(hash("f1"), a.streamTerms, {
          topics: encodeEventTopics({ abi: streamTermsAbi, eventName: "FeeShareLowered", args: { token: a.stream, tokenId: 1n } }) as Hex[],
          data: encodeAbiParameters([{ type: "uint32" }, { type: "uint32" }, { type: "address" }], [FEE_SHARE, LOWER, lowerVault]),
        }),
      ],
      [a.stream]: [
        rpcLog(hash("f0"), a.stream, {
          topics: encodeEventTopics({ abi: streamAbiForTests, eventName: "WorkMinted", args: { tokenId: 1n, collectionId: 1n, artistId: 1n } }) as Hex[],
          data: encodeAbiParameters(
            mintedEvent.inputs.filter((input) => !input.indexed),
            [a.englishAuction, 1, facts()]
          ),
        }),
      ],
    };

    it("moves the seller vault's part on from an earlier vault that is named", async () => {
      const { clients, asked, requests } = setup({ receiver: lowerVault, rawLogs, releaseLogs: [releasedLog(royaltyVault, sellerIndex, sellerVault)] });
      const moved = await collectRoyalties(clients, instance, { tokenId: 1n, vault: royaltyVault });
      // Nobody had created the earlier vault: it is created first, then released from.
      expect(asked).toEqual(["createWallet", "release"]);
      expect(requests[1]?.args.slice(0, 1)).toEqual([royaltyList]);
      expect(requests[1]?.args[3]).toBe(BigInt(sellerIndex));
      expect(moved).toMatchObject({ hash: RELEASED, amount: WAITING, vaultCreated: { hash: CREATED } });
    });

    it("refuses a named vault that is not a royalty vault of the work, and sends nothing", async () => {
      const { clients, asked } = setup({ receiver: lowerVault, rawLogs });
      await expect(collectRoyalties(clients, instance, { tokenId: 1n, vault: address("c9") })).rejects.toMatchObject({ code: "INVALID_INPUT" });
      expect(asked).toEqual([]);
    });

    it("with the current receiver named, does what it does with no vault named", async () => {
      const { clients, asked, requests } = setup({ releaseLogs: [releasedLog(royaltyVault, sellerIndex, sellerVault)] });
      const moved = await collectRoyalties(clients, instance, { tokenId: 1n, vault: royaltyVault });
      expect(asked).toEqual(["createWallet", "release"]);
      expect(requests[1]?.args.slice(0, 1)).toEqual([royaltyList]);
      expect(moved).toMatchObject({ amount: WAITING });
    });

    it("with the current receiver named, scans no history of earlier vaults", async () => {
      // The node has logs to scan, and the terms module's events are the history of earlier vaults.
      const { clients, asked, scanned } = setup({ rawLogs: {}, releaseLogs: [releasedLog(royaltyVault, sellerIndex, sellerVault)] });
      const moved = await collectRoyalties(clients, instance, { tokenId: 1n, vault: royaltyVault });
      expect(moved).toMatchObject({ amount: WAITING });
      expect(asked).toEqual(["createWallet", "release"]);
      expect(scanned.length).toBeGreaterThan(0);
      expect(scanned).not.toContain(a.streamTerms);
    });

    it("with an earlier vault named, does not read the payees of the current one", async () => {
      const { clients, scanned } = setup({ receiver: lowerVault, rawLogs, releaseLogs: [releasedLog(royaltyVault, sellerIndex, sellerVault)] });
      await collectRoyalties(clients, instance, { tokenId: 1n, vault: royaltyVault });
      // The current vault's payees come from the ledger's `WalletCreated` events.
      expect(scanned).toContain(a.streamTerms);
      expect(scanned).not.toContain(ledger);
    });
  });
});
