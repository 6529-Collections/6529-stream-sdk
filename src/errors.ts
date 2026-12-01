// SPDX-License-Identifier: Apache-2.0
/** Base class of every error this library throws itself. `code` is stable; the message is for people. */
export class StreamSdkError extends Error {
  readonly code: StreamErrorCode;
  constructor(code: StreamErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StreamSdkError";
    this.code = code;
  }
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
  /** The first block of the range the provider refused. */
  readonly fromBlock: bigint;
  /** The last block of the range the provider refused. */
  readonly toBlock: bigint;
  constructor(fromBlock: bigint, toBlock: bigint, options?: ErrorOptions) {
    super(
      "HISTORY_UNAVAILABLE",
      `The RPC provider does not serve logs for blocks ${fromBlock} to ${toBlock}: it has pruned that history. ` +
        "This read scans events from the instance's start block. Use an RPC provider that keeps full log history.",
      options
    );
    this.name = "HistoryUnavailableError";
    this.fromBlock = fromBlock;
    this.toBlock = toBlock;
  }
}

/** A step cannot run in the state the chain is in. `code` says which. */
export class FlowError extends StreamSdkError {
  constructor(code: FlowErrorCode, message: string) {
    super(code, message);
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
  /** The chain's clock, as the RPC reports it, is far from this computer's: no deadline is set from it. */
  | "CLOCK_MISMATCH"
  /** A transaction was mined but reverted. */
  | "TRANSACTION_REVERTED";

export type FlowErrorCode =
  /** The instance has no open gate, or the gate no longer holds its roles. */
  | "GATE_CLOSED"
  /** The primary file is already minted as another work on this token contract. */
  | "CONTENT_ALREADY_MINTED"
  /** The package was revoked, or its signer's approvals were stopped. */
  | "PACKAGE_REVOKED"
  /** The artist has no unused move nonce in the range searched. */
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
