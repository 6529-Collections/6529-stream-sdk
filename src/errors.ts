// SPDX-License-Identifier: Apache-2.0
import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, type Hex } from "viem";

/** What an error of this library can be given besides its message. */
export interface StreamErrorOptions extends ErrorOptions {
  /** The name of the contract's own error behind this one. Default: read from `cause`. */
  readonly contractError?: string | null;
}

/** Base class of every error this library throws itself. `code` is stable; the message is for people. */
export class StreamSdkError extends Error {
  readonly code: StreamErrorCode;
  /**
   * The name of the contract's own error this one stands for (`ContentUsed`, `InvalidItem`,
   * ...), or null when no contract refused anything. The names are the `error` entries of the
   * ABIs.
   */
  readonly contractError: string | null;
  constructor(code: StreamErrorCode, message: string, options?: StreamErrorOptions) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "StreamSdkError";
    this.code = code;
    this.contractError = options?.contractError ?? revertName(options?.cause);
  }
}

/** The name of the custom error a contract reverted with, or null when it is not a named revert. */
export function revertName(error: unknown): string | null {
  if (error instanceof StreamSdkError) return error.contractError;
  if (!(error instanceof BaseError)) return null;
  const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  return revert instanceof ContractFunctionRevertedError ? (revert.data?.errorName ?? null) : null;
}

const OWN_ERROR_NAMES: ReadonlySet<string> = new Set([
  "StreamSdkError",
  "WrongChainError",
  "UnsupportedChainError",
  "NoAccountError",
  "FileVerificationError",
  "HistoryUnavailableError",
  "FlowError",
  "TransactionReplacedError",
  "IncompleteActionError",
]);

/**
 * Whether `error` is an error of this library, optionally one with `code`.
 *
 * Use it instead of `instanceof` where two copies of the package are loaded, by a site and by
 * one of its dependencies. It looks at the error's name and code, and ignores its class.
 */
export function isStreamSdkError(error: unknown, code?: StreamErrorCode): error is StreamSdkError {
  if (!(error instanceof Error) || !OWN_ERROR_NAMES.has(error.name)) return false;
  const own = (error as { code?: unknown }).code;
  return typeof own === "string" && (code === undefined || own === code);
}

/**
 * The contract errors that mean the same as one of this library's codes. A site that names
 * failures by `code` can treat a revert with one of these names like that code.
 */
export const CONTRACT_ERROR_CODES: Readonly<Record<string, StreamErrorCode>> = {
  ContentAlreadyMinted: "CONTENT_ALREADY_MINTED",
  ContentUsed: "CONTENT_ALREADY_MINTED",
  ContentReserved: "CONTENT_ALREADY_MINTED",
  ItemNotApproved: "ITEM_NOT_APPROVED",
};

/** What `describeError` says about a thrown value. */
export interface ErrorInfo {
  /** This library's code: the error's own, or the one a contract error maps to (`CONTRACT_ERROR_CODES`). Null otherwise. */
  readonly code: StreamErrorCode | null;
  /** The contract's own error name, when a contract refused. */
  readonly contractError: string | null;
  /** The arguments the contract's error carried, when viem decoded them. */
  readonly contractArgs: readonly unknown[] | null;
  /** True when the wallet's user refused to sign or send. */
  readonly userRejected: boolean;
}

/**
 * One description of anything a read or an action can throw: this library's code, the
 * contract's own error name, and whether the user refused.
 *
 * For a site that maps failures to its own sentences: switch on `code` first, then on
 * `contractError`.
 */
export function describeError(error: unknown): ErrorInfo {
  let contractArgs: readonly unknown[] | null = null;
  let userRejected = false;
  for (let at: unknown = error, depth = 0; at instanceof Error && depth < 12; at = at.cause, depth++) {
    if (at instanceof ContractFunctionRevertedError) contractArgs ??= at.data?.args ?? null;
    if (at instanceof UserRejectedRequestError || (at as { code?: unknown }).code === 4001) userRejected = true;
  }
  const contractError = revertName(error);
  const own = isStreamSdkError(error) ? error.code : null;
  return { code: own ?? (contractError === null ? null : (CONTRACT_ERROR_CODES[contractError] ?? null)), contractError, contractArgs, userRejected };
}

/** The client is connected to another chain than the instance lives on. */
export class WrongChainError extends StreamSdkError {
  constructor(expected: number, actual: number) {
    super("WRONG_CHAIN", `The client is on chain ${actual}, but this instance is on chain ${expected}.`);
    this.name = "WrongChainError";
  }
}

