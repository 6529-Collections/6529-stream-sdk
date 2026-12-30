// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual,  parseEventLogs,  zeroAddress, type Address,  type Hex } from "viem";
import { readContract, simulateContract } from "viem/actions";

import { encodeCuratedEditionOpen, encodeStreamMintRequest } from "../encoding.js";
import { FlowError } from "../errors.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
import { packageRegistryAbi } from "../generated/abis/PackageRegistry.js";
import { saleStarterAbi } from "../generated/abis/SaleStarter.js";
import { sepoliaOpenGateAbi } from "../generated/abis/SepoliaOpenGate.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { streamWorkFacts6529Abi } from "../generated/abis/StreamWorkFacts6529.js";
import { uniformEditionAuctionAbi } from "../generated/abis/UniformEditionAuction.js";
import { saleId as saleIdOf } from "../hashing/ids.js";
import { vaultAddress } from "../hashing/vault.js";
import { type StreamInstance } from "../instance.js";
import { assertMediaList } from "../media.js";
import { assertPrimaryTermsSupported } from "../primaryTerms.js";
import { readIsWallet } from "../reads/accounts.js";
import { gateOf, previewCuratedItem, readMintedToken, readNextMoveNonce, readPackageStatus, readStoredProfile } from "../reads/creation.js";
import { chainDeadline, isContractRevert, orOnRevert } from "../reads/chain.js";
import { moveToStreamTypedData, packageAcceptanceTypedData, signingDomains, walletProof } from "../signing/messages.js";
import type { MediaFile, PackageItem, PartyAcceptance } from "../types.js";
import { accountOf, assertReady, send, sign, type Sent, type StreamClients } from "./shared.js";

/** How long a signature made by these actions is valid, on the chain's clock, unless said otherwise. */
const DEFAULT_SIGNATURE_LIFETIME = 3_600;


/**
 * Creates a collection of the curated Stream contract through the test gate. Anyone can; a
 * collection has no owner, and any later item can name it.
 *
 * `metadataHash` is the hash of the collection's metadata document. No contract reads it.
 *
 * Contract:
 * [`SepoliaOpenGate.createCollection`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/script/sepolia/SepoliaOpenGate.sol),
 * which forwards to `Stream6529.createCollection`. On an instance without a gate only the
 * platform role can create collections.
 */
export async function createCollectionThroughGate(
  clients: StreamClients,
  instance: StreamInstance,
  collection: { readonly name: string; readonly metadataHash: Hex }
): Promise<Sent & { collectionId: bigint }> {
  const sent = await send(clients, instance, {
    address: gateOf(instance),
    abi: sepoliaOpenGateAbi,
    functionName: "createCollection",
    args: [collection.name, collection.metadataHash],
  });
  const created = parseEventLogs({ abi: stream6529Abi, logs: sent.receipt.logs, eventName: "CollectionCreated" }).find((log) =>
    isAddressEqual(log.address, instance.addresses.stream)
  );
  if (!created) throw new FlowError("MISSING_EVENT", "The transaction emitted no CollectionCreated from the Stream contract.");
  return { ...sent, collectionId: created.args.collectionId };
}

/**
 * Registers a package root with the test gate's approval, so no curation signer is needed.
 * Anyone can send it. A root registers once: when it is approved already, nothing is sent.
 *
 * The root does not reveal its items. Check each item with `assertPrimaryTermsSupported` before registering a root that contains signed primary terms.
 *
 * Contract:
 * [`SepoliaOpenGate.attestationOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/script/sepolia/SepoliaOpenGate.sol)
 * supplies the evidence hash and the attestation, passed unchanged to
 * [`PackageRegistry.registerPackage`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol).
 * On an instance without a gate, the attestation is `abi.encode(signer, signature)` of a
 * curation signer's `PackageApproval` (`packageApprovalTypedData`).
 *
 * @returns the transaction, or null when the package was approved already.
 * @throws FlowError `PACKAGE_REVOKED` when the root was revoked.
 */
