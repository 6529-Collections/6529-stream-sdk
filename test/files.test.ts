// SPDX-License-Identifier: Apache-2.0
import { gzipSync } from "node:zlib";

import { bytesToHex, keccak256, sha256, toBytes, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  ENCODING,
  FileVerificationError,
  LOCATOR_KIND,
  chainManifestId,
  contentStoreAbiForTests,
  fetchFile,
  fetchRecord,
  prepareFile,
  readManifest,
  splitChunks,
  verifyFetched,
  verifyStored,
  type ChainManifest,
} from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { mockChain } from "./helpers/mockChain.js";


/** A manifest for stored bytes whose decoded form is `decoded`. */
function manifestOf(stored: Uint8Array, decoded: Uint8Array, encoding: number, mimeType = "image/png"): ChainManifest {
  return {
    chunkHashes: splitChunks(stored).map((chunk) => keccak256(chunk)),
    length: BigInt(stored.length),
    encoding,
    mimeType,
    sha256: sha256(decoded),
    digestKind: 0,
  };
}

/** A content store that holds `stored` under `manifest`, optionally lying about parts of it. */
function storeWith(manifest: ChainManifest, stored: Uint8Array, lies: { chunk?: Uint8Array; sha256?: Hex; complete?: boolean } = {}) {
  const chunks = splitChunks(stored);
  return mockChain({
    chainId: instance.chainId,
    contracts: {
      [instance.addresses.contentStore]: {
        abi: contentStoreAbiForTests,
        functions: {
          fileInfo: () => ({
            sha256Hash: lies.sha256 ?? manifest.sha256,
            length: manifest.length,
            chunkCount: BigInt(manifest.chunkHashes.length),
            encoding: manifest.encoding,
            mimeType: manifest.mimeType,
            digestKind: manifest.digestKind,
          }),
          chunkHash: (_fileId: Hex, index: bigint) => manifest.chunkHashes[Number(index)],
          isComplete: () => lies.complete ?? true,
          readChunk: (_fileId: Hex, index: bigint) => bytesToHex(index === 0n && lies.chunk ? lies.chunk : (chunks[Number(index)] ?? new Uint8Array())),
        },
      },
    },
  });
}

const media = Uint8Array.from({ length: 60_000 }, (_, i) => (i * 7 + 3) & 0xff);

describe("verifyStored", () => {
  it("returns the media when every chunk and the SHA-256 match", async () => {
    const manifest = manifestOf(media, media, ENCODING.IDENTITY);
    expect(await verifyStored(manifest, media)).toEqual(media);
  });

  it("refuses one changed byte, a wrong length and a wrong declared SHA-256", async () => {
    const manifest = manifestOf(media, media, ENCODING.IDENTITY);
    const changed = media.slice();
    changed[30_000] = (changed[30_000] ?? 0) ^ 1;
    await expect(verifyStored(manifest, changed)).rejects.toThrow(/Chunk 1/);
    await expect(verifyStored(manifest, media.slice(1))).rejects.toThrow(/length/);
    await expect(verifyStored({ ...manifest, sha256: sha256(toBytes("other")) }, media)).rejects.toThrow(/SHA-256/);
  });

  it("decodes base64, gzip and gzip-then-base64 before checking the SHA-256", async () => {
    const text = toBytes("<svg xmlns='http://www.w3.org/2000/svg'/>".repeat(40));
    const base64 = toBytes(Buffer.from(text).toString("base64"));
    const gz = new Uint8Array(gzipSync(text));
    const gzBase64 = toBytes(Buffer.from(gz).toString("base64"));
    expect(await verifyStored(manifestOf(base64, text, ENCODING.BASE64), base64)).toEqual(text);
    expect(await verifyStored(manifestOf(gz, text, ENCODING.GZIP), gz)).toEqual(text);
    expect(await verifyStored(manifestOf(gzBase64, text, ENCODING.GZIP_BASE64), gzBase64)).toEqual(text);
  });

  it("refuses base64 that is not canonical, and a digest kind it cannot check", async () => {
    const text = toBytes("hello");
    const sloppy = toBytes("aGVs\nbG8=");
    await expect(verifyStored(manifestOf(sloppy, text, ENCODING.BASE64), sloppy)).rejects.toThrow(FileVerificationError);
    await expect(verifyStored({ ...manifestOf(text, text, ENCODING.IDENTITY), digestKind: 1 }, text)).rejects.toThrow(/Digest kind/);
  });

  it("stops unpacking a gzip stream that grows past the limit", async () => {
    const zeros = new Uint8Array(2_000_000);
    const gz = new Uint8Array(gzipSync(zeros));
    await expect(verifyStored(manifestOf(gz, zeros, ENCODING.GZIP), gz, 100_000)).rejects.toThrow(/larger/);
  });
});