/** The instance is not on a test network. This release works on test networks only. */
export class UnsupportedChainError extends StreamSdkError {
  constructor(chainId: number) {
    super("UNSUPPORTED_CHAIN", `Chain ${chainId} is not a test network this release supports.`);
    this.name = "UnsupportedChainError";
  }
}

/** The wallet client has no account to send or sign with. */
export class NoAccountError extends StreamSdkError {
  constructor() {
    super("NO_ACCOUNT", "The wallet client has no account. Create the client with an account.");
    this.name = "NoAccountError";
  }
}

/** A file's bytes did not match what the chain commits to, or no source could serve it. */
export class FileVerificationError extends StreamSdkError {
  /** What was tried, in order, and why each failed. */
  readonly attempts: readonly string[];
  constructor(message: string, attempts: readonly string[] = []) {
    super("FILE_NOT_VERIFIED", attempts.length > 0 ? `${message} Tried: ${attempts.join("; ")}` : message);
    this.name = "FileVerificationError";
    this.attempts = attempts;
  }
}

/**
 * The RPC provider does not keep the old blocks a read needs. Some providers prune history
 * (EIP-4444) and answer a request for older logs with error 4444. Reads that scan events need
 * logs back to the instance's start block: use a provider that serves them.
 */
export class HistoryUnavailableError extends StreamSdkError {
  /** The first block of the range the provider refused; null when what is missing is not a block range (a transaction, say). */
  readonly fromBlock: bigint | null;
  /** The last block of the range the provider refused, or null. */
  readonly toBlock: bigint | null;
  /**
   * @param fromBlock,toBlock the block range refused, or null for both when what the provider
   * lacks is not a range.
   * @param options `what` names the missing thing in the message ("transaction 0x...").
   */
  constructor(fromBlock: bigint | null, toBlock: bigint | null, options?: ErrorOptions & { readonly what?: string }) {
    super(
      "HISTORY_UNAVAILABLE",
      fromBlock !== null && toBlock !== null
        ? `The RPC provider does not serve logs for blocks ${fromBlock} to ${toBlock}: it has pruned that history. ` +
            "This read scans events from the instance's start block. Use an RPC provider that keeps full log history."
        : `The RPC provider does not serve ${options?.what ?? "the old data this read needs"}: it has pruned that history. ` +
            "Use an RPC provider that keeps full history.",
      options
    );
    this.name = "HistoryUnavailableError";
    this.fromBlock = fromBlock;
    this.toBlock = toBlock;
  }
}

/**
 * The transaction an action sent was never mined: another transaction of the same sender with
 * the same nonce was mined in its place, and it does not make the same call. The wallet's user
 * cancelled the pending transaction or put a different one in its place. The action's call did
 * not run.
 *
 * A replacement that makes the same call at a higher fee is not this error: the action goes on
 * with it, and its result carries both hashes (`Sent.hash`, `Sent.submittedHash`).
 */
export class TransactionReplacedError extends StreamSdkError {
  /** The hash the wallet or `sendTransaction` answered. That transaction can no longer be mined. */
  readonly submittedHash: Hex;
  /** The hash of the transaction mined in its place. */
  readonly minedHash: Hex;
  /**
   * `"cancelled"`: the transaction mined is a transfer of no value, with no data, from the
   * sender to itself. `"replaced"`: it is anything else.
   */
  readonly reason: "cancelled" | "replaced";
  constructor(submittedHash: Hex, minedHash: Hex, reason: "cancelled" | "replaced") {
    super(
      "TRANSACTION_REPLACED",
      reason === "cancelled"
        ? `Transaction ${submittedHash} was cancelled: ${minedHash}, a transfer of nothing from the sender to itself, was mined with its nonce. The call did not run.`
        : `Transaction ${submittedHash} was replaced: ${minedHash}, which makes a different call, was mined with its nonce. The call did not run.`
    );
    this.name = "TransactionReplacedError";
    this.submittedHash = submittedHash;
    this.minedHash = minedHash;
    this.reason = reason;
  }
}

/**
 * An action that sends several transactions stopped after at least one of them was mined.
 * `transactions` holds the hashes mined before it stopped, and `cause` is the failure that
 * stopped it, unchanged.
 *
 * The mined transactions stand. `storeFile`, `settleEditionSale` and `attestFileComplete` throw
 * this, and each of them skips what is done already when it is called again. A release that
 * created its vault first throws it too: `releaseFromVault`, `releaseFromVaultTo`,
 * `releaseSigned` and `collectRoyalties`. The vault stands, and the next call sends the release
 * alone.
 */