export async function registerPackageThroughGate(clients: StreamClients, instance: StreamInstance, packageRoot: Hex): Promise<Sent | null> {
  await assertReady(clients, instance);
  const approved = async (): Promise<boolean> => {
    const status = await readPackageStatus(clients.public, instance, packageRoot);
    if (status === "revoked") throw new FlowError("PACKAGE_REVOKED", `Package ${packageRoot} was revoked.`);
    return status === "approved";
  };
  if (await approved()) return null;
  const [evidenceHash, attestation] = await readContract(clients.public, {
    address: gateOf(instance),
    abi: sepoliaOpenGateAbi,
    functionName: "attestationOf",
    args: [packageRoot],
  });
  try {
    return await send(clients, instance, {
      address: instance.addresses.packageRegistry,
      abi: packageRegistryAbi,
      functionName: "registerPackage",
      args: [packageRoot, evidenceHash, attestation],
    });
  } catch (error) {
    // Someone registered the same root in between: done, if it is approved.
    if (isContractRevert(error, "PackageExists") && (await approved())) return null;
    throw error;
  }
}

/**
 * The wallet accepts a package root as one of its parties: it signs a `PackageAcceptance` and
 * sends it. A wallet's first acceptance creates its account. Every party of every item must
 * accept before an item can be minted.
 *
 * Pass `items`, the package's items this wallet is a party of. Each is checked against the
 * registry's rules before the wallet is asked to sign, because a broken item is otherwise found
 * only when its sale starts.
 *
 * `profile` is the wallet's 6529 profile ID and the hash of its profile document. A wallet's
 * first acceptance stores them on its new account. An acceptance by a wallet that has an
 * account must repeat the fields stored there, so those are signed, and they come from the RPC.
 *
 * The wallet signs these fields. When `profile` is given and the RPC answers other fields as
 * stored, nothing is signed: either the account's fields are not the ones the caller means, or
 * the RPC's answer is wrong. Pass `profile` whenever the fields are known. Without it, the
 * fields the RPC answers for an account are signed as they are.
 *
 * The deadline is `lifetimeSeconds` (default one hour) after the chain's latest block.
 *
 * Contract:
 * [`PackageRegistry.acceptPackage`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol);
 * message `PackageAcceptance` (`packageAcceptanceTypedData`).
 *
 * @returns the transaction, or null when the wallet had accepted this root already.
 * @throws FlowError `MISMATCH` when `profile` differs from the fields the RPC answers for the
 * wallet's account. The registry refuses such an acceptance with `ProfileMismatch`.
 * @throws FlowError `INVALID_INPUT` when the wallet has no account and no `profile` is given.
 */
