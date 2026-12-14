// SPDX-License-Identifier: Apache-2.0
/**
 * The parts of the reads of a work that take a fact the caller has read already: the token's
 * item hash, its media list, a block number. `readWorkMint`, `readWorkItem` and `readWorkFiles`
 * read that fact and call them; `readWorkPage` reads it once and passes it to each, so that
 * every part of a page rests on the same answer.
 */
import { TransactionNotFoundError, getAbiItem, isAddressEqual, zeroAddress, type Address, type Client, type Hex } from "viem";
import { getTransaction } from "viem/actions";

import { LISTING_STATUS } from "../constants.js";
import { decodeStartCalldata } from "../encoding.js";
import { HistoryUnavailableError, StreamSdkError } from "../errors.js";
import { contentStoreAbi } from "../generated/abis/ContentStore.js";
import { independentStreamRegistryAbi } from "../generated/abis/IndependentStreamRegistry.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { streamWorkFacts6529Abi } from "../generated/abis/StreamWorkFacts6529.js";
import { workDeliveryAbi } from "../generated/abis/WorkDelivery.js";
import { itemHash, mediaHash } from "../hashing/items.js";
import type { StreamInstance } from "../instance.js";
import type { MediaFile, PackageItem } from "../types.js";
import { orOnRevert, scanEvents, type LogScanOptions } from "./chain.js";
import { readAt } from "./pinned.js";
import type { Listing, WorkFile, WorkItem, WorkMint } from "./work.js";

/**
 * How the instance's Independent Stream registry lists `token`, or null for the instance's
 * curated `Stream6529`, which the registry is not asked about. `blockNumber` pins the read.
 *
 * Every read of a work or of its sale asks this first. Any contract can answer `workOf` and
 * emit `WorkMinted`: the listing is what makes a contract's token an Independent Stream work.
 *
 * @throws StreamSdkError `NOT_LISTED` for a contract the registry never listed.
 */
export async function listingOf(client: Client, instance: StreamInstance, token: Address, blockNumber?: bigint): Promise<Listing | null> {
  if (isAddressEqual(token, instance.addresses.stream)) return null;
  // `entry` answers the status with the account's delisting counted in, and zeros for a contract never listed.
  const entry = await readAt(client, blockNumber, { address: instance.addresses.independentRegistry, abi: independentStreamRegistryAbi, functionName: "entry", args: [token] });
  if (entry.status === LISTING_STATUS.NONE) {
    throw new StreamSdkError(
      "NOT_LISTED",
      `${token} is not the Stream6529 of this instance, and its Independent Stream registry never listed it. A token of it is not a work of this instance.`
    );
  }
  return {
    status: entry.status === LISTING_STATUS.ACTIVE ? "active" : "delisted",
    artistId: entry.artistId,
    form: entry.form,
    partner: isAddressEqual(entry.partner, zeroAddress) ? null : entry.partner,
    feeShare: entry.feeShare,
    templateVersion: entry.templateVersion,
  };
}

const WORK_MINTED = /*#__PURE__*/ getAbiItem({ abi: stream6529Abi, name: "WorkMinted" });
const RECORD_OPENED = /*#__PURE__*/ getAbiItem({ abi: streamWorkFacts6529Abi, name: "RecordOpened" });

/**
 * What the mint of token `tokenId` recorded, or null when no mint event is found.
 *
 * `known.itemHash` is the item hash the caller read from the token (`workOf`); without it the
 * token is asked here. The event must carry that hash. `known.blockNumber` pins the reads of
 * the token.
 *
 * The token contract must map the content hash back to this token, unless the token was burned.
 * A burn leaves the mapping as it is, and a later mint of the same content points it at the
 * new token. `known.burned` says whether the caller read the token as burned; without it the
 * holder is read here, and only when the mapping names another token.
 */
