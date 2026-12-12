// SPDX-License-Identifier: Apache-2.0
import type { Address, Client, Hex } from "viem";
import { readContract } from "viem/actions";

import { SLOT_RENDERER } from "../constants.js";
import { FlowError, StreamSdkError } from "../errors.js";
import { contentStoreAbi } from "../generated/abis/ContentStore.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { streamWorkFacts6529Abi } from "../generated/abis/StreamWorkFacts6529.js";
import { workDeliveryAbi } from "../generated/abis/WorkDelivery.js";
import { workRulesAbi } from "../generated/abis/WorkRules.js";
import { licenseKey } from "../hashing/items.js";
import { workStateHash, type WorkState } from "../hashing/workState.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { chainDeadline } from "../reads/chain.js";
import { readAt } from "../reads/pinned.js";
import type { WorkRef } from "../reads/work.js";
import { relicenseTypedData, renouncePowersTypedData, royaltyRateChangeTypedData, signingDomains, walletProof } from "../signing/messages.js";
import type { License } from "../types.js";
import { assertReady, send, sign, type Sent, type StreamClients } from "./shared.js";
import { tracked, type Progress } from "./steps.js";

/** A work's changeable state and the hash that names it. */
export interface WorkStateRead extends WorkState {
  /** `workStateHash` of the fields above, computed here. */
  readonly stateHash: Hex;
  /** `WORK_POWERS` bits the artist has given up for good. */
  readonly renouncedPowers: number;
  /** When someone other than the artist asked to finalize (Unix seconds), or 0. */
  readonly finalizeNoticeAt: number;
  readonly finalized: boolean;
}

/**
 * A work's changeable state (record file, license, royalty rate, renderer, version) and its
 * state hash, computed here from the fields read and checked against the contract's own
 * answer.
 *
 * Every signature over a change to a work names this hash, so the signer can see which state
 * they sign for.
 *
 * Contract: [`WorkRules.versionOf`, `workStateHash`, `renouncedPowers`,
 * `finalizeNoticeAt`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/records/WorkRules.sol),
 * `StreamWorkFacts6529.factsOf`, `Stream6529.workOf`, `moduleOf`.
 *
 * @throws StreamSdkError `MISMATCH` if the hash computed here is not the contract's.
 */
export async function readWorkState(client: Client, instance: StreamInstance, ref: WorkRef): Promise<WorkStateRead> {
  await assertInstanceChain(client, instance);
  const token = ref.token ?? instance.addresses.stream;
  const rules = { address: instance.addresses.workRules, abi: workRulesAbi } as const;
  const at = [token, ref.tokenId] as const;
  const [facts, work, module, version, expected, renouncedPowers, finalizeNoticeAt] = await Promise.all([
    readContract(client, { address: instance.addresses.workFacts, abi: streamWorkFacts6529Abi, functionName: "factsOf", args: at }),
    readContract(client, { address: token, abi: stream6529Abi, functionName: "workOf", args: [ref.tokenId] }),
    readContract(client, { address: token, abi: stream6529Abi, functionName: "moduleOf", args: [SLOT_RENDERER] }),
    readContract(client, { ...rules, functionName: "versionOf", args: at }),
    readContract(client, { ...rules, functionName: "workStateHash", args: at }),
    readContract(client, { ...rules, functionName: "renouncedPowers", args: at }),
    readContract(client, { ...rules, functionName: "finalizeNoticeAt", args: at }),
  ]);
  const state: WorkState = {
    rules: instance.addresses.workRules,
    token,
    tokenId: ref.tokenId,
    version,
    recordFileId: facts.recordFileId,
    licenseId: facts.licenseId,
    licenseTextFileId: facts.licenseTextFileId,
    royaltyRate: work.royaltyRate,
    renderer: facts.finalized ? facts.renderer : module,
  };
  const stateHash = workStateHash(instance.protocol, state);
  if (stateHash !== expected) {
    throw new StreamSdkError("MISMATCH", "The work state hash computed here is not the one WorkRules answers.");
  }
  return { ...state, stateHash, renouncedPowers, finalizeNoticeAt, finalized: facts.finalized };
}

