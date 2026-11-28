// SPDX-License-Identifier: Apache-2.0
import { bytesToHex,  keccak256, toBytes, zeroAddress, type Address, type Client, type Hex } from "viem";
import { readContract, simulateContract } from "viem/actions";

import { INDEPENDENT_FORM, PACKAGE_STATUS, PRODUCT } from "../constants.js";
import { encodeStreamMintRequest } from "../encoding.js";
import { FlowError } from "../errors.js";
import { accountsAbi } from "../generated/abis/Accounts.js";
import { contentStoreAbi } from "../generated/abis/ContentStore.js";
import { economicsResolverAbi } from "../generated/abis/EconomicsResolver.js";
import { independentStreamDeployerAbi } from "../generated/abis/IndependentStreamDeployer.js";
import { independentStreamEditions6529Abi } from "../generated/abis/IndependentStreamEditions6529.js";
import { packageRegistryAbi } from "../generated/abis/PackageRegistry.js";
import { sepoliaOpenGateAbi } from "../generated/abis/SepoliaOpenGate.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { itemHash } from "../hashing/items.js";
import { isPackageItem } from "../hashing/packages.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { itemProblems } from "../items.js";
import type { PackageItem } from "../types.js";
import { readArtistId } from "./accounts.js";
import { isContractRevert, orOnRevert, revertName } from "./chain.js";

/**
 * What a creation flow reads before it acts: whether the test gate is open, the state of a
 * package, whether an item is minted already, what a listing will record. They are reads; the
 * actions call them, and a page can call them to show the same facts.
 */

/** The test gate of an instance, or an error saying it has none. */
export function gateOf(instance: StreamInstance): Address {
  if (!instance.openGate) throw new FlowError("GATE_CLOSED", `Instance ${instance.name} has no open gate.`);
  return instance.openGate;
}

/**
 * Whether the test gate of an instance is open for `account` right now: it can create a
 * collection and its approval of a package is accepted. The network can close the gate at any
 * time, so ask before a run that stores files.
 *
 * Both answers come from simulating the real calls, so they hold for the block read.
 *
 * Contract: [`SepoliaOpenGate.createCollection`, `attestationOf`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/script/sepolia/SepoliaOpenGate.sol),
 * [`PackageRegistry.registerPackage`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/curation/PackageRegistry.sol).
 * A TEST CONVENIENCE: with the gate open nothing is curated.
 */
export async function readGate(client: Client, instance: StreamInstance, account: Address): Promise<{ collections: boolean; packages: boolean }> {
  await assertInstanceChain(client, instance);
  const gate = gateOf(instance);
  // A fresh random root each time: nobody can have registered it, which would make the probe revert.
  const probeRoot = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const [evidenceHash, attestation] = await readContract(client, {
    address: gate,
    abi: sepoliaOpenGateAbi,
    functionName: "attestationOf",
    args: [probeRoot],
  });
  const passes = (simulation: Promise<unknown>) =>
    simulation.then(
      () => true,
      (error: unknown) => {
        if (isContractRevert(error)) return false;
        throw error;
      }
    );
  const [collections, packages] = await Promise.all([
    passes(
      simulateContract(client, {
        address: gate,
        abi: sepoliaOpenGateAbi,
        functionName: "createCollection",
        args: ["gate check", keccak256(toBytes("gate check"))],
        account,
      })
    ),
    passes(
      simulateContract(client, {
        address: instance.addresses.packageRegistry,
        abi: packageRegistryAbi,
        functionName: "registerPackage",
        args: [probeRoot, evidenceHash, attestation],
        account,
      })
    ),
  ]);
  return { collections, packages };
}

/**
 * The state of a package root in the registry: not registered, approved, or revoked (also
 * when its signer's approvals were stopped).
 *
 * Contract: [`PackageRegistry.packageOf`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/curation/PackageRegistry.sol).
 */
export async function readPackageStatus(client: Client, instance: StreamInstance, packageRoot: Hex): Promise<"none" | "approved" | "revoked"> {
  await assertInstanceChain(client, instance);
  const [status] = await readContract(client, {
    address: instance.addresses.packageRegistry,
    abi: packageRegistryAbi,
    functionName: "packageOf",
    args: [packageRoot],
  });
  if (status === PACKAGE_STATUS.NONE) return "none";
  return status === PACKAGE_STATUS.APPROVED ? "approved" : "revoked";
}

/**
 * The profile fields an acceptance by `account` must carry: the stored ones if the wallet has
 * an account (every later acceptance must repeat them), otherwise null, and the caller decides
 * what the new account's fields are.
 *
 * Contract: [`Accounts.artistIdOf`, `artist`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/identity/Accounts.sol).
 */