export class IncompleteActionError extends StreamSdkError {
  /**
   * The action that stopped, by its exported name. `collectRoyalties` releases through
   * `releaseFromVault` and is named as that.
   */
  readonly action: string;
  /** The hashes of the action's transactions that were mined before it stopped, in order. */
  readonly transactions: readonly Hex[];
  /**
   * The contract function of the transaction that failed (`writeChunk`, `registerManifest`,
   * `settle`, `attestComplete`, or the release after a vault's creation: `release`, `releaseTo`,
   * `releaseWithAuthorization`), or null when a read between two transactions failed.
   */
  readonly failedStep: string | null;
  /**
   * What the action was working on when it stopped. `storeFile`: `fileId`, and `chunkIndex`, the
   * index of the chunk concerned or null for the manifest. `settleEditionSale`: `saleId`.
   * `attestFileComplete`: `fileId`, `completeThrough` and `chunkCount`. A release: `vault`, the
   * vault that was created.
   */
  readonly context: Readonly<Record<string, unknown>>;
  constructor(
    stopped: { readonly action: string; readonly transactions: readonly Hex[]; readonly failedStep: string | null; readonly context: Readonly<Record<string, unknown>> },
    cause: unknown
  ) {
    const count = stopped.transactions.length;
    // viem's messages run over many lines; the first one names the failure.
    const reason = (cause instanceof Error ? cause.message : String(cause)).split("\n")[0] ?? "";
    super(
      "ACTION_INCOMPLETE",
      `${stopped.action} stopped at ${stopped.failedStep ?? "a read"} after ${count} of its transactions ${count === 1 ? "was" : "were"} mined (${stopped.transactions.join(", ")}): ${reason}`,
      { cause }
    );
    this.name = "IncompleteActionError";
    this.action = stopped.action;
    this.transactions = stopped.transactions;
    this.failedStep = stopped.failedStep;
    this.context = stopped.context;
  }
}

/** A step cannot run in the state the chain is in. `code` says which. */
export class FlowError extends StreamSdkError {
  constructor(code: FlowErrorCode, message: string, options?: StreamErrorOptions) {
    super(code, message, options);
    this.name = "FlowError";
  }
}

/** Every `code` an error of this library can carry. */
export type StreamErrorCode =
  | FlowErrorCode
  /** The client is on another chain than the instance. */
  | "WRONG_CHAIN"
  /** The instance is not on a test network. */
  | "UNSUPPORTED_CHAIN"
  /** The wallet client has no account. */
  | "NO_ACCOUNT"
  /** The RPC provider has pruned the old logs a read needs. */
  | "HISTORY_UNAVAILABLE"
  /** A file's bytes did not match, or no source served it. */
  | "FILE_NOT_VERIFIED"
  /** The token was never minted, or the address is not a Stream token contract. */
  | "NO_SUCH_WORK"
  /** The token contract is not the instance's `Stream6529`, and its Independent Stream registry never listed it. */
  | "NOT_LISTED"
  /** The chain's clock, as the RPC reports it, is far from this computer's: no deadline is set from it. */
  | "CLOCK_MISMATCH"
  /** A transaction was mined but reverted. */
  | "TRANSACTION_REVERTED"
  /** A transaction was cancelled or replaced by a different one before it was mined. */
  | "TRANSACTION_REPLACED"
  /** An action of several transactions stopped after at least one of them was mined. */
  | "ACTION_INCOMPLETE";

export type FlowErrorCode =
  /** The instance has no open gate, or the gate no longer holds its roles. */
  | "GATE_CLOSED"
  /** The primary file is already minted as another work on this token contract. */
  | "CONTENT_ALREADY_MINTED"
  /** The package was revoked, or its signer's approvals were stopped. */
  | "PACKAGE_REVOKED"
  /** The creator has no unused move nonce in the range searched. */
  | "NO_MOVE_NONCE"
  /** The item is not approved, or was used already. */
  | "ITEM_NOT_APPROVED"
  /** The work has not been minted yet. */
  | "NOT_STARTED"
  /** A transaction succeeded but did not emit the event the step reads its result from. */
  | "MISSING_EVENT"
  /** A value the chain answered does not match what this library computed. */
  | "MISMATCH"
  /** The input cannot be used as given. */
  | "INVALID_INPUT";