/**
 * The lead artist points a work at a new descriptive record, until the record is finalized.
 *
 * The new record must be stored in full in the content store as one chunk, as it is
 * (`storeFile` of a small JSON does that). Any wallet of the lead artist's account can send
 * it.
 *
 * The call names the state it was made for (read and computed here), so it fails instead of
 * overwriting a change someone made in between.
 *
 * Contract:
 * [`WorkRules.setRecord`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/records/WorkRules.sol).
 */
export async function setRecord(clients: StreamClients, instance: StreamInstance, args: WorkRef & { readonly recordFileId: Hex }): Promise<Sent> {
  await assertReady(clients, instance);
  const state = await readWorkState(clients.public, instance, args);
  return send(clients, instance, {
    address: instance.addresses.workRules,
    abi: workRulesAbi,
    functionName: "setRecord",
    args: [state.token, args.tokenId, args.recordFileId, state.stateHash],
  });
}

/**
 * Finalizes a work's record: from then on its descriptive record and its renderer are fixed. A
 * wallet of the lead artist's account finalizes at once.
 *
 * A wallet outside the lead artist's account can finalize once the first sale has an outcome.
 * Its first call only records a notice, and a call from 14 days later
 * (`WorkRules.FINALIZE_NOTICE`) finalizes the record as it then stands.
 *
 * On `sepolia-r12`, that wallet's call reverts with `NotRecordsModule` when the `WorkRules`
 * contract of the instance is no longer the token's records module. `sepolia-r10` runs
 * earlier code, whose `WorkRules` records a notice in that state too.
 *
 * Contract:
 * [`WorkRules.finalize`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/records/WorkRules.sol).
 *
 * @returns the transaction, and whether the record is finalized now (false after a notice).
 */
export async function finalizeRecord(clients: StreamClients, instance: StreamInstance, ref: WorkRef): Promise<Sent & { finalized: boolean }> {
  await assertReady(clients, instance);
  const state = await readWorkState(clients.public, instance, ref);
  const sent = await send(clients, instance, {
    address: instance.addresses.workRules,
    abi: workRulesAbi,
    functionName: "finalize",
    args: [state.token, ref.tokenId, state.stateHash],
  });
  const facts = await readContract(clients.public, {
    address: instance.addresses.workFacts,
    abi: streamWorkFacts6529Abi,
    functionName: "factsOf",
    args: [state.token, ref.tokenId],
  });
  return { ...sent, finalized: facts.finalized };
}

/** A party's signed consent to a change, bound to the work's state and a deadline. */
export interface WorkConsent {
  /** The state the consent is for: the change must be made at this state. */
  readonly stateHash: Hex;
  readonly deadline: bigint;
  /** `walletProof(wallet, signature)`: one entry of the call's `partySignatures`. */
  readonly proof: Hex;
}

/**
 * Thirty days: consents wait for the other parties and for the network's call. Every party of
 * one change signs the same deadline: the first signer's result carries it, and the others
 * pass it as `deadline`.
 */
const CONSENT_LIFETIME = 30 * 86_400;

/**
 * A party of a work consents to relicensing it.
 *
 * Every party must consent, in the order the item lists them, and the network then makes the
 * call (`WorkRules.relicense`): neither the artist nor the network can relicense a work alone.
 * The contracts refuse to move a work out of CC0.
 *
 * Contract: message `Relicense` (`relicenseTypedData`), checked by
 * [`WorkRules.relicense`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/records/WorkRules.sol).
 */
export async function signRelicenseConsent(
  clients: StreamClients,
  instance: StreamInstance,
  args: WorkRef & { readonly license: License; readonly lifetimeSeconds?: number; readonly deadline?: bigint }
): Promise<WorkConsent> {
  const account = await assertReady(clients, instance);
  const state = await readWorkState(clients.public, instance, args);
  const deadline = args.deadline ?? (await chainDeadline(clients.public, args.lifetimeSeconds ?? CONSENT_LIFETIME));
  const signature = await sign(
    clients,
    relicenseTypedData(signingDomains(instance).workRules, {
      token: state.token,
      tokenId: args.tokenId,
      licenseKey: licenseKey(args.license.spdxId),
      textFileId: args.license.textFileId,
      stateHash: state.stateHash,
      deadline,
    })
  );
  return { stateHash: state.stateHash, deadline, proof: walletProof(account, signature) };
}

