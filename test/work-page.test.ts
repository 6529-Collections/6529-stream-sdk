// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";

import { readWork, ZERO_HASH } from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { MockBareRevert, MockRevert } from "./helpers/mockChain.js";
import { mockWork } from "./helpers/work.js";
import { testAccount } from "./helpers/wallet.js";

describe("the holder of a work", () => {
  const nonexistent = () => {
    throw new MockRevert("ERC721NonexistentToken", [1n]);
  };
  const unnamed = () => {
    throw new MockBareRevert();
  };

  it("is the address ownerOf answers", async () => {
    const mock = mockWork();
    expect(await readWork(mock.client, instance, { tokenId: mock.tokenId })).toMatchObject({ owner: testAccount.address, itemHash: mock.itemHash, record: { opened: true } });
  });

  it("is null for a burned work: ownerOf answers the token's nonexistent-token error and workOf still answers", async () => {
    const mock = mockWork({ answers: { token: { ownerOf: nonexistent } } });
    expect((await readWork(mock.client, instance, { tokenId: mock.tokenId })).owner).toBeNull();
  });

  it("is not known when ownerOf fails in any other way: the read fails and reports no burn", async () => {
    const mock = mockWork({ answers: { token: { ownerOf: unnamed } } });
    await expect(readWork(mock.client, instance, { tokenId: mock.tokenId })).rejects.toMatchObject({ name: "ContractFunctionExecutionError" });
    const other = mockWork({
      answers: {
        token: {
          ownerOf: () => {
            throw new MockRevert("InvalidMint");
          },
        },
      },
    });
    await expect(readWork(other.client, instance, { tokenId: other.tokenId })).rejects.toMatchObject({ name: "ContractFunctionExecutionError" });
  });

  it("a token that was never minted is NO_SUCH_WORK, whatever ownerOf fails with", async () => {
    for (const ownerOf of [nonexistent, unnamed]) {
      const mock = mockWork({ answers: { token: { ownerOf, workOf: () => ({ ...mockWork().work, itemHash: ZERO_HASH }) } } });
      await expect(readWork(mock.client, instance, { tokenId: mock.tokenId })).rejects.toMatchObject({ code: "NO_SUCH_WORK" });
    }
  });
});
