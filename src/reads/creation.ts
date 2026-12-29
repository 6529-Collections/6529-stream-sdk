// SPDX-License-Identifier: Apache-2.0
import { bytesToHex, isAddressEqual, keccak256, toBytes, zeroAddress, type Address, type Client, type Hex } from "viem";
import { readContract, simulateContract } from "viem/actions";

import { INDEPENDENT_FORM, MAX_PROOF_DEPTH, PACKAGE_STATUS, PRODUCT } from "../constants.js";
import { encodeStreamMintRequest } from "../encoding.js";
import { FlowError } from "../errors.js";
import { accountsAbi } from "../generated/abis/Accounts.js";
import { contentStoreAbi } from "../generated/abis/ContentStore.js";
import { economicsResolverAbi } from "../generated/abis/EconomicsResolver.js";
import { independentStreamDeployerAbi } from "../generated/abis/IndependentStreamDeployer.js";
import { independentStreamEditions6529Abi } from "../generated/abis/IndependentStreamEditions6529.js";
import { independentStreamRegistryAbi } from "../generated/abis/IndependentStreamRegistry.js";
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
 * package, whether an item is minted already, what a listing records, whether a creator's
 * approval of an item is in force. They are reads; the actions call them, and a page can call
 * them to show the same facts.
 */

/** The test gate of an instance, or an error saying it has none. */
export function gateOf(instance: StreamInstance): Address {
  if (!instance.openGate) throw new FlowError("GATE_CLOSED", `Instance ${instance.name} has no open gate.`);
  return instance.openGate;
}

/**
 * Whether the test gate of an instance is open for `account` right now: it can create a
 * collection and its approval of a package is accepted.
 *
 * The network can close the gate at any time, so ask before a run that stores files.
 *
 * Both answers come from simulating the real calls, so they hold for the block read.
 *
 * Contract: [`SepoliaOpenGate.createCollection`,
 * `attestationOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/script/sepolia/SepoliaOpenGate.sol),
 * [`PackageRegistry.registerPackage`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol).
 * A test convenience: with the gate open nothing is curated.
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
        // Unnamed on purpose: the question is whether the real call would pass, and a call that
        // reverts would not, whatever the error.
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
 * Contract:
 * [`PackageRegistry.packageOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol).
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
 * The profile fields an acceptance by `account` must carry. If the wallet has an account, these
 * are the stored fields, which every later acceptance must repeat. Otherwise the answer is
 * null, and the caller decides the new account's fields.
 *
 * Contract: [`Accounts.artistIdOf`,
 * `artist`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/identity/Accounts.sol).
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
 * A creator's first unused move nonce, counting up from 0. Any unused number is valid; small
 * ones share storage words, which costs the least gas.
 *
 * Contract:
 * [`PackageRegistry.isMoveNonceUsed`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol).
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

/** The error a token contract answers for a token that does not exist: never minted, or burned. */
const NONEXISTENT_TOKEN = "ERC721NonexistentToken";

/**
 * The token already minted from `item` on `token`, or null.
 *
 * A token contract mints a content hash once, so finding the primary file's hash minted is
 * not enough to know it is this work: another creator, collection or record makes another
 * item. The minted token's item hash must be this item's, or the content is taken.
 *
 * A burned token still holds its content hash, and the contract accepts the content again
 * once the network released it. A burned token therefore answers null here: whether the
 * content can be minted again is the contract's decision when the sale starts
 * (`readContentState` reads that decision beforehand).
 *
 * Contract: [`Stream6529.tokenOfContent`,
 * `itemHashOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamBase.sol).
 *
 * @throws FlowError `CONTENT_ALREADY_MINTED` when the content is minted as another item.
 * @throws the read's own error when `itemHashOf` fails in any other way than the token's
 * `ERC721NonexistentToken`: only that error says the token was burned.
 */
export async function readMintedToken(client: Client, instance: StreamInstance, token: Address, item: PackageItem): Promise<bigint | null> {
  await assertInstanceChain(client, instance);
  const onToken = { address: token, abi: stream6529Abi } as const;
  const minted = await readContract(client, { ...onToken, functionName: "tokenOfContent", args: [item.contentHash] });
  if (minted === 0n) return null;
  // The content names a token, so it was minted. `itemHashOf` reverts with the token's
  // nonexistent-token error once that token is burned; no other failure says so.
  const mintedItem = await orOnRevert(readContract(client, { ...onToken, functionName: "itemHashOf", args: [minted] }), null, NONEXISTENT_TOKEN);
  if (mintedItem === null) return null;
  if (mintedItem !== itemHash(instance.protocol, item)) {
    throw new FlowError("CONTENT_ALREADY_MINTED", `This primary file is already token ${minted} of ${token}, minted from another item.`, {
      contractError: "ContentAlreadyMinted",
    });
  }
  return minted;
}

