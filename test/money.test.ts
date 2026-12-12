// SPDX-License-Identifier: Apache-2.0
import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, maxUint256, numberToHex, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { claimRouterAbi } from "../src/generated/abis/ClaimRouter.js";
import { splitLedgerAbi } from "../src/generated/abis/SplitLedger.js";
import { claimMany, signReleaseAuthorization, vaultAddress, type Payee, type StreamClients, type StreamSignRequest } from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { minedRpc, rpcLog } from "./helpers/mined.js";
import { mockChain } from "./helpers/mockChain.js";
import { chainOnlyWallet, testAccount } from "./helpers/wallet.js";

const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const address = (byte: string): Address => `0x${byte.repeat(20)}`;
const ledger = instance.addresses.splitLedger;
const router = instance.addresses.claimRouter;

const first = address("a1");
const second = address("a2");
const network = address("fe");
/** Two vaults: each is its payee list. */
const vaultA: readonly Payee[] = [
  { artistId: 0n, account: first, share: 60_000 },
  { artistId: 0n, account: second, share: 30_000 },
  { artistId: 0n, account: network, share: 10_000 },
];
const vaultB: readonly Payee[] = [
  { artistId: 0n, account: first, share: 50_000 },
  { artistId: 0n, account: second, share: 50_000 },
];
const walletA = vaultAddress(instance, vaultA);
const walletB = vaultAddress(instance, vaultB);

/** The ledger's `Released` for payee `payee` of `wallet`, as a log of the transaction. */
const released = (from: Address, wallet: Address, payee: number, account: Address, amount: bigint, logIndex: number) =>
  rpcLog(
    hash("01"),
    from,
    {
      topics: encodeEventTopics({ abi: splitLedgerAbi, eventName: "Released", args: { wallet, asset: zeroAddress, recipient: account } }) as Hex[],
      data: encodeAbiParameters([{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }], [BigInt(payee), account, amount, 100n]),
    },
    logIndex
  );
/** The router's `ClaimFailed` for item `index` of the batch, as a log of the transaction. */
const claimFailed = (wallet: Address, payee: number, index: number, reason: Hex, logIndex: number) =>
  rpcLog(
    hash("01"),
    router,
    {
      // The payee's topic is written by hand: older viem reads a zero argument as "any value" and leaves its topic out.
      topics: [...(encodeEventTopics({ abi: claimRouterAbi, eventName: "ClaimFailed", args: { wallet, asset: zeroAddress } }) as Hex[]).slice(0, 3), numberToHex(payee, { size: 32 })],
      data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "bytes" }], [BigInt(index), BigInt((reason.length - 2) / 2), reason]),
    },
    logIndex
  );

/** Clients whose one transaction is mined with the logs given. */
const claiming = (logs: readonly unknown[]): StreamClients => ({
  public: mockChain({
    chainId: instance.chainId,
    pollingInterval: 20,
    contracts: { [router]: { abi: claimRouterAbi, functions: { claim: (claims: readonly unknown[]) => claims.map(() => 0n) } } },
    rpc: minedRpc({ to: router, logs: () => logs }),
  }),
  wallet: chainOnlyWallet(instance.chainId),
  sendTransaction: () => Promise.resolve(hash("01")),
});

