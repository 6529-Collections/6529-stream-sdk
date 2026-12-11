// SPDX-License-Identifier: Apache-2.0
import { RpcRequestError, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { fetchFile, HistoryUnavailableError, itemHash, readWork, readWorkItem, readWorkMint, readWorkPage, ZERO_HASH, type WorkPageOptions } from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { MockBareRevert, MockRevert } from "./helpers/mockChain.js";
import { fileInfoOf, mockWork, type MockWork } from "./helpers/work.js";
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

describe("the work page", () => {
  const base = mockWork();
  const read = (mock: MockWork, options: WorkPageOptions = {}) => readWorkPage(mock.client, instance, { tokenId: mock.tokenId }, { logSource: mock.logSource, ...options });
  const callsOf = (mock: MockWork, functionName: string) => mock.calls.filter((call) => call.functionName === functionName);

  it("verifies a work whose every answer agrees", async () => {
    const mock = mockWork();
    const page = await read(mock);
    expect(page.checks).toEqual({ itemMatchesToken: true, contentMatchesPrimaryFile: true, filesMatchItem: true, splitMatchesMint: true, filesVerified: true });
    expect(page.item && itemHash(instance.protocol, page.item)).toBe(page.work.itemHash);
    expect(page.files).toHaveLength(1);
    expect(page.files[0]).toMatchObject({
      fileId: mock.art.fileId,
      role: 0,
      sha256: mock.art.sha256,
      length: mock.art.length,
      chunkCount: 1,
      mimeType: "image/svg+xml",
      onChain: true,
      locators: [],
      check: { status: "verified", source: "onchain" },
      display: { kind: "svg" },
    });
    expect(page.files[0]?.bytes).toEqual(mock.art.bytes);
    expect(page.record).toMatchObject({ fileId: mock.record.fileId, parsed: { name: "A test work" }, check: { status: "verified" } });
    expect(page.filesFetched).toEqual({ verified: 2, total: 2 });
    // The receiver has no vault yet: that is an answer, and no error.
    expect(page.royaltyVault).toEqual({ receiver: mock.work["royaltyReceiver"], split: null, sellerShare: null });
    expect(page.royaltyVaultError).toBeNull();
  });

  it("asks the token for its facts once: every part of the page rests on that one answer", async () => {
    const mock = mockWork();
    await read(mock);
    expect(callsOf(mock, "workOf")).toHaveLength(1);
    expect(callsOf(mock, "factsOf")).toHaveLength(1);
  });

  it("does not call an item proven when the token's answers disagree", async () => {
    // The first answer names another item hash than the later ones, and than the mint's event.
    let asked = 0;
    const mock = mockWork({ answers: { token: { workOf: () => (asked++ === 0 ? { ...base.work, itemHash: `0x${"ee".repeat(32)}` } : base.work) } } });
    await expect(read(mock)).rejects.toMatchObject({ code: "MISMATCH" });
  });

  it("describes a verified file by the manifest its bytes were checked against", async () => {
    // The first answer for the art's manifest gives another length and type than the manifest that hashes to the file ID.
    let asked = 0;
    const fileInfo = (fileId: Hex) => {
      if (fileId !== base.art.fileId) return fileInfoOf(base.record);
      return asked++ === 0 ? { ...fileInfoOf(base.art), length: base.art.length + 1n, mimeType: "image/png" } : fileInfoOf(base.art);
    };
    const page = await read(mockWork({ answers: { store: { fileInfo } } }));
    const file = page.files[0];
    expect(file?.check.status).toBe("verified");
    expect(file).toMatchObject({ length: base.art.length, mimeType: "image/svg+xml", sha256: base.art.sha256, display: { kind: "svg", active: true } });
    expect(BigInt(file?.bytes?.length ?? 0)).toBe(file?.length);
  });

  it("does not verify a file whose manifest never hashes to its file ID", async () => {
    const fileInfo = (fileId: Hex) => (fileId === base.art.fileId ? { ...fileInfoOf(base.art), length: base.art.length + 1n } : fileInfoOf(base.record));
    const page = await read(mockWork({ answers: { store: { fileInfo } } }));
    expect(page.files[0]).toMatchObject({ check: { status: "unavailable" }, bytes: null });
    expect(page.checks.filesVerified).toBe(false);
  });

  it("reads the work's facts, its record and its file list at one block", async () => {
    const mock = mockWork();
    const page = await read(mock);
    const block = `0x${mock.head.toString(16)}`;
    expect(page.blockNumber).toBe(mock.head);
    for (const functionName of ["workOf", "ownerOf", "factsOf", "collectionOf", "locators", "tokenOfContent"]) {
      const calls = callsOf(mock, functionName);
      expect(calls.length, functionName).toBeGreaterThan(0);
      expect(calls.map((call) => call.block), functionName).toEqual(calls.map(() => block));
    }
    // The listing of a file is read at that block; its manifest and bytes never change once stored.
    expect(callsOf(mock, "fileInfo").some((call) => call.block === block)).toBe(true);
  });

  it("asks again when a node of the provider has not seen that block yet", async () => {
    let refused = 0;
    const mock = mockWork({
      refuse: (call) =>
        call.functionName === "factsOf" && refused++ === 0 ? new RpcRequestError({ body: {}, url: "mock://chain", error: { code: -32000, message: "header not found" } }) : undefined,
    });
    const page = await read(mock);
    expect(refused).toBe(2);
    expect(page.checks.itemMatchesToken).toBe(true);
  });

  it("keeps a file whose description cannot be read, and says why", async () => {
    const isComplete = (fileId: Hex) => {
      if (fileId === base.art.fileId) throw new MockBareRevert();
      return true;
    };
    const page = await read(mockWork({ answers: { store: { isComplete } } }));
    expect(page.files).toHaveLength(1);
    const file = page.files[0];
    // What the token's record says is kept; what the store and the delivery module would add is not known.
    expect(file).toMatchObject({ fileId: base.art.fileId, role: 0, sha256: null, length: null, chunkCount: null, encoding: null, mimeType: null, digestKind: null, onChain: null, locators: null, bytes: null });
    expect(file?.check).toMatchObject({ status: "unavailable", cause: { name: "ContractFunctionExecutionError" } });
    expect(file?.display).toEqual({ kind: "download", active: false, iframeSandbox: null });
    expect(page.checks).toEqual({ itemMatchesToken: true, contentMatchesPrimaryFile: null, filesMatchItem: null, splitMatchesMint: true, filesVerified: false });
    // The rest of the page is read as usual.
    expect(page.record.check.status).toBe("verified");
    expect(page.filesFetched).toEqual({ verified: 1, total: 2 });
  });

  it("says why the royalty vault could not be read, and keeps the receiver", async () => {
    const mock = mockWork({
      logs: {
        WalletCreated: () => {
          throw new HistoryUnavailableError(1n, 100n);
        },
      },
    });
    const page = await read(mock);
    expect(page.royaltyVault).toBeNull();
    expect(page.royaltyVaultError).toMatchObject({ name: "HistoryUnavailableError", code: "HISTORY_UNAVAILABLE" });
    expect(page.royalty.receiver).toBe(mock.work["royaltyReceiver"]);
    expect(page.checks.itemMatchesToken).toBe(true);
  });
});

describe("a fetched file", () => {
  it("comes with the manifest it was checked against", async () => {
    const mock = mockWork();
    const fetched = await fetchFile(mock.client, instance, mock.art.fileId);
    expect(fetched.manifest).toEqual({ chunkHashes: mock.art.chunkHashes, length: mock.art.length, encoding: mock.art.encoding, mimeType: mock.art.mimeType, sha256: mock.art.sha256, digestKind: 0 });
  });
});

describe("a burned work whose content was minted again", () => {
  // `burn` leaves `tokenOfContent` as it is, and a later mint of the same content points it at
  // the new token. Token 1 is the burned work here, and token 12 the new one.
  const reminted = { tokenOfContent: () => 12n };
  const burned = {
    ...reminted,
    ownerOf: () => {
      throw new MockRevert("ERC721NonexistentToken", [1n]);
    },
  };
  const mintOfTheFixture = { transactionHash: `0x${"d1".repeat(32)}`, blockNumber: 5n };

  it("readWorkMint answers the burned work's own mint", async () => {
    const mock = mockWork({ answers: { token: burned } });
    expect(await readWorkMint(mock.client, instance, { tokenId: mock.tokenId }, { logSource: mock.logSource })).toMatchObject({ ...mintOfTheFixture, contentHash: mock.item.contentHash });
  });

  it("readWorkItem gets as far as the start transaction when the record was never opened", async () => {
    // The node of this fixture does not know the transaction: the read then says that history is missing.
    const mock = mockWork({ answers: { token: burned }, logs: { RecordOpened: [] }, rpc: { eth_getTransactionByHash: () => null } });
    await expect(readWorkItem(mock.client, instance, { tokenId: mock.tokenId }, { logSource: mock.logSource })).rejects.toMatchObject({ code: "HISTORY_UNAVAILABLE" });
  });

  it("readWorkPage answers the burned work's page, with no holder", async () => {
    const mock = mockWork({ answers: { token: burned } });
    const page = await readWorkPage(mock.client, instance, { tokenId: mock.tokenId }, { logSource: mock.logSource });
    expect(page.work.owner).toBeNull();
    expect(page.mint).toMatchObject(mintOfTheFixture);
    expect(page.checks).toMatchObject({ itemMatchesToken: true, splitMatchesMint: true });
    // The holder was read once, with the work's other facts.
    expect(mock.calls.filter((call) => call.functionName === "ownerOf")).toHaveLength(1);
  });

  it("a work that is not burned is still refused when its content names another token", async () => {
    const mock = mockWork({ answers: { token: reminted } });
    await expect(readWorkMint(mock.client, instance, { tokenId: mock.tokenId }, { logSource: mock.logSource })).rejects.toMatchObject({ code: "MISMATCH" });
    await expect(readWorkPage(mock.client, instance, { tokenId: mock.tokenId }, { logSource: mock.logSource })).rejects.toMatchObject({ code: "MISMATCH" });
  });

  it("a holder read that fails in another way is not read as a burn", async () => {
    const mock = mockWork({
      answers: {
        token: {
          ...reminted,
          ownerOf: () => {
            throw new MockBareRevert();
          },
        },
      },
    });
    await expect(readWorkMint(mock.client, instance, { tokenId: mock.tokenId }, { logSource: mock.logSource })).rejects.toMatchObject({ name: "ContractFunctionExecutionError" });
  });
});
