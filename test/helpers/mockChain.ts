// SPDX-License-Identifier: Apache-2.0
import {
  createPublicClient,
  custom,
  RpcRequestError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  toFunctionSelector,
  toHex,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

/** One contract of a mock chain: its ABI and an answer for each function a test calls. */
export interface MockContract {
  readonly abi: Abi;
  readonly functions: Record<string, (...args: any[]) => unknown>;
}

/**
 * A viem public client over a made-up chain: `eth_call` is answered from plain functions,
 * so a test can state exactly what an RPC would say, including a lie.
 */
/** Thrown by a mock function to make its call revert with one of the ABI's custom errors. */
export class MockRevert extends Error {
  constructor(
    readonly errorName: string,
    readonly args: readonly unknown[] = []
  ) {
    super(errorName);
  }
}

/** Thrown by a mock function to make its call revert with no data: a revert the node cannot name. */
export class MockBareRevert extends Error {
  constructor() {
    super("execution reverted");
  }
}

/** One `eth_call` a mock chain got: the contract, the function, and the block parameter as it was sent. */
export interface MockCall {
  readonly to: Address;
  readonly functionName: string;
  readonly block: unknown;
}

/**
 * A function's answer as the bytes a node returns for its call: nothing for a function with no
 * output, the answer itself for one output, and an array of answers for several.
 *
 * Encoded here and not by viem's `encodeFunctionResult`. Its older versions spread an answer
 * that is an array over several outputs, so a mock of a function that returns one array would
 * answer differently under the oldest viem the library supports.
 */
function encodeAnswer(abi: Abi, data: Hex, result: unknown): Hex {
  const called = abi.find((entry) => entry.type === "function" && toFunctionSelector(entry) === data.slice(0, 10));
  if (called?.type !== "function") throw new Error(`mock chain: no function for ${data.slice(0, 10)}`);
  const values = called.outputs.length === 0 ? [] : called.outputs.length === 1 ? [result] : (result as readonly unknown[]);
  return encodeAbiParameters(called.outputs, values);
}

/** A block as a node answers it: block 1 unless `number` says otherwise, holding the transactions given. */
export function mockBlock(options: { readonly timestamp?: bigint; readonly number?: bigint; readonly transactions?: readonly unknown[] } = {}): Record<string, unknown> {
  return {
    number: toHex(options.number ?? 1n),
    hash: `0x${"11".repeat(32)}`,
    parentHash: `0x${"00".repeat(32)}`,
    timestamp: toHex(options.timestamp ?? 1_800_000_000n),
    transactions: options.transactions ?? [],
    uncles: [],
    gasLimit: "0x1",
    gasUsed: "0x0",
    size: "0x0",
    difficulty: "0x0",
    totalDifficulty: "0x0",
    logsBloom: "0x",
    nonce: "0x0000000000000000",
  };
}

export function mockChain(options: {
  readonly chainId: number | (() => number);
  readonly timestamp?: bigint;
  readonly contracts: Record<Address, MockContract>;
  /**
   * Answers for any other RPC method (`eth_getLogs`, `eth_blockNumber`, ...), by method name.
   * An answer for `eth_getBlockByNumber` replaces the fixed block (`mockBlock`).
   */
  readonly rpc?: Record<string, (params: any) => unknown>;
  /** How often viem polls (for a receipt, say), in milliseconds. Default: viem's 4 seconds. */
  readonly pollingInterval?: number;
  /** Every `eth_call` the chain gets is pushed here, before it is answered. */
  readonly calls?: MockCall[];
  /** Asked before a call is answered: an error it returns is what the node answers in place of the call's result. */
  readonly refuse?: (call: MockCall) => Error | undefined;
}): PublicClient {
  const contracts = new Map(Object.entries(options.contracts).map(([address, contract]) => [address.toLowerCase(), contract]));
  return createPublicClient({
    ...(options.pollingInterval === undefined ? {} : { pollingInterval: options.pollingInterval }),
    transport: custom({
      request: ({ method, params }: { method: string; params?: any }): Promise<unknown> => {
        switch (method) {
          case "eth_chainId":
            return Promise.resolve(toHex(typeof options.chainId === "function" ? options.chainId() : options.chainId));
          case "eth_getBlockByNumber":
            if (options.rpc?.["eth_getBlockByNumber"]) return Promise.resolve(options.rpc["eth_getBlockByNumber"](params));
            return Promise.resolve(mockBlock(options.timestamp === undefined ? {} : { timestamp: options.timestamp }));
          case "eth_call": {
            const call = params[0] as { to: Address; data: Hex };
            const contract = contracts.get(call.to.toLowerCase());
            if (!contract) return Promise.reject(new Error(`mock chain: no contract at ${call.to}`));
            const decoded = decodeFunctionData({ abi: contract.abi, data: call.data });
            const asked: MockCall = { to: call.to, functionName: decoded.functionName, block: params[1] };
            options.calls?.push(asked);
            const refusal = options.refuse?.(asked);
            if (refusal) return Promise.reject(refusal);
            const answer = contract.functions[decoded.functionName];
            if (!answer) return Promise.reject(new Error(`mock chain: ${decoded.functionName} has no answer`));
            try {
              return Promise.resolve(encodeAnswer(contract.abi, call.data, answer(...(decoded.args ?? []))));
            } catch (error) {
              if (error instanceof MockBareRevert) {
                return Promise.reject(new RpcRequestError({ body: {}, url: "mock://chain", error: { code: 3, message: "execution reverted" } }));
              }
              if (!(error instanceof MockRevert)) throw error;
              // The shape a node answers a reverted eth_call with: code 3 and the error data.
              const data = encodeErrorResult({ abi: contract.abi, errorName: error.errorName, args: error.args });
              return Promise.reject(new RpcRequestError({ body: {}, url: "mock://chain", error: { code: 3, message: "execution reverted", data } }));
            }
          }
          default: {
            const answer = options.rpc?.[method];
            if (!answer) return Promise.reject(new Error(`mock chain: ${method} is not answered`));
            try {
              return Promise.resolve(answer(params));
            } catch (error) {
              return Promise.reject(error instanceof Error ? error : new Error(String(error)));
            }
          }
        }
      },
    }),
  });
}
