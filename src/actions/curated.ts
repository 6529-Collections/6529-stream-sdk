// SPDX-License-Identifier: Apache-2.0
import { bytesToHex, isAddressEqual, keccak256, parseEventLogs, toBytes, zeroAddress, type Address, type Client, type Hex } from "viem";
import { readContract, simulateContract } from "viem/actions";

import { PACKAGE_STATUS } from "../constants.js";
import { encodeCuratedEditionOpen, encodeStreamMintRequest } from "../encoding.js";
import { FlowError } from "../errors.js";
import { accountsAbi } from "../generated/abis/Accounts.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
import { packageRegistryAbi } from "../generated/abis/PackageRegistry.js";
import { saleStarterAbi } from "../generated/abis/SaleStarter.js";
import { sepoliaOpenGateAbi } from "../generated/abis/SepoliaOpenGate.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { streamWorkFacts6529Abi } from "../generated/abis/StreamWorkFacts6529.js";
import { uniformEditionAuctionAbi } from "../generated/abis/UniformEditionAuction.js";
import { saleId as saleIdOf } from "../hashing/ids.js";
import { itemHash, mediaHash } from "../hashing/items.js";
import { isPackageItem } from "../hashing/packages.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { readArtistId, readIsWallet } from "../reads/accounts.js";
import { chainDeadline, isContractRevert, orOnRevert } from "../reads/chain.js";
import { moveToStreamTypedData, packageAcceptanceTypedData, signingDomains, walletProof } from "../signing/messages.js";
import type { MediaFile, PackageItem, PartyAcceptance } from "../types.js";
import { accountOf, assertReady, send, sign, type Sent, type StreamClients } from "./shared.js";

/** How long a signature made by these actions is valid, on the chain's clock, unless said otherwise. */
const DEFAULT_SIGNATURE_LIFETIME = 3_600;