describe("verifyFetched", () => {
  it("accepts the decoded media or the stored form, and nothing else", async () => {
    const text = toBytes("a record".repeat(10));
    const base64 = toBytes(Buffer.from(text).toString("base64"));
    const manifest = manifestOf(base64, text, ENCODING.BASE64);
    expect(await verifyFetched(manifest, text)).toEqual(text);
    expect(await verifyFetched(manifest, base64)).toEqual(text);
    await expect(verifyFetched(manifest, toBytes("something else"))).rejects.toThrow(FileVerificationError);
  });
});

describe("readManifest", () => {
  it("accepts a manifest that hashes to the file ID", async () => {
    const file = prepareFile(media, "image/png");
    const manifest = await readManifest(storeWith({ ...file, digestKind: 0 }, media), instance, file.fileId);
    expect(manifest.chunkHashes).toEqual(file.chunkHashes);
    expect(chainManifestId(manifest)).toBe(file.fileId);
  });

  it("refuses a manifest an RPC made up", async () => {
    const file = prepareFile(media, "image/png");
    const lying = storeWith({ ...file, digestKind: 0 }, media, { sha256: sha256(toBytes("another image")) });
    await expect(readManifest(lying, instance, file.fileId)).rejects.toThrow(/does not hash to that file ID/);
  });
});

describe("fetchFile", () => {
  const file = prepareFile(media, "image/png");
  const manifest: ChainManifest = { ...file, digestKind: 0 };
  const arweave = { kind: LOCATOR_KIND.ARWEAVE, uri: `ar://${"a".repeat(43)}` };
  const ipfs = { kind: LOCATOR_KIND.IPFS, uri: `ipfs://bafkrei${"a".repeat(52)}` };
  const serving = (bytes: Uint8Array, seen: string[] = []) =>
    ((url: string | URL | Request) => {
      seen.push(url instanceof Request ? url.url : url.toString());
      return Promise.resolve(new Response(bytes as BodyInit));
    }) as typeof fetch;

  it("returns the file from the chain, verified", async () => {
    const result = await fetchFile(storeWith(manifest, media), instance, file.fileId);
    expect(result.source).toBe("onchain");
    expect(result.bytes).toEqual(media);
    expect(result.sha256).toBe(file.sha256);
    expect(result.mimeType).toBe("image/png");
  });

  it("never returns chain bytes that do not match, and says what it tried", async () => {
    const tampered = storeWith(manifest, media, { chunk: new Uint8Array(24_575) });
    const error = await fetchFile(tampered, instance, file.fileId).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FileVerificationError);
    expect((error as FileVerificationError).attempts[0]).toMatch(/^chain: Chunk 0/);
  });

  it("falls back to Arweave, then IPFS, and verifies what the gateway answers", async () => {
    const offChain = storeWith(manifest, media, { complete: false });
    const seen: string[] = [];
    const fromArweave = await fetchFile(offChain, instance, file.fileId, { locators: [arweave, ipfs], fetch: serving(media, seen) });
    expect(fromArweave.source).toBe("arweave");
    expect(fromArweave.locator).toBe(arweave.uri);
    expect(seen).toEqual([`https://arweave.net/${"a".repeat(43)}`]);

    const fromIpfs = await fetchFile(offChain, instance, file.fileId, {
      locators: [ipfs],
      gateways: { ipfs: ["https://gateway.example/"] },
      fetch: serving(media, seen),
    });
    expect(fromIpfs.source).toBe("ipfs");
    expect(seen.at(-1)).toBe(`https://gateway.example/ipfs/bafkrei${"a".repeat(52)}`);
  });

  it("refuses a gateway that answers other bytes", async () => {
    const offChain = storeWith(manifest, media, { complete: false });
    const error = await fetchFile(offChain, instance, file.fileId, { locators: [arweave], fetch: serving(toBytes("not the art")) }).catch(
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(FileVerificationError);
    expect((error as FileVerificationError).attempts).toHaveLength(2);
  });

  it("ignores a locator that is not a plain content address", async () => {
    const offChain = storeWith(manifest, media, { complete: false });
    const seen: string[] = [];
    const odd = [
      { kind: LOCATOR_KIND.ARWEAVE, uri: `ar://${"a".repeat(43)}/../other` },
      { kind: LOCATOR_KIND.IPFS, uri: "ipfs://example.com/x" },
      { kind: LOCATOR_KIND.ARWEAVE, uri: "https://example.com/art.png" },
    ];
    await expect(fetchFile(offChain, instance, file.fileId, { locators: odd, fetch: serving(media, seen) })).rejects.toThrow(FileVerificationError);
    expect(seen).toEqual([]);
  });

  it("fetchRecord parses a verified JSON record and refuses anything else", async () => {
    const json = toBytes(JSON.stringify({ name: "Meridian", year: 2026 }));
    const record = prepareFile(json, "application/json");
    expect(await fetchRecord(storeWith({ ...record, digestKind: 0 }, json), instance, record.fileId)).toEqual({ name: "Meridian", year: 2026 });
    const notJson = prepareFile(toBytes("not json"), "application/json");
    await expect(fetchRecord(storeWith({ ...notJson, digestKind: 0 }, toBytes("not json")), instance, notJson.fileId)).rejects.toThrow(/not JSON/);
  });
});

