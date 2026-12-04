// SPDX-License-Identifier: Apache-2.0
import { getAbiItem, getAddress, parseAbiItem, toEventSelector, toHex, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  buildItem,
  cc0License,
  createLogCache,
  defineInstance,
  itemHash,
  newArtistId,
  readWorkItem,
  scanEvents,
  sepoliaR10,
  signingDomains,
  streamAbiForTests,
  vaultAddress,
  type EventLogs,
  type LogSource,
  type StreamInstance,
} from "./helpers/exports.js";
import { mockChain } from "./helpers/mockChain.js";

const instance: StreamInstance = sepoliaR10;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const event = parseAbiItem("event Ping(uint256 indexed id)");
const address = instance.addresses.stream;

/** A chain whose only log RPC is counted: every `eth_getLogs` range asked, and a head that can move. */
function logChain(state: { head: bigint; logsAt: bigint[] }) {
  const asked: { from: bigint; to: bigint }[] = [];
  const client = mockChain({
    chainId: instance.chainId,
    contracts: {},
    rpc: {
      eth_blockNumber: () => toHex(state.head),
      eth_getLogs: ([filter]: [{ fromBlock: Hex; toBlock: Hex }]) => {
        const from = BigInt(filter.fromBlock);
        const to = BigInt(filter.toBlock);
        asked.push({ from, to });
        return state.logsAt
          .filter((block) => block >= from && block <= to)
          .map((block, index) => ({
            address,
            topics: [toEventSelector(event), toHex(block, { size: 32 })],
            data: "0x",
            blockNumber: toHex(block),
            blockHash: hash("ab"),
            transactionHash: toHex(block, { size: 32 }),
            transactionIndex: "0x0",
            logIndex: toHex(index),
            removed: false,
          }));
      },
    },
  });
  return { client, asked };
}
const blocksOf = (logs: EventLogs) => logs.map((log) => log.blockNumber);

describe("a log source answers a read's event queries", () => {
  it("receives the query, and scans the chain only for what it asks", async () => {
    const chain = logChain({ head: 1000n, logsAt: [100n, 500n, 900n] });
    const seen: unknown[] = [];
    const source: LogSource = async (query, scan) => {
      seen.push({ chainId: query.chainId, address: query.address, args: query.args, fromBlock: query.fromBlock, toBlock: query.toBlock });
      const rest = await scan({ fromBlock: 400n });
      expect(rest.toBlock).toBe(1000n);
      return rest.logs;
    };
    const logs = await scanEvents(chain.client, instance, { address, event, args: { id: undefined } }, { fromBlock: 50n, logSource: source });
    expect(blocksOf(logs)).toEqual([500n, 900n]);
    expect(seen).toEqual([{ chainId: instance.chainId, address, args: { id: undefined }, fromBlock: 50n, toBlock: null }]);
    expect(chain.asked).toEqual([{ from: 400n, to: 1000n }]);
  });

  it("can answer without the chain at all", async () => {
    const chain = logChain({ head: 1000n, logsAt: [100n] });
    const logs = await scanEvents(chain.client, instance, { address, event }, { logSource: () => Promise.resolve([]) });
    expect(logs).toEqual([]);
    expect(chain.asked).toEqual([]);
  });
});

describe("a second client for the log requests", () => {
  it("gets the log requests; the read's own client gets none", async () => {
    const reads = logChain({ head: 5n, logsAt: [] });
    const logsRpc = logChain({ head: 1000n, logsAt: [700n] });
    const logs = await scanEvents(reads.client, instance, { address, event }, { fromBlock: 600n, logClient: logsRpc.client });
    expect(blocksOf(logs)).toEqual([700n]);
    expect(reads.asked).toEqual([]);
    expect(logsRpc.asked).toEqual([{ from: 600n, to: 1000n }]);
  });

  it("must be on the instance's chain", async () => {
    const other = mockChain({ chainId: 31337, contracts: {} });
    await expect(scanEvents(logChain({ head: 5n, logsAt: [] }).client, instance, { address, event }, { logClient: other })).rejects.toMatchObject({ code: "WRONG_CHAIN" });
  });
});

