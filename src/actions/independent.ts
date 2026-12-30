// SPDX-License-Identifier: Apache-2.0
import { bytesToHex, isAddressEqual, parseEventLogs, zeroAddress, type Address,  type Hex } from "viem";
import { readContract } from "viem/actions";

import { LISTING_STATUS } from "../constants.js";
import { encodeIndependent721Config, encodeIndependentEditionOpen, encodeIndependentEditionsConfig, encodeIndependentMint } from "../encoding.js";
import { FlowError } from "../errors.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
import { accountsAbi } from "../generated/abis/Accounts.js";
import { independentStream6529Abi } from "../generated/abis/IndependentStream6529.js";
import { independentStreamDeployerAbi } from "../generated/abis/IndependentStreamDeployer.js";
import { independentStreamRegistryAbi } from "../generated/abis/IndependentStreamRegistry.js";
import { uniformEditionAuctionAbi } from "../generated/abis/UniformEditionAuction.js";
import { artistIdAddress, independentConsent, listingSubject, saleId as saleIdOf } from "../hashing/ids.js";
import { itemHash } from "../hashing/items.js";
import { type StreamInstance } from "../instance.js";
import { assertMediaList } from "../media.js";
import { assertPrimaryTermsSupported } from "../primaryTerms.js";
import { readArtistId, readIsWallet } from "../reads/accounts.js";
import { chainDeadline, orOnRevert } from "../reads/chain.js";
import { artistRegistrationTypedData, consentTypedData, signingDomains, walletProof } from "../signing/messages.js";
import { itemProblems } from "../items.js";
import type { MediaFile, PackageItem } from "../types.js";
import { readIndependentApproval, readListingPlan, readMintedToken } from "../reads/creation.js";
import { startedTokenId, type StartedSale } from "./curated.js";
import { assertReady, send, sign, type Sent, type StreamClients } from "./shared.js";

/**
 * Refuses an item for `token` that breaks a rule `itemProblems` checks, naming the rule, before
 * anything is signed or sent. The first party is checked against the creator ID the registry
 * lists `token` for. A contract the registry has not listed has none: the registry refuses the
 * approval itself then.
 */
async function assertItem(clients: StreamClients, instance: StreamInstance, token: Address, item: PackageItem): Promise<void> {
  const listing = await readContract(clients.public, { address: instance.addresses.independentRegistry, abi: independentStreamRegistryAbi, functionName: "listingOf", args: [token] });
  const problems = itemProblems(item, { independent: true, ...(listing.status === LISTING_STATUS.NONE ? {} : { artistId: listing.artistId }) });
  if (problems.length > 0) {
    throw new FlowError("INVALID_INPUT", `The item breaks ${problems.length === 1 ? "a rule" : "rules"}: ${problems.map((problem) => `${problem.message} (${problem.rule})`).join(" ")}`);
  }
}

