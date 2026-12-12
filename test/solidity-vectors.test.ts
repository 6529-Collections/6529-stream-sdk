// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";

import { SimpleMerkleTree } from "@openzeppelin/merkle-tree";
import {
  decodeAbiParameters,
  encodeAbiParameters,
  hashTypedData,
  hexToBigInt,
  hexToBytes,
  keccak256,
  sha256,
  toBytes,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

import {
  CC0_LICENSE_KEY,
  CHUNK_SIZE,
  CURRENCY_DEFAULT,
  CURRENCY_ETH,
  INDEPENDENT_FORM,
  MEDIA_FILES_ABI,
  PACKAGE_ITEM_ABI,
  PRODUCT,
  SALE_KIND,
  SLOT_RENDERER,
  artistRegistrationTypedData,
  consentTypedData,
  encodeCuratedEditionOpen,
  encodeIndependent721Config,
  encodeIndependentEditionOpen,
  encodeIndependentMint,
  encodeStreamMintRequest,
  identityChangeTypedData,
  independentConsent,
  isPackageItem,
  itemHash,
  itemLeaf,
  licenseKey,
  listingSubject,
  manifestId,
  mediaHash,
  moveToStreamTypedData,
  newArtistId,
  packageAcceptanceTypedData,
  packageApprovalTypedData,
  packageTree,
  prepareFile,
  releaseAuthorizationTypedData,
  relicenseTypedData,
  renouncePowersTypedData,
  replacementAcceptanceTypedData,
  royaltyRateChangeTypedData,
  saleId,
  statementAuthorizationTypedData,
  statementSubjectKey,
  vaultAddressOf,
  walletProof,
  workStateHash,
  type SigningDomain,
} from "../src/index.js";
import { instance, vectors } from "./helpers/instance.js";

/**
 * Every hash, typed message and byte encoding of the library, checked against values the
 * Solidity code produced (test/vectors/<instance>.json; see vectors/README.md for how a file is
 * made). A signed message is a vector only after the real contract accepted the signature, or
 * its digest came from the contract's own view function. The vectors are those of the instance
 * under test, the one whose contracts produced them: its protocol strings are under test too.
 */

const protocol = instance.protocol;
const chainId = Number(vectors.env.chainId);
type SigningContract = keyof typeof protocol.domainNames;
const at = (contract: SigningContract, verifyingContract: Address): SigningDomain => ({
  name: protocol.domainNames[contract],
  version: protocol.domainVersions[contract],
  chainId,
  verifyingContract,
});

/** A vector signer's test key: keccak256 of its label, as forge's `makeAddrAndKey` derives it. */
function signer(label: string) {
  return privateKeyToAccount(keccak256(toBytes(label)));
}

/** The digest and the signature of a typed message must both be the Solidity ones. */
async function expectSigned(typedData: any, label: string, digest: Hex, signature: Hex) {
  expect(hashTypedData(typedData)).toBe(digest);
  expect(await signer(label).signTypedData(typedData)).toBe(signature);
}

/** Rows for `it.each`: a label and the vector. */
function rows(list: any[], label: (vector: any, index: number) => unknown = (_vector, index) => index): [unknown, any][] {
  return list.map((vector, index) => [label(vector, index), vector]);
}

const decodeItem = (encoded: Hex) => decodeAbiParameters([PACKAGE_ITEM_ABI], encoded)[0];
const decodeMedia = (encoded: Hex) => decodeAbiParameters([MEDIA_FILES_ABI], encoded)[0];

describe("the vectors file", () => {
  it("names the commit and the test it came from", () => {
    expect(vectors.source.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(vectors.source.instance).toBe(instance.name);
    expect(vectors.source.instanceSourceCommit).toBe(instance.sourceCommit);
    expect(vectors.source.testSha256).toMatch(/^[0-9a-f]{64}$/);
    const test = readFileSync(new URL("../vectors/SdkVectors.t.sol", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    expect(sha256(toBytes(test)).slice(2)).toBe(vectors.source.testSha256);
  });
});

describe("constants", () => {
  it("match StreamHashing, SaleKind and EconomicsTypes", () => {
    const c = vectors.constants;
    expect(keccak256(toBytes(protocol.labels.packageItem))).toBe(c.PACKAGE_ITEM_DOMAIN);
    expect(keccak256(toBytes(protocol.labels.media))).toBe(c.MEDIA_DOMAIN);
    expect(CC0_LICENSE_KEY).toBe(c.CC0_LICENSE_KEY);
    expect(SALE_KIND.ENGLISH_AUCTION).toBe(c.SALE_KIND_ENGLISH_AUCTION);
    expect(SALE_KIND.UNIFORM_AUCTION).toBe(c.SALE_KIND_UNIFORM_AUCTION);
    expect(PRODUCT.STREAM).toBe(c.PRODUCT_STREAM);
    expect(PRODUCT.EDITIONS).toBe(c.PRODUCT_EDITIONS);
    expect(PRODUCT.INDEPENDENT).toBe(c.PRODUCT_INDEPENDENT);
    expect(CURRENCY_ETH).toBe(c.CURRENCY_ETH);
    expect(CURRENCY_DEFAULT).toBe(c.CURRENCY_DEFAULT);
    expect(SLOT_RENDERER).toBe(c.SLOT_RENDERER);
    expect(CHUNK_SIZE).toBe(Number(vectors.content.chunkSize));
  });

  it("the generated domain names and version are the ones each deployed contract reports (EIP-5267)", () => {
    for (const contract of Object.keys(protocol.domainNames) as SigningContract[]) {
      expect(protocol.domainNames[contract], contract).toBe(vectors.domains[contract].name);
      expect(protocol.domainVersions[contract], contract).toBe(vectors.domains[contract].version);
    }
    expect(Object.keys(vectors.domains).sort()).toEqual(Object.keys(protocol.domainNames).sort());
  });
});

describe("item hashing", () => {
  it.each(rows(vectors.items))("item %i: itemHash and leaf", (_i, v: any) => {
    const item = decodeItem(v.encoded);
    expect(encodeAbiParameters([PACKAGE_ITEM_ABI], [item])).toBe(v.encoded);
    expect(itemHash(protocol, item)).toBe(v.itemHash);
    expect(itemLeaf(itemHash(protocol, item))).toBe(v.leaf);
  });

  it("changes when any field of the item changes", () => {
    const item = decodeItem(vectors.items[0].encoded);
    const base = itemHash(protocol, item);
    expect(itemHash(protocol, { ...item, collectionId: item.collectionId + 1n })).not.toBe(base);
    expect(itemHash(protocol, { ...item, license: { ...item.license, spdxId: "cc0-1.0" } })).not.toBe(base);
    expect(itemHash(protocol, { ...item, sale: { ...item.sale, params: "0x00" } })).not.toBe(base);
  });

  it.each(rows(vectors.media))("media list %i: mediaHash", (_i, v: any) => {
    expect(mediaHash(protocol, decodeMedia(v.encoded))).toBe(v.mediaHash);
  });

  it.each(rows(vectors.licenseKeys, (v) => v.spdxId))("licenseKey(%s)", (_spdxId, v: any) => {
    expect(licenseKey(v.spdxId)).toBe(v.key);
  });

  it("lowercases only the ASCII letters A to Z", () => {
    expect(licenseKey("CC0-1.0")).toBe(CC0_LICENSE_KEY);
    expect(licenseKey("É")).toBe(keccak256(toBytes("É")));
  });

  // An identifier may hold only digits and the letters a to f after "0x", and it is still text.
  // The expected keys are keccak256 of the lowercased ASCII text, computed outside this library
  // with Foundry: cast keccak "$(cast from-utf8 0xabcd)".
  it.each([
    ["0xABCD", "0x77b446f7f7431b79d3ee0ee3faafefd90f1f8cc91b5c88cf21bac16ac0c8590b"],
    ["0xabcd", "0x77b446f7f7431b79d3ee0ee3faafefd90f1f8cc91b5c88cf21bac16ac0c8590b"],
    ["0x00", "0x27489e20a0060b723a1748bdff5e44570ee9fae64141728105692eac6031e8a4"],
    ["0x", "0x39bef1777deb3dfb14f64b9f81ced092c501fee72f90e93d03bb95ee89df9837"],
  ])("licenseKey(%s) hashes the identifier's text, also when it reads as a hex number", (spdxId, key) => {
    expect(licenseKey(spdxId)).toBe(key);
  });
});

describe("package trees", () => {
  it.each(rows(vectors.packages, (v) => v.itemHashes.length))("%i items: root and every proof", (_n, v: any) => {
    const tree = packageTree(v.itemHashes);
    expect(tree.root).toBe(v.root);
    v.itemHashes.forEach((hash: Hex, index: number) => {
      const proof = tree.proofOf(hash);
      expect(proof).toEqual(v.proofs[index]);
      expect(isPackageItem(proof, tree.root, hash)).toBe(true);
    });
  });

  it("does not depend on the order of the items", () => {
    const v = vectors.packages[4];
    expect(packageTree([...v.itemHashes].reverse()).root).toBe(v.root);
  });

  it("is the tree OpenZeppelin's merkle-tree library builds over the leaves", () => {
    // StandardMerkleTree hashes each value twice; a leaf here is keccak256(itemHash), and the
    // item hash is already keccak256(abi.encode(DOMAIN, item)), so the leaves are given as they are.
    for (const v of vectors.packages) {
      const reference = SimpleMerkleTree.of(v.itemHashes.map((hash: Hex) => itemLeaf(hash)));
      const tree = packageTree(v.itemHashes);
      expect(tree.root).toBe(reference.root);
      v.itemHashes.forEach((hash: Hex) => {
        expect(tree.proofOf(hash)).toEqual(reference.getProof(itemLeaf(hash)));
      });
    }
  });

  it("gives a one-item package its leaf as root and an empty proof", () => {
    const hash = vectors.items[0].itemHash as Hex;
    const tree = packageTree([hash]);
    expect(tree.root).toBe(vectors.items[0].leaf);
    expect(tree.proofOf(hash)).toEqual([]);
  });

  it("refuses a wrong proof, a wrong root and an item that is not in the package", () => {
    const v = vectors.packages[3];
    const tree = packageTree(v.itemHashes);
    const proof = tree.proofOf(v.itemHashes[0]);
    expect(isPackageItem(proof, tree.root, v.itemHashes[1])).toBe(false);
    expect(isPackageItem(proof.slice(1), tree.root, v.itemHashes[0])).toBe(false);
    expect(isPackageItem(proof, v.itemHashes[0], v.itemHashes[0])).toBe(false);
    expect(() => tree.proofOf(vectors.items[0].itemHash)).toThrow(/not in this package/);
    expect(() => packageTree([])).toThrow();
    expect(() => packageTree([v.itemHashes[0], v.itemHashes[0]])).toThrow(/twice/);
  });
});

describe("content store", () => {
  /** Byte `i` of a vector file is `uint8(i * 31 + 7)`. */
  const pattern = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 31 + 7) & 0xff);

  it.each(rows(vectors.content.files, (v) => Number(v.length)))("a file of %i bytes: chunks, SHA-256 and file ID", (_length, v: any) => {
    const file = prepareFile(pattern(Number(v.length)), v.mimeType);
    expect(file.sha256).toBe(v.sha256);
    expect(file.chunkHashes).toEqual(v.chunkHashes);
    expect(file.length).toBe(BigInt(v.length));
    expect(file.fileId).toBe(v.fileId);
  });

  it.each(rows(vectors.content.manifests, (v) => Number(v.encoding)))("manifestId with encoding %i", (_encoding, v: any) => {
    expect(
      manifestId({
        chunkHashes: [vectors.content.manifestChunk],
        length: 5n,
        encoding: Number(v.encoding),
        mimeType: "text/plain",
        sha256: vectors.content.manifestSha256,
      })
    ).toBe(v.fileId);
  });
});

describe("identifiers", () => {
  const ids = vectors.ids;

  it("saleId is the same rule on the English auction and the edition auctions", () => {
    expect(toHex(saleId(ids.token, 42n), { size: 32 })).toBe(ids.saleId);
    expect(toHex(saleId(ids.token, 42n), { size: 32 })).toBe(ids.editionSaleId);
  });

  it("statementSubjectKey", () => {
    expect(statementSubjectKey(ids.token, 42n)).toBe(ids.subjectKey);
  });

  it("listingSubject for a 1/1 contract and for an editions contract", () => {
    expect(
      listingSubject(protocol, { token: ids.token, form: INDEPENDENT_FORM.ERC721, partner: zeroAddress, feeShare: 10_000, deadline: 1_900_000_000n })
    ).toBe(ids.listingSubject721);
    expect(
      listingSubject(protocol, { token: ids.token, form: INDEPENDENT_FORM.ERC1155, partner: ids.partner, feeShare: 7_500, deadline: 1_900_000_001n })
    ).toBe(ids.listingSubject1155);
  });

  it("independentConsent", () => {
    expect(independentConsent(protocol, ids.independentConsentItem, 5_000)).toBe(ids.independentConsent);
  });

  it("independentConsent: the tag is the hashed constant, one word like the other labels", () => {
    // Core.INDEPENDENT_CONSENT_DOMAIN = keccak256("6529STREAM_INDEPENDENT_CONSENT_V1"), and
    // independentConsent = keccak256(abi.encode(INDEPENDENT_CONSENT_DOMAIN, itemHash, royaltyRate)).
    expect(protocol.independentConsentTag).toBe("bytes32");
    const tag = "0x22fa010d48b30efa0ad886886afa983972547c8d73a243ed9c0bb0fe4c451283";
    expect(keccak256(toBytes(protocol.labels.independentConsent))).toBe(tag);
    expect(ids.independentConsent).toBe(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "uint24" }], [tag, ids.independentConsentItem, 5_000])));
    // The form of the r9 code (the label as a string inside the encoding) gives another hash.
    expect(independentConsent({ ...protocol, independentConsentTag: "string" }, ids.independentConsentItem, 5_000)).not.toBe(ids.independentConsent);
  });

  it("newArtistId is the address as a number", () => {
    expect(newArtistId(vectors.independent.artist)).toBe(BigInt(vectors.accounts.artistId));
  });
});

