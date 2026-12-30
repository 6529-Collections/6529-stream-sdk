// SPDX-License-Identifier: Apache-2.0
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, parseSignature, serializeCompactSignature, serializeSignature, signatureToCompactSignature, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { simulateContract } from "viem/actions";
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
  isContractRevert,
  isEcdsaSignature,
  isSignedBy,
  isStreamSdkError,
  itemHash,
  newArtistId,
  readContentState,
  recoverTypedDataSigner,
  revertName,
  signingDomains,
  streamAbiForTests,
} from "./helpers/exports.js";
import { instance, vectors } from "./helpers/instance.js";
import { MockBareRevert, MockRevert, mockChain } from "./helpers/mockChain.js";
import * as abis from "../src/generated/abis/index.js";
import { independentStream6529Abi } from "../src/generated/abis/IndependentStream6529.js";
import { packageRegistryAbi } from "../src/generated/abis/PackageRegistry.js";
import { stream6529Abi } from "../src/generated/abis/Stream6529.js";
import { streamDirectory6529Abi } from "../src/generated/abis/StreamDirectory6529.js";
import { streamTermsAbi } from "../src/generated/abis/StreamTerms.js";
import { workRulesAbi } from "../src/generated/abis/WorkRules.js";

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

  it("the ABIs name the two errors the code of sepolia-r12 added, so a revert with one is described by name", async () => {
    // Code before sepolia-r12 has neither error: with its ABIs the mock chain could not encode
    // them, and viem could not decode them.
    const token = instance.addresses.stream;
    const rules = instance.addresses.workRules;
    const terms = instance.addresses.streamTerms;
    const client = mockChain({
      chainId: instance.chainId,
      contracts: {
        [rules]: {
          abi: workRulesAbi,
          functions: {
            finalize: () => {
              throw new MockRevert("NotRecordsModule", [token, rules]);
            },
          },
        },
        [terms]: {
          abi: streamTermsAbi,
          functions: {
            setRoyaltyRate: () => {
              throw new MockRevert("IndependentStreamModuleMissing", [token]);
            },
          },
        },
      },
    });
    const finalize: unknown = await simulateContract(client, { address: rules, abi: workRulesAbi, functionName: "finalize", args: [token, 1n, hash("aa")], account: signer.address }).catch(
      (caught: unknown) => caught
    );
    expect(describeError(finalize)).toEqual({ code: null, contractError: "NotRecordsModule", contractArgs: [token, rules], userRejected: false });
    expect(isContractRevert(finalize, "NotRecordsModule")).toBe(true);
    const setRate: unknown = await simulateContract(client, { address: terms, abi: streamTermsAbi, functionName: "setRoyaltyRate", args: [token, 1n, 5_000], account: signer.address }).catch(
      (caught: unknown) => caught
    );
    expect(describeError(setRate)).toEqual({ code: null, contractError: "IndependentStreamModuleMissing", contractArgs: [token], userRejected: false });
  });

  it("the ABIs name the five errors the code of sepolia-r13 added, so a revert with one is described by name", async () => {
    // The library carries the ABIs of its newest instance. Earlier code has none of the five.
    const token = instance.addresses.stream;
    const directory = instance.addresses.streamDirectory;
    const terms = instance.addresses.streamTerms;
    const own = vectors.independent.token as Address;
    let termsError: "NoEdition" | "RoyaltyRateNotLocked" = "NoEdition";
    const client = mockChain({
      chainId: instance.chainId,
      contracts: {
        [directory]: {
          abi: streamDirectory6529Abi,
          functions: {
            setUnclaimedPeriod: () => {
              throw new MockRevert("UnclaimedPeriodTooShort", [86_400, 2_592_000]);
            },
          },
        },
        [terms]: {
          abi: streamTermsAbi,
          functions: {
            lockEditionRoyaltyRate: () => {
              throw new MockRevert(termsError, [token, 7n]);
            },
          },
        },
        [token]: {
          abi: stream6529Abi,
          functions: {
            createCollection: () => {
              throw new MockRevert("CollectionNameTooLong", [129n]);
            },
          },
        },
        [own]: {
          abi: independentStream6529Abi,
          functions: {
            activateModule: () => {
              throw new MockRevert("AnnouncerNotArtist", [signer.address]);
            },
          },
        },
      },
    });
    const caught = (call: Promise<unknown>): Promise<unknown> => call.catch((error: unknown) => error);
    const named = (contractError: string, contractArgs: readonly unknown[]) => ({ code: null, contractError, contractArgs, userRejected: false });
    const account = signer.address;
    expect(describeError(await caught(simulateContract(client, { address: directory, abi: streamDirectory6529Abi, functionName: "setUnclaimedPeriod", args: [86_400], account })))).toEqual(
      named("UnclaimedPeriodTooShort", [86_400, 2_592_000])
    );
    const lock = () => caught(simulateContract(client, { address: terms, abi: streamTermsAbi, functionName: "lockEditionRoyaltyRate", args: [token, 7n], account }));
    expect(describeError(await lock())).toEqual(named("NoEdition", [token, 7n]));
    termsError = "RoyaltyRateNotLocked";
    const notLocked = await lock();
    expect(describeError(notLocked)).toEqual(named("RoyaltyRateNotLocked", [token, 7n]));
    expect(isContractRevert(notLocked, "RoyaltyRateNotLocked")).toBe(true);
    expect(describeError(await caught(simulateContract(client, { address: token, abi: stream6529Abi, functionName: "createCollection", args: ["x".repeat(129), hash("aa")], account })))).toEqual(
      named("CollectionNameTooLong", [129n])
    );
    expect(describeError(await caught(simulateContract(client, { address: own, abi: independentStream6529Abi, functionName: "activateModule", args: [hash("bb")], account })))).toEqual(
      named("AnnouncerNotArtist", [account])
    );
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

  it("refuses v 0 or 1, the high-s twin, another length, non-hex and an odd digit count", async () => {
    const signature = await signed();
    const { yParity } = parseSignature(signature);
    const rawV = `${signature.slice(0, -2)}0${yParity}` as Hex;
    const compact = serializeCompactSignature(signatureToCompactSignature(parseSignature(signature)));
    expect(ecdsaSignatureProblem(rawV)).toMatch(/only 27 or 28/);
    expect(ecdsaSignatureProblem(highTwin(signature))).toMatch(/low form/);
    expect(ecdsaSignatureProblem("0x1234")).toMatch(/2 bytes/);
    expect(ecdsaSignatureProblem("0xzz")).toMatch(/not hex/);
    expect(await recoverTypedDataSigner(typedData, highTwin(signature))).toBeNull();
    expect(ecdsaSignatureProblem(compact.slice(0, -1) as Hex)).toMatch(/odd number of hex digits/);
    expect(await recoverTypedDataSigner(typedData, compact.slice(0, -1) as Hex)).toBeNull();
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
  const chain = (state: { tokenOfContent: bigint; itemHashOf?: Hex | Error; releasedTo?: bigint; barred?: boolean }) =>
    mockChain({
      chainId: instance.chainId,
      contracts: {
        [token]: {
          abi: streamAbiForTests,
          functions: {
            tokenOfContent: () => state.tokenOfContent,
            itemHashOf: () => {
              if (state.itemHashOf === undefined) throw new MockRevert("ERC721NonexistentToken", [state.tokenOfContent]);
              if (state.itemHashOf instanceof Error) throw state.itemHashOf;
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

  it("a read of the token that fails for another reason is no burn: the state is not known", async () => {
    // The node gives no revert data, or the token reverts with another error: neither is the
    // nonexistent-token error a burned token answers with.
    await expect(read({ tokenOfContent: 7n, itemHashOf: new MockBareRevert(), releasedTo: artistId })).rejects.toMatchObject({ name: "ContractFunctionExecutionError" });
    await expect(read({ tokenOfContent: 7n, itemHashOf: new MockRevert("InvalidMint") })).rejects.toMatchObject({ name: "ContractFunctionExecutionError" });
  });

  it("burned and released to this artist: mintable", async () => {
    expect(await read({ tokenOfContent: 7n, releasedTo: artistId })).toMatchObject({ status: "burned", releasedTo: artistId, mintable: true });
  });

  it("burned and released to another artist, or this item barred: not mintable", async () => {
    expect(await read({ tokenOfContent: 7n, releasedTo: artistId + 1n })).toMatchObject({ status: "burned", mintable: false });
    expect(await read({ tokenOfContent: 7n, releasedTo: artistId, barred: true })).toMatchObject({ status: "burned", barred: true, mintable: false });
  });
});