describe("the log cache", () => {
  it("scans everything once, then only the new blocks and the last few again", async () => {
    const state = { head: 1000n, logsAt: [100n, 995n] };
    const chain = logChain(state);
    const logSource = createLogCache({ recheckBlocks: 10 });
    const read = () => scanEvents(chain.client, instance, { address, event }, { fromBlock: 50n, logSource });
    expect(blocksOf(await read())).toEqual([100n, 995n]);
    state.head = 1020n;
    state.logsAt.push(1010n);
    expect(blocksOf(await read())).toEqual([100n, 995n, 1010n]);
    expect(chain.asked).toEqual([
      { from: 50n, to: 1000n },
      { from: 991n, to: 1020n },
    ]);
  });

  it("drops a log whose block was replaced", async () => {
    const state = { head: 1000n, logsAt: [100n, 995n] };
    const chain = logChain(state);
    const logSource = createLogCache({ recheckBlocks: 10 });
    const read = () => scanEvents(chain.client, instance, { address, event }, { fromBlock: 50n, logSource });
    await read();
    state.logsAt = [100n, 996n];
    expect(blocksOf(await read())).toEqual([100n, 996n]);
  });

  it("keeps queries apart by contract, event, arguments and first block", async () => {
    const chain = logChain({ head: 1000n, logsAt: [100n] });
    const logSource = createLogCache();
    await scanEvents(chain.client, instance, { address, event, args: { id: 1n } }, { fromBlock: 50n, logSource });
    await scanEvents(chain.client, instance, { address, event, args: { id: 2n } }, { fromBlock: 50n, logSource });
    await scanEvents(chain.client, instance, { address, event, args: { id: 1n } }, { fromBlock: 60n, logSource });
    expect(chain.asked.map((range) => range.from)).toEqual([50n, 50n, 60n]);
  });

  it("does not cache a query with a fixed last block, and forgets on clear()", async () => {
    const chain = logChain({ head: 1000n, logsAt: [100n] });
    const logSource = createLogCache();
    await scanEvents(chain.client, instance, { address, event }, { fromBlock: 50n, toBlock: 200n, logSource });
    await scanEvents(chain.client, instance, { address, event }, { fromBlock: 50n, toBlock: 200n, logSource });
    expect(chain.asked).toEqual([
      { from: 50n, to: 200n },
      { from: 50n, to: 200n },
    ]);
    await scanEvents(chain.client, instance, { address, event }, { fromBlock: 50n, logSource });
    logSource.clear();
    await scanEvents(chain.client, instance, { address, event }, { fromBlock: 50n, logSource });
    expect(chain.asked.slice(2)).toEqual([
      { from: 50n, to: 1000n },
      { from: 50n, to: 1000n },
    ]);
  });

  it("does not remember a scan that failed", async () => {
    let fail = true;
    const chain = logChain({ head: 1000n, logsAt: [100n] });
    const logSource = createLogCache();
    const flaky: LogSource = (query, scan) =>
      logSource(query, (range) => {
        if (fail) return Promise.reject(new Error("the node is down"));
        return scan(range);
      });
    await expect(scanEvents(chain.client, instance, { address, event }, { fromBlock: 50n, logSource: flaky })).rejects.toThrow(/node is down/);
    fail = false;
    expect(blocksOf(await scanEvents(chain.client, instance, { address, event }, { fromBlock: 50n, logSource: flaky }))).toEqual([100n]);
    expect(chain.asked).toEqual([{ from: 50n, to: 1000n }]);
  });
});

describe("a start transaction the provider has pruned", () => {
  const artist: Address = "0x1e6078F7d688591823f77B0c1104D66aE1A442B5";
  const item = buildItem(instance.protocol, {
    artist,
    artistId: newArtistId(artist),
    collectionId: 2n,
    primary: { fileId: hash("11"), sha256: hash("22") },
    recordFileId: hash("33"),
    license: cc0License(hash("44")),
  }).item;
  const minted = itemHash(instance.protocol, item);
  const work = { itemHash: minted, artistId: newArtistId(artist), collectionId: 2, serial: 1, kind: 0, seedPolicy: 0, outcome: 0, royaltyReceiver: zeroAddress, royaltyRate: 0, royaltyRateLocked: false, seed: hash("00") };
  const WORK_MINTED = getAbiItem({ abi: streamAbiForTests, name: "WorkMinted" });

  it("is a HistoryUnavailableError without a block range, naming the transaction", async () => {
    const client = mockChain({
      chainId: instance.chainId,
      contracts: { [address]: { abi: streamAbiForTests, functions: { workOf: () => work, tokenOfContent: () => 7n } } },
      rpc: { eth_getTransactionByHash: () => null },
    });
    // The record is not open; the mint event names the start transaction.
    const logSource: LogSource = (query) =>
      Promise.resolve(
        (toEventSelector(query.event) === toEventSelector(WORK_MINTED)
          ? [{ args: { facts: { itemHash: minted, contentHash: item.contentHash, packageRoot: hash("00"), mediaHash: item.mediaHash, recordFileId: item.recordFileId, seller: zeroAddress }, minter: zeroAddress }, blockNumber: 9n, transactionHash: hash("77") }]
          : []) as never
      );
    const error: unknown = await readWorkItem(client, instance, { tokenId: 7n }, { logSource }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: "HistoryUnavailableError", code: "HISTORY_UNAVAILABLE", fromBlock: null, toBlock: null });
    expect((error as Error).message).toContain(`transaction ${hash("77")}`);
  });
});

