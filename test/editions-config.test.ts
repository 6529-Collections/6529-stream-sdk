// SPDX-License-Identifier: Apache-2.0
import { decodeAbiParameters, encodeAbiParameters, getAddress } from "viem";
import { describe, expect, it } from "vitest";

import { encodeIndependentEditionsConfig, newArtistId, readEdition } from "./helpers/exports.js";
import { instance, vectors } from "./helpers/instance.js";
import { mockChain } from "./helpers/mockChain.js";
import { independentStreamEditions6529Abi } from "../src/generated/abis/IndependentStreamEditions6529.js";
import { streamEditions6529Abi } from "../src/generated/abis/StreamEditions6529.js";

// The vectors hold the deploy configuration of a 1/1 contract and none of an editions
// contract. The contract's ABI is generated from the contracts repository, so its constructor
// is what the configuration must decode as.
describe("the deploy configuration of an editions contract", () => {
  const constructor = independentStreamEditions6529Abi.find((entry) => entry.type === "constructor");
  const inputs = constructor?.type === "constructor" ? constructor.inputs : [];
  const address = (byte: string) => getAddress(`0x${byte.repeat(20)}`);
  const config = {
    name: "SDK Vector Editions",
    symbol: "SDKVE",
    master: address("a1"),
    streamDirectory: address("b2"),
    artistId: newArtistId(vectors.independent.artist),
    owner: address("c3"),
  };

  it("has the values of the contract's constructor, in its order", () => {
    expect(inputs.map((input) => `${input.type} ${input.name}`)).toEqual([
      "string name_",
      "string symbol_",
      "address stream_",
      "address directory_",
      "uint256 artistId_",
      "address owner_",
    ]);
    const encoded = encodeIndependentEditionsConfig(config);
    expect(encoded).toBe(encodeAbiParameters(inputs, [config.name, config.symbol, config.master, config.streamDirectory, config.artistId, config.owner]));
    expect(decodeAbiParameters(inputs, encoded)).toEqual([config.name, config.symbol, config.master, config.streamDirectory, config.artistId, config.owner]);
  });

  it("puts the 1/1 contract and the directory where the constructor reads them", () => {
    const [, , stream, directory] = decodeAbiParameters(inputs, encodeIndependentEditionsConfig({ ...config, master: address("d4"), streamDirectory: address("e5") }));
    expect(stream).toBe(address("d4"));
    expect(directory).toBe(address("e5"));
  });
});

describe("an edition's royalty-rate lock", () => {
  const minter = getAddress(`0x${"a1".repeat(20)}`);
  const receiver = getAddress(`0x${"b2".repeat(20)}`);
  /** An editions contract whose edition 7 has the lock set or not, with no `EditionCreated` event in range. */
  const chain = (royaltyRateLocked: boolean) =>
    mockChain({
      chainId: instance.chainId,
      contracts: {
        [instance.addresses.streamEditions]: {
          abi: streamEditions6529Abi,
          functions: {
            editionOf: () => ({ minter, maxSupply: 0, minted: 3, supplySealed: false, royaltyReceiver: receiver, royaltyRate: 6_529, royaltyRateLocked }),
            uri: () => "data:application/json,{}",
          },
        },
      },
      rpc: { eth_blockNumber: () => `0x${(instance.startBlock + 10n).toString(16)}`, eth_getLogs: () => [] },
    });

  it("is read from editionOf, whose answer carries it since sepolia-r13", async () => {
    const outputs = streamEditions6529Abi.find((entry) => entry.type === "function" && entry.name === "editionOf")?.outputs[0];
    expect(outputs?.components.map((component) => component.name)).toEqual(["minter", "maxSupply", "minted", "supplySealed", "royaltyReceiver", "royaltyRate", "royaltyRateLocked"]);
    const open = await readEdition(chain(false), instance, { editionId: 7n });
    expect(open).toMatchObject({ exists: true, minter, minted: 3, royaltyReceiver: receiver, royaltyRate: 6_529, royaltyRateLocked: false, cap: null });
    expect((await readEdition(chain(true), instance, { editionId: 7n })).royaltyRateLocked).toBe(true);
  });
});
