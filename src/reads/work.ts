// SPDX-License-Identifier: Apache-2.0
import { BaseError, ContractFunctionZeroDataError, TransactionNotFoundError, getAbiItem, isAddressEqual, zeroAddress, type Address, type Client, type Hex } from "viem";
import { getTransaction, readContract } from "viem/actions";

import { DENOMINATOR, OUTCOME, ZERO_HASH } from "../constants.js";
import { decodeStartCalldata } from "../encoding.js";
import { HistoryUnavailableError, StreamSdkError } from "../errors.js";
import { accountsAbi } from "../generated/abis/Accounts.js";
import { contentStoreAbi } from "../generated/abis/ContentStore.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { streamWorkFacts6529Abi } from "../generated/abis/StreamWorkFacts6529.js";
import { workDeliveryAbi } from "../generated/abis/WorkDelivery.js";
import { itemHash, licenseKey, mediaHash } from "../hashing/items.js";
import { vaultAddress } from "../hashing/vault.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import type { ArtistIdentity, MediaFile, PackageItem, Payee } from "../types.js";
import { chainTime, orOnRevert, scanEvents, type LogScanOptions } from "./chain.js";

/** Which work: a token ID of the curated `Stream6529`, or of an artist's own contract when `token` is given. */
export interface WorkRef {
  /** The 1/1 token contract. Default: the instance's `Stream6529`. */
  readonly token?: Address;
  readonly tokenId: bigint;
}

/**
 * How a 1/1's first sale ended. `"unsold"` covers every end without a buyer (no bid, or a sale
 * that was closed with its bid returned); `"rescued"` means the network moved the work out of a
 * removed sale contract.
 */
export type FirstSaleOutcome = "none" | "sold" | "unsold" | "rescued" | "unknown";

const OUTCOME_NAMES: Record<number, FirstSaleOutcome> = {
  [OUTCOME.NONE]: "none",
  [OUTCOME.SOLD]: "sold",
  [OUTCOME.UNSOLD]: "unsold",
  [OUTCOME.RESCUED]: "rescued",
};

/** A work's facts and its record, as the token and the facts contract state them now. */
export interface Work {
  readonly token: Address;
  readonly tokenId: bigint;
  /** True for the curated `Stream6529`; false for an artist's own Independent Stream contract. */
  readonly curated: boolean;
  /** The hash of the item the work was minted from: its identity. */
  readonly itemHash: Hex;
  readonly artistId: bigint;
  /** The artist account's identity now, or null if the accounts module does not know the ID. */
  readonly artist: ArtistIdentity | null;
  readonly collection: {
    readonly id: bigint;
    readonly name: string;
    readonly metadataHash: Hex;
    /** How many works the collection holds. */
    readonly minted: number;
  };
  /** The work's number within its collection, from 1. */
  readonly serial: number;
  /** `ITEM_KIND`: 0 an original, 1 an edition master. */
  readonly kind: number;
  /** `SEED_POLICY`, and the seed (zero for an unseeded work, or until a VRF seed arrives). */
  readonly seedPolicy: number;
  readonly seed: Hex;
  /** The holder, or null when the token does not exist any more (burned). */
  readonly owner: Address | null;
  /** How the first sale ended; `"none"` until it settles. */
  readonly firstSale: FirstSaleOutcome;
  readonly royalty: {
    /** The split wallet royalties are paid to. */
    readonly receiver: Address;
    /** Out of 100,000. */
    readonly rate: number;
    /** True once the rate can never change again. */
    readonly locked: boolean;
  };
  /**
   * The work's record in `StreamWorkFacts6529`. Until someone opens it (`opened` false), the
   * fields below it are empty: the token exists, but its files and license are not published yet.
   */
  readonly record: {
    readonly opened: boolean;
    /** The file ID of the descriptive record (JSON). The artist can replace it until `finalized`. */
    readonly recordFileId: Hex;
    readonly finalized: boolean;
    /** True once every file was attested complete in the content store. */
    readonly onChainComplete: boolean;
    readonly renderer: Address;
    readonly rendererCodeHash: Hex;
    readonly licenseLocked: boolean;
    readonly repinLocked: boolean;
  };
  /** The license now: the SPDX identifier, the file ID of its text, and its canonical key. */
  readonly license: { readonly spdxId: string; readonly textFileId: Hex; readonly key: Hex } | null;
  /** The work's files, primary first: file ID and `FILE_ROLE`. Their hashes come from `readWorkFiles`. */
  readonly media: readonly { readonly fileId: Hex; readonly role: number }[];
}