describe("the curated path (signatures the PackageRegistry accepted)", () => {
  const c = vectors.curated;
  const registry = at("packageRegistry", c.packageRegistry);

  it("the package root is the tree of the three started items", () => {
    const hashes = c.starts.map((s: any) => itemHash(protocol, decodeItem(s.item)));
    const tree = packageTree(hashes);
    expect(tree.root).toBe(c.root);
    c.starts.forEach((s: any, i: number) => {
      expect(tree.proofOf(hashes[i])).toEqual(s.proof);
    });
  });

  it("PackageApproval: the curation signer's approval", async () => {
    const typedData = packageApprovalTypedData(at("curationVerifier", c.curationVerifier), {
      packageRoot: c.root,
      evidenceHash: c.approval.evidenceHash,
      signerEpoch: BigInt(c.approval.signerEpoch),
    });
    await expectSigned(typedData, c.approval.signer, c.approval.digest, c.approval.signature);
    expect(
      encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [signer(c.approval.signer).address, c.approval.signature])
    ).toBe(c.approval.attestation);
  });

  it.each(rows(c.acceptances, (v) => v.signer))("PackageAcceptance by %s", async (_label, v: any) => {
    const typedData = packageAcceptanceTypedData(registry, c.root, {
      account: v.account,
      profileId: v.profileId,
      profileDocHash: v.profileDocHash,
      deadline: BigInt(v.deadline),
    });
    await expectSigned(typedData, v.signer, v.digest, v.signature);
    expect(signer(v.signer).address).toBe(v.account);
    expect(walletProof(v.account, v.signature)).toBe(v.proof);
  });

  it.each(rows(c.starts))("MoveToStream and the start request of item %i", async (_i, v: any) => {
    const item = decodeItem(v.item);
    const move = { packageRoot: c.root, itemHash: itemHash(protocol, item), nonce: BigInt(v.nonce), deadline: BigInt(v.deadline) };
    await expectSigned(moveToStreamTypedData(registry, move), "sdk vector artist", v.digest, v.signature);
    const artist = signer("sdk vector artist").address;
    expect(
      encodeStreamMintRequest({
        packageRoot: c.root,
        item,
        proof: v.proof,
        move: { nonce: move.nonce, deadline: move.deadline, signature: walletProof(artist, v.signature) },
      })
    ).toBe(v.request);
    expect(saleId(c.stream, BigInt(v.tokenId))).toBe(hexToBigInt(v.saleId));
    expect(item.mediaHash).toBe(mediaHash(protocol, decodeMedia(v.media)));
  });

  it("a signature for one chain or contract is not valid for another", () => {
    const v = c.starts[0];
    const move = { packageRoot: c.root, itemHash: itemHash(protocol, decodeItem(v.item)), nonce: BigInt(v.nonce), deadline: BigInt(v.deadline) };
    expect(hashTypedData(moveToStreamTypedData({ ...registry, chainId: 1 }, move))).not.toBe(v.digest);
    expect(hashTypedData(moveToStreamTypedData(at("packageRegistry", c.stream), move))).not.toBe(v.digest);
    expect(hashTypedData(moveToStreamTypedData(registry, { ...move, nonce: move.nonce + 1n }))).not.toBe(v.digest);
  });

  it("the edition sale's open data and sale ID", () => {
    const master = c.starts[1];
    expect(encodeCuratedEditionOpen(decodeItem(master.item), c.root, master.proof)).toBe(c.editionOpen.data);
    expect(saleId(c.editions, BigInt(master.tokenId))).toBe(hexToBigInt(c.editionOpen.saleId));
  });
});

