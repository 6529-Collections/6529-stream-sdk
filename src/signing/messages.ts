// SPDX-License-Identifier: Apache-2.0
import { concat, type Address, type Hex } from "viem";

import type { StreamInstance } from "../instance.js";
import type { ArtistIdentity, PartyAcceptance } from "../types.js";

/**
 * Every EIP-712 message the 6529 Stream contracts check, as typed data ready for
 * `walletClient.signTypedData` (or `hashTypedData` to get the digest).
 *
 * Each signing contract uses the domain `(name, "1", chainId, itself)`. The tests check
 * every message here against digests and signatures the Solidity code produced and accepted.
 *
 * Source of the type strings: [`Typehashes.sol`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/interfaces/types/Typehashes.sol),
 * and beside their code for `WorkRules`, `SplitLedger` and `StatementLog`.
 */

/**
 * The EIP-712 domain of one signing contract: its name and version as it was compiled, the
 * chain, and its address. Take it from `signingDomains(instance)`; the names are generated
 * from the contracts' source per instance and are not constants of this library.
 */
export interface SigningDomain {
  readonly name: string;
  readonly version: string;
  readonly chainId: number;
  readonly verifyingContract: Address;
}

function domainOf(where: SigningDomain) {
  return { name: where.name, version: where.version, chainId: where.chainId, verifyingContract: where.verifyingContract } as const;
}

/** The signing domain of each contract of an instance. */
export function signingDomains(instance: StreamInstance) {
  type Contract = keyof StreamInstance["protocol"]["domainNames"];
  const at = (contract: Contract, verifyingContract: Address): SigningDomain => ({
    name: instance.protocol.domainNames[contract],
    version: instance.protocol.domainVersions[contract],
    chainId: instance.chainId,
    verifyingContract,
  });
  return {
    packageRegistry: at("packageRegistry", instance.addresses.packageRegistry),
    curationVerifier: at("curationVerifier", instance.addresses.curationVerifier),
    accounts: at("accounts", instance.addresses.accounts),
    workRules: at("workRules", instance.addresses.workRules),
    splitLedger: at("splitLedger", instance.addresses.splitLedger),
    statementLog: at("statementLog", instance.addresses.statementLog),
  } as const;
}

/**
 * The proof form the contracts read a wallet's signature in: the wallet's 20 bytes followed
 * by its signature (`abi.encodePacked(wallet, signature)`).
 *
 * Contract: [`Accounts.requireSigned`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/identity/Accounts.sol).
 */
export function walletProof(wallet: Address, signature: Hex): Hex {
  return concat([wallet, signature]).toLowerCase() as Hex;
}

// ----------------------------------------------------------------------- package registry

/**
 * A party accepts a package root. The first acceptance of a wallet creates its account with
 * these profile fields; every later one must repeat the stored fields.
 *
 * Type: `PackageAcceptance(bytes32 packageRoot,address account,bytes32 profileId,bytes32 profileDocHash,uint64 deadline)`
 *
 * Contract: checked by [`PackageRegistry.acceptPackage`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/curation/PackageRegistry.sol);
 * the digest is `PackageRegistry.acceptanceDigest`.
 */
export function packageAcceptanceTypedData(packageRegistry: SigningDomain, packageRoot: Hex, acceptance: PartyAcceptance) {
  return {
    domain: domainOf(packageRegistry),
    types: {
      PackageAcceptance: [
        { name: "packageRoot", type: "bytes32" },
        { name: "account", type: "address" },
        { name: "profileId", type: "bytes32" },
        { name: "profileDocHash", type: "bytes32" },
        { name: "deadline", type: "uint64" },
      ],
    },
    primaryType: "PackageAcceptance",
    message: {
      packageRoot,
      account: acceptance.account,
      profileId: acceptance.profileId,
      profileDocHash: acceptance.profileDocHash,
      deadline: acceptance.deadline,
    },
  } as const;
}