function gateOf(instance: StreamInstance): Address {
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
 * Creates a collection of the curated Stream contract through the test gate. Anyone may; a
 * collection has no owner, and any later item may name it.
 *
 * `metadataHash` is the hash of the collection's metadata document. No contract reads it.
 *
 * Contract: [`SepoliaOpenGate.createCollection`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/script/sepolia/SepoliaOpenGate.sol),
 * which forwards to `Stream6529.createCollection`. On an instance without a gate only the
 * platform role can create collections.
 */
export async function createCollection(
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
 * Registers a package root with the test gate's approval, so no curation signer is needed.
 * Anyone may send it. A root registers once: when it is approved already, nothing is sent.
 *
 * Contract: [`SepoliaOpenGate.attestationOf`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/script/sepolia/SepoliaOpenGate.sol)
 * supplies the evidence hash and the attestation, passed unchanged to
 * [`PackageRegistry.registerPackage`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/curation/PackageRegistry.sol).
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
 * The wallet accepts a package root as one of its parties: it signs a `PackageAcceptance` and
 * sends it. A wallet's first acceptance creates its account. Every party of every item must
 * accept before an item can be minted.
 *
 * `profile` is used only when the wallet has no account yet, and is then stored for good: its
 * 6529 profile ID and the hash of its profile document. An existing account's stored fields
 * are always used. The deadline is `lifetimeSeconds` (default one hour) after the chain's
 * latest block.
 *
 * Contract: [`PackageRegistry.acceptPackage`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/curation/PackageRegistry.sol);
 * message `PackageAcceptance` (`packageAcceptanceTypedData`).
 *
 * @returns the transaction, or null when the wallet had accepted this root already.
 */
export async function acceptPackage(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly packageRoot: Hex;
    readonly profile?: { readonly profileId: Hex; readonly profileDocHash: Hex };
    readonly lifetimeSeconds?: number;
  }
): Promise<Sent | null> {
  const account = await assertReady(clients, instance);
  const registry = { address: instance.addresses.packageRegistry, abi: packageRegistryAbi } as const;
  const accepted = await readContract(clients.public, { ...registry, functionName: "acceptedAs", args: [args.packageRoot, account] });
  if (accepted !== 0n) return null;
  const profile = (await readStoredProfile(clients.public, instance, account)) ?? args.profile;
  if (!profile) {
    throw new FlowError("INVALID_INPUT", "This wallet has no account yet: pass the profile fields its first acceptance will store.");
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

/** A signed authorization to mint one item, ready for a start request. */
export interface SignedMove {
  readonly nonce: bigint;
  readonly deadline: bigint;
  /** `walletProof(wallet, signature)`. */
  readonly signature: Hex;
}

/**
 * The lead artist signs the move of one approved item to Stream. Whoever holds the result can
 * start the item's sale, once, until the deadline; the artist can cancel it before with
 * `PackageRegistry.revokeMove`.
 *
 * The item hash is computed here from the item given, and the item must be in the package
 * (`proof`). The lead artist must have accepted the package, and the wallet must act for the
 * account it accepted as: its root, or a wallet consolidated with it.
 *
 * To sign several moves before any is used, pass a different `nonce` for each: the default is
 * the first nonce unused on chain, which stays the same until a move is consumed.
 *
 * Contract: message `MoveToStream` (`moveToStreamTypedData`), checked by
 * [`PackageRegistry.authorize`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/curation/PackageRegistry.sol).
 */
export async function signMove(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly packageRoot: Hex;
    readonly item: PackageItem;
    readonly proof: readonly Hex[];
    /** Default: the artist's first unused nonce. */
    readonly nonce?: bigint;
    /** Default: one hour. */
    readonly lifetimeSeconds?: number;
  }
): Promise<SignedMove> {
  const account = await assertReady(clients, instance);
  const hash = itemHash(instance.protocol, args.item);
  if (!isPackageItem(args.proof, args.packageRoot, hash)) {
    throw new FlowError("INVALID_INPUT", "The item is not in the package: the proof does not lead to the root.");
  }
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

/** The token a start minted, read from the receipt's `SaleStarted` log. */
export function startedTokenId(sent: Sent, instance: StreamInstance, token: Address): bigint {
  const started = parseEventLogs({ abi: englishAuctionAbi, logs: sent.receipt.logs, eventName: "SaleStarted" }).find(
    (log) => isAddressEqual(log.address, instance.addresses.englishAuction) && isAddressEqual(log.args.token, token)
  );
  if (!started) throw new FlowError("MISSING_EVENT", "The transaction emitted no SaleStarted for this token contract.");
  return started.args.tokenId;
}

/** A started sale. */
export interface StartedSale {
  readonly tokenId: bigint;
  readonly saleId: bigint;
  /** The start transaction, or null when the work had been started already. */
  readonly sent: Sent | null;
}

/**
 * Starts the sale of an approved, accepted curated item: the work is minted into the English
 * auction and its 24-hour sale begins (the duration is the auction's setting; r9 runs one
 * hour). Anyone may send it; the artist's signed move is what authorizes it.
 *
 * Without `firstBid` it goes through `SaleStarter.start`, which also deploys the payout vaults
 * and opens the work's record in the same transaction. With `firstBid` (wei, at least the
 * opening bid) it is `EnglishAuction.startWithBid`, and the record is opened afterwards with
 * `openRecord`.
 *
 * If the item is minted already nothing is sent and its token is returned. The check compares
 * item hashes, not only the content (`readMintedToken`).
 *
 * Contract: [`SaleStarter.start`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/sales/SaleStarter.sol),
 * [`EnglishAuction.startWithBid`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/sales/EnglishAuction.sol);
 * the request is `encodeStreamMintRequest`.
 */
export async function startCuratedSale(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly packageRoot: Hex;
    readonly item: PackageItem;
    readonly proof: readonly Hex[];
    /** The item's media list; it must hash to the item's `mediaHash`. */
    readonly media: readonly MediaFile[];
    /** From `signMove`. Omit it and the connected wallet signs now. */
    readonly move?: SignedMove;
    readonly firstBid?: bigint;
  }
): Promise<StartedSale> {
  await assertReady(clients, instance);
  const token = instance.addresses.stream;
  if (mediaHash(instance.protocol, args.media) !== args.item.mediaHash) {
    throw new FlowError("INVALID_INPUT", "The media list does not hash to the item's mediaHash.");
  }
  const minted = await readMintedToken(clients.public, instance, token, args.item);
  if (minted !== null) return { tokenId: minted, saleId: saleIdOf(token, minted), sent: null };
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
  return { tokenId, saleId: saleIdOf(token, tokenId), sent };
}

/**
 * Publishes a work's record: its files, license and descriptive record become readable on
 * chain (`open`), and, when every file is stored in full, it is marked complete on chain so
 * the renderer can serve the art (`markOnChainComplete`). Anyone may send both; each is
 * skipped when done. The item and media must be the ones the work was minted from.
 *
 * `SaleStarter.start` opens the record itself; a work started with `startWithBid` or any
 * Independent Stream work needs this call.
 *
 * Contract: [`StreamWorkFacts6529.open`, `markOnChainComplete`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/core/StreamWorkFacts6529.sol).
 */
export async function openRecord(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly token?: Address; readonly tokenId: bigint; readonly item: PackageItem; readonly media: readonly MediaFile[] }
): Promise<{ opened: Sent | null; completed: Sent | null }> {
  await assertReady(clients, instance);
  const token = args.token ?? instance.addresses.stream;
  const facts = { address: instance.addresses.workFacts, abi: streamWorkFacts6529Abi } as const;
  const read = () => readContract(clients.public, { ...facts, functionName: "factsOf", args: [token, args.tokenId] });
  let opened: Sent | null = null;
  if (!(await read()).opened) {
    opened = await send(clients, instance, { ...facts, functionName: "open", args: [token, args.tokenId, args.item, args.media] });
  }
  // Read again: someone may have completed it in between, and completion needs every chunk stored.
  let completed: Sent | null = null;
  if (!(await read()).onChainComplete) {
    const possible = await orOnRevert(
      simulateContract(clients.public, { ...facts, functionName: "markOnChainComplete", args: [token, args.tokenId], account: accountOf(clients) }),
      null
    );
    if (possible) completed = await send(clients, instance, { ...facts, functionName: "markOnChainComplete", args: [token, args.tokenId] });
  }
  return { opened, completed };
}

/**
 * Opens the edition sale of a curated edition master, beside its 1/1 sale. Anyone may send
 * it, from the start of the 1/1 until 15 minutes after the 1/1 ends, which is when the edition
 * sale closes. Until someone opens it, nobody can bid on the editions. Nothing is sent when it
 * is open already.
 *
 * Contract: [`UniformEditionAuction.open`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/sales/UniformEditionAuction.sol)
 * with `encodeCuratedEditionOpen(item, packageRoot, proof)`.
 *
 * @returns the edition sale's ID and the transaction (null when it was open already).
 */
export async function openCuratedEditionSale(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly tokenId: bigint; readonly item: PackageItem; readonly packageRoot: Hex; readonly proof: readonly Hex[] }
): Promise<{ saleId: bigint; sent: Sent | null }> {
  await assertReady(clients, instance);
  const auction = { address: instance.addresses.editionAuction, abi: uniformEditionAuctionAbi } as const;
  const editionSaleId = saleIdOf(instance.addresses.streamEditions, args.tokenId);
  const existing = await orOnRevert(readContract(clients.public, { ...auction, functionName: "auction", args: [editionSaleId] }), null);
  if (existing && existing.status !== 0) return { saleId: editionSaleId, sent: null };
  const sent = await send(clients, instance, {
    ...auction,
    functionName: "open",
    args: [instance.addresses.streamEditions, args.tokenId, encodeCuratedEditionOpen(args.item, args.packageRoot, args.proof)],
  });
  return { saleId: editionSaleId, sent };
}
