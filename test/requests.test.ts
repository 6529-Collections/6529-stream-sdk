// SPDX-License-Identifier: Apache-2.0
import { createWalletClient, custom, decodeAbiParameters, decodeFunctionData, encodeFunctionData, toHex, zeroAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

import {
  PACKAGE_ITEM_ABI,
  consentTypedData,
  decodeIndependentMint,
  decodeStartCalldata,
  decodeStreamMintRequest,
  encodeIndependentMint,
  encodeStreamMintRequest,
  independentConsent,
  itemHash,
  mediaHash,
  mediaMatchesItem,
  saleId,
  settleSale,
  signIndependentConsent,
  signingDomains,
  txRequest,
  walletProof,
  type StreamClients,
  type StreamSignRequest,
  type StreamTxRequest,
} from "./helpers/exports.js";
import { instance, vectors } from "./helpers/instance.js";
import { MockRevert, mockChain } from "./helpers/mockChain.js";
import { accountsAbi } from "../src/generated/abis/Accounts.js";
import { englishAuctionAbi } from "../src/generated/abis/EnglishAuction.js";
import { independentStreamRegistryAbi } from "../src/generated/abis/IndependentStreamRegistry.js";

const protocol = instance.protocol;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
// A throwaway key that exists only in this test: anvil's well-known first account.
const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");

describe("mint requests read back out of their bytes", () => {
  const start = vectors.curated.starts[0];
  const independentRequest = vectors.independent.start.request as Hex;

  it("a curated request keeps the move's nonce, deadline and signature", () => {
    const decoded = decodeStreamMintRequest(start.request as Hex);
    expect(decoded).not.toBeNull();
    if (!decoded) return;
    expect(decoded.packageRoot).toBe(vectors.curated.root);
    expect(decoded.proof).toEqual(start.proof);
    expect(itemHash(protocol, decoded.item)).toBe(itemHash(protocol, decodeAbiParameters([PACKAGE_ITEM_ABI], start.item)[0]));
    expect(decoded.move.nonce).toBe(BigInt(start.nonce));
    expect(decoded.move.deadline).toBe(BigInt(start.deadline));
    expect(decoded.move.signature.length).toBeGreaterThan(2);
    // Encoding what was decoded gives the bytes the Solidity code produced.
    expect(encodeStreamMintRequest(decoded)).toBe(start.request);
  });

  it("an Independent request keeps its media and consents", () => {
    const decoded = decodeIndependentMint(independentRequest);
    expect(decoded).not.toBeNull();
    if (!decoded) return;
    expect(itemHash(protocol, decoded.item)).toBe(vectors.independent.start.itemHash);
    expect(decoded.media).toHaveLength(1);
    expect(mediaMatchesItem(protocol, decoded.item, decoded.media)).toBe(true);
    expect(mediaMatchesItem(protocol, decoded.item, [])).toBe(false);
    expect(mediaHash(protocol, decoded.media)).toBe(decoded.item.mediaHash);
    expect(encodeIndependentMint(decoded)).toBe(independentRequest);
  });

  it("answers null for bytes that are no request", () => {
    expect(decodeStreamMintRequest("0x1234")).toBeNull();
    expect(decodeIndependentMint("0x")).toBeNull();
  });

  it("the start calldata carries the move for a curated start and the consents for an Independent one", () => {
    const curated = decodeStartCalldata(encodeFunctionData({ abi: englishAuctionAbi, functionName: "start", args: [vectors.curated.stream as Address, start.request] }));
    expect(curated?.move).toEqual(decodeStreamMintRequest(start.request as Hex)?.move);
    expect(curated?.consents).toBeNull();
    const independent = decodeStartCalldata(encodeFunctionData({ abi: englishAuctionAbi, functionName: "start", args: [vectors.independent.token as Address, independentRequest] }));
    expect(independent?.move).toBeNull();
    expect(independent?.consents).toEqual(decodeIndependentMint(independentRequest)?.consents);
  });
});

describe("a site's own sender and signer", () => {
  const sent = hash("5e");
  let polls = 0;
  const token = vectors.independent.token as Address;
  const chain = (settle: () => unknown = () => undefined) =>
    mockChain({
      chainId: instance.chainId,
      contracts: {
        [instance.addresses.englishAuction]: { abi: englishAuctionAbi, functions: { settle } },
        [instance.addresses.independentRegistry]: {
          abi: independentStreamRegistryAbi,
          functions: {
            itemOf: () => ({ approved: true, used: false, royaltyRate: 5000, approver: vectors.independent.artist as Address }),
            listingOf: () => ({ artistId: BigInt(vectors.independent.artist as Address), status: 1, form: 0, feeShare: 10_000, deployer: zeroAddress, partner: zeroAddress }),
          },
        },
        // The approver is still a wallet of the artist's account, so the approval is in force.
        [instance.addresses.accounts]: { abi: accountsAbi, functions: { isWallet: () => true } },
      },
      // An older viem waits for a receipt by polling blocks and asks for the transaction first.
      pollingInterval: 20,
      rpc: {
        eth_blockNumber: () => toHex(16 + polls++),
        eth_getTransactionByHash: ([txHash]: [Hex]) => ({
          hash: txHash,
          blockHash: hash("ab"),
          blockNumber: "0x10",
          transactionIndex: "0x0",
          from: account.address,
          to: instance.addresses.englishAuction,
          nonce: "0x0",
          value: "0x0",
          gas: "0x5208",
          maxFeePerGas: "0x1",
          maxPriorityFeePerGas: "0x1",
          input: "0x",
          type: "0x2",
          chainId: toHex(instance.chainId),
          accessList: [],
          v: "0x0",
          r: hash("01"),
          s: hash("02"),
          yParity: "0x0",
        }),
        eth_getTransactionReceipt: ([txHash]: [Hex]) => ({
          transactionHash: txHash,
          transactionIndex: "0x0",
          blockHash: hash("ab"),
          blockNumber: "0x10",
          from: account.address,
          to: instance.addresses.englishAuction,
          cumulativeGasUsed: "0x1",
          gasUsed: "0x1",
          effectiveGasPrice: "0x1",
          contractAddress: null,
          logs: [],
          logsBloom: `0x${"00".repeat(256)}`,
          status: "0x1",
          type: "0x2",
        }),
      },
    });
  // A wallet that can say its chain and nothing else: any attempt to send or sign through it fails the test.
  const wallet = createWalletClient({
    account,
    transport: custom({
      request: ({ method }: { method: string }) => (method === "eth_chainId" ? Promise.resolve(toHex(instance.chainId)) : Promise.reject(new Error(`the wallet was asked ${method}`))),
    }),
  });

  it("gets each transaction complete, after the simulation, and the action waits for its receipt", async () => {
    const requests: StreamTxRequest[] = [];
    const clients: StreamClients = {
      public: chain(),
      wallet,
      sendTransaction: (request) => {
        requests.push(request);
        return Promise.resolve(sent);
      },
    };
    const result = await settleSale(clients, instance, { tokenId: 2n });
    expect(result.hash).toBe(sent);
    expect(result.receipt.status).toBe("success");
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request).toMatchObject({ chainId: instance.chainId, account: account.address, to: instance.addresses.englishAuction, contract: "EnglishAuction", value: 0n, functionName: "settle" });
    const call = decodeFunctionData({ abi: englishAuctionAbi, data: request?.data ?? "0x" });
    expect(call).toMatchObject({ functionName: "settle", args: [saleId(instance.addresses.stream, 2n)] });
  });

  it("is not asked to send a call the simulation shows would revert", async () => {
    let asked = 0;
    const clients: StreamClients = {
      public: chain(() => {
        throw new MockRevert("UnknownSale", [1n]);
      }),
      wallet,
      sendTransaction: () => {
        asked += 1;
        return Promise.resolve(sent);
      },
    };
    await expect(settleSale(clients, instance, { tokenId: 2n })).rejects.toThrow(/UnknownSale/);
    expect(asked).toBe(0);
  });

  it("gets each message as typed data, and its answer is the signature the action uses", async () => {
    const requests: StreamSignRequest[] = [];
    const clients: StreamClients = {
      public: chain(),
      wallet,
      signTypedData: (request) => {
        requests.push(request);
        return account.signTypedData(request.typedData);
      },
    };
    const item = decodeIndependentMint(vectors.independent.start.request as Hex)?.item;
    expect(item).toBeDefined();
    if (!item) return;
    const proof = await signIndependentConsent(clients, instance, { token, item, royaltyRate: 5000 });
    const typedData = consentTypedData(signingDomains(instance).accounts, { subject: token, what: independentConsent(protocol, itemHash(protocol, item), 5000) });
    expect(requests).toEqual([{ chainId: instance.chainId, account: account.address, typedData }]);
    expect(proof).toBe(walletProof(account.address, await account.signTypedData(typedData)));
  });

  it("txRequest encodes a call of the site's own in the same shape", () => {
    const request = txRequest(instance, account.address, { address: zeroAddress, abi: englishAuctionAbi, functionName: "settle", args: [7n], value: 5n });
    expect(request).toMatchObject({ to: zeroAddress, contract: null, value: 5n, args: [7n] });
    expect(decodeFunctionData({ abi: englishAuctionAbi, data: request.data }).args).toEqual([7n]);
  });
});