export async function acceptPackage(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly packageRoot: Hex;
    /**
     * The items of the package this wallet is a party of, each with its proof. An acceptance
     * covers the whole root, and the wallet shows only that hash, so each item given is
     * checked first (`previewCuratedItem`) and nothing is signed if one would be refused.
     * Pass the items to check support for signed primary terms before this wallet signs.
     */
    readonly items?: readonly { readonly item: PackageItem; readonly proof: readonly Hex[] }[];
    readonly profile?: { readonly profileId: Hex; readonly profileDocHash: Hex };
    readonly lifetimeSeconds?: number;
  }
): Promise<Sent | null> {
  for (const entry of args.items ?? []) assertPrimaryTermsSupported(instance, entry.item);
  const account = await assertReady(clients, instance);
  for (const entry of args.items ?? []) {
    await previewCuratedItem(clients.public, instance, { packageRoot: args.packageRoot, item: entry.item, proof: entry.proof });
  }
  const registry = { address: instance.addresses.packageRegistry, abi: packageRegistryAbi } as const;
  const accepted = await readContract(clients.public, { ...registry, functionName: "acceptedAs", args: [args.packageRoot, account] });
  if (accepted !== 0n) return null;
  const stored = await readStoredProfile(clients.public, instance, account);
  const sameHash = (one: Hex, other: Hex) => one.toLowerCase() === other.toLowerCase();
  if (stored && args.profile && !(sameHash(stored.profileId, args.profile.profileId) && sameHash(stored.profileDocHash, args.profile.profileDocHash))) {
    // The fields are signed, and the stored ones come from the RPC: they do not replace the ones the caller named.
    throw new FlowError(
      "MISMATCH",
      `The profile fields given differ from the ones the chain answers for the account of ${account}. Nothing was signed. An acceptance by a wallet that has an account must repeat the account's stored fields.`,
      { contractError: "ProfileMismatch" }
    );
  }
  const profile = stored ?? args.profile;
  if (!profile) {
    throw new FlowError("INVALID_INPUT", "This wallet has no account yet: pass the profile fields its first acceptance stores.");
  }
  const acceptance: PartyAcceptance = {
    account,
    profileId: profile.profileId,
    profileDocHash: profile.profileDocHash,
    deadline: await chainDeadline(clients.public, args.lifetimeSeconds ?? DEFAULT_SIGNATURE_LIFETIME),
  };
  const signature = await sign(clients, packageAcceptanceTypedData(signingDomains(instance).packageRegistry, args.packageRoot, acceptance));
  return send(clients, instance, {
    ...registry,
    functionName: "acceptPackage",
    args: [args.packageRoot, acceptance, walletProof(account, signature)],
  });
}

/** A signed authorization to mint one item, ready for a start request. */
export interface SignedMove {
  readonly nonce: bigint;
  readonly deadline: bigint;
  /** `walletProof(wallet, signature)`. */
  readonly signature: Hex;
}

/**
 * The lead creator signs the move of one approved item to Stream. Whoever holds the result can
 * start the item's sale, once, until the deadline; the creator can cancel it before with
 * `PackageRegistry.revokeMove`.
 *
 * The item hash is computed here from the item given, and the item must be in the package
 * (`proof`). The lead creator must have accepted the package, and the wallet must act for the
 * account it accepted as: its root, or a wallet consolidated with it.
 *
 * To sign several moves before any is used, pass a different `nonce` for each: the default is
 * the first nonce unused on chain, which stays the same until a move is consumed.
 *
 * Contract: message `MoveToStream` (`moveToStreamTypedData`), checked by
 * [`PackageRegistry.authorize`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol).
 */
export async function signMove(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly packageRoot: Hex;
    readonly item: PackageItem;
    readonly proof: readonly Hex[];
    /** Default: the creator's first unused nonce. */
    readonly nonce?: bigint;
    /** Default: one hour. */
    readonly lifetimeSeconds?: number;
  }
): Promise<SignedMove> {
  assertPrimaryTermsSupported(instance, args.item);
  const account = await assertReady(clients, instance);
  // The local rules, the proof and the registry's own dry run, before the wallet is asked.
  const { itemHash: hash } = await previewCuratedItem(clients.public, instance, args);
  const lead = args.item.parties[0]?.account;
  if (!lead) throw new FlowError("INVALID_INPUT", "The item has no parties.");
  // The registry checks the move against the account the lead accepted the package as.
  const artistId = await readContract(clients.public, {
    address: instance.addresses.packageRegistry,
    abi: packageRegistryAbi,
    functionName: "acceptedAs",
    args: [args.packageRoot, lead],
  });
  if (artistId === 0n) {
    throw new FlowError("INVALID_INPUT", `The lead artist ${lead} has not accepted this package yet.`);
  }
  if (!(await readIsWallet(clients.public, instance, artistId, account))) {
    throw new FlowError("INVALID_INPUT", `Wallet ${account} does not act for the item's lead artist ${lead}.`);
  }
  const nonce = args.nonce ?? (await readNextMoveNonce(clients.public, instance, artistId));
  const deadline = await chainDeadline(clients.public, args.lifetimeSeconds ?? DEFAULT_SIGNATURE_LIFETIME);
  const signature = await sign(
    clients,
    moveToStreamTypedData(signingDomains(instance).packageRegistry, { packageRoot: args.packageRoot, itemHash: hash, nonce, deadline })
  );
  return { nonce, deadline, signature: walletProof(account, signature) };
}

