// SPDX-License-Identifier: Apache-2.0
import { bytesToHex, isAddressEqual, parseEventLogs, zeroAddress, type Address, type Client, type Hex } from "viem";
import { readContract } from "viem/actions";

import { INDEPENDENT_FORM, LISTING_STATUS, PRODUCT } from "../constants.js";
import { encodeIndependent721Config, encodeIndependentEditionOpen, encodeIndependentEditionsConfig, encodeIndependentMint } from "../encoding.js";
import { FlowError } from "../errors.js";
import { economicsResolverAbi } from "../generated/abis/EconomicsResolver.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
import { independentStreamDeployerAbi } from "../generated/abis/IndependentStreamDeployer.js";
import { independentStreamEditions6529Abi } from "../generated/abis/IndependentStreamEditions6529.js";
import { independentStreamRegistryAbi } from "../generated/abis/IndependentStreamRegistry.js";
import { uniformEditionAuctionAbi } from "../generated/abis/UniformEditionAuction.js";
import { independentConsent, listingSubject, saleId as saleIdOf } from "../hashing/ids.js";
import { itemHash, mediaHash } from "../hashing/items.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { readArtistId } from "../reads/accounts.js";
import { chainDeadline, orOnRevert } from "../reads/chain.js";
import { artistRegistrationTypedData, consentTypedData, signingDomains, walletProof } from "../signing/messages.js";
import type { MediaFile, PackageItem } from "../types.js";
import { readMintedToken, readStoredProfile, startedTokenId, type StartedSale } from "./curated.js";
import { assertReady, send, sign, type Sent, type StreamClients } from "./shared.js";

/** A random 32-byte salt for a deployment. */
export function randomSalt(): Hex {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

async function deploy(clients: StreamClients, instance: StreamInstance, deployer: Address, salt: Hex, config: Hex): Promise<Sent & { token: Address }> {
  const caller = await assertReady(clients, instance);
  const sent = await send(clients, instance, { address: deployer, abi: independentStreamDeployerAbi, functionName: "deploy", args: [salt, config] });
  const deployed = parseEventLogs({ abi: independentStreamDeployerAbi, logs: sent.receipt.logs, eventName: "Deployed" }).find(
    (log) => isAddressEqual(log.address, deployer) && isAddressEqual(log.args.caller, caller)
  );
  if (!deployed) throw new FlowError("MISSING_EVENT", "The transaction emitted no Deployed event from the deployer.");
  return { ...sent, token: deployed.args.token };
}

/**
 * Deploys an artist's own 1/1 contract (Independent Stream) from the approved template. The
 * contract is the artist's for good: every work minted there names this artist. It mints
 * nothing until it is listed (`listIndependentContract`).
 *
 * The artist ID is read from the chain for the connected wallet. `owner` is the ERC-173
 * owner marketplaces let edit the collection page; it has no power over works. Default: the
 * connected wallet. The deployment uses a lot of gas (about 23 million on Sepolia).
 *
 * Contract: [`IndependentStreamDeployer.deploy`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/independent/IndependentStreamDeployer.sol)
 * with `encodeIndependent721Config`.
 */
export async function deployIndependentContract(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly name: string; readonly symbol: string; readonly owner?: Address; readonly salt?: Hex }
): Promise<Sent & { token: Address }> {
  const account = await assertReady(clients, instance);
  const { artistId } = await readArtistId(clients.public, instance, account);
  const config = encodeIndependent721Config({
    name: args.name,
    symbol: args.symbol,
    workFacts: instance.addresses.workFacts,
    streamDirectory: instance.addresses.streamDirectory,
    artistId,
    owner: args.owner ?? account,
    renderer: instance.addresses.renderer,
  });
  return deploy(clients, instance, instance.addresses.independent721Deployer, args.salt ?? randomSalt(), config);
}

/**
 * Deploys the editions contract that partners an artist's 1/1 contract `master`. It is needed
 * only to sell editions of the artist's works, and must be listed too.
 *
 * Contract: [`IndependentStreamDeployer.deploy`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/independent/IndependentStreamDeployer.sol)
 * with `encodeIndependentEditionsConfig`.
 */