/** Whether a content hash can be minted on a token contract, and why not. */
export interface ContentState {
  /**
   * - `"unused"`: never minted on this token contract.
   * - `"live"`: minted, and its token exists. The content cannot be minted again.
   * - `"burned"`: minted, and its token was burned. The content mints again only once the
   *   network has released it (`releasedTo`), and never from the burned item (`barred`).
   */
  readonly status: "unused" | "live" | "burned";
  /** The token the content hash names (`tokenOfContent`), live or burned; null when unused. */
  readonly tokenId: bigint | null;
  /** For `"live"`: whether that token was minted from this same item. Null otherwise. */
  readonly sameItem: boolean | null;
  /**
   * For `"burned"`: the creator ID the network released the content to, or 0 when it has not
   * been released (or the release was used up by a new mint). 0 otherwise.
   */
  readonly releasedTo: bigint;
  /** Whether this item is barred for good: it is the item of a burned token whose content was released. */
  readonly barred: boolean;
  /**
   * Whether the contracts would accept this item's content now for the lead creator
   * `artistId`: unused, or burned, released to that creator, and not barred. False for a live
   * token, also when it is this item's own (it is minted already: see `sameItem`).
   */
  readonly mintable: boolean;
}

/**
 * Whether an item's content can be minted on `token` for the lead creator `artistId`, with the
 * reason when it cannot.
 *
 * This is the contracts' own rule after a burn, read from their views. A burned work's content
 * stays unmintable until the network releases it for that burned token. It then mints only for
 * the creator the release names, and never from the burned item.
 *
 * `readMintedToken` answers the simpler question "is this item minted already"; it reports a
 * burned token as not minted and leaves the rest to the start. Use this read to tell the
 * creator before anything is signed.
 *
 * Contract: [`Stream6529.tokenOfContent`,
 * `itemHashOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamBase.sol)
 * (`mint`, `burn`); `releasedTo` and `isBarred` of
 * [`PackageRegistry`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol)
 * for the curated token and of
 * [`IndependentStreamRegistry`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamRegistry.sol)
 * for a creator's own contract (their `_checkContent`).
 *
 * @throws the read's own error when `itemHashOf` fails in any other way than the token's
 * `ERC721NonexistentToken`: only that error says the token was burned.
 */
export async function readContentState(
  client: Client,
  instance: StreamInstance,
  args: { readonly token: Address; readonly item: PackageItem; readonly artistId: bigint }
): Promise<ContentState> {
  await assertInstanceChain(client, instance);
  const onToken = { address: args.token, abi: stream6529Abi } as const;
  const hash = itemHash(instance.protocol, args.item);
  // The two mint policies answer the same two views.
  const policy = {
    address: isAddressEqual(args.token, instance.addresses.stream) ? instance.addresses.packageRegistry : instance.addresses.independentRegistry,
    abi: packageRegistryAbi,
  } as const;
  const [tokenId, barred] = await Promise.all([
    readContract(client, { ...onToken, functionName: "tokenOfContent", args: [args.item.contentHash] }),
    readContract(client, { ...policy, functionName: "isBarred", args: [hash] }),
  ]);
  if (tokenId === 0n) return { status: "unused", tokenId: null, sameItem: null, releasedTo: 0n, barred, mintable: !barred };
  // The content names a token, so it was minted. `itemHashOf` reverts with the token's
  // nonexistent-token error once that token is burned; no other failure says so.
  const mintedItem = await orOnRevert(readContract(client, { ...onToken, functionName: "itemHashOf", args: [tokenId] }), null, NONEXISTENT_TOKEN);
  if (mintedItem !== null) return { status: "live", tokenId, sameItem: mintedItem === hash, releasedTo: 0n, barred, mintable: false };
  const releasedTo = await readContract(client, { ...policy, functionName: "releasedTo", args: [args.token, args.item.contentHash] });
  return { status: "burned", tokenId, sameItem: null, releasedTo, barred, mintable: releasedTo !== 0n && releasedTo === args.artistId && !barred };
}

/** What the registry answers for an item it would accept. */
export interface ItemPreview {
  readonly itemHash: Hex;
  /**
   * The lead creator's ID: its account's, or, while it has no account, the ID its first
   * acceptance gives it (its own address as a number).
   */
  readonly artistId: bigint | null;
  /** The vault the creator portion of the first sale goes to, and the royalty vault. */
  readonly seller: Address | null;
  readonly royaltyReceiver: Address | null;
  /** The royalty rate the work gets, out of 100,000. */
  readonly royaltyRate: number | null;
  /**
   * True: the registry itself was asked and accepted the item. (An earlier instance could not
   * be asked before the lead creator's first acceptance, and this was then false.)
   */
  readonly checkedOnChain: boolean;
}