describe("Independent Stream (signatures the registry and the token accepted)", () => {
  const v = vectors.independent;
  const accounts = at("accounts", v.accounts);

  it("the deploy configuration of a 1/1 contract", () => {
    expect(
      encodeIndependent721Config({
        name: "SDK Vector Works",
        symbol: "SDKV",
        workFacts: v.deploy.workFacts,
        streamDirectory: v.deploy.directory,
        artistId: newArtistId(v.artist),
        owner: v.deploy.owner,
        renderer: v.deploy.renderer,
      })
    ).toBe(v.deploy.config);
  });

  it("ArtistRegistration: the new account", async () => {
    const typedData = artistRegistrationTypedData(accounts, {
      account: v.artist,
      profileId: v.list.profileId,
      profileDocHash: v.list.profileDocHash,
      deadline: BigInt(v.list.deadline),
    });
    await expectSigned(typedData, v.signer, v.list.registrationDigest, v.list.registration);
  });

  it("Consent to the listing, with the subject computed here", async () => {
    const what = listingSubject(protocol, {
      token: v.token,
      form: INDEPENDENT_FORM.ERC721,
      partner: zeroAddress,
      feeShare: Number(v.list.feeShare),
      deadline: BigInt(v.list.deadline),
    });
    expect(what).toBe(v.list.subject);
    const typedData = consentTypedData(accounts, { subject: v.registry, what });
    const signature = await signer(v.signer).signTypedData(typedData);
    expect(hashTypedData(typedData)).toBe(v.list.consentDigest);
    expect(walletProof(v.artist, signature)).toBe(v.list.consent);
  });

  it("a collaborator's Consent to an item, and the start request", async () => {
    const item = decodeItem(v.start.item);
    expect(itemHash(protocol, item)).toBe(v.start.itemHash);
    const what = independentConsent(protocol, v.start.itemHash, Number(v.start.royaltyRate));
    expect(what).toBe(v.start.consentWhat);
    const typedData = consentTypedData(accounts, { subject: v.token, what });
    expect(hashTypedData(typedData)).toBe(v.start.consentDigest);
    const collaborator = signer(v.start.consentSigner);
    const consent = walletProof(collaborator.address, await collaborator.signTypedData(typedData));
    expect(consent).toBe(v.start.consent);
    expect(encodeIndependentMint({ item, media: decodeMedia(v.start.media), consents: [consent] })).toBe(v.start.request);
    expect(encodeIndependentEditionOpen(item)).toBe(v.editionOpen.data);
  });
});