function tokenOf(instance: StreamInstance, ref: WorkRef): Address {
  return ref.token ?? instance.addresses.stream;
}

/**
 * A work's facts as the chain holds them now: its item hash, artist, collection, kind, seed,
 * royalty, how its first sale ended, its record, license and files.
 *
 * Contract: [`Stream6529.workOf`, `ownerOf`,
 * `collectionOf`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamBase.sol),
 * [`StreamWorkFacts6529.factsOf`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamWorkFacts6529.sol),
 * [`Accounts.artist`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 * An artist's own contract answers the same functions.
 *
 * @throws StreamSdkError `NO_SUCH_WORK` if the token was never minted (`workOf` then answers zeros).
 * @throws the read's own error when `ownerOf` fails in any other way than the token's
 * `ERC721NonexistentToken`: only that error says the work was burned.
 */
export async function readWork(client: Client, instance: StreamInstance, ref: WorkRef): Promise<Work> {
  await assertInstanceChain(client, instance);
  const token = tokenOf(instance, ref);
  const onToken = { address: token, abi: stream6529Abi } as const;
  const holder = readContract(client, { ...onToken, functionName: "ownerOf", args: [ref.tokenId] });
  // Its failure is judged below, once `workOf` has said whether the token was ever minted.
  holder.catch(() => undefined);
  const [work, facts] = await Promise.all([
    readContract(client, { ...onToken, functionName: "workOf", args: [ref.tokenId] }).catch((error: unknown) => {
      // No code at the address, or a contract that does not answer workOf: not a Stream token.
      if (error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionZeroDataError)) {
        throw new StreamSdkError("NO_SUCH_WORK", `${token} is not a Stream token contract on this chain.`);
      }
      throw error;
    }),
    readContract(client, {
      address: instance.addresses.workFacts,
      abi: streamWorkFacts6529Abi,
      functionName: "factsOf",
      args: [token, ref.tokenId],
    }),
  ]);
  if (work.itemHash === ZERO_HASH) {
    throw new StreamSdkError("NO_SUCH_WORK", `Token ${ref.tokenId} of ${token} was never minted.`);
  }
  // The token was minted, so the nonexistent-token error means it was burned. Any other failure
  // of `ownerOf` leaves the holder unknown, and is thrown.
  const owner = await orOnRevert(holder, null, "ERC721NonexistentToken");
  const [collection, artist] = await Promise.all([
    readContract(client, { ...onToken, functionName: "collectionOf", args: [BigInt(work.collectionId)] }),
    // `Accounts.artist` reverts for an ID it does not know.
    orOnRevert(
      readContract(client, { address: instance.addresses.accounts, abi: accountsAbi, functionName: "artist", args: [work.artistId] }),
      null
    ),
  ]);
  return {
    token,
    tokenId: ref.tokenId,
    curated: isAddressEqual(token, instance.addresses.stream),
    itemHash: work.itemHash,
    artistId: work.artistId,
    artist: artist ? artist[0] : null,
    collection: {
      id: BigInt(work.collectionId),
      name: collection.name,
      metadataHash: collection.metadataHash,
      minted: collection.minted,
    },
    serial: work.serial,
    kind: work.kind,
    seedPolicy: work.seedPolicy,
    seed: work.seed,
    owner,
    firstSale: OUTCOME_NAMES[work.outcome] ?? "unknown",
    royalty: { receiver: work.royaltyReceiver, rate: work.royaltyRate, locked: work.royaltyRateLocked },
    record: {
      opened: facts.opened,
      recordFileId: facts.recordFileId,
      finalized: facts.finalized,
      onChainComplete: facts.onChainComplete,
      renderer: facts.renderer,
      rendererCodeHash: facts.rendererCodeHash,
      licenseLocked: facts.licenseLocked,
      repinLocked: facts.repinLocked,
    },
    license: facts.opened
      ? { spdxId: facts.licenseId, textFileId: facts.licenseTextFileId, key: licenseKey(facts.licenseId) }
      : null,
    media: facts.media.map((file) => ({ fileId: file.fileId, role: file.role })),
  };
}