/** The token a start minted, read from the receipt's `SaleStarted` log. */
export function startedTokenId(sent: Sent, instance: StreamInstance, token: Address): bigint {
  const started = parseEventLogs({ abi: englishAuctionAbi, logs: sent.receipt.logs, eventName: "SaleStarted" }).find(
    (log) => isAddressEqual(log.address, instance.addresses.englishAuction) && isAddressEqual(log.args.token, token)
  );
  if (!started) throw new FlowError("MISSING_EVENT", "The transaction emitted no SaleStarted for this token contract.");
  return started.args.tokenId;
}

/**
 * What the start of a curated work has left for later calls. `SaleStarter.start` creates the
 * work's vaults and opens its record. A start sent to the auction itself does none of that,
 * and anyone who has seen a start request can send it there.
 */
export interface StartedWorkSetup {
  /** The work's seller vault: the vault of the item's payees. */
  readonly sellerVault: Address;
  /**
   * Whether the ledger has created the seller vault. The sale's proceeds are paid to its
   * address all the same, and the first release creates it (`releaseFromVault`,
   * `createVault`).
   */
  readonly sellerVaultCreated: boolean;
  /** The work's royalty vault: its royalty receiver. Null when royalties go to the seller vault itself. */
  readonly royaltyVault: Address | null;
  /** Whether the ledger has created the royalty vault (`collectRoyalties` creates it first). Null when the work has none. */
  readonly royaltyVaultCreated: boolean | null;
  /** Whether the work's record is open. `openRecord` opens it. */
  readonly recordOpened: boolean;
}

/** A started sale. */
export interface StartedSale {
  readonly tokenId: bigint;
  readonly saleId: bigint;
  /** The start transaction, or null when the work had been started already. */
  readonly sent: Sent | null;
  /**
   * For a curated work that had been started already (`sent` is null): whether its vaults
   * exist and its record is open, as read now. A start that was sent to the auction itself
   * leaves all three to later calls.
   *
   * Null when this call sent the start, and for an Independent Stream work, whose registry
   * creates both vaults at every mint.
   */
  readonly alreadyStarted: StartedWorkSetup | null;
}

/**
 * Starts the sale of an approved, accepted curated item: the work is minted into the English
 * auction and its sale begins. The sale's length is the auction's setting: 24 hours on the
 * `sepolia-r13` instance.
 *
 * Anyone can send it; the creator's signed move is what authorizes it.
 *
 * Without `firstBid` it goes through `SaleStarter.start`, which also deploys the payout vaults
 * and opens the work's record in the same transaction. With `firstBid` (wei, at least the
 * opening bid) it is `EnglishAuction.startWithBid`, and the record is opened afterwards with
 * `openRecord`.
 *
 * `startWithBid` creates neither the seller vault nor the royalty vault. Proceeds and royalties
 * are paid to the two addresses all the same and wait there. The release actions create a
 * vault before its first release (`releaseFromVault`, `collectRoyalties`), and `createVault`
 * creates one on its own.
 *
 * If the item is minted already nothing is sent and its token is returned. The check compares
 * item hashes as well as the content (`readMintedToken`). The result then says, in
 * `alreadyStarted`, whether the work's vaults exist and its record is open. A start request is
 * public once its transaction is pending, and anyone can send it to the auction itself. A
 * rerun after that finds the work minted with no vault and no record, also when this call was
 * made without `firstBid`.
 *
 * The media list is checked first, on both paths, against the rules `StreamWorkFacts6529.open`
 * applies to it. A list has 1 to `MAX_MEDIA_FILES` (32) files and one primary file, which comes
 * first and carries the item's `contentHash`, and it hashes to the item's `mediaHash`.
 * `startWithBid` does not carry the list, so nothing on chain stops the mint of a work whose
 * record `open` then refuses every time.
 *
 * Contract:
 * [`SaleStarter.start`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/SaleStarter.sol),
 * [`EnglishAuction.startWithBid`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/EnglishAuction.sol);
 * the request is `encodeStreamMintRequest`. For a work started already:
 * [`Stream6529.workOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamBase.sol),
 * [`SplitLedger.isWallet`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/SplitLedger.sol)
 * and
 * [`StreamWorkFacts6529.factsOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamWorkFacts6529.sol).
 */