describe("accounts (digests from Accounts' own view functions)", () => {
  const v = vectors.accounts;
  const accounts = at("accounts", v.verifyingContract);
  const next = v.next;

  it("IdentityChange", async () => {
    const typedData = identityChangeTypedData(accounts, {
      artistId: BigInt(v.artistId),
      next,
      nonce: BigInt(v.change.nonce),
      deadline: BigInt(v.change.deadline),
    });
    await expectSigned(typedData, v.signer, v.change.digest, v.change.signature);
  });

  it("ReplacementAcceptance", async () => {
    const typedData = replacementAcceptanceTypedData(accounts, {
      artistId: BigInt(v.artistId),
      next,
      evidenceHash: v.replacement.evidenceHash,
      deadline: BigInt(v.replacement.deadline),
    });
    await expectSigned(typedData, v.signer, v.replacement.digest, v.replacement.signature);
  });

  it("Consent", async () => {
    await expectSigned(consentTypedData(accounts, v.consent), v.signer, v.consent.digest, v.consent.signature);
  });

  it("ArtistRegistration", async () => {
    const typedData = artistRegistrationTypedData(accounts, {
      account: signer(v.signer).address,
      profileId: v.registration.profileId,
      profileDocHash: v.registration.profileDocHash,
      deadline: BigInt(v.registration.deadline),
    });
    await expectSigned(typedData, v.signer, v.registration.digest, v.registration.signature);
  });
});