export async function readStoredProfile(
  client: Client,
  instance: StreamInstance,
  account: Address
): Promise<{ profileId: Hex; profileDocHash: Hex } | null> {
  const { artistId, exists } = await readArtistId(client, instance, account);
  if (!exists) return null;
  const [identity] = await readContract(client, {
    address: instance.addresses.accounts,
    abi: accountsAbi,
    functionName: "artist",
    args: [artistId],
  });
  return { profileId: identity.profileId, profileDocHash: identity.profileDocHash };
}

/**
 * An artist's first unused move nonce, counting up from 0. Any unused number is valid; small
 * ones share storage words, which costs the least gas.
 *
 * Contract: [`PackageRegistry.isMoveNonceUsed`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/curation/PackageRegistry.sol).
 *
 * @throws FlowError `NO_MOVE_NONCE` when the first `limit` (default 1,024) are all used.
 */
export async function readNextMoveNonce(client: Client, instance: StreamInstance, artistId: bigint, limit = 1_024): Promise<bigint> {
  await assertInstanceChain(client, instance);
  const batch = 32;
  for (let start = 0; start < limit; start += batch) {
    const nonces = Array.from({ length: Math.min(batch, limit - start) }, (_, index) => BigInt(start + index));
    const used = await Promise.all(
      nonces.map((nonce) =>
        readContract(client, {
          address: instance.addresses.packageRegistry,
          abi: packageRegistryAbi,
          functionName: "isMoveNonceUsed",
          args: [artistId, nonce],
        })
      )
    );
    const free = nonces[used.indexOf(false)];
    if (free !== undefined) return free;
  }
  throw new FlowError("NO_MOVE_NONCE", `Artist ${artistId} has no unused move nonce below ${limit}.`);
}

/**
 * The token already minted from `item` on `token`, or null.
 *
 * A token contract mints a content hash once, so finding the primary file's hash minted is
 * not enough to know it is this work: another artist, collection or record makes another
 * item. The minted token's item hash must be this item's, or the content is taken.
 *
 * A burned token still holds its content hash, and the contract accepts the content again
 * once the network released it. A burned token therefore answers null here: whether the
 * content may be minted again is the contract's decision when the sale starts.
 *
 * Contract: [`Stream6529.tokenOfContent`, `itemHashOf`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/core/StreamBase.sol).
 *
 * @throws FlowError `CONTENT_ALREADY_MINTED` when the content is minted as another item.
 */
export async function readMintedToken(client: Client, instance: StreamInstance, token: Address, item: PackageItem): Promise<bigint | null> {
  await assertInstanceChain(client, instance);
  const onToken = { address: token, abi: stream6529Abi } as const;
  const minted = await readContract(client, { ...onToken, functionName: "tokenOfContent", args: [item.contentHash] });
  if (minted === 0n) return null;
  // `itemHashOf` reverts for a token that was burned.
  const mintedItem = await orOnRevert(readContract(client, { ...onToken, functionName: "itemHashOf", args: [minted] }), null);
  if (mintedItem === null) return null;
  if (mintedItem !== itemHash(instance.protocol, item)) {
    throw new FlowError("CONTENT_ALREADY_MINTED", `This primary file is already token ${minted} of ${token}, minted from another item.`);
  }
  return minted;
}

/** What the registry answers for an item it would accept. */
export interface ItemPreview {
  readonly itemHash: Hex;
  /** The lead artist's account, when it exists already; null before its first acceptance. */
  readonly artistId: bigint | null;
  /** The vault the artist portion of the first sale will go to, and the royalty vault. */
  readonly seller: Address | null;
  readonly royaltyReceiver: Address | null;
  /** The royalty rate the work will get, out of 100,000. */
  readonly royaltyRate: number | null;
  /**
   * True when the registry itself was asked and accepted the item. False when it could not be
   * asked yet (the lead artist has no account until its first acceptance): then only the
   * local rules were checked.
   */
  readonly checkedOnChain: boolean;
}

/**
 * Checks a curated item before anyone signs for it. An item that breaks a rule is approved
 * and accepted all the same and only refused when the sale starts, with no reason given; by
 * then the first acceptance has stored each new party's profile for good.
 *
 * First the rules that need no chain, each named (`itemProblems`). Then the registry's own
 * dry run, which also checks the payee list against the vault rules, the license against the
 * instance's CC0 text, and that the economics give usable terms. The registry cannot be asked
 * before the lead artist has an account (it answers `InvalidLeadArtist`); the result then
 * says so. The dry run does not check that every party has accepted, nor the item's proof
 * (checked here), nor the media files: the start itself checks those.
 *
 * Contract: [`PackageRegistry.preview`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/curation/PackageRegistry.sol).
 *
 * @throws FlowError `INVALID_INPUT`, naming the broken rule or the registry's error.
 */