const WORK_MINTED = /*#__PURE__*/ getAbiItem({ abi: stream6529Abi, name: "WorkMinted" });
const RECORD_OPENED = /*#__PURE__*/ getAbiItem({ abi: streamWorkFacts6529Abi, name: "RecordOpened" });

/** What the mint of a work recorded, from its `WorkMinted` event. */
export interface WorkMint {
  /** SHA-256 of the primary file: the key a token contract mints once. */
  readonly contentHash: Hex;
  /** The package the item was minted through; zero for an Independent Stream work. */
  readonly packageRoot: Hex;
  readonly mediaHash: Hex;
  /** The record file the item named at mint. */
  readonly recordFileId: Hex;
  /** The split wallet that receives the artist portion of the first sale. */
  readonly seller: Address;
  /** The sale contract that minted the work. */
  readonly minter: Address;
  readonly blockNumber: bigint;
  /** The transaction that started the first sale. */
  readonly transactionHash: Hex;
}

/**
 * The facts a work's mint recorded: its content hash, package root, media hash, seller vault
 * and the transaction that started its first sale. Returns null if no mint event is found in
 * the range scanned.
 *
 * Checked before it is returned: the event's item hash is the token's `itemHashOf`, and the
 * token contract maps the content hash back to this token (`tokenOfContent`).
 *
 * Contract: the `WorkMinted` event of
 * [`Stream6529`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamBase.sol).
 */
export async function readWorkMint(
  client: Client,
  instance: StreamInstance,
  ref: WorkRef,
  options: LogScanOptions = {}
): Promise<WorkMint | null> {
  await assertInstanceChain(client, instance);
  const token = tokenOf(instance, ref);
  const logs = await scanEvents(client, instance, { address: token, event: WORK_MINTED, args: { tokenId: ref.tokenId } }, options);
  const log = logs[0];
  if (!log) return null;
  const facts = log.args.facts;
  // `workOf` keeps answering for a burned token; `itemHashOf` reverts for one.
  const [minted, contentToken] = await Promise.all([
    readContract(client, { address: token, abi: stream6529Abi, functionName: "workOf", args: [ref.tokenId] }).then((work) => work.itemHash),
    readContract(client, { address: token, abi: stream6529Abi, functionName: "tokenOfContent", args: [facts.contentHash] }),
  ]);
  if (minted !== facts.itemHash) {
    throw new StreamSdkError("MISMATCH", "The WorkMinted event does not carry the item hash the token stores.");
  }
  // A burned work's content can be released and minted again, so only a live mapping must agree.
  if (contentToken !== 0n && contentToken !== ref.tokenId) {
    throw new StreamSdkError("MISMATCH", "The token contract maps this content hash to another token.");
  }
  return {
    contentHash: facts.contentHash,
    packageRoot: facts.packageRoot,
    mediaHash: facts.mediaHash,
    recordFileId: facts.recordFileId,
    seller: facts.seller,
    minter: log.args.minter,
    blockNumber: log.blockNumber,
    transactionHash: log.transactionHash,
  };
}