describe("what a batch claim paid, item by item", () => {
  const nothingDue = encodeErrorResult({ abi: splitLedgerAbi, errorName: "NothingToRelease", args: [zeroAddress, 1n] });
  const firstOfA = { payees: vaultA, index: 0 };
  const claims = [firstOfA, { payees: vaultB, index: 1 }, { payees: vaultA, index: 1 }];

  it("claimMany answers each item's amount, and names the items the router skipped", async () => {
    const sent = await claimMany(
      claiming([
        released(ledger, walletA, 0, first, 5n, 0),
        // The network's share, which the ledger pays along with a release: no item of the batch.
        released(ledger, walletA, 2, network, 1n, 1),
        claimFailed(walletB, 1, 1, nothingDue, 2),
        // The same event from a contract that is not the instance's ledger says nothing.
        released(address("bb"), walletA, 1, second, 999n, 3),
        released(ledger, walletA, 1, second, 7n, 4),
      ]),
      instance,
      { claims, continueOnFailure: true }
    );
    expect(sent.hash).toBe(hash("01"));
    expect(sent.amounts).toEqual([5n, 0n, 7n]);
    expect(sent.failed).toEqual([{ index: 1, wallet: walletB, asset: zeroAddress, payee: 1, reason: nothingDue, contractError: "NothingToRelease" }]);
  });

  it("a batch that paid every item has no skipped items", async () => {
    const sent = await claimMany(claiming([released(ledger, walletA, 0, first, 5n, 0), released(ledger, walletB, 1, second, 2n, 1), released(ledger, walletA, 1, second, 7n, 2)]), instance, { claims });
    expect(sent.amounts).toEqual([5n, 2n, 7n]);
    expect(sent.failed).toEqual([]);
  });

  it("the same payee twice in one batch takes one release each, in order", async () => {
    const twice = [firstOfA, firstOfA];
    const sent = await claimMany(claiming([released(ledger, walletA, 0, first, 5n, 0), claimFailed(walletA, 0, 1, "0x", 1)]), instance, { claims: twice, continueOnFailure: true });
    expect(sent.amounts).toEqual([5n, 0n]);
    expect(sent.failed).toMatchObject([{ index: 1, reason: "0x", contractError: null }]);
  });

  it("a share paid along with an earlier item is not what a later item for that payee paid", async () => {
    // Item 0 pays the network payee of vault A along. Item 1 pays vault B, and item 2 then
    // claims the network payee of vault A itself: its own release comes after item 1's.
    const networkOfA = { payees: vaultA, index: 2 };
    const sent = await claimMany(
      claiming([released(ledger, walletA, 0, first, 5n, 0), released(ledger, walletA, 2, network, 1n, 1), released(ledger, walletB, 1, second, 7n, 2), released(ledger, walletA, 2, network, 3n, 3)]),
      instance,
      { claims: [firstOfA, { payees: vaultB, index: 1 }, networkOfA] }
    );
    expect(sent.amounts).toEqual([5n, 7n, 3n]);
    expect(sent.failed).toEqual([]);
  });

  it("the network's share claimed directly after it was paid along is a skipped item, not that payment", async () => {
    // The ledger paid the network everything it was due along with item 0, so item 1 has nothing to release.
    const sent = await claimMany(
      claiming([released(ledger, walletA, 0, first, 5n, 0), released(ledger, walletA, 2, network, 1n, 1), claimFailed(walletA, 2, 1, nothingDue, 2)]),
      instance,
      { claims: [firstOfA, { payees: vaultA, index: 2 }], continueOnFailure: true }
    );
    expect(sent.amounts).toEqual([5n, 0n]);
    expect(sent.failed).toMatchObject([{ index: 1, payee: 2, contractError: "NothingToRelease" }]);
  });

  it("an item with neither event is an error: the receipt does not say what happened to it", async () => {
    await expect(claimMany(claiming([released(ledger, walletA, 0, first, 5n, 0)]), instance, { claims, continueOnFailure: true })).rejects.toMatchObject({
      code: "MISSING_EVENT",
      message: expect.stringContaining("item 1") as unknown,
    });
  });
});

describe("the amount a payee signs a release for", () => {
  const placeholder: Hex = `0x${"11".repeat(65)}`;
  /** Clients whose signer records what it is asked and answers a placeholder signature. */
  const signing = (asked: StreamSignRequest[]): StreamClients => ({
    // The deadline is set from the chain's clock, which must agree with this computer's.
    public: mockChain({ chainId: instance.chainId, timestamp: BigInt(Math.floor(Date.now() / 1000)), contracts: { [ledger]: { abi: splitLedgerAbi, functions: { nonceUsed: () => false } } } }),
    wallet: chainOnlyWallet(instance.chainId),
    signTypedData: (request) => {
      asked.push(request);
      return Promise.resolve(placeholder);
    },
  });
  const release = { payees: vaultA, index: 0, recipient: second, nonce: 1n } as const;

  it("the largest uint256 is refused as an exact amount: the ledger reads it as everything due", async () => {
    const asked: StreamSignRequest[] = [];
    await expect(signReleaseAuthorization(signing(asked), instance, { ...release, amount: maxUint256 })).rejects.toMatchObject({ code: "INVALID_INPUT", message: expect.stringContaining('"all"') as unknown });
    expect(asked).toEqual([]);
  });

  it('"all" signs that value, and an exact amount is signed as given', async () => {
    const asked: StreamSignRequest[] = [];
    const all = await signReleaseAuthorization(signing(asked), instance, { ...release, amount: "all" });
    const exact = await signReleaseAuthorization(signing(asked), instance, { ...release, amount: maxUint256 - 1n });
    expect(all.authorization).toMatchObject({ amount: maxUint256, account: testAccount.address, wallet: walletA });
    expect(exact.authorization.amount).toBe(maxUint256 - 1n);
    expect(asked.map((request) => (request.typedData.message as { amount: bigint }).amount)).toEqual([maxUint256, maxUint256 - 1n]);
  });
});