export async function startCuratedSale(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly packageRoot: Hex;
    readonly item: PackageItem;
    readonly proof: readonly Hex[];
    /** The item's media list: at most `MAX_MEDIA_FILES` files, hashing to the item's `mediaHash`. */
    readonly media: readonly MediaFile[];
    /** From `signMove`. Omit it and the connected wallet signs now. */
    readonly move?: SignedMove;
    readonly firstBid?: bigint;
  }
): Promise<StartedSale> {
  assertPrimaryTermsSupported(instance, args.item);
  await assertReady(clients, instance);
  const token = instance.addresses.stream;
  assertMediaList(instance.protocol, args.item, args.media);
  const minted = await readMintedToken(clients.public, instance, token, args.item);
  if (minted !== null) return { tokenId: minted, saleId: saleIdOf(token, minted), sent: null, alreadyStarted: await startedWorkSetup(clients, instance, token, minted, args.item) };
  const move = args.move ?? (await signMove(clients, instance, args));
  const request = encodeStreamMintRequest({ packageRoot: args.packageRoot, item: args.item, proof: args.proof, move });
  const sent =
    args.firstBid === undefined
      ? await send(clients, instance, {
          address: instance.addresses.saleStarter,
          abi: saleStarterAbi,
          functionName: "start",
          args: [instance.addresses.englishAuction, token, request, args.media],
        })
      : await send(clients, instance, {
          address: instance.addresses.englishAuction,
          abi: englishAuctionAbi,
          functionName: "startWithBid",
          args: [token, request, zeroAddress],
          value: args.firstBid,
        });
  const tokenId = startedTokenId(sent, instance, token);
  return { tokenId, saleId: saleIdOf(token, tokenId), sent, alreadyStarted: null };
}

/** What the start of the minted work `tokenId` has left: its two vaults and its record, as the chain answers now. */
async function startedWorkSetup(clients: StreamClients, instance: StreamInstance, token: Address, tokenId: bigint, item: PackageItem): Promise<StartedWorkSetup> {
  const ledger = { address: instance.addresses.splitLedger, abi: splitLedgerAbi } as const;
  const sellerVault = vaultAddress(instance, item.payees);
  const [work, facts, sellerVaultCreated] = await Promise.all([
    readContract(clients.public, { address: token, abi: stream6529Abi, functionName: "workOf", args: [tokenId] }),
    readContract(clients.public, { address: instance.addresses.workFacts, abi: streamWorkFacts6529Abi, functionName: "factsOf", args: [token, tokenId] }),
    readContract(clients.public, { ...ledger, functionName: "isWallet", args: [sellerVault] }),
  ]);
  // With no network share the royalty receiver is the seller vault itself.
  const royaltyVault = isAddressEqual(work.royaltyReceiver, sellerVault) ? null : work.royaltyReceiver;
  const royaltyVaultCreated = royaltyVault === null ? null : await readContract(clients.public, { ...ledger, functionName: "isWallet", args: [royaltyVault] });
  return { sellerVault, sellerVaultCreated, royaltyVault, royaltyVaultCreated, recordOpened: facts.opened };
}