/** The item a work was minted from, proven against the hash the token stores. */
export interface WorkItem {
  /** Parties, payees (the split), license at mint, seed policy, sale terms and edition terms. */
  readonly item: PackageItem;
  /** The media list with each file's SHA-256, or null if only a start transaction without one was found. */
  readonly media: readonly MediaFile[] | null;
  /** Curated only, and only when read from the start transaction: the package root and proof. */
  readonly packageRoot: Hex | null;
  readonly proof: readonly Hex[] | null;
  /** Where the item was found: the record's `RecordOpened` event, or the first sale's start transaction. */
  readonly source: "record" | "startTransaction";
  /** The transaction the item was read from: the one that emitted the event, or the start transaction itself. */
  readonly transactionHash: Hex;
  /** For `"startTransaction"`: the contract the transaction called (the sale contract or the sale starter). Null for `"record"`. */
  readonly calledContract: Address | null;
}

/**
 * The full item a work was minted from: who made it, who is paid and in what shares, the
 * license it was approved with, and its sale and edition terms.
 *
 * The chain stores only the item's hash. The item itself is in the `RecordOpened` event once
 * the record is open. Before that it is in the calldata of the transaction that started the
 * first sale.
 *
 * Nothing is returned unverified: `itemHash(instance.protocol, item)` must equal
 * `Stream6529.itemHashOf(tokenId)`, and a media list must hash to the item's `mediaHash`.
 * Returns null if the item cannot be found in the range scanned.
 *
 * Contract: the `RecordOpened` event of
 * [`StreamWorkFacts6529`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamWorkFacts6529.sol);
 * `EnglishAuction.start`, `startWithBid` and `SaleStarter.start` calldata.
 */
export async function readWorkItem(
  client: Client,
  instance: StreamInstance,
  ref: WorkRef,
  options: LogScanOptions = {}
): Promise<WorkItem | null> {
  await assertInstanceChain(client, instance);
  const token = tokenOf(instance, ref);
  // `workOf` keeps answering for a burned token; `itemHashOf` reverts for one.
  const { itemHash: expected } = await readContract(client, { address: token, abi: stream6529Abi, functionName: "workOf", args: [ref.tokenId] });
  if (expected === ZERO_HASH) return null;
  const verified = (item: PackageItem, media: readonly MediaFile[] | null): boolean =>
    itemHash(instance.protocol, item) === expected && (media === null || mediaHash(instance.protocol, media) === item.mediaHash);

  const opened = await scanEvents(
    client,
    instance,
    { address: instance.addresses.workFacts, event: RECORD_OPENED, args: { token, tokenId: ref.tokenId } },
    options
  );
  for (const log of opened) {
    if (verified(log.args.item, log.args.media)) {
      return { item: log.args.item, media: log.args.media, packageRoot: null, proof: null, source: "record", transactionHash: log.transactionHash, calledContract: null };
    }
  }

  const mint = await readWorkMint(client, instance, ref, options);
  if (!mint) return null;
  // The hash comes from a mined event, so a provider that does not know the transaction has pruned it.
  const transaction = await getTransaction(client, { hash: mint.transactionHash }).catch((error: unknown) => {
    if (error instanceof TransactionNotFoundError) {
      throw new HistoryUnavailableError(null, null, { what: `transaction ${mint.transactionHash}`, cause: error });
    }
    throw error;
  });
  const started = decodeStartCalldata(transaction.input);
  if (!started || !isAddressEqual(started.token, token) || !verified(started.item, started.media)) return null;
  return {
    item: started.item,
    media: started.media,
    packageRoot: started.packageRoot,
    proof: started.proof,
    source: "startTransaction",
    transactionHash: mint.transactionHash,
    calledContract: transaction.to,
  };
}