/**
 * Checks a curated item before anyone signs for it.
 *
 * An item that breaks a rule is approved and accepted all the same. The registry refuses it
 * only when the sale starts, with no reason given, and by then the first acceptance has created
 * each new party's account and stored its profile.
 *
 * First the rules that need no chain, each named (`itemProblems`). Then the registry's own dry
 * run, which runs every item check the start runs, with the same errors. Those checks are the
 * item rules, the party and payee rules, the license against the instance's CC0 text, and that
 * the economics give usable terms. It answers before any party has accepted: a party without an
 * account counts as the creator its first acceptance makes it.
 *
 * The start itself checks five things the dry run leaves out: that the root is approved, that
 * every party has accepted, the item's proof (checked here), the media files, and whether the
 * content was minted before (`readMintedToken` answers that).
 *
 * The proof is checked as the start checks it: it leads to the root, and it has at most
 * `MAX_PROOF_DEPTH` (32) nodes. The registry refuses a longer proof with `ItemNotInPackage`
 * even when its arithmetic is right.
 *
 * Contract:
 * [`PackageRegistry.preview`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol).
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
  // The registry's dry run does not look at the proof, so its bound is applied here.
  if (args.proof.length > MAX_PROOF_DEPTH) {
    throw new FlowError("INVALID_INPUT", `The proof has ${args.proof.length} nodes, and the package registry takes at most ${MAX_PROOF_DEPTH}: it would refuse the start (ItemNotInPackage).`, {
      contractError: "ItemNotInPackage",
    });
  }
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
    // Unnamed on purpose: whatever the registry reverts with, it refuses the item. The name is reported.
    if (!isContractRevert(error)) throw error;
    const name = revertName(error);
    throw new FlowError("INVALID_INPUT", `The package registry refuses this item${name ? ` (${name})` : ""}. Nobody should sign for it as it is.`, { cause: error });
  }
}

/** What a listing records, for showing to the creator before they sign. */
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
 * What listing `token` records: which template deployed it, its partner, and the network
 * share the listing fixes. Show `feeShare` to the creator: the consent they sign names it.
 *
 * Contract:
 * [`IndependentStreamDeployer.deployed`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamDeployer.sol),
 * [`IndependentStreamEditions6529.stream`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamEditions6529.sol),
 * [`EconomicsResolver.economics`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/EconomicsResolver.sol).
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

/** A creator's approval of one item for their own 1/1 contract, as the registry holds it. */
export interface IndependentApproval {
  /** A wallet of the creator's account approved the item, and the approval was not withdrawn. */
  readonly approved: boolean;
  /** The item was minted: an item mints once. */
  readonly used: boolean;
  /** The royalty rate a work of the item gets, out of 100,000; 0 while the item is not approved. */
  readonly royaltyRate: number;
  /** The wallet that approved the item; null while the item is not approved. */
  readonly approver: Address | null;
  /**
   * True while a start can use the approval: the item is approved, not minted, and the
   * approver is still a wallet of the creator's account. False for an approval the registry no
   * longer uses, although `approved` is still true.
   */
  readonly inForce: boolean;
}

/**
 * The approval of one item for a creator's own 1/1 contract: whether it is approved, at which
 * royalty rate, by which wallet, and whether a start can still use it.
 *
 * The registry uses an approval only while the wallet that made it is a wallet of the
 * creator's account. The approval stops counting when another wallet replaces the account's
 * root, or when the approver is no longer consolidated with the root. `approved` stays true
 * then, and `inForce` turns false. Any wallet of the account can approve the item again.
 *
 * A start checks more than this read does: that the item is not barred (`readContentState`),
 * the item's own rules, the consents of the other parties, and that the creator's account can
 * act.
 *
 * Contract: [`IndependentStreamRegistry.itemOf`,
 * `listingOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamRegistry.sol)
 * and
 * [`Accounts.isWallet`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/identity/Accounts.sol).
 */
export async function readIndependentApproval(
  client: Client,
  instance: StreamInstance,
  args: { readonly token: Address; readonly itemHash: Hex }
): Promise<IndependentApproval> {
  await assertInstanceChain(client, instance);
  const registry = { address: instance.addresses.independentRegistry, abi: independentStreamRegistryAbi } as const;
  const [stored, listing] = await Promise.all([
    readContract(client, { ...registry, functionName: "itemOf", args: [args.token, args.itemHash] }),
    readContract(client, { ...registry, functionName: "listingOf", args: [args.token] }),
  ]);
  // `isWallet` answers false for a wallet that does not act for the account. A revert is a
  // failed read, and is thrown.
  const inForce =
    stored.approved && !stored.used
      ? await readContract(client, { address: instance.addresses.accounts, abi: accountsAbi, functionName: "isWallet", args: [listing.artistId, stored.approver] })
      : false;
  return { approved: stored.approved, used: stored.used, royaltyRate: stored.royaltyRate, approver: stored.approved ? stored.approver : null, inForce };
}

/**
 * Whether a file is registered in the content store.
 *
 * Contract:
 * [`ContentStore.fileInfo`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/content/ContentStore.sol),
 * which reverts with `ContentFileUnknown` for an unknown file. Any other failure of the read is
 * thrown.
 */
export async function isFileRegistered(client: Client, instance: StreamInstance, fileId: Hex): Promise<boolean> {
  await assertInstanceChain(client, instance);
  const info = await orOnRevert(
    readContract(client, { address: instance.addresses.contentStore, abi: contentStoreAbi, functionName: "fileInfo", args: [fileId] }),
    null,
    "ContentFileUnknown"
  );
  return info !== null;
}