export async function previewCuratedItem(
  client: Client,
  instance: StreamInstance,
  args: { readonly packageRoot: Hex; readonly item: PackageItem; readonly proof: readonly Hex[] }
): Promise<ItemPreview> {
  await assertInstanceChain(client, instance);
  const problems = itemProblems(args.item);
  if (problems.length > 0) {
    throw new FlowError("INVALID_INPUT", `The item breaks ${problems.length === 1 ? "a rule" : "rules"} of the package registry: ${problems.map((problem) => `${problem.message} (${problem.rule})`).join(" ")}`);
  }
  const hash = itemHash(instance.protocol, args.item);
  if (!isPackageItem(args.proof, args.packageRoot, hash)) {
    throw new FlowError("INVALID_INPUT", "The item is not in the package: the proof does not lead to the root.");
  }
  // The dry run decodes a whole start request; the move is not looked at.
  const request = encodeStreamMintRequest({ ...args, move: { nonce: 0n, deadline: 0n, signature: "0x" } });
  try {
    const [facts] = await readContract(client, {
      address: instance.addresses.packageRegistry,
      abi: packageRegistryAbi,
      functionName: "preview",
      args: [instance.addresses.stream, request],
    });
    return { itemHash: hash, artistId: facts.artistId, seller: facts.seller, royaltyReceiver: facts.royaltyReceiver, royaltyRate: facts.royaltyRate, checkedOnChain: true };
  } catch (error) {
    if (!isContractRevert(error)) throw error;
    const name = revertName(error);
    // Every item rule is checked before the lead artist is looked up, so this answer means the item passed them.
    if (name === "InvalidLeadArtist") return { itemHash: hash, artistId: null, seller: null, royaltyReceiver: null, royaltyRate: null, checkedOnChain: false };
    throw new FlowError("INVALID_INPUT", `The package registry refuses this item${name ? ` (${name})` : ""}. Nobody should sign for it as it is.`);
  }
}

/** What a listing will record, for showing to the artist before they sign. */
export interface ListingPlan {
  readonly token: Address;
  /** `INDEPENDENT_FORM`: 0 a 1/1 contract, 1 an editions contract. */
  readonly form: number;
  /** The deployer that recorded the contract. */
  readonly deployer: Address;
  /** For an editions contract, its 1/1 contract; otherwise the zero address. */
  readonly partner: Address;
  /** The network's share of sales and royalties, out of 100,000: recorded at listing, only ever lowered. */
  readonly feeShare: number;
}

/**
 * What listing `token` will record: which template deployed it, its partner, and the network
 * share the listing fixes. Show `feeShare` to the artist: the consent they sign names it.
 *
 * Contract: [`IndependentStreamDeployer.deployed`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/independent/IndependentStreamDeployer.sol),
 * [`IndependentStreamEditions6529.stream`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/independent/IndependentStreamEditions6529.sol),
 * [`EconomicsResolver.economics`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/economics/EconomicsResolver.sol).
 */
export async function readListingPlan(client: Client, instance: StreamInstance, token: Address): Promise<ListingPlan> {
  await assertInstanceChain(client, instance);
  const recordedBy = (deployer: Address) =>
    readContract(client, { address: deployer, abi: independentStreamDeployerAbi, functionName: "deployed", args: [token] });
  const [is721, isEditions, economics] = await Promise.all([
    recordedBy(instance.addresses.independent721Deployer),
    recordedBy(instance.addresses.independentEditionsDeployer),
    readContract(client, {
      address: instance.addresses.economics,
      abi: economicsResolverAbi,
      functionName: "economics",
      args: [PRODUCT.INDEPENDENT],
    }),
  ]);
  if (is721 === isEditions) {
    throw new FlowError("INVALID_INPUT", `${token} was not deployed by this instance's Independent Stream deployers.`);
  }
  if (is721) {
    return { token, form: INDEPENDENT_FORM.ERC721, deployer: instance.addresses.independent721Deployer, partner: zeroAddress, feeShare: economics.feeShare };
  }
  const partner = await readContract(client, { address: token, abi: independentStreamEditions6529Abi, functionName: "stream" });
  return { token, form: INDEPENDENT_FORM.ERC1155, deployer: instance.addresses.independentEditionsDeployer, partner, feeShare: economics.feeShare };
}

/**
 * Whether a file is registered in the content store.
 *
 * Contract: [`ContentStore.fileInfo`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/content/ContentStore.sol),
 * which reverts for an unknown file.
 */
export async function isFileRegistered(client: Client, instance: StreamInstance, fileId: Hex): Promise<boolean> {
  await assertInstanceChain(client, instance);
  const info = await orOnRevert(
    readContract(client, { address: instance.addresses.contentStore, abi: contentStoreAbi, functionName: "fileInfo", args: [fileId] }),
    null
  );
  return info !== null;
}
