// SPDX-License-Identifier: Apache-2.0
import { encodeAbiParameters, keccak256, toBytes, type Address, type Hex } from "viem";

import type { StreamProtocol } from "../instance.js";
import { licenseKey } from "./items.js";

/** The changeable state of a work that a relicense, royalty or renounce signature binds. */
export interface WorkState {
  /** The `WorkRules` contract. */
  readonly rules: Address;
  readonly token: Address;
  readonly tokenId: bigint;
  /** `WorkRules.versionOf(token, tokenId)`: counts the changes made so far. */
  readonly version: number;
  /** `factsOf(token, tokenId).recordFileId`. */
  readonly recordFileId: Hex;
  /** `factsOf(token, tokenId).licenseId`: the SPDX identifier as stored. */
  readonly licenseId: string;
  /** `factsOf(token, tokenId).licenseTextFileId`. */
  readonly licenseTextFileId: Hex;
  /** `workOf(tokenId).royaltyRate`, out of 100,000. */
  readonly royaltyRate: number;
  /** The token's RENDERER module before the work is finalized, the pinned renderer after. */
  readonly renderer: Address;
}

/**
 * A work's state hash. A signature over a change names the state it was made for, so it
 * cannot be used after anything about the work changed.
 *
 * Rule: `keccak256(abi.encode(STATE_DOMAIN, rules, token, tokenId, version, recordFileId,
 * licenseKey(licenseId), licenseTextFileId, royaltyRate, renderer))`.
 *
 * Contract: [`WorkRules.workStateHash`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/records/WorkRules.sol).
 */
export function workStateHash(protocol: StreamProtocol, state: WorkState): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "uint24" },
        { type: "address" },
      ],
      [
        keccak256(toBytes(protocol.labels.workState)),
        state.rules,
        state.token,
        state.tokenId,
        state.version,
        state.recordFileId,
        licenseKey(state.licenseId),
        state.licenseTextFileId,
        state.royaltyRate,
        state.renderer,
      ]
    )
  );
}
