// SPDX-License-Identifier: Apache-2.0
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, parseSignature, serializeCompactSignature, serializeSignature, signatureToCompactSignature, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

import {
  CONTRACT_ERROR_CODES,
  FlowError,
  HistoryUnavailableError,
  StreamSdkError,
  buildItem,
  cc0License,
  consentTypedData,
  describeError,
  ecdsaSignatureProblem,
  isEcdsaSignature,
  isSignedBy,
  isStreamSdkError,
  itemHash,
  newArtistId,
  readContentState,
  recoverTypedDataSigner,
  revertName,
  sepoliaR10,
  signingDomains,
  streamAbiForTests,
  type StreamInstance,
} from "./helpers/exports.js";
import { MockRevert, mockChain } from "./helpers/mockChain.js";
import * as abis from "../src/generated/abis/index.js";
import { packageRegistryAbi } from "../src/generated/abis/PackageRegistry.js";

const instance: StreamInstance = sepoliaR10;
const protocol = instance.protocol;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
// A throwaway key that exists only in this test: anvil's well-known first account.
const signer = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

describe("a provider that has pruned history", () => {
  it("names the block range when there is one", () => {
    const error = new HistoryUnavailableError(10n, 20n);
    expect(error).toMatchObject({ code: "HISTORY_UNAVAILABLE", fromBlock: 10n, toBlock: 20n, contractError: null });
    expect(error.message).toMatch(/blocks 10 to 20/);
  });

  it("takes no range for a thing that is not one, and names it", () => {
    const error = new HistoryUnavailableError(null, null, { what: "transaction 0xabc" });
    expect(error).toMatchObject({ code: "HISTORY_UNAVAILABLE", fromBlock: null, toBlock: null });
    expect(error.message).toMatch(/does not serve transaction 0xabc/);
    expect(new HistoryUnavailableError(null, null).message).toMatch(/the old data this read needs/);
  });

  it("is recognised without instanceof, as a second copy of the package would need", () => {
    const foreign = Object.assign(new Error("pruned"), { name: "HistoryUnavailableError", code: "HISTORY_UNAVAILABLE" });
    expect(isStreamSdkError(foreign, "HISTORY_UNAVAILABLE")).toBe(true);
    expect(isStreamSdkError(foreign, "MISMATCH")).toBe(false);
    expect(isStreamSdkError(new Error("x"))).toBe(false);
    expect(isStreamSdkError(Object.assign(new Error("x"), { code: "HISTORY_UNAVAILABLE" }))).toBe(false);
    expect(isStreamSdkError(new FlowError("GATE_CLOSED", "closed"))).toBe(true);
  });
});

describe("contract error names", () => {
  const revert = (errorName: string) =>
    new ContractFunctionRevertedError({
      abi: packageRegistryAbi,
      functionName: "preview",
      data: undefined,
      message: errorName,
    });
  // viem fills `data` only when it decodes revert data; build one the way a read throws it.
  const decoded = (errorName: string, args: readonly unknown[]) => Object.assign(revert(errorName), { data: { errorName, args, abiItem: {} } });

  it("every name in the table is an error of some ABI", () => {
    const known = new Set<string>(
      (Object.values(abis) as unknown[])
        .filter((value): value is readonly { type: string; name?: string }[] => Array.isArray(value))
        .flatMap((abi) => abi.filter((entry) => entry.type === "error").map((entry) => entry.name ?? ""))
    );
    for (const name of Object.keys(CONTRACT_ERROR_CODES)) expect(known.has(name), name).toBe(true);
  });

  it("a revert is described by its name, its arguments and the code it maps to", () => {
    const error = new BaseError("refused", { cause: decoded("ContentUsed", [hash("aa"), 7n]) });
    expect(revertName(error)).toBe("ContentUsed");
    expect(describeError(error)).toEqual({ code: "CONTENT_ALREADY_MINTED", contractError: "ContentUsed", contractArgs: [hash("aa"), 7n], userRejected: false });
    expect(describeError(new BaseError("refused", { cause: decoded("InvalidItem", []) }))).toMatchObject({ code: null, contractError: "InvalidItem" });
  });

  it("an error of this library carries the contract error it stands for", () => {
    const cause = new BaseError("refused", { cause: decoded("InvalidLeadArtist", []) });
    const error = new FlowError("INVALID_INPUT", "The registry refuses this item.", { cause });
    expect(error.contractError).toBe("InvalidLeadArtist");
    expect(describeError(error)).toMatchObject({ code: "INVALID_INPUT", contractError: "InvalidLeadArtist" });
    expect(new StreamSdkError("MISMATCH", "x").contractError).toBeNull();
  });

  it("a refusal by the wallet's user is told apart", () => {
    expect(describeError(new BaseError("no", { cause: new UserRejectedRequestError(new Error("User rejected")) }))).toMatchObject({ userRejected: true, code: null, contractError: null });
    expect(describeError("not an error")).toEqual({ code: null, contractError: null, contractArgs: null, userRejected: false });
  });
});