/**
 * Publishes a work's record. `open` makes its files, license and descriptive record readable on
 * chain. When every file is stored in full, `markOnChainComplete` marks the record complete on
 * chain so the renderer can serve the art.
 *
 * Anyone can send both; each is skipped when done. The item and media must be the ones the
 * work was minted from.
 *
 * `SaleStarter.start` opens the record itself; a work started with `startWithBid` or any
 * Independent Stream work needs this call.
 *
 * Contract: [`StreamWorkFacts6529.open`,
 * `markOnChainComplete`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamWorkFacts6529.sol).
 *
 * @returns `opened` and `completed`, the transaction of each step, null for a step that was
 * not sent; and `onChainComplete`, whether the record is complete on chain now. With
 * `completed` null it tells the two reasons apart: true when the record was complete already,
 * false when a file is not stored in full yet and the record cannot be marked.
 */
export async function openRecord(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly token?: Address; readonly tokenId: bigint; readonly item: PackageItem; readonly media: readonly MediaFile[] }
): Promise<{ opened: Sent | null; completed: Sent | null; onChainComplete: boolean }> {
  await assertReady(clients, instance);
  const token = args.token ?? instance.addresses.stream;
  const facts = { address: instance.addresses.workFacts, abi: streamWorkFacts6529Abi } as const;
  const read = () => readContract(clients.public, { ...facts, functionName: "factsOf", args: [token, args.tokenId] });
  let opened: Sent | null = null;
  if (!(await read()).opened) {
    // `open` reverts for such a list with `InvalidRecord`, which names no reason.
    assertMediaList(instance.protocol, args.item, args.media);
    opened = await send(clients, instance, { ...facts, functionName: "open", args: [token, args.tokenId, args.item, args.media] });
  }
  // Read again: someone may have completed it in between, and completion needs every chunk stored.
  let completed: Sent | null = null;
  let onChainComplete = (await read()).onChainComplete;
  if (!onChainComplete) {
    // The record is open, so the one refusal left is NotOnChainComplete: a media file has chunks to store.
    const possible = await orOnRevert(
      simulateContract(clients.public, { ...facts, functionName: "markOnChainComplete", args: [token, args.tokenId], account: accountOf(clients) }),
      null,
      "NotOnChainComplete"
    );
    if (possible) {
      completed = await send(clients, instance, { ...facts, functionName: "markOnChainComplete", args: [token, args.tokenId] });
      // A mined `markOnChainComplete` returns with the record complete, whoever completed it.
      onChainComplete = true;
    }
  }
  return { opened, completed, onChainComplete };
}

/**
 * Opens the edition sale of a curated edition master, beside its 1/1 sale. Anyone can send it,
 * from the start of the 1/1 until 15 minutes after the 1/1 ends, which is when the edition
 * sale closes.
 *
 * Until someone opens it, nobody can bid on the editions. Nothing is sent when it is open
 * already.
 *
 * Contract:
 * [`UniformEditionAuction.open`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/UniformEditionAuction.sol)
 * with `encodeCuratedEditionOpen(item, packageRoot, proof)`.
 *
 * @returns the edition sale's ID and the transaction (null when it was open already).
 */
export async function openCuratedEditionSale(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly tokenId: bigint; readonly item: PackageItem; readonly packageRoot: Hex; readonly proof: readonly Hex[] }
): Promise<{ saleId: bigint; sent: Sent | null }> {
  assertPrimaryTermsSupported(instance, args.item);
  await assertReady(clients, instance);
  const auction = { address: instance.addresses.editionAuction, abi: uniformEditionAuctionAbi } as const;
  const editionSaleId = saleIdOf(instance.addresses.streamEditions, args.tokenId);
  // The auction reverts with UnknownAuction for a sale nobody opened. Only that error says so.
  const existing = await orOnRevert(readContract(clients.public, { ...auction, functionName: "auction", args: [editionSaleId] }), null, "UnknownAuction");
  if (existing && existing.status !== 0) return { saleId: editionSaleId, sent: null };
  const sent = await send(clients, instance, {
    ...auction,
    functionName: "open",
    args: [instance.addresses.streamEditions, args.tokenId, encodeCuratedEditionOpen(args.item, args.packageRoot, args.proof)],
  });
  return { saleId: editionSaleId, sent };
}