/** One file of a work, as the content store and the delivery module describe it. */
export interface WorkFile {
  readonly fileId: Hex;
  /** `FILE_ROLE`: 0 primary, 1 preview, anything else auxiliary. */
  readonly role: number;
  /** SHA-256 of the decoded file, as its manifest declares it. `fetchFile` checks bytes against it. */
  readonly sha256: Hex;
  /** The stored length in bytes. */
  readonly length: bigint;
  readonly chunkCount: number;
  /** `ENCODING`. */
  readonly encoding: number;
  readonly mimeType: string;
  /** 0 for a SHA-256 digest; another kind is not handled by this release. */
  readonly digestKind: number;
  /** True when every chunk is in the content store, so the file can be read from the chain. */
  readonly onChain: boolean;
  /** Registered copies elsewhere: `ar://<txid>` (kind 1) and `ipfs://<CIDv1>` (kind 2). */
  readonly locators: readonly { readonly kind: number; readonly uri: string }[];
}

/**
 * The files of a work with their hashes, sizes, types and where copies can be fetched.
 * The record must be open (`readWork(...).record.opened`), or the list is empty.
 *
 * Contract:
 * [`StreamWorkFacts6529.factsOf`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamWorkFacts6529.sol),
 * [`ContentStore.fileInfo`,
 * `isComplete`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/content/ContentStore.sol),
 * [`WorkDelivery.locators`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/stream/WorkDelivery.sol).
 */
export async function readWorkFiles(client: Client, instance: StreamInstance, ref: WorkRef): Promise<WorkFile[]> {
  await assertInstanceChain(client, instance);
  const token = tokenOf(instance, ref);
  const facts = await readContract(client, {
    address: instance.addresses.workFacts,
    abi: streamWorkFacts6529Abi,
    functionName: "factsOf",
    args: [token, ref.tokenId],
  });
  const store = { address: instance.addresses.contentStore, abi: contentStoreAbi } as const;
  return Promise.all(
    facts.media.map(async (file): Promise<WorkFile> => {
      const [info, onChain, locators] = await Promise.all([
        readContract(client, { ...store, functionName: "fileInfo", args: [file.fileId] }),
        readContract(client, { ...store, functionName: "isComplete", args: [file.fileId] }),
        readContract(client, {
          address: instance.addresses.workDelivery,
          abi: workDeliveryAbi,
          functionName: "locators",
          args: [token, ref.tokenId, file.fileId],
        }),
      ]);
      return {
        fileId: file.fileId,
        role: file.role,
        sha256: info.sha256Hash,
        length: info.length,
        chunkCount: Number(info.chunkCount),
        encoding: info.encoding,
        mimeType: info.mimeType,
        digestKind: info.digestKind,
        onChain,
        locators: locators.map((locator) => ({ kind: locator.kind, uri: locator.uri })),
      };
    })
  );
}

/** A royalty amount for a sale price, and who receives it. */
export interface RoyaltyQuote {
  readonly receiver: Address;
  readonly amount: bigint;
}

/**
 * The ERC-2981 royalty for a sale of `salePrice`.
 *
 * Contract:
 * [`Stream6529.royaltyInfo`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamBase.sol).
 */
export async function readRoyalty(client: Client, instance: StreamInstance, ref: WorkRef, salePrice: bigint): Promise<RoyaltyQuote> {
  await assertInstanceChain(client, instance);
  const [receiver, amount] = await readContract(client, {
    address: tokenOf(instance, ref),
    abi: stream6529Abi,
    functionName: "royaltyInfo",
    args: [ref.tokenId, salePrice],
  });
  return { receiver, amount };
}

