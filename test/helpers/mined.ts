// SPDX-License-Identifier: Apache-2.0
import { toHex, type Address, type Hex } from "viem";

import { testAccount } from "./wallet.js";

const BLOCK_HASH: Hex = `0x${"ab".repeat(32)}`;
const word = (byte: string): Hex => `0x${byte.repeat(32)}`;

/** A transaction as a node answers it: mined in block 16 unless `pending`. */
export function rpcTransaction(
  hash: Hex,
  fields: { readonly to: Address; readonly from?: Address; readonly input?: Hex; readonly value?: bigint; readonly nonce?: number; readonly pending?: boolean; readonly chainId?: number }
): Record<string, unknown> {
  return {
    hash,
    blockHash: fields.pending ? null : BLOCK_HASH,
    blockNumber: fields.pending ? null : "0x10",
    transactionIndex: fields.pending ? null : "0x0",
    from: fields.from ?? testAccount.address,
    to: fields.to,
    nonce: toHex(fields.nonce ?? 0),
    value: toHex(fields.value ?? 0n),
    gas: "0x5208",
    maxFeePerGas: "0x1",
    maxPriorityFeePerGas: "0x1",
    input: fields.input ?? "0x",
    type: "0x2",
    chainId: toHex(fields.chainId ?? 1),
    accessList: [],
    v: "0x0",
    r: word("01"),
    s: word("02"),
    yParity: "0x0",
  };
}

/** A receipt as a node answers it, in block 16. */
export function rpcReceipt(hash: Hex, fields: { readonly to: Address; readonly from?: Address; readonly logs?: readonly unknown[]; readonly reverted?: boolean }): Record<string, unknown> {
  return {
    transactionHash: hash,
    transactionIndex: "0x0",
    blockHash: BLOCK_HASH,
    blockNumber: "0x10",
    from: fields.from ?? testAccount.address,
    to: fields.to,
    cumulativeGasUsed: "0x1",
    gasUsed: "0x1",
    effectiveGasPrice: "0x1",
    contractAddress: null,
    logs: fields.logs ?? [],
    logsBloom: `0x${"00".repeat(256)}`,
    status: fields.reverted ? "0x0" : "0x1",
    type: "0x2",
  };
}

/** One log of a receipt in block 16, as a node answers it. */
export function rpcLog(hash: Hex, address: Address, encoded: { readonly topics: readonly Hex[]; readonly data: Hex }, logIndex = 0): Record<string, unknown> {
  return {
    address,
    topics: encoded.topics,
    data: encoded.data,
    blockHash: BLOCK_HASH,
    blockNumber: "0x10",
    transactionHash: hash,
    transactionIndex: "0x0",
    logIndex: toHex(logIndex),
    removed: false,
  };
}

/**
 * RPC answers of a chain where every transaction asked about is mined and succeeded, for
 * `mockChain`'s `rpc`. An older viem waits for a receipt by polling blocks and asks for the
 * transaction first, so the block number rises with every poll and the transaction is answered
 * too. `logs` gives the logs of one transaction's receipt.
 */
export function minedRpc(options: { readonly to: Address; readonly logs?: (hash: Hex) => readonly unknown[] }): Record<string, (params: any) => unknown> {
  let polls = 0;
  return {
    eth_blockNumber: () => toHex(16 + polls++),
    eth_getTransactionByHash: ([hash]: [Hex]) => rpcTransaction(hash, { to: options.to }),
    eth_getTransactionReceipt: ([hash]: [Hex]) => rpcReceipt(hash, { to: options.to, logs: options.logs?.(hash) ?? [] }),
  };
}