/**
 * A party of a work consents to a new royalty rate (out of 100,000). Every party must
 * consent, and the network then makes the call (`WorkRules.setRoyaltyRate`).
 *
 * Contract: message `RoyaltyRateChange` (`royaltyRateChangeTypedData`), checked by
 * [`WorkRules.setRoyaltyRate`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/records/WorkRules.sol).
 */
export async function signRoyaltyRateConsent(
  clients: StreamClients,
  instance: StreamInstance,
  args: WorkRef & { readonly rate: number; readonly lifetimeSeconds?: number; readonly deadline?: bigint }
): Promise<WorkConsent> {
  const account = await assertReady(clients, instance);
  const state = await readWorkState(clients.public, instance, args);
  const deadline = args.deadline ?? (await chainDeadline(clients.public, args.lifetimeSeconds ?? CONSENT_LIFETIME));
  const signature = await sign(
    clients,
    royaltyRateChangeTypedData(signingDomains(instance).workRules, {
      token: state.token,
      tokenId: args.tokenId,
      rate: args.rate,
      stateHash: state.stateHash,
      deadline,
    })
  );
  return { stateHash: state.stateHash, deadline, proof: walletProof(account, signature) };
}

/**
 * The lead artist signs away powers over a work, for good: `powers` is a mask of
 * `WORK_POWERS`. The result is what `renouncePowers` sends.
 *
 * Contract: message `RenouncePowers` (`renouncePowersTypedData`), checked by
 * [`WorkRules.renounce`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/records/WorkRules.sol).
 */
export async function signRenounce(
  clients: StreamClients,
  instance: StreamInstance,
  args: WorkRef & { readonly powers: number; readonly lifetimeSeconds?: number; readonly deadline?: bigint }
): Promise<WorkConsent> {
  const account = await assertReady(clients, instance);
  const state = await readWorkState(clients.public, instance, args);
  const deadline = args.deadline ?? (await chainDeadline(clients.public, args.lifetimeSeconds ?? CONSENT_LIFETIME));
  const signature = await sign(
    clients,
    renouncePowersTypedData(signingDomains(instance).workRules, {
      token: state.token,
      tokenId: args.tokenId,
      powers: args.powers,
      stateHash: state.stateHash,
      deadline,
    })
  );
  return { stateHash: state.stateHash, deadline, proof: walletProof(account, signature) };
}

/**
 * Sends a renunciation the lead artist signed (`signRenounce`). Giving up the power to repin
 * the renderer (`WORK_POWERS.RENDERER_REPIN`) needs the artist's signature only, on a
 * finalized work, and anyone can send it.
 *
 * Giving up the royalty-rate or relicense power also needs the network to make the call.
 *
 * Contract:
 * [`WorkRules.renounce`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/records/WorkRules.sol).
 */
export async function renouncePowers(
  clients: StreamClients,
  instance: StreamInstance,
  args: WorkRef & { readonly powers: number; readonly consent: WorkConsent }
): Promise<Sent> {
  return send(clients, instance, {
    address: instance.addresses.workRules,
    abi: workRulesAbi,
    functionName: "renounce",
    args: [args.token ?? instance.addresses.stream, args.tokenId, args.powers, args.consent.stateHash, args.consent.deadline, args.consent.proof],
  });
}

/**
 * Registers a copy of one of a work's files outside the chain: `ar://<43-character transaction
 * ID>` (kind `LOCATOR_KIND.ARWEAVE`) or `ipfs://<CIDv1>` (kind `LOCATOR_KIND.IPFS`).
 *
 * A wallet of the work's artist account can add locators until the record is finalized; after
 * that only the platform role. Locators are never removed. `fetchFile` checks whatever a
 * locator serves against the file's hash and skips a wrong copy.
 *
 * Contract:
 * [`WorkDelivery.addLocator`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/stream/WorkDelivery.sol).
 */
export async function addLocator(
  clients: StreamClients,
  instance: StreamInstance,
  args: WorkRef & { readonly fileId: Hex; readonly kind: number; readonly uri: string }
): Promise<Sent> {
  return send(clients, instance, {
    address: instance.addresses.workDelivery,
    abi: workDeliveryAbi,
    functionName: "addLocator",
    args: [args.token ?? instance.addresses.stream, args.tokenId, args.fileId, { kind: args.kind, uri: args.uri }],
  });
}