/** One payee of a split wallet, with what it can take out now. */
export interface SplitPayee {
  readonly index: number;
  /**
   * How the payee is named: `"artist"` by an artist ID (paid at that account's payout
   * address, which the artist can change), `"address"` by one fixed address.
   */
  readonly kind: "artist" | "address";
  /** The artist ID for an `"artist"` payee; zero for an `"address"` payee. */
  readonly artistId: bigint;
  /**
   * The fixed address of an `"address"` payee. NULL for an `"artist"` payee: such a payee
   * names no address (the item holds the zero address there). To show who is paid, use
   * `paidTo`; to show who the payee is, use `artistId`.
   */
  readonly account: Address | null;
  /**
   * The payee exactly as the item lists it, zero address included. For building the payee
   * list a release or a vault address needs (`split.payees.map((payee) => payee.listed)`),
   * never for display.
   */
  readonly listed: Payee;
  /** Out of 100,000. */
  readonly share: number;
  /** `share` as a percentage, for display. */
  readonly percent: number;
  /**
   * Where this payee's money goes now: the account's payout address for an `"artist"` payee,
   * or the fixed address. This is the address to show as the one being paid. Null when
   * nobody can be paid now: the account does not exist yet, or its payout is `paused`.
   */
  readonly paidTo: Address | null;
  /** The same as `paidTo`, under its earlier name. */
  readonly payoutAddress: Address | null;
  /**
   * Why an `"artist"` payee that has an account is paid nobody right now, or null:
   * - `"frozen"`: the network froze the account; its payout reads zero until the freeze ends.
   * - `"changing"`: a change that moves the payout address is pending.
   * The vault holds the payee's share meanwhile; nothing is lost.
   */
  readonly paused: "frozen" | "changing" | null;
  /**
   * While `paused`: the payout address the account has on record now, for which the share is
   * held. A pending change may replace it. Null when not paused.
   */
  readonly heldFor: Address | null;
  /**
   * Who can send `release` for this payee. `"payoutAddress"`: only the payout address itself
   * (not the artist's other wallets); anyone else needs the payee's signed authorization
   * (`signReleaseAuthorization`, then `releaseSigned`). `"anyone"`: a payee at a fixed address
   * can be paid out by any caller, and the money still goes only to that address.
   */
  readonly releasableBy: "payoutAddress" | "anyone";
  /** ETH this payee can release now. */
  readonly releasable: bigint;
  /** ETH this payee has released so far. */
  readonly released: bigint;
}

/**
 * Whether `viewer` can send the plain release (`releaseFromVault`) for this payee: the "take
 * out" button. For an `"artist"` payee only the wallet that is the payout address can (the
 * artist's other wallets cannot; they need `signReleaseAuthorization` and `releaseSigned`).
 *
 * For an `"address"` payee any connected wallet can, and the money still goes only to
 * `paidTo`. False with no viewer, and for an artist account that does not exist yet.
 *
 * Contract: the caller rule of
 * [`SplitLedger.release`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/SplitLedger.sol);
 * nothing is read here.
 */
export function canRelease(payee: Pick<SplitPayee, "releasableBy" | "paidTo">, viewer: Address | null | undefined): boolean {
  if (!viewer || !payee.paidTo) return false;
  return payee.releasableBy === "anyone" || isAddressEqual(viewer, payee.paidTo);
}

/** The split wallet (vault) of a payee list. */
export interface Split {
  /** The vault's address. ETH sent to it is held even before the wallet contract is deployed. */
  readonly wallet: Address;
  readonly payees: readonly SplitPayee[];
}

/**
 * The seller vault of a work's payees: its address, and what each payee has released and can
 * release now, in ETH. `payees` is the item's payee list (`readWorkItem(...).item.payees`).
 *
 * Each payee comes with where its money goes and who can send its release. A payee named by
 * artist ID is paid at its account's payout address, and only that address can call `release`
 * for it. While an account is frozen, or a change that moves its payout is pending, nobody is
 * paid for it (`paused`, `heldFor`): the vault keeps its share.
 *
 * Contract: [`SplitLedger.walletFor`, `releasable`,
 * `released`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/SplitLedger.sol),
 * with salt zero, as the terms module derives a work's seller vault; [`Accounts.payoutAddress`,
 * `artist`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 */