describe("vault release (digest from SplitLedger.releaseDigest)", () => {
  it("ReleaseAuthorization", async () => {
    const v = vectors.release;
    const [wallet, asset, payee, account, recipient, amount, nonce, deadline] = decodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      v.authorization
    );
    const typedData = releaseAuthorizationTypedData(at("splitLedger", v.verifyingContract), {
      wallet,
      asset,
      payee,
      account,
      recipient,
      amount,
      nonce,
      deadline,
    });
    await expectSigned(typedData, v.signer, v.digest, v.signature);
  });
});

describe("vault addresses (from SplitLedger.walletFor)", () => {
  const v = vectors.vaults;
  const decodePayees = (encoded: Hex) =>
    decodeAbiParameters(
      [{ type: "tuple[]", components: [{ name: "artistId", type: "uint256" }, { name: "account", type: "address" }, { name: "share", type: "uint32" }] }],
      encoded
    )[0];

  it("the generated init code hash is the ledger's", () => {
    expect(protocol.vaultInitCodeHash).toBe(v.initCodeHash);
  });

  it.each(rows(v.cases))("case %i: the address computed here is the ledger's", (_i, c: any) => {
    expect(vaultAddressOf(v.ledger, protocol.vaultInitCodeHash, decodePayees(c.payees), c.salt)).toBe(c.wallet);
  });

  it("another payee list, share or salt is another vault, and another order is no vault", () => {
    const payees = decodePayees(v.cases[1].payees);
    const base = vaultAddressOf(v.ledger, protocol.vaultInitCodeHash, payees);
    expect(base).toBe(v.cases[1].wallet);
    // The ledger takes one order of a payee list (`PayeesNotCanonical` for any other).
    expect(() => vaultAddressOf(v.ledger, protocol.vaultInitCodeHash, [...payees].reverse())).toThrow(/out of order/);
    const otherShares = payees.map((payee, index) => ({ ...payee, share: payee.share + (index === 0 ? 1 : -1) }));
    expect(vaultAddressOf(v.ledger, protocol.vaultInitCodeHash, otherShares)).not.toBe(base);
    expect(vaultAddressOf(v.ledger, protocol.vaultInitCodeHash, payees, v.cases[2].salt)).toBe(v.cases[2].wallet);
    expect(vaultAddressOf(v.cases[0].wallet, protocol.vaultInitCodeHash, payees)).not.toBe(base);
  });
});