export async function deployIndependentEditions(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly name: string; readonly symbol: string; readonly master: Address; readonly owner?: Address; readonly salt?: Hex }
): Promise<Sent & { token: Address }> {
  const account = await assertReady(clients, instance);
  const { artistId } = await readArtistId(clients.public, instance, account);
  const config = encodeIndependentEditionsConfig({
    name: args.name,
    symbol: args.symbol,
    master: args.master,
    streamDirectory: instance.addresses.streamDirectory,
    artistId,
    owner: args.owner ?? account,
  });
  return deploy(clients, instance, instance.addresses.independentEditionsDeployer, args.salt ?? randomSalt(), config);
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
 * Lists an artist's contract in the Independent Stream module, so sales can mint into it. The
 * wallet signs a consent to the listing (and, if it has no account yet, a registration that
 * creates one), then sends `register`. A listed contract stays listed for good.
 *
 * The listing subject the wallet consents to is computed here from the plan (`listingSubject`),
 * not taken from an RPC. `profile` is needed only when the wallet has no account yet.
 * Signatures expire `lifetimeSeconds` (default 24 hours) after the chain's latest block.
 *
 * Contract: [`IndependentStreamRegistry.register`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/independent/IndependentStreamRegistry.sol);
 * messages `ArtistRegistration` and `Consent` in the accounts domain.
 *
 * @returns the transaction, or null when the contract was listed already.
 */
export async function listIndependentContract(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly token: Address;
    readonly profile?: { readonly profileId: Hex; readonly profileDocHash: Hex };
    readonly lifetimeSeconds?: number;
  }
): Promise<Sent | null> {
  const account = await assertReady(clients, instance);
  const registry = { address: instance.addresses.independentRegistry, abi: independentStreamRegistryAbi } as const;
  const listing = await readContract(clients.public, { ...registry, functionName: "listingOf", args: [args.token] });
  if (listing.status !== LISTING_STATUS.NONE) return null;
  const plan = await readListingPlan(clients.public, instance, args.token);
  const stored = await readStoredProfile(clients.public, instance, account);
  const profile = stored ?? args.profile;
  if (!profile) {
    throw new FlowError("INVALID_INPUT", "This wallet has no account yet: pass the profile fields its registration will store.");
  }
  const deadline = await chainDeadline(clients.public, args.lifetimeSeconds ?? 86_400);
  const domains = signingDomains(instance);
  const registration =
    stored === null ? await sign(clients, artistRegistrationTypedData(domains.accounts, { account, ...profile, deadline })) : "0x";
  const what = listingSubject(instance.protocol, { token: plan.token, form: plan.form, partner: plan.partner, feeShare: plan.feeShare, deadline });
  const consent = await sign(clients, consentTypedData(domains.accounts, { subject: instance.addresses.independentRegistry, what }));
  return send(clients, instance, {
    ...registry,
    functionName: "register",
    args: [
      args.token,
      {
        deployer: plan.deployer,
        profileId: profile.profileId,
        profileDocHash: profile.profileDocHash,
        deadline,
        registration,
        consent: walletProof(account, consent),
      },
    ],
  });
}

/**
 * The artist approves one item for one mint into their own 1/1 contract, with the royalty
 * rate its work gets (out of 100,000). Any wallet of the contract's artist may send it. The
 * approval can be changed until the item is minted. Nothing is sent when the item is approved
 * at this rate already.
 *
 * Contract: [`IndependentStreamRegistry.approveItem`, `itemOf`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/independent/IndependentStreamRegistry.sol).
 *
 * @throws FlowError `ITEM_NOT_APPROVED` when the item was minted already.
 */
export async function approveIndependentItem(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly token: Address; readonly item: PackageItem; readonly royaltyRate: number }
): Promise<Sent | null> {
  await assertReady(clients, instance);
  const registry = { address: instance.addresses.independentRegistry, abi: independentStreamRegistryAbi } as const;
  const hash = itemHash(instance.protocol, args.item);
  const current = await readContract(clients.public, { ...registry, functionName: "itemOf", args: [args.token, hash] });
  if (current.used) throw new FlowError("ITEM_NOT_APPROVED", "This item was minted already: an item mints once.");
  if (current.approved && current.royaltyRate === args.royaltyRate) return null;
  return send(clients, instance, { ...registry, functionName: "approveItem", args: [args.token, hash, args.royaltyRate] });
}