/** The lead artist's authorization to mint one approved item. */
export interface MoveToStream {
  readonly packageRoot: Hex;
  readonly itemHash: Hex;
  /** Any unused number; used once per artist. */
  readonly nonce: bigint;
  /** Unix seconds, on the chain's clock. */
  readonly deadline: bigint;
}

/**
 * The lead artist moves an approved item to Stream: the signature that lets anyone start the
 * work's sale, once.
 *
 * Type: `MoveToStream(bytes32 packageRoot,bytes32 itemHash,uint256 nonce,uint64 deadline)`
 *
 * Contract: checked by [`PackageRegistry.authorize`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/curation/PackageRegistry.sol)
 * when a sale starts; the digest is `PackageRegistry.moveDigest`.
 */
export function moveToStreamTypedData(packageRegistry: SigningDomain, move: MoveToStream) {
  return {
    domain: domainOf(packageRegistry),
    types: {
      MoveToStream: [
        { name: "packageRoot", type: "bytes32" },
        { name: "itemHash", type: "bytes32" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint64" },
      ],
    },
    primaryType: "MoveToStream",
    message: { packageRoot: move.packageRoot, itemHash: move.itemHash, nonce: move.nonce, deadline: move.deadline },
  } as const;
}

// ----------------------------------------------------------------------- curation verifier

/** A curation signer's approval of a package root. */
export interface PackageApproval {
  readonly packageRoot: Hex;
  /** The hash of the evidence (the vote and its snapshot) the approval rests on. */
  readonly evidenceHash: Hex;
  /** `Eip712CurationVerifier.signerEpoch(signer)` now; the approval counts only while it is unchanged. */
  readonly signerEpoch: bigint;
}

/**
 * A curation signer approves a package root. Only an account holding the curation signer role
 * can make a signature the registry accepts.
 *
 * Type: `PackageApproval(bytes32 packageRoot,bytes32 evidenceHash,uint256 signerEpoch)`
 *
 * Contract: checked by [`Eip712CurationVerifier`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/curation/Eip712CurationVerifier.sol)
 * for `PackageRegistry.registerPackage`; the digest is `approvalDigest`. The attestation the
 * registry takes is `abi.encode(signer, signature)`.
 */
export function packageApprovalTypedData(curationVerifier: SigningDomain, approval: PackageApproval) {
  return {
    domain: domainOf(curationVerifier),
    types: {
      PackageApproval: [
        { name: "packageRoot", type: "bytes32" },
        { name: "evidenceHash", type: "bytes32" },
        { name: "signerEpoch", type: "uint256" },
      ],
    },
    primaryType: "PackageApproval",
    message: { packageRoot: approval.packageRoot, evidenceHash: approval.evidenceHash, signerEpoch: approval.signerEpoch },
  } as const;
}

// ----------------------------------------------------------------------- accounts

/**
 * A wallet agrees to the account the Independent Stream module creates for it when it lists
 * its first contract.
 *
 * Type: `ArtistRegistration(address account,bytes32 profileId,bytes32 profileDocHash,uint64 deadline)`
 *
 * Contract: checked by [`Accounts.registerIndependent`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/identity/Accounts.sol),
 * called from `IndependentStreamRegistry.register`; the digest is `Accounts.registrationDigest`.
 */
export function artistRegistrationTypedData(accounts: SigningDomain, registration: PartyAcceptance) {
  return {
    domain: domainOf(accounts),
    types: {
      ArtistRegistration: [
        { name: "account", type: "address" },
        { name: "profileId", type: "bytes32" },
        { name: "profileDocHash", type: "bytes32" },
        { name: "deadline", type: "uint64" },
      ],
    },
    primaryType: "ArtistRegistration",
    message: {
      account: registration.account,
      profileId: registration.profileId,
      profileDocHash: registration.profileDocHash,
      deadline: registration.deadline,
    },
  } as const;
}

/**
 * An account consents to `what`, for the contract `subject` only. There is no deadline and no
 * nonce in the message: where one is needed it is inside `what` (see `listingSubject`).
 *
 * `what` is a hash: build it with `listingSubject` or `independentConsent` from values the
 * signer can see, never from a value an RPC answered.
 *
 * Type: `Consent(address subject,bytes32 what)`
 *
 * Contract: checked by [`Accounts.requireConsent`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/identity/Accounts.sol),
 * where `subject` is the calling contract; the digest is `Accounts.consentDigest`.
 */
export function consentTypedData(accounts: SigningDomain, consent: { readonly subject: Address; readonly what: Hex }) {
  return {
    domain: domainOf(accounts),
    types: {
      Consent: [
        { name: "subject", type: "address" },
        { name: "what", type: "bytes32" },
      ],
    },
    primaryType: "Consent",
    message: { subject: consent.subject, what: consent.what },
  } as const;
}

/**
 * An account's own identity change, signed by any wallet of the account.
 *
 * Type: `IdentityChange(uint256 artistId,address root,address payout,bytes32 profileId,bytes32 profileDocHash,uint256 nonce,uint64 deadline)`
 *
 * Contract: checked by [`Accounts`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/identity/Accounts.sol)
 * when the change is staged; the digest is `Accounts.changeDigest`. `nonce` is
 * `Accounts.changeNonce(artistId)`.
 */
export function identityChangeTypedData(
  accounts: SigningDomain,
  change: { readonly artistId: bigint; readonly next: ArtistIdentity; readonly nonce: bigint; readonly deadline: bigint }
) {
  return {
    domain: domainOf(accounts),
    types: {
      IdentityChange: [
        { name: "artistId", type: "uint256" },
        { name: "root", type: "address" },
        { name: "payout", type: "address" },
        { name: "profileId", type: "bytes32" },
        { name: "profileDocHash", type: "bytes32" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint64" },
      ],
    },
    primaryType: "IdentityChange",
    message: {
      artistId: change.artistId,
      root: change.next.root,
      payout: change.next.payout,
      profileId: change.next.profileId,
      profileDocHash: change.next.profileDocHash,
      nonce: change.nonce,
      deadline: change.deadline,
    },
  } as const;
}

/**
 * The new root accepts a replacement of an account's root by the network.
 *
 * Type: `ReplacementAcceptance(uint256 artistId,address root,address payout,bytes32 profileId,bytes32 profileDocHash,bytes32 evidenceHash,uint64 deadline)`
 *
 * Contract: checked by [`Accounts`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/identity/Accounts.sol);
 * the digest is `Accounts.replacementDigest`.
 */
export function replacementAcceptanceTypedData(
  accounts: SigningDomain,
  replacement: { readonly artistId: bigint; readonly next: ArtistIdentity; readonly evidenceHash: Hex; readonly deadline: bigint }
) {
  return {
    domain: domainOf(accounts),
    types: {
      ReplacementAcceptance: [
        { name: "artistId", type: "uint256" },
        { name: "root", type: "address" },
        { name: "payout", type: "address" },
        { name: "profileId", type: "bytes32" },
        { name: "profileDocHash", type: "bytes32" },
        { name: "evidenceHash", type: "bytes32" },
        { name: "deadline", type: "uint64" },
      ],
    },
    primaryType: "ReplacementAcceptance",
    message: {
      artistId: replacement.artistId,
      root: replacement.next.root,
      payout: replacement.next.payout,
      profileId: replacement.next.profileId,
      profileDocHash: replacement.next.profileDocHash,
      evidenceHash: replacement.evidenceHash,
      deadline: replacement.deadline,
    },
  } as const;
}

// ----------------------------------------------------------------------- work rules

/** What every work-rules signature names: the work, and the state it was signed for. */
export interface WorkChange {
  readonly token: Address;
  readonly tokenId: bigint;
  /** `workStateHash` of the work now. The signature is void once the state changes. */
  readonly stateHash: Hex;
  /** Unix seconds, on the chain's clock. */
  readonly deadline: bigint;
}

/**
 * Every party agrees to relicense a work. `licenseKey` is `licenseKey(spdxId)` of the new
 * license and `textFileId` the file ID of its text.
 *
 * Type: `Relicense(address token,uint256 tokenId,bytes32 licenseKey,bytes32 textFileId,bytes32 stateHash,uint64 deadline)`
 *
 * Contract: checked by [`WorkRules.relicense`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/records/WorkRules.sol),
 * one signature per party, and the network makes the call.
 */
export function relicenseTypedData(workRules: SigningDomain, change: WorkChange & { readonly licenseKey: Hex; readonly textFileId: Hex }) {
  return {
    domain: domainOf(workRules),
    types: {
      Relicense: [
        { name: "token", type: "address" },
        { name: "tokenId", type: "uint256" },
        { name: "licenseKey", type: "bytes32" },
        { name: "textFileId", type: "bytes32" },
        { name: "stateHash", type: "bytes32" },
        { name: "deadline", type: "uint64" },
      ],
    },
    primaryType: "Relicense",
    message: {
      token: change.token,
      tokenId: change.tokenId,
      licenseKey: change.licenseKey,
      textFileId: change.textFileId,
      stateHash: change.stateHash,
      deadline: change.deadline,
    },
  } as const;
}

/**
 * Every party agrees to change a work's royalty rate (`rate` out of 100,000).
 *
 * Type: `RoyaltyRateChange(address token,uint256 tokenId,uint24 rate,bytes32 stateHash,uint64 deadline)`
 *
 * Contract: checked by [`WorkRules.setRoyaltyRate`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/records/WorkRules.sol),
 * one signature per party, and the network makes the call.
 */
export function royaltyRateChangeTypedData(workRules: SigningDomain, change: WorkChange & { readonly rate: number }) {
  return {
    domain: domainOf(workRules),
    types: {
      RoyaltyRateChange: [
        { name: "token", type: "address" },
        { name: "tokenId", type: "uint256" },
        { name: "rate", type: "uint24" },
        { name: "stateHash", type: "bytes32" },
        { name: "deadline", type: "uint64" },
      ],
    },
    primaryType: "RoyaltyRateChange",
    message: { token: change.token, tokenId: change.tokenId, rate: change.rate, stateHash: change.stateHash, deadline: change.deadline },
  } as const;
}

/**
 * The lead artist gives up powers over a work for good. `powers` is a mask of `WORK_POWERS`.
 *
 * Type: `RenouncePowers(address token,uint256 tokenId,uint16 powers,bytes32 stateHash,uint64 deadline)`
 *
 * Contract: checked by [`WorkRules.renounce`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/records/WorkRules.sol).
 */
export function renouncePowersTypedData(workRules: SigningDomain, change: WorkChange & { readonly powers: number }) {
  return {
    domain: domainOf(workRules),
    types: {
      RenouncePowers: [
        { name: "token", type: "address" },
        { name: "tokenId", type: "uint256" },
        { name: "powers", type: "uint16" },
        { name: "stateHash", type: "bytes32" },
        { name: "deadline", type: "uint64" },
      ],
    },
    primaryType: "RenouncePowers",
    message: { token: change.token, tokenId: change.tokenId, powers: change.powers, stateHash: change.stateHash, deadline: change.deadline },
  } as const;
}

// ----------------------------------------------------------------------- split ledger

/** A payee lets someone else send its share of a vault to `recipient`. */
export interface ReleaseAuthorization {
  /** The split wallet (vault). */
  readonly wallet: Address;
  /** The asset; the zero address for ETH. */
  readonly asset: Address;
  /** The payee's index in the wallet's payee list. */
  readonly payee: bigint;
  /** The signer: the payee's account. */
  readonly account: Address;
  readonly recipient: Address;
  /** The exact amount; `2n ** 256n - 1n` for everything releasable. */
  readonly amount: bigint;
  /** Any unused number; used once per signer. */
  readonly nonce: bigint;
  /** Unix seconds, on the chain's clock. */
  readonly deadline: bigint;
}

/**
 * A payee authorizes a release of its share to a recipient, relayed by anyone.
 *
 * Type: `ReleaseAuthorization(address wallet,address asset,uint256 payee,address account,address recipient,uint256 amount,uint256 nonce,uint256 deadline)`
 *
 * Contract: checked by [`SplitLedger.releaseWithAuthorization`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/economics/SplitLedger.sol);
 * the digest is `SplitLedger.releaseDigest`.
 */
export function releaseAuthorizationTypedData(splitLedger: SigningDomain, authorization: ReleaseAuthorization) {
  return {
    domain: domainOf(splitLedger),
    types: {
      ReleaseAuthorization: [
        { name: "wallet", type: "address" },
        { name: "asset", type: "address" },
        { name: "payee", type: "uint256" },
        { name: "account", type: "address" },
        { name: "recipient", type: "address" },
        { name: "amount", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "ReleaseAuthorization",
    message: {
      wallet: authorization.wallet,
      asset: authorization.asset,
      payee: authorization.payee,
      account: authorization.account,
      recipient: authorization.recipient,
      amount: authorization.amount,
      nonce: authorization.nonce,
      deadline: authorization.deadline,
    },
  } as const;
}

// ----------------------------------------------------------------------- statement log

/** A statement about a token or a work (`IStatementLog.Statement`). */
export interface Statement {
  /** The token contract, or zero when `id` is a work ID. */
  readonly token: Address;
  readonly id: bigint;
  readonly kind: Hex;
  readonly schema: Hex;
  /** The hash of the statement's document: `algorithm` 1 keccak256, 2 SHA-256, 3 BLAKE3. */
  readonly content: { readonly algorithm: number; readonly digest: Hex };
  readonly uri: string;
  readonly fileId: Hex;
  readonly supersedes: Hex;
}

/**
 * A signer authorizes one statement in a role, relayed by anyone.
 *
 * Type: `Authorization(uint8 role,address signer,uint256 nonce,uint64 deadline,Statement statement)`
 * with `Statement(address token,uint256 id,bytes32 kind,bytes32 schema,HashRef content,string uri,bytes32 fileId,bytes32 supersedes)`
 * and `HashRef(uint16 algorithm,bytes32 digest)`.
 *
 * Contract: checked by [`StatementLog.appendSigned`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/records/StatementLog.sol);
 * the digest is `StatementLog.authorizationDigest`.
 */
export function statementAuthorizationTypedData(
  statementLog: SigningDomain,
  authorization: {
    /** `STATEMENT_ROLE`. */
    readonly role: number;
    readonly signer: Address;
    readonly nonce: bigint;
    readonly deadline: bigint;
    readonly statement: Statement;
  }
) {
  return {
    domain: domainOf(statementLog),
    types: {
      Authorization: [
        { name: "role", type: "uint8" },
        { name: "signer", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint64" },
        { name: "statement", type: "Statement" },
      ],
      Statement: [
        { name: "token", type: "address" },
        { name: "id", type: "uint256" },
        { name: "kind", type: "bytes32" },
        { name: "schema", type: "bytes32" },
        { name: "content", type: "HashRef" },
        { name: "uri", type: "string" },
        { name: "fileId", type: "bytes32" },
        { name: "supersedes", type: "bytes32" },
      ],
      HashRef: [
        { name: "algorithm", type: "uint16" },
        { name: "digest", type: "bytes32" },
      ],
    },
    primaryType: "Authorization",
    message: {
      role: authorization.role,
      signer: authorization.signer,
      nonce: authorization.nonce,
      deadline: authorization.deadline,
      statement: authorization.statement,
    },
  } as const;
}
