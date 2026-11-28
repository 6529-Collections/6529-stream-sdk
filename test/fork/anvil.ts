// SPDX-License-Identifier: Apache-2.0
import { spawn, type ChildProcess } from "node:child_process";

import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  keccak256,
  parseEther,
  toBytes,
  type Address,
  type PublicClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import type { StreamClients } from "../../src/index.js";

/** A local anvil fork of Sepolia for one test file: real contracts, throwaway keys, nothing sent to Sepolia. */
export function forkOfSepolia(port: number) {
  const url = `http://127.0.0.1:${port}`;
  const forkFrom = process.env["SEPOLIA_RPC_URL"] ?? "https://ethereum-sepolia-rpc.publicnode.com";
  const publicClient = createPublicClient({ chain: sepolia, transport: http(url) }) as PublicClient;
  const testClient = createTestClient({ chain: sepolia, mode: "anvil", transport: http(url) });
  let anvil: ChildProcess | undefined;

  return {
    publicClient,
    testClient,
    async start(): Promise<void> {
      anvil = spawn("anvil", ["--fork-url", forkFrom, "--port", String(port), "--silent"], { stdio: "ignore" });
      for (let attempt = 0; attempt < 120; attempt++) {
        try {
          await publicClient.getBlockNumber();
          return;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      throw new Error("anvil did not start");
    },
    stop(): void {
      anvil?.kill();
    },
    /** A wallet with a key made for this run. */
    wallet(): StreamClients & { address: Address } {
      const account = privateKeyToAccount(generatePrivateKey());
      return { public: publicClient, wallet: createWalletClient({ account, chain: sepolia, transport: http(url) }), address: account.address };
    },
    /** A wallet the fork lets act as `address` without its key: for the network's own calls. */
    async impersonate(address: Address): Promise<StreamClients & { address: Address }> {
      await testClient.impersonateAccount({ address });
      await testClient.setBalance({ address, value: parseEther("10") });
      return { public: publicClient, wallet: createWalletClient({ account: address, chain: sepolia, transport: http(url) }), address };
    },
    async fund(...wallets: { address: Address }[]): Promise<void> {
      for (const each of wallets) await testClient.setBalance({ address: each.address, value: parseEther("10") });
    },
    /** Moves the fork's clock past `timestamp` and mines a block there. */
    async travelPast(timestamp: bigint): Promise<void> {
      const block = await publicClient.getBlock();
      if (timestamp >= block.timestamp) await testClient.increaseTime({ seconds: Number(timestamp - block.timestamp) + 1 });
      await testClient.mine({ blocks: 1 });
    },
    async travelBy(seconds: number): Promise<void> {
      await testClient.increaseTime({ seconds });
      await testClient.mine({ blocks: 1 });
    },
  };
}

/** A small SVG no other run has stored: a token contract mints a content hash once. */
export function art(label: string): Uint8Array {
  const unique = keccak256(toBytes(`${label} ${generatePrivateKey()}`));
  return toBytes(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>${unique}</title><rect width="10" height="10"/></svg>`);
}

export function record(name: string): Uint8Array {
  return toBytes(JSON.stringify({ name, description: "Made by the SDK's fork test.", artists: ["SDK Test"], year: 2026 }));
}