/** A random 32-byte salt for a deployment. */
function randomSalt(): Hex {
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

/** The creator ID a deployment binds its contract to: the one given (checked), or the wallet's own. */
async function deployArtistId(clients: StreamClients, instance: StreamInstance, account: Address, given: bigint | undefined): Promise<bigint> {
  const own = await readArtistId(clients.public, instance, account);
  if (given === undefined || given === own.artistId) return own.artistId;
  // `isWallet` answers false for a wallet that does not act for the account, known or not. A
  // revert is a failed read, and is thrown.
  if (!(await readIsWallet(clients.public, instance, given, account))) {
    throw new FlowError("INVALID_INPUT", `Wallet ${account} does not act for artist ${given}.`);
  }
  return given;
}

/**
 * Deploys a creator's own 1/1 contract (Independent Stream) from the approved template. The
 * contract is the creator's for good: every work minted there names this creator. It mints
 * nothing until it is listed (`listIndependentContract`).
 *
 * The contract is bound to one creator ID for good. By default that is the ID of the account
 * the connected wallet is the root of, or the ID its new account gets. A wallet that acts for
 * an account only through consolidation must pass that account's `artistId`. The chain has no
 * lookup from such a wallet to its account, and the default would bind the contract to a new
 * one-wallet account. A given `artistId` is checked: the wallet must act for it.
 *
 * `owner` is the ERC-173 owner marketplaces let edit the collection page; it has no power
 * over works. Default: the connected wallet. The deployment uses about 23 million gas: on
 * Sepolia, the deployment in transaction
 * `0xf87bb1c31da78f0a3c7f0726c470b2ebcb078cb2a89f5cc2a1aea7670e0e710d` of 28 November 2026 used
 * 23,025,226.
 *
 * Contract:
 * [`IndependentStreamDeployer.deploy`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamDeployer.sol)
 * with `encodeIndependent721Config`.
 */
export async function deployIndependentContract(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly name: string; readonly symbol: string; readonly artistId?: bigint; readonly owner?: Address; readonly salt?: Hex }
): Promise<Sent & { token: Address }> {
  const account = await assertReady(clients, instance);
  const artistId = await deployArtistId(clients, instance, account, args.artistId);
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
 * Deploys the editions contract that partners a creator's 1/1 contract `master`. It is needed
 * only to sell editions of the creator's works, and must be listed too.
 *
 * Contract:
 * [`IndependentStreamDeployer.deploy`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamDeployer.sol)
 * with `encodeIndependentEditionsConfig`.
 */
export async function deployIndependentEditions(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly name: string;
    readonly symbol: string;
    readonly master: Address;
    /** As for `deployIndependentContract`. Default: the creator ID of `master`. */
    readonly artistId?: bigint;
    readonly owner?: Address;
    readonly salt?: Hex;
  }
): Promise<Sent & { token: Address }> {
  const account = await assertReady(clients, instance);
  const masterArtistId = await readContract(clients.public, { address: args.master, abi: independentStream6529Abi, functionName: "artistId" });
  const artistId = await deployArtistId(clients, instance, account, args.artistId ?? masterArtistId);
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

/**
 * Lists a creator's contract in the Independent Stream module, so sales can mint into it. The
 * wallet signs a consent to the listing, then sends `register`.
 *
 * A contract is listed once and cannot return to unlisted. The network can set it to delisted,
 * which stops new works and sales there.
 *
 * Whose account it is comes from the contract: its `artistId()`. If no account with that ID
 * exists yet, the listing creates it, which needs a registration signed by the wallet whose
 * number the ID is, and `profile`: the fields the new account stores. Otherwise the
 * account's stored profile is used, and any wallet of the account can sign the consent.
 *
 * The listing subject the wallet consents to is computed here from the plan (`listingSubject`),
 * not taken from an RPC. Signatures expire `lifetimeSeconds` (default 24 hours) after the
 * chain's latest block.
 *
 * Contract:
 * [`IndependentStreamRegistry.register`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamRegistry.sol);
 * messages `ArtistRegistration` and `Consent` in the accounts domain.
 *
 * @returns the transaction, or null when the contract was listed already (also when it was
 * delisted since: read `readEditionVenue` or the registry's `listingOf` for its status).
 */
export async function listIndependentContract(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly token: Address;
    /**
     * The network's share the creator was shown and agreed to (`readListingPlan(...).feeShare`,
     * out of 100,000). The consent the wallet signs commits to the share, but shows only a
     * hash; if the share on chain is no longer this one, nothing is signed.
     */
    readonly expectedFeeShare: number;
    readonly profile?: { readonly profileId: Hex; readonly profileDocHash: Hex };
    readonly lifetimeSeconds?: number;
  }
): Promise<Sent | null> {
  const account = await assertReady(clients, instance);
  const registry = { address: instance.addresses.independentRegistry, abi: independentStreamRegistryAbi } as const;
  const listing = await readContract(clients.public, { ...registry, functionName: "listingOf", args: [args.token] });
  if (listing.status !== LISTING_STATUS.NONE) return null;
  const plan = await readListingPlan(clients.public, instance, args.token);
  if (plan.feeShare !== args.expectedFeeShare) {
    throw new FlowError("MISMATCH", `The network's share for a new listing is ${plan.feeShare} of 100,000 now, not the ${args.expectedFeeShare} that was agreed to.`);
  }
  // The registry creates the account when the address whose number the token's artist ID is
  // has no account with that ID (`_identify`); the registration is that address's signature.
  const accounts = { address: instance.addresses.accounts, abi: accountsAbi } as const;
  const artistId = await readContract(clients.public, { address: args.token, abi: independentStream6529Abi, functionName: "artistId" });
  const root = artistIdAddress(artistId);
  const exists = (await readContract(clients.public, { ...accounts, functionName: "artistIdOf", args: [root] })) === artistId;
  let profile: { readonly profileId: Hex; readonly profileDocHash: Hex } | undefined;
  if (exists) {
    const [identity] = await readContract(clients.public, { ...accounts, functionName: "artist", args: [artistId] });
    profile = { profileId: identity.profileId, profileDocHash: identity.profileDocHash };
  } else {
    if (!isAddressEqual(account, root)) {
      throw new FlowError("INVALID_INPUT", `Artist ${artistId} has no account yet, and only ${root} can sign the registration that creates it.`);
    }
    profile = args.profile;
  }
  if (!profile) {
    throw new FlowError("INVALID_INPUT", "This artist has no account yet: pass the profile fields its registration stores.");
  }
  const deadline = await chainDeadline(clients.public, args.lifetimeSeconds ?? 86_400);
  const domains = signingDomains(instance);
  const registration = exists ? "0x" : await sign(clients, artistRegistrationTypedData(domains.accounts, { account, ...profile, deadline }));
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
 * The creator approves one item for one mint into their own 1/1 contract, with the royalty rate
 * its work gets (out of 100,000). Any wallet of the contract's creator can send it.
 *
 * The approval can be changed until the item is minted. Nothing is sent when an approval at
 * this rate is in force already. The registry uses an approval only while the wallet that made
 * it is a wallet of the creator's account (`readIndependentApproval`). When that wallet has
 * left the account, the approval is sent again from the connected wallet.
 *
 * Contract: [`IndependentStreamRegistry.approveItem`, `itemOf`,
 * `listingOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamRegistry.sol).
 *
 * @throws FlowError `INVALID_INPUT` when the item breaks a rule `itemProblems` checks for an
 * creator's own contract. The first party is checked against the creator ID the contract is
 * listed for.
 * @throws FlowError `ITEM_NOT_APPROVED` when the item was minted already.
 */
export async function approveIndependentItem(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly token: Address; readonly item: PackageItem; readonly royaltyRate: number }
): Promise<Sent | null> {
  assertPrimaryTermsSupported(instance, args.item);
  await assertReady(clients, instance);
  await assertItem(clients, instance, args.token, args.item);
  const registry = { address: instance.addresses.independentRegistry, abi: independentStreamRegistryAbi } as const;
  const hash = itemHash(instance.protocol, args.item);
  const current = await readIndependentApproval(clients.public, instance, { token: args.token, itemHash: hash });
  if (current.used) throw new FlowError("ITEM_NOT_APPROVED", "This item was minted already: an item mints once.");
  // An approval whose approver has left the artist's account is not used: it is made again.
  if (current.inForce && current.royaltyRate === args.royaltyRate) return null;
  return send(clients, instance, { ...registry, functionName: "approveItem", args: [args.token, hash, args.royaltyRate] });
}

/**
 * A collaborator consents to an Independent Stream item at its royalty rate. The result is
 * one entry of `consents` for `startIndependentSale`. The consent holds until it is used.
 *
 * The item hash and the consent subject are computed here.
 *
 * Contract: message `Consent` with subject `token` and what `independentConsent(itemHash,
 * royaltyRate)`, checked by
 * [`Accounts.requireConsent`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/identity/Accounts.sol)
 * when the item is minted.
 *
 * @throws FlowError `INVALID_INPUT` when the item breaks a rule `itemProblems` checks for an
 * creator's own contract, as for `approveIndependentItem`.
 * @throws FlowError `ITEM_NOT_APPROVED` when no approval of the item at this rate is in force
 * (`readIndependentApproval`).
 */
export async function signIndependentConsent(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly token: Address; readonly item: PackageItem; readonly royaltyRate: number }
): Promise<Hex> {
  assertPrimaryTermsSupported(instance, args.item);
  const account = await assertReady(clients, instance);
  await assertItem(clients, instance, args.token, args.item);
  // The collaborator consents to what the artist approved: the same item at the same rate.
  const approval = await readIndependentApproval(clients.public, instance, { token: args.token, itemHash: itemHash(instance.protocol, args.item) });
  if (!approval.inForce || approval.royaltyRate !== args.royaltyRate) {
    throw new FlowError(
      "ITEM_NOT_APPROVED",
      "The artist has no approval in force for this item at this royalty rate: it was not approved at this rate, it was minted already, or the wallet that approved it has left the artist's account."
    );
  }
  const what = independentConsent(instance.protocol, itemHash(instance.protocol, args.item), args.royaltyRate);
  const signature = await sign(clients, consentTypedData(signingDomains(instance).accounts, { subject: args.token, what }));
  return walletProof(account, signature);
}

/**
 * Starts the sale of an item the creator approved for their own contract: the work is minted
 * into the English auction. Anyone can send it. With `firstBid` (wei) the sender places the
 * first bid in the same transaction.
 *
 * If the item is minted already nothing is sent. The check compares item hashes as well as the
 * content (`readMintedToken`). The record is opened afterwards with `openRecord`.
 *
 * The media list is checked first against the rules the registry applies to it. A list has 1
 * to `MAX_MEDIA_FILES` (32) files and one primary file, which comes first and carries the
 * item's `contentHash`, and it hashes to the item's `mediaHash`.
 *
 * Contract: [`EnglishAuction.start`,
 * `startWithBid`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/EnglishAuction.sol)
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
  assertPrimaryTermsSupported(instance, args.item);
  await assertReady(clients, instance);
  // The registry reverts for such a list with `InvalidMintRequest`, which names no reason.
  assertMediaList(instance.protocol, args.item, args.media);
  const minted = await readMintedToken(clients.public, instance, args.token, args.item);
  if (minted !== null) return { tokenId: minted, saleId: saleIdOf(args.token, minted), sent: null, alreadyStarted: null };
  const request = encodeIndependentMint({ item: args.item, media: args.media, consents: args.consents ?? [] });
  const auction = { address: instance.addresses.englishAuction, abi: englishAuctionAbi } as const;
  const sent =
    args.firstBid === undefined
      ? await send(clients, instance, { ...auction, functionName: "start", args: [args.token, request] })
      : await send(clients, instance, { ...auction, functionName: "startWithBid", args: [args.token, request, zeroAddress], value: args.firstBid });
  const tokenId = startedTokenId(sent, instance, args.token);
  return { tokenId, saleId: saleIdOf(args.token, tokenId), sent, alreadyStarted: null };
}

/**
 * Opens the edition sale of an Independent Stream edition master, beside its 1/1 sale. Anyone
 * can send it, from the start of the 1/1 until 15 minutes after the 1/1 ends. Nothing is sent
 * when it is open already.
 *
 * Contract:
 * [`IndependentEditionAuction.open`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentEditionAuction.sol)
 * with `encodeIndependentEditionOpen(item)`.
 */
export async function openIndependentEditionSale(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly editions: Address; readonly tokenId: bigint; readonly item: PackageItem }
): Promise<{ saleId: bigint; sent: Sent | null }> {
  assertPrimaryTermsSupported(instance, args.item);
  await assertReady(clients, instance);
  const auction = { address: instance.addresses.independentEditionAuction, abi: uniformEditionAuctionAbi } as const;
  const editionSaleId = saleIdOf(args.editions, args.tokenId);
  // The auction reverts with UnknownAuction for a sale nobody opened. Only that error says so.
  const existing = await orOnRevert(readContract(clients.public, { ...auction, functionName: "auction", args: [editionSaleId] }), null, "UnknownAuction");
  if (existing && existing.status !== 0) return { saleId: editionSaleId, sent: null };
  const sent = await send(clients, instance, {
    ...auction,
    functionName: "open",
    args: [args.editions, args.tokenId, encodeIndependentEditionOpen(args.item)],
  });
  return { saleId: editionSaleId, sent };
}
