// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readSale, readWork, sepoliaR10 } from "../../src/index.js";
import { art, forkOfSepolia } from "./anvil.js";

/** The wallet example (examples/wallet.ts), run as a user would run it, against a local fork. */
const fork = forkOfSepolia(8_597);
const run = promisify(execFile);

beforeAll(() => fork.start());
afterAll(() => {
  fork.stop();
});

describe("examples/wallet.ts", () => {
  it("creates a work, bids on it, settles and claims, and sends nothing without --send", async () => {
    const artistKey = generatePrivateKey();
    const bidderKey = generatePrivateKey();
    const rivalKey = generatePrivateKey();
    for (const key of [artistKey, bidderKey, rivalKey]) {
      await fork.testClient.setBalance({ address: privateKeyToAccount(key).address, value: parseEther("5") });
    }
    const wallet = async (key: string, ...args: string[]) => {
      const { stdout } = await run(process.execPath, ["node_modules/tsx/dist/cli.mjs", "examples/wallet.ts", ...args], {
        env: { ...process.env, STREAM_TEST_KEY: key, SEPOLIA_RPC_URL: "http://127.0.0.1:8597" },
      });
      // The key is never printed.
      expect(stdout).not.toContain(key.slice(2));
      return stdout;
    };
    const file = join(await mkdtemp(join(tmpdir(), "stream-sdk-")), "art.svg");
    await writeFile(file, art("example"));

    expect(await wallet(artistKey, "status")).toMatch(/test gate\s+open/);
    const minted = async () => (await fork.publicClient.readContract({ address: sepoliaR10.addresses.stream, abi: [{ type: "function", name: "totalMinted", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }], functionName: "totalMinted" }));
    const before = await minted();
    expect(await wallet(artistKey, "create", file, "Example", "Made by the example")).toMatch(/would: store the image/);
    expect(await minted()).toBe(before);

    const created = await wallet(artistKey, "create", file, "Example", "Made by the example", "--editions", "3", "--send");
    const tokenId = BigInt(/token\s+(\d+) of/.exec(created)?.[1] ?? "0");
    expect(tokenId).toBe(before + 1n);
    expect(await readWork(fork.publicClient, sepoliaR10, { tokenId })).toMatchObject({ kind: 1, record: { opened: true, onChainComplete: true } });

    expect(await wallet(bidderKey, "bid", tokenId.toString(), "0.05")).toMatch(/would: bid 0.05 ETH/);
    await wallet(bidderKey, "bid", tokenId.toString(), "0.05", "--send");
    await wallet(rivalKey, "bid", tokenId.toString(), "0.06", "--send");
    expect(await wallet(bidderKey, "claim", "--send")).toMatch(/0\.05 ETH/);

    await fork.travelPast((await readSale(fork.publicClient, sepoliaR10, { tokenId })).endTime);
    await wallet(artistKey, "settle", tokenId.toString(), "--send");
    expect((await readWork(fork.publicClient, sepoliaR10, { tokenId })).owner).toBe(privateKeyToAccount(rivalKey).address);
  });
});