/** What `attestFileComplete` did, and how far the attestation is. */
export interface FileAttestation {
  /** True when the whole file is attested: `completeThrough` is `chunkCount`. */
  readonly complete: boolean;
  /** The store's attested prefix after the last transaction: how many leading chunks it has checked. */
  readonly completeThrough: bigint;
  /** The number of chunks the file's manifest lists. */
  readonly chunkCount: bigint;
  /** The transactions sent, in order; empty when the file was attested already. */
  readonly transactions: Sent[];
}

/**
 * Attests that the content store holds every chunk of a file, so the file counts as on chain.
 * Anyone can.
 *
 * A large file is attested over several calls of `chunksPerCall` chunks (default 64). This
 * sends them until the store's attested prefix, `completeThrough`, is the file's chunk count,
 * and sends nothing when it already is.
 *
 * Storing every chunk does not attest a file. `isComplete` answers true for such a file by
 * checking each chunk past the attested prefix, and the store's interface says that for the
 * largest files this check costs more gas than one transaction's gas cap. After the attestation
 * it checks no chunk.
 *
 * At most `maxTransactions` (default 80) are sent. When they run out first, `complete` is
 * false and `completeThrough` says how many chunks are attested; call again to go on.
 *
 * Contract: [`ContentStore.attestComplete`, `completeThrough`,
 * `fileInfo`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/content/ContentStore.sol).
 *
 * @throws from the simulation, with `ContentChunkMissing`, if a chunk was never written.
 * @throws IncompleteActionError when a step fails after an earlier attestation was mined. It
 * carries the hashes mined so far, and `context.completeThrough` says how far the store is.
 */
export async function attestFileComplete(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly fileId: Hex; readonly chunksPerCall?: number; readonly maxTransactions?: number }
): Promise<FileAttestation> {
  const chunksPerCall = args.chunksPerCall ?? 64;
  const maxTransactions = args.maxTransactions ?? 80;
  // A step of no chunks attests nothing, and the loop would spend every transaction on it.
  if (!Number.isSafeInteger(chunksPerCall) || chunksPerCall <= 0) {
    throw new FlowError("INVALID_INPUT", `chunksPerCall is a whole number above 0; got ${chunksPerCall}.`);
  }
  if (!Number.isSafeInteger(maxTransactions) || maxTransactions < 0) {
    throw new FlowError("INVALID_INPUT", `maxTransactions is a whole number, 0 or above; got ${maxTransactions}.`);
  }
  await assertReady(clients, instance);
  const store = { address: instance.addresses.contentStore, abi: contentStoreAbi } as const;
  // `fileInfo` reverts for a file the store does not know; `completeThrough` answers 0 for it.
  const { chunkCount } = await readContract(clients.public, { ...store, functionName: "fileInfo", args: [args.fileId] });
  // After a send the prefix is read at the block of its receipt. A public RPC is many nodes,
  // and one that is a block behind would answer the old prefix and have the step sent again.
  const attested = (blockNumber?: bigint) => readAt(clients.public, blockNumber, { ...store, functionName: "completeThrough", args: [args.fileId] });
  const transactions: Sent[] = [];
  let completeThrough = await attested();
  const progress: Progress = { action: "attestFileComplete", transactions: [], step: null, context: { fileId: args.fileId, completeThrough, chunkCount } };
  return tracked(progress, async () => {
    while (completeThrough < chunkCount && transactions.length < maxTransactions) {
      progress.step = "attestComplete";
      const sent = await send(clients, instance, { ...store, functionName: "attestComplete", args: [args.fileId, BigInt(chunksPerCall)] });
      transactions.push(sent);
      progress.transactions.push(sent.hash);
      progress.step = null;
      completeThrough = await attested(sent.receipt.blockNumber);
      progress.context = { fileId: args.fileId, completeThrough, chunkCount };
    }
    return { complete: completeThrough === chunkCount, completeThrough, chunkCount, transactions };
  });
}

/** The token contract of a work reference. */
export function tokenOfRef(instance: StreamInstance, ref: WorkRef): Address {
  return ref.token ?? instance.addresses.stream;
}