describe("statements (digest from StatementLog.authorizationDigest)", () => {
  it("Authorization of a Statement", async () => {
    const v = vectors.statement;
    const [statement] = decodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            { name: "token", type: "address" },
            { name: "id", type: "uint256" },
            { name: "kind", type: "bytes32" },
            { name: "schema", type: "bytes32" },
            {
              name: "content",
              type: "tuple",
              components: [
                { name: "algorithm", type: "uint16" },
                { name: "digest", type: "bytes32" },
              ],
            },
            { name: "uri", type: "string" },
            { name: "fileId", type: "bytes32" },
            { name: "supersedes", type: "bytes32" },
          ],
        },
      ],
      v.statement
    );
    const typedData = statementAuthorizationTypedData(at("statementLog", v.verifyingContract), {
      role: Number(v.role),
      signer: signer(v.signer).address,
      nonce: BigInt(v.nonce),
      deadline: BigInt(v.deadline),
      statement,
    });
    await expectSigned(typedData, v.signer, v.digest, v.signature);
  });
});

describe("work rules (signatures WorkRules accepted)", () => {
  const v = vectors.rules;
  const rules = at("workRules", v.verifyingContract);

  const stateOf = (s: any) =>
    workStateHash(protocol, {
      rules: s.rules,
      token: s.token,
      tokenId: BigInt(s.tokenId),
      version: Number(s.version),
      recordFileId: s.recordFileId,
      licenseId: s.licenseId,
      licenseTextFileId: s.licenseTextFileId,
      royaltyRate: Number(s.royaltyRate),
      renderer: s.renderer,
    });

  it("workStateHash before and after each change", () => {
    expect(stateOf(v.royalty.state)).toBe(v.royalty.state.stateHash);
    expect(stateOf(v.relicense.state)).toBe(v.relicense.state.stateHash);
    expect(stateOf(v.renounce.state)).toBe(v.renounce.state.stateHash);
    expect(new Set([v.royalty.state.stateHash, v.relicense.state.stateHash, v.renounce.state.stateHash]).size).toBe(3);
  });

  it("RoyaltyRateChange", async () => {
    const s = v.royalty.state;
    const typedData = royaltyRateChangeTypedData(rules, {
      token: s.token,
      tokenId: BigInt(s.tokenId),
      rate: Number(v.royalty.rate),
      stateHash: stateOf(s),
      deadline: BigInt(v.royalty.deadline),
    });
    await expectSigned(typedData, v.signer, v.royalty.digest, v.royalty.signature);
  });

  it("Relicense", async () => {
    const s = v.relicense.state;
    const typedData = relicenseTypedData(rules, {
      token: s.token,
      tokenId: BigInt(s.tokenId),
      licenseKey: licenseKey(v.relicense.spdxId),
      textFileId: v.relicense.textFileId,
      stateHash: stateOf(s),
      deadline: BigInt(v.relicense.deadline),
    });
    await expectSigned(typedData, v.signer, v.relicense.digest, v.relicense.signature);
  });

  it("RenouncePowers", async () => {
    const s = v.renounce.state;
    const typedData = renouncePowersTypedData(rules, {
      token: s.token,
      tokenId: BigInt(s.tokenId),
      powers: Number(v.renounce.powers),
      stateHash: stateOf(s),
      deadline: BigInt(v.renounce.deadline),
    });
    await expectSigned(typedData, v.signer, v.renounce.digest, v.renounce.signature);
  });
});

describe("walletProof", () => {
  it("is the wallet's 20 bytes followed by the signature", () => {
    const wallet = vectors.independent.artist as Address;
    const proof = walletProof(wallet, `0x${"ab".repeat(65)}`);
    expect(hexToBytes(proof)).toHaveLength(85);
    expect(proof.slice(0, 42)).toBe(wallet.toLowerCase());
  });
});
