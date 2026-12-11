// SPDX-License-Identifier: Apache-2.0
import { createWalletClient, custom, toHex, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/** A throwaway key that exists only in the tests: anvil's well-known first account. */
export const testAccount = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");

/**
 * A wallet that can say its chain and nothing else: an attempt to send or sign through it
 * rejects, and the method asked is pushed to `asked` when a test passes the list.
 *
 * The account is named by its address alone. With the key at hand viem would sign typed data
 * itself, ask the wallet nothing, and leave a signature the test meant to rule out unseen.
 */
export function chainOnlyWallet(chainId: number | (() => number), asked: string[] = []): WalletClient {
  return createWalletClient({
    account: testAccount.address,
    transport: custom({
      request: ({ method }: { method: string }) => {
        if (method === "eth_chainId") return Promise.resolve(toHex(typeof chainId === "function" ? chainId() : chainId));
        asked.push(method);
        return Promise.reject(new Error(`the wallet was asked ${method}`));
      },
    }),
  });
}
