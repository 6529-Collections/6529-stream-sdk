// SPDX-License-Identifier: Apache-2.0
import { BaseError, type Abi, type Client, type ContractFunctionArgs, type ContractFunctionName, type ReadContractParameters, type ReadContractReturnType } from "viem";
import { readContract } from "viem/actions";

/** What nodes answer for a block they have not seen yet (or no longer hold). */
const UNKNOWN_BLOCK = /header not found|block( \S+)? not found|unknown block|block is not available|beyond current head/i;

function isUnknownBlock(error: unknown): boolean {
  return error instanceof BaseError && UNKNOWN_BLOCK.test(`${error.details} ${error.message}`);
}

/**
 * `readContract`, at block `blockNumber` when one is given and at the latest block otherwise.
 *
 * Reads that belong together are made at one block, so that they describe one state of the
 * chain. A public RPC is many nodes, and the one asked can be a block behind the one that
 * gave the block number: such a node is asked again, up to three more times, a little later
 * each time.
 */
export async function readAt<
  const abi extends Abi | readonly unknown[],
  functionName extends ContractFunctionName<abi, "pure" | "view">,
  const args extends ContractFunctionArgs<abi, "pure" | "view", functionName>,
>(client: Client, blockNumber: bigint | undefined, parameters: ReadContractParameters<abi, functionName, args>): Promise<ReadContractReturnType<abi, functionName, args>> {
  if (blockNumber === undefined) return readContract(client, parameters);
  // viem's parameter type is a union this spread cannot be matched to; only the block is added.
  const pinned = { ...parameters, blockNumber } as unknown as ReadContractParameters<abi, functionName, args>;
  for (let attempt = 0; ; attempt++) {
    try {
      return await readContract(client, pinned);
    } catch (error) {
      if (attempt === 3 || !isUnknownBlock(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}