export async function mintOf(
  client: Client,
  instance: StreamInstance,
  token: Address,
  tokenId: bigint,
  known: { readonly itemHash?: Hex; readonly blockNumber?: bigint; readonly burned?: boolean },
  options: LogScanOptions
): Promise<WorkMint | null> {
  const logs = await scanEvents(client, instance, { address: token, event: WORK_MINTED, args: { tokenId } }, options);
  const log = logs[0];
  if (!log) return null;
  const facts = log.args.facts;
  // `workOf` keeps answering for a burned token; `itemHashOf` reverts for one.
  const [minted, contentToken] = await Promise.all([
    known.itemHash ?? readAt(client, known.blockNumber, { address: token, abi: stream6529Abi, functionName: "workOf", args: [tokenId] }).then((work) => work.itemHash),
    readAt(client, known.blockNumber, { address: token, abi: stream6529Abi, functionName: "tokenOfContent", args: [facts.contentHash] }),
  ]);
  if (minted !== facts.itemHash) {
    throw new StreamSdkError("MISMATCH", "The WorkMinted event does not carry the item hash the token stores.");
  }
  if (contentToken !== 0n && contentToken !== tokenId) {
    // The contract mints a content hash again only while the token it names is burned, so the
    // mapping of a token that is not burned names that token. Only the token's own
    // nonexistent-token error says that it is burned.
    const burned =
      known.burned ??
      (await orOnRevert(readAt(client, known.blockNumber, { address: token, abi: stream6529Abi, functionName: "ownerOf", args: [tokenId] }), null, "ERC721NonexistentToken")) === null;
    if (!burned) throw new StreamSdkError("MISMATCH", "The token contract maps this content hash to another token.");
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

/**
 * The item token `tokenId` was minted from, or null when it cannot be found.
 *
 * `expected` is the item hash the caller read from the token: an item is returned only when it
 * hashes to exactly that value, and its media list to the item's `mediaHash`. `mint` answers
 * the work's mint, and is asked only when the record's event does not hold the item.
 */
export async function itemOf(
  client: Client,
  instance: StreamInstance,
  token: Address,
  tokenId: bigint,
  expected: Hex,
  mint: () => Promise<WorkMint | null>,
  options: LogScanOptions
): Promise<WorkItem | null> {
  const verified = (item: PackageItem, media: readonly MediaFile[] | null): boolean =>
    itemHash(instance.protocol, item) === expected && (media === null || mediaHash(instance.protocol, media) === item.mediaHash);

  const opened = await scanEvents(client, instance, { address: instance.addresses.workFacts, event: RECORD_OPENED, args: { token, tokenId } }, options);
  for (const log of opened) {
    if (verified(log.args.item, log.args.media)) {
      return { item: log.args.item, media: log.args.media, packageRoot: null, proof: null, source: "record", transactionHash: log.transactionHash, calledContract: null };
    }
  }

  const minted = await mint();
  if (!minted) return null;
  // The hash comes from a mined event, so a provider that does not know the transaction has pruned it.
  const transaction = await getTransaction(client, { hash: minted.transactionHash }).catch((error: unknown) => {
    if (error instanceof TransactionNotFoundError) {
      throw new HistoryUnavailableError(null, null, { what: `transaction ${minted.transactionHash}`, cause: error });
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
    transactionHash: minted.transactionHash,
    calledContract: transaction.to,
  };
}

/**
 * One file of a work's media list as the content store and the delivery module describe it:
 * its manifest's attributes, whether the chain holds every chunk, and its registered copies.
 * `blockNumber` pins the three reads.
 */
export async function describeFile(
  client: Client,
  instance: StreamInstance,
  token: Address,
  tokenId: bigint,
  file: { readonly fileId: Hex; readonly role: number },
  blockNumber?: bigint
): Promise<WorkFile> {
  const store = { address: instance.addresses.contentStore, abi: contentStoreAbi } as const;
  const [info, onChain, locators] = await Promise.all([
    readAt(client, blockNumber, { ...store, functionName: "fileInfo", args: [file.fileId] }),
    readAt(client, blockNumber, { ...store, functionName: "isComplete", args: [file.fileId] }),
    readAt(client, blockNumber, { address: instance.addresses.workDelivery, abi: workDeliveryAbi, functionName: "locators", args: [token, tokenId, file.fileId] }),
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
}