describe("an instance defined by hand", () => {
  const moved = (value: string) => getAddress(`0x${(BigInt(value) ^ 0xffffn).toString(16).padStart(40, "0")}`);
  const addresses = Object.fromEntries(Object.entries(instance.addresses).map(([key, value]) => [key, moved(value)])) as unknown as StreamInstance["addresses"];
  const definition = { name: "older", chainId: 11155111, startBlock: 123n, network: moved(instance.network), addresses };

  it("takes its addresses and start block, and keeps the base's strings unless told otherwise", () => {
    const older = defineInstance(instance, definition);
    expect(older).toMatchObject({ name: "older", chainId: 11155111, startBlock: 123n, network: definition.network, addresses, openGate: null, record: "" });
    expect(older.protocol).toEqual(instance.protocol);
    expect(older.contracts["Stream6529"]?.address).toBe(addresses.stream);
    expect(older.governance.holdersAtGenesis).toEqual([]);
    // Every governed function is at the new address of its contract.
    expect(older.governance.functions.length).toBeGreaterThan(0);
    for (const governed of older.governance.functions) expect(governed.address).toBe(older.contracts[governed.contract]?.address);
    expect(signingDomains(older).accounts).toMatchObject({ verifyingContract: addresses.accounts, name: instance.protocol.domainNames.accounts });
  });

  it("with other names, every hash and signing domain differs", () => {
    const older = defineInstance(instance, {
      ...definition,
      sourceCommit: "355a7a71",
      protocol: {
        domainNames: { accounts: "Older Artist Registry" },
        labels: { packageItem: "OLDER_PACKAGE_ITEM_V1" },
        vaultInitCodeHash: hash("ab"),
        independentConsentTag: "string",
      },
    });
    expect(older.protocol.domainNames.accounts).toBe("Older Artist Registry");
    expect(older.protocol.domainNames.packageRegistry).toBe(instance.protocol.domainNames.packageRegistry);
    expect(older.protocol.independentConsentTag).toBe("string");
    expect(older.sourceCommit).toBe("355a7a71");
    expect(older.contracts["Stream6529"]?.sourceUrl).toContain("355a7a71");
    const artist: Address = "0x1e6078F7d688591823f77B0c1104D66aE1A442B5";
    const draft = { artist, artistId: newArtistId(artist), collectionId: 2n, primary: { fileId: hash("11"), sha256: hash("22") }, recordFileId: hash("33"), license: cc0License(hash("44")) };
    const { item } = buildItem(instance.protocol, draft);
    expect(itemHash(older.protocol, item)).not.toBe(itemHash(instance.protocol, item));
    expect(vaultAddress(older, item.payees)).not.toBe(vaultAddress(instance, item.payees));
  });

  it("refuses a missing or zero address, an empty name and a chain that is not a test network", () => {
    const missing = Object.fromEntries(Object.entries(addresses).filter(([key]) => key !== "stream"));
    expect(() => defineInstance(instance, { ...definition, addresses: missing as never })).toThrow(/no address for stream/);
    expect(() => defineInstance(instance, { ...definition, addresses: { ...addresses, stream: zeroAddress } })).toThrow(/not a contract address/);
    expect(() => defineInstance(instance, { ...definition, name: " " })).toThrow(/needs a name/);
    expect(() => defineInstance(instance, { ...definition, chainId: 1 })).toThrow(/not a test network/);
  });
});