export async function readSplit(client: Client, instance: StreamInstance, payees: readonly Payee[]): Promise<Split> {
  await assertInstanceChain(client, instance);
  const ledger = { address: instance.addresses.splitLedger, abi: splitLedgerAbi } as const;
  // The address is computed here; the ledger's answer must be the same.
  const wallet = vaultAddress(instance, payees);
  const answered = await readContract(client, { ...ledger, functionName: "walletFor", args: [payees, ZERO_HASH] });
  if (!isAddressEqual(answered, wallet)) {
    throw new StreamSdkError("MISMATCH", `The ledger answers vault ${answered} for this payee list, but its address computed here is ${wallet}.`);
  }
  const rows = await Promise.all(
    payees.map(async (payee, index): Promise<SplitPayee> => {
      const byArtist = payee.artistId !== 0n;
      const accounts = { address: instance.addresses.accounts, abi: accountsAbi } as const;
      const [releasable, released, answered, known] = await Promise.all([
        readContract(client, { ...ledger, functionName: "releasable", args: [payees, ZERO_HASH, zeroAddress, BigInt(index)] }),
        readContract(client, { ...ledger, functionName: "released", args: [wallet, zeroAddress, BigInt(index)] }),
        // `payoutAddress` reverts for an account that does not exist yet.
        byArtist ? orOnRevert(readContract(client, { ...accounts, functionName: "payoutAddress", args: [payee.artistId] }), null) : payee.account,
        byArtist ? orOnRevert(readContract(client, { ...accounts, functionName: "artist", args: [payee.artistId] }), null) : null,
      ]);
      // The accounts module answers the zero address while the account is frozen, or while a
      // change that moves the payout is pending: the share is held, and nobody is paid.
      const held = byArtist && answered !== null && isAddressEqual(answered, zeroAddress);
      const payout = held ? null : answered;
      let paused: SplitPayee["paused"] = null;
      let heldFor: Address | null = null;
      if (held && known) {
        const [identity, frozenUntil] = known;
        paused = BigInt(frozenUntil) > (await chainTime(client)) ? "frozen" : "changing";
        heldFor = identity.payout;
      }
      return {
        index,
        artistId: payee.artistId,
        kind: byArtist ? "artist" : "address",
        account: byArtist ? null : payee.account,
        listed: { artistId: payee.artistId, account: payee.account, share: payee.share },
        share: payee.share,
        percent: payee.share / (DENOMINATOR / 100),
        paidTo: payout,
        payoutAddress: payout,
        paused,
        heldFor,
        releasableBy: byArtist ? "payoutAddress" : "anyone",
        releasable,
        released,
      };
    })
  );
  return { wallet, payees: rows };
}

/** A collection of a token contract. */
export interface Collection {
  readonly id: bigint;
  readonly name: string;
  readonly metadataHash: Hex;
  readonly minted: number;
}

/**
 * The collections of a token contract, newest first, at most `limit` (default 100).
 * Collection names are free text from the chain: clean them before display.
 *
 * Contract: [`Stream6529.collectionCount`,
 * `collectionOf`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamBase.sol).
 */
export async function readCollections(
  client: Client,
  instance: StreamInstance,
  options: { readonly token?: Address; readonly limit?: number } = {}
): Promise<Collection[]> {
  await assertInstanceChain(client, instance);
  const onToken = { address: options.token ?? instance.addresses.stream, abi: stream6529Abi } as const;
  const count = await readContract(client, { ...onToken, functionName: "collectionCount" });
  const ids: bigint[] = [];
  for (let id = count; id >= 1n && ids.length < (options.limit ?? 100); id--) ids.push(id);
  const collections = await Promise.all(
    ids.map((id) => readContract(client, { ...onToken, functionName: "collectionOf", args: [id] }))
  );
  return collections.map((collection, index) => ({
    id: ids[index] ?? 0n,
    name: collection.name,
    metadataHash: collection.metadataHash,
    minted: collection.minted,
  }));
}

/**
 * The file ID of the CC0 1.0 legal text this instance stores: the `textFileId` of a CC0
 * license (`cc0License`).
 *
 * Contract:
 * [`StreamWorkFacts6529.cc0TextFileId`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamWorkFacts6529.sol).
 */
export async function readCc0TextFileId(client: Client, instance: StreamInstance): Promise<Hex> {
  await assertInstanceChain(client, instance);
  return readContract(client, { address: instance.addresses.workFacts, abi: streamWorkFacts6529Abi, functionName: "cc0TextFileId" });
}