/**
 * A collaborator consents to an Independent Stream item at its royalty rate. The result is
 * one entry of `consents` for `startIndependentSale`. The consent holds until it is used.
 *
 * The item hash and the consent subject are computed here.
 *
 * Contract: message `Consent` with subject `token` and what `independentConsent(itemHash, royaltyRate)`,
 * checked by [`Accounts.requireConsent`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/identity/Accounts.sol)
 * when the item is minted.
 */
export async function signIndependentConsent(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly token: Address; readonly item: PackageItem; readonly royaltyRate: number }
): Promise<Hex> {
  const account = await assertReady(clients, instance);
  const what = independentConsent(instance.protocol, itemHash(instance.protocol, args.item), args.royaltyRate);
  const signature = await sign(clients, consentTypedData(signingDomains(instance).accounts, { subject: args.token, what }));
  return walletProof(account, signature);
}

/**
 * Starts the sale of an item the artist approved for their own contract: the work is minted
 * into the English auction. Anyone may send it. With `firstBid` (wei) the sender places the
 * first bid in the same transaction.
 *
 * If the item is minted already nothing is sent; the check compares item hashes, not only the
 * content (`readMintedToken`). The record is opened afterwards with `openRecord`.
 *
 * Contract: [`EnglishAuction.start`, `startWithBid`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/sales/EnglishAuction.sol)
 * with `encodeIndependentMint`.
 */
export async function startIndependentSale(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly token: Address;
    readonly item: PackageItem;
    readonly media: readonly MediaFile[];
    /** One per collaborator, in party order (`signIndependentConsent`). */
    readonly consents?: readonly Hex[];
    readonly firstBid?: bigint;
  }
): Promise<StartedSale> {
  await assertReady(clients, instance);
  if (mediaHash(instance.protocol, args.media) !== args.item.mediaHash) {
    throw new FlowError("INVALID_INPUT", "The media list does not hash to the item's mediaHash.");
  }
  const minted = await readMintedToken(clients.public, instance, args.token, args.item);
  if (minted !== null) return { tokenId: minted, saleId: saleIdOf(args.token, minted), sent: null };
  const request = encodeIndependentMint({ item: args.item, media: args.media, consents: args.consents ?? [] });
  const auction = { address: instance.addresses.englishAuction, abi: englishAuctionAbi } as const;
  const sent =
    args.firstBid === undefined
      ? await send(clients, instance, { ...auction, functionName: "start", args: [args.token, request] })
      : await send(clients, instance, { ...auction, functionName: "startWithBid", args: [args.token, request, zeroAddress], value: args.firstBid });
  const tokenId = startedTokenId(sent, instance, args.token);
  return { tokenId, saleId: saleIdOf(args.token, tokenId), sent };
}

/**
 * Opens the edition sale of an Independent Stream edition master, beside its 1/1 sale. Anyone
 * may send it while the 1/1 is open. Nothing is sent when it is open already.
 *
 * Contract: [`IndependentEditionAuction.open`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/independent/IndependentEditionAuction.sol)
 * with `encodeIndependentEditionOpen(item)`.
 */
export async function openIndependentEditionSale(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly editions: Address; readonly tokenId: bigint; readonly item: PackageItem }
): Promise<{ saleId: bigint; sent: Sent | null }> {
  await assertReady(clients, instance);
  const auction = { address: instance.addresses.independentEditionAuction, abi: uniformEditionAuctionAbi } as const;
  const editionSaleId = saleIdOf(args.editions, args.tokenId);
  const existing = await orOnRevert(readContract(clients.public, { ...auction, functionName: "auction", args: [editionSaleId] }), null);
  if (existing && existing.status !== 0) return { saleId: editionSaleId, sent: null };
  const sent = await send(clients, instance, {
    ...auction,
    functionName: "open",
    args: [args.editions, args.tokenId, encodeIndependentEditionOpen(args.item)],
  });
  return { saleId: editionSaleId, sent };
}
