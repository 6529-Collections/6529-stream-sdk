// SPDX-License-Identifier: Apache-2.0
import { concat, keccak256, type Hex } from "viem";

import { FlowError } from "../errors.js";

/**
 * The Merkle leaf of an item hash: `keccak256(itemHash)`. Hashing twice makes a leaf's
 * preimage 32 bytes, so an inner node (64 bytes) can never pass as a leaf.
 *
 * Contract: [`StreamHashing.leaf`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/interfaces/types/StreamHashing.sol).
 */
export function itemLeaf(itemHash: Hex): Hex {
  return keccak256(itemHash);
}

/** The parent of two nodes: keccak256 of the pair, smaller first (OpenZeppelin's sorted-pair hash). */
function hashPair(a: Hex, b: Hex): Hex {
  return keccak256(a.toLowerCase() < b.toLowerCase() ? concat([a, b]) : concat([b, a]));
}

/** A package: the root that is approved and signed, and each item's proof. */
export interface PackageTree {
  /** The package root. For one item it is that item's leaf. */
  readonly root: Hex;
  /** The item hashes, in the order given. */
  readonly itemHashes: readonly Hex[];
  /** The proof that `itemHash` is in the package. Throws if it is not. */
  proofOf(itemHash: Hex): Hex[];
}

/**
 * Builds the package tree over item hashes: the root every party signs, and the proof each
 * item is minted with.
 *
 * The layout is OpenZeppelin's `StandardMerkleTree`, the one `StreamHashing` names: the leaves
 * `keccak256(itemHash)` sorted ascending, and each parent the sorted-pair hash of its two
 * children. The order of the item hashes given does not change the root.
 *
 * Contract: verified by [`StreamHashing.isItem`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/interfaces/types/StreamHashing.sol)
 * (OpenZeppelin `MerkleProof.verify`), which `PackageRegistry.isApprovedItem` calls.
 */
export function packageTree(itemHashes: readonly Hex[]): PackageTree {
  if (itemHashes.length === 0) throw new FlowError("INVALID_INPUT", "A package needs at least one item.");
  const leaves = itemHashes.map((hash) => itemLeaf(hash).toLowerCase() as Hex);
  if (new Set(leaves).size !== leaves.length) {
    throw new FlowError("INVALID_INPUT", "A package cannot hold the same item twice.");
  }
  const sorted = [...leaves].sort((a, b) => (a < b ? -1 : 1));
  const count = sorted.length;
  const tree = new Array<Hex>(2 * count - 1);
  sorted.forEach((leaf, index) => {
    tree[tree.length - 1 - index] = leaf;
  });
  for (let index = tree.length - 1 - count; index >= 0; index--) {
    tree[index] = hashPair(nodeAt(tree, 2 * index + 1), nodeAt(tree, 2 * index + 2));
  }
  return {
    root: nodeAt(tree, 0),
    itemHashes: [...itemHashes],
    proofOf(hash: Hex): Hex[] {
      let index = tree.indexOf(itemLeaf(hash).toLowerCase() as Hex, tree.length - count);
      if (index === -1) throw new FlowError("INVALID_INPUT", `Item ${hash} is not in this package.`);
      const proof: Hex[] = [];
      while (index > 0) {
        proof.push(nodeAt(tree, index % 2 === 0 ? index - 1 : index + 1));
        index = Math.floor((index - 1) / 2);
      }
      return proof;
    },
  };
}

function nodeAt(tree: readonly Hex[], index: number): Hex {
  const node = tree[index];
  if (node === undefined) throw new Error("package tree index out of range");
  return node;
}

/**
 * Whether `itemHash` is an item of the package with root `packageRoot`.
 *
 * This is the Merkle arithmetic alone, for a proof of any length. The package registry also
 * refuses a proof of more than `MAX_PROOF_DEPTH` (32) nodes, whatever it leads to.
 * `previewCuratedItem` applies that bound too, and the registry's `isApprovedItem` makes both
 * checks for a root it holds as approved.
 *
 * Contract: [`StreamHashing.isItem`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/interfaces/types/StreamHashing.sol).
 */
export function isPackageItem(proof: readonly Hex[], packageRoot: Hex, itemHash: Hex): boolean {
  let node = itemLeaf(itemHash);
  for (const sibling of proof) node = hashPair(node, sibling);
  return node.toLowerCase() === packageRoot.toLowerCase();
}