describe("a manifest whose chunks and declared SHA-256 disagree", () => {
  // The content store does not recompute the SHA-256 a manifest declares, so a manifest can
  // list the chunks of one file and declare the SHA-256 of another. Its file ID commits to both.
  const onChain = toBytes("<svg xmlns='http://www.w3.org/2000/svg'><text>the bytes the chain holds</text></svg>");
  const other = toBytes("<svg xmlns='http://www.w3.org/2000/svg'><text>another picture</text></svg>");
  const arweave = { kind: LOCATOR_KIND.ARWEAVE, uri: `ar://${"a".repeat(43)}` };
  const serving = (bytes: Uint8Array, seen: string[] = []) =>
    ((url: string | URL | Request) => {
      seen.push(url instanceof Request ? url.url : url.toString());
      return Promise.resolve(new Response(bytes as BodyInit));
    }) as typeof fetch;
  /** The manifest of `stored`, declaring the SHA-256 of `other`. */
  const contradictory = (stored: Uint8Array, encoding: number) => manifestOf(stored, other, encoding, "image/svg+xml");

  it("fetchFile returns no bytes once the chain has shown the disagreement, and asks no gateway", async () => {
    const manifest = contradictory(onChain, ENCODING.IDENTITY);
    const seen: string[] = [];
    const error = await fetchFile(storeWith(manifest, onChain), instance, chainManifestId(manifest), { locators: [arweave], fetch: serving(other, seen) }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FileVerificationError);
    expect((error as FileVerificationError).message).toMatch(/contradicts itself/);
    expect((error as FileVerificationError).attempts.at(-1)).toMatch(/^chain: .*SHA-256/);
    expect(seen).toEqual([]);
  });

  it("the same holds for a file stored packed", async () => {
    const packed = new Uint8Array(gzipSync(onChain));
    const manifest = contradictory(packed, ENCODING.GZIP);
    await expect(fetchFile(storeWith(manifest, packed), instance, chainManifestId(manifest), { locators: [arweave], fetch: serving(other) })).rejects.toThrow(/contradicts itself/);
  });

  it("and for stored bytes that match every chunk hash and are not in the encoding the manifest declares", async () => {
    // The manifest says gzip, and the chunks are plain text.
    const manifest = contradictory(onChain, ENCODING.GZIP);
    await expect(fetchFile(storeWith(manifest, onChain), instance, chainManifestId(manifest), { locators: [arweave], fetch: serving(other) })).rejects.toThrow(/contradicts itself/);
  });

  it("a gateway's bytes for a file stored as it is must match the chunk hashes too, also when the chain holds no chunk", async () => {
    const manifest = contradictory(onChain, ENCODING.IDENTITY);
    const offChain = storeWith(manifest, onChain, { complete: false });
    await expect(fetchFile(offChain, instance, chainManifestId(manifest), { locators: [arweave], fetch: serving(other) })).rejects.toThrow(/contradicts itself/);
    await expect(verifyFetched(manifest, other)).rejects.toThrow(FileVerificationError);
    // The stored form a gateway serves proves the same disagreement.
    await expect(fetchFile(offChain, instance, chainManifestId(manifest), { locators: [arweave], fetch: serving(onChain) })).rejects.toThrow(/contradicts itself/);
  });

  it("a manifest that agrees with itself is served from a gateway as before", async () => {
    const honest = manifestOf(onChain, onChain, ENCODING.IDENTITY, "image/svg+xml");
    const offChain = storeWith(honest, onChain, { complete: false });
    const fetched = await fetchFile(offChain, instance, chainManifestId(honest), { locators: [arweave], fetch: serving(onChain) });
    expect(fetched).toMatchObject({ source: "arweave", bytes: onChain });
    // A gateway that answers other bytes is skipped, and the next source is tried: nothing is wrong with the file.
    const error = await fetchFile(offChain, instance, chainManifestId(honest), { locators: [arweave], fetch: serving(other) }).catch((caught: unknown) => caught);
    expect((error as FileVerificationError).message).toMatch(/No source served/);
  });

  it("a file larger than the caller's limit is a limit of the call, and its manifest is not blamed", async () => {
    const zeros = new Uint8Array(2_000_000);
    const packed = new Uint8Array(gzipSync(zeros));
    const manifest = manifestOf(packed, zeros, ENCODING.GZIP);
    const error = await fetchFile(storeWith(manifest, packed), instance, chainManifestId(manifest), { maxBytes: 100_000 }).catch((caught: unknown) => caught);
    expect((error as FileVerificationError).message).toMatch(/No source served/);
    expect((error as FileVerificationError).attempts[0]).toMatch(/larger/);
  });
});