describe("the signature forms the contracts accept from a plain wallet", () => {
  const typedData = consentTypedData(signingDomains(instance).accounts, { subject: instance.addresses.independentRegistry, what: hash("12") });
  const signed = () => signer.signTypedData(typedData);
  const highTwin = (signature: Hex): Hex => {
    const { r, s, yParity } = parseSignature(signature);
    return serializeSignature({ r, s: `0x${(N - BigInt(s)).toString(16).padStart(64, "0")}`, yParity: yParity === 0 ? 1 : 0 });
  };

  it("65 bytes with v 27 or 28 and a low s", async () => {
    const signature = await signed();
    expect(ecdsaSignatureProblem(signature)).toBeNull();
    expect(isEcdsaSignature(signature)).toBe(true);
    expect(await recoverTypedDataSigner(typedData, signature)).toBe(signer.address);
    expect(await isSignedBy(typedData, signature, signer.address)).toBe(true);
    expect(await isSignedBy(typedData, signature, instance.network)).toBe(false);
  });

  it("64 bytes in the ERC-2098 compact form", async () => {
    const compact = serializeCompactSignature(signatureToCompactSignature(parseSignature(await signed())));
    expect(ecdsaSignatureProblem(compact)).toBeNull();
    expect(await recoverTypedDataSigner(typedData, compact)).toBe(signer.address);
  });

  it("refuses v 0 or 1, the high-s twin, another length and non-hex", async () => {
    const signature = await signed();
    const { yParity } = parseSignature(signature);
    const rawV = `${signature.slice(0, -2)}0${yParity}` as Hex;
    expect(ecdsaSignatureProblem(rawV)).toMatch(/only 27 or 28/);
    expect(ecdsaSignatureProblem(highTwin(signature))).toMatch(/low form/);
    expect(ecdsaSignatureProblem("0x1234")).toMatch(/2 bytes/);
    expect(ecdsaSignatureProblem("0xzz")).toMatch(/not hex/);
    expect(await recoverTypedDataSigner(typedData, highTwin(signature))).toBeNull();
    expect(await isSignedBy(typedData, rawV, signer.address)).toBe(false);
  });

  it("a signature of another message is another signer", async () => {
    const other = consentTypedData(signingDomains(instance).accounts, { subject: instance.addresses.independentRegistry, what: hash("13") });
    expect(await isSignedBy(other, await signed(), signer.address)).toBe(false);
  });
});

describe("whether a content can be minted", () => {
  const token = instance.addresses.stream;
  const artist: Address = signer.address;
  const artistId = newArtistId(artist);
  const item = buildItem(protocol, {
    artist,
    artistId,
    collectionId: 2n,
    primary: { fileId: hash("11"), sha256: hash("22") },
    recordFileId: hash("33"),
    license: cc0License(hash("44")),
  }).item;
  const chain = (state: { tokenOfContent: bigint; itemHashOf?: Hex; releasedTo?: bigint; barred?: boolean }) =>
    mockChain({
      chainId: instance.chainId,
      contracts: {
        [token]: {
          abi: streamAbiForTests,
          functions: {
            tokenOfContent: () => state.tokenOfContent,
            itemHashOf: () => {
              if (state.itemHashOf === undefined) throw new MockRevert("ERC721NonexistentToken", [state.tokenOfContent]);
              return state.itemHashOf;
            },
          },
        },
        [instance.addresses.packageRegistry]: {
          abi: packageRegistryAbi,
          functions: { isBarred: () => state.barred ?? false, releasedTo: () => state.releasedTo ?? 0n },
        },
      },
    });
  const read = (state: Parameters<typeof chain>[0]) => readContentState(chain(state), instance, { token, item, artistId });

  it("never minted: mintable", async () => {
    expect(await read({ tokenOfContent: 0n })).toEqual({ status: "unused", tokenId: null, sameItem: null, releasedTo: 0n, barred: false, mintable: true });
  });

  it("a live token: not mintable, and says whether it is this item", async () => {
    expect(await read({ tokenOfContent: 7n, itemHashOf: itemHash(protocol, item) })).toMatchObject({ status: "live", tokenId: 7n, sameItem: true, mintable: false });
    expect(await read({ tokenOfContent: 7n, itemHashOf: hash("99") })).toMatchObject({ status: "live", sameItem: false, mintable: false });
  });

  it("burned and not released: not mintable (the contract answers ContentUsed)", async () => {
    expect(await read({ tokenOfContent: 7n })).toEqual({ status: "burned", tokenId: 7n, sameItem: null, releasedTo: 0n, barred: false, mintable: false });
  });

  it("burned and released to this artist: mintable", async () => {
    expect(await read({ tokenOfContent: 7n, releasedTo: artistId })).toMatchObject({ status: "burned", releasedTo: artistId, mintable: true });
  });

  it("burned and released to another artist, or this item barred: not mintable", async () => {
    expect(await read({ tokenOfContent: 7n, releasedTo: artistId + 1n })).toMatchObject({ status: "burned", mintable: false });
    expect(await read({ tokenOfContent: 7n, releasedTo: artistId, barred: true })).toMatchObject({ status: "burned", barred: true, mintable: false });
  });
});
