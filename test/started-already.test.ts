// SPDX-License-Identifier: Apache-2.0
import { getAddress, type Address } from "viem";
import { describe, expect, it } from "vitest";

import { splitLedgerAbi } from "../src/generated/abis/SplitLedger.js";
import { streamWorkFacts6529Abi } from "../src/generated/abis/StreamWorkFacts6529.js";
import { itemHash, royaltyPayees, startCuratedSale, startIndependentSale, streamAbiForTests, vaultAddress, type StreamClients } from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { mockChain } from "./helpers/mockChain.js";
import { chainOnlyWallet } from "./helpers/wallet.js";
import { mockWork } from "./helpers/work.js";

/**
 * A start request is public once its transaction is pending, and anyone can send it to the
 * auction itself. That start mints the work, creates neither of its vaults and opens no
 * record. A rerun of `startCuratedSale` then finds the work minted: it sends nothing, and it
 * says what the start it found has left.
 */

const a = instance.addresses;
const hash = (byte: string) => `0x${byte.repeat(32)}` as const;
const { item, art } = mockWork();
const media = [{ fileId: art.fileId, sha256Hash: art.sha256, role: 0 }];
const sellerVault = vaultAddress(instance, item.payees);
const network = getAddress(`0x${"fe".repeat(20)}`);
const royaltyVault = vaultAddress(instance, royaltyPayees(sellerVault, network, 10_000));

/** A chain on which the item is token 7 of `token` already, with the vaults in `created` and the record open or not. */
function minted(options: { token?: Address; created?: readonly Address[]; opened?: boolean; receiver?: Address }) {
  const token = options.token ?? a.stream;
  const created = new Set((options.created ?? []).map((vault) => vault.toLowerCase()));
  const sent: string[] = [];
  const clients: StreamClients = {
    public: mockChain({
      chainId: instance.chainId,
      contracts: {
        [token]: {
          abi: streamAbiForTests,
          functions: {
            tokenOfContent: () => 7n,
            itemHashOf: () => itemHash(instance.protocol, item),
            workOf: () => ({ itemHash: itemHash(instance.protocol, item), artistId: 1n, collectionId: 1, serial: 1, kind: 0, seedPolicy: 0, outcome: 0, royaltyReceiver: options.receiver ?? royaltyVault, royaltyRate: 5_000, royaltyRateLocked: false, seed: hash("00") }),
          },
        },
        [a.splitLedger]: { abi: splitLedgerAbi, functions: { isWallet: (vault: Address) => created.has(vault.toLowerCase()) } },
        [a.workFacts]: {
          abi: streamWorkFacts6529Abi,
          functions: {
            factsOf: () => ({ recordFileId: hash("00"), licenseTextFileId: hash("00"), renderer: a.stream, opened: options.opened ?? false, finalized: false, onChainComplete: false, licenseLocked: false, repinLocked: false, rendererCodeHash: hash("00"), licenseId: "", media: [] }),
          },
        },
      },
    }),
    wallet: chainOnlyWallet(instance.chainId),
    sendTransaction: (request) => {
      sent.push(request.functionName);
      return Promise.reject(new Error("the sender was asked"));
    },
  };
  return { clients, sent };
}
const start = (clients: StreamClients) => startCuratedSale(clients, instance, { packageRoot: hash("aa"), item, proof: [], media });

describe("startCuratedSale for a work someone started already", () => {
  it("says that the vaults and the record are missing after a start on the auction itself", async () => {
    const { clients, sent } = minted({});
    expect(await start(clients)).toEqual({
      tokenId: 7n,
      saleId: expect.any(BigInt) as bigint,
      sent: null,
      alreadyStarted: { sellerVault, sellerVaultCreated: false, royaltyVault, royaltyVaultCreated: false, recordOpened: false },
    });
    expect(sent).toEqual([]);
  });

  it("says that nothing is missing after a start through the sale starter", async () => {
    const { clients } = minted({ created: [sellerVault, royaltyVault], opened: true });
    expect((await start(clients)).alreadyStarted).toEqual({ sellerVault, sellerVaultCreated: true, royaltyVault, royaltyVaultCreated: true, recordOpened: true });
  });

  it("names each part on its own", async () => {
    const { clients } = minted({ created: [sellerVault], opened: true });
    expect((await start(clients)).alreadyStarted).toMatchObject({ sellerVaultCreated: true, royaltyVaultCreated: false, recordOpened: true });
  });

  it("names no royalty vault for a work whose royalties go to the seller vault", async () => {
    const { clients } = minted({ created: [sellerVault], receiver: sellerVault });
    expect((await start(clients)).alreadyStarted).toMatchObject({ sellerVaultCreated: true, royaltyVault: null, royaltyVaultCreated: null });
  });
});

describe("startIndependentSale for a work someone started already", () => {
  it("answers no such report: the registry creates both vaults at every mint", async () => {
    const token: Address = "0x00000000000000000000000000000000000000C7";
    const { clients, sent } = minted({ token });
    expect(await startIndependentSale(clients, instance, { token, item, media })).toMatchObject({ tokenId: 7n, sent: null, alreadyStarted: null });
    expect(sent).toEqual([]);
  });
});
