// SPDX-License-Identifier: Apache-2.0
import { type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { packageRegistryAbi } from "../src/generated/abis/PackageRegistry.js";
import { acceptPackage, accountsAbiForTests, newArtistId, type StreamClients, type StreamSignRequest } from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { minedRpc } from "./helpers/mined.js";
import { mockChain } from "./helpers/mockChain.js";
import { chainOnlyWallet, testAccount } from "./helpers/wallet.js";

/**
 * An acceptance carries the account's profile fields, and the wallet signs them. For a wallet
 * that has an account they are read from the RPC. A site that passes `profile` has said which
 * fields it means, so fields from the RPC that differ are not signed in their place.
 */

const a = instance.addresses;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const root = hash("70");
type Profile = { readonly profileId: Hex; readonly profileDocHash: Hex };
const stored: Profile = { profileId: hash("ab"), profileDocHash: hash("cd") };
const other: Profile = { profileId: hash("ab"), profileDocHash: hash("ce") };

/** A wallet that has accepted nothing yet. `onRecord` is the profile the RPC answers for its account, or null for no account. */
function setup(onRecord: Profile | null) {
  const signed: StreamSignRequest[] = [];
  const sent: string[] = [];
  const identity = { root: testAccount.address, payout: testAccount.address, ...(onRecord ?? stored) };
  const clients: StreamClients = {
    public: mockChain({
      chainId: instance.chainId,
      // The chain's clock is this computer's: the deadline of the acceptance is set from it.
      timestamp: BigInt(Math.floor(Date.now() / 1000)),
      pollingInterval: 20,
      contracts: {
        [a.packageRegistry]: { abi: packageRegistryAbi, functions: { acceptedAs: () => 0n, acceptPackage: () => newArtistId(testAccount.address) } },
        [a.accounts]: { abi: accountsAbiForTests, functions: { artistIdOf: () => (onRecord ? newArtistId(testAccount.address) : 0n), artist: () => [identity, 0] } },
      },
      rpc: minedRpc({ to: a.packageRegistry }),
    }),
    wallet: chainOnlyWallet(instance.chainId),
    signTypedData: (request) => {
      signed.push(request);
      return testAccount.signTypedData(request.typedData);
    },
    sendTransaction: (request) => {
      sent.push(request.functionName);
      return Promise.resolve(hash("5e"));
    },
  };
  return { clients, signed, sent };
}
const fieldsOf = (request: StreamSignRequest | undefined) => {
  const message = request?.typedData.message as Profile | undefined;
  return message && { profileId: message.profileId, profileDocHash: message.profileDocHash };
};

describe("acceptPackage and the profile fields it signs", () => {
  it("refuses a profile that differs from the one the RPC answers for the account, before anything is signed", async () => {
    const { clients, signed, sent } = setup(stored);
    await expect(acceptPackage(clients, instance, { packageRoot: root, profile: other })).rejects.toMatchObject({ code: "MISMATCH", contractError: "ProfileMismatch" });
    expect([signed, sent]).toEqual([[], []]);
  });

  it("signs the stored fields when the profile given equals them, whatever the letter case", async () => {
    const { clients, signed, sent } = setup(stored);
    const given: Profile = { profileId: stored.profileId.toUpperCase().replace("0X", "0x") as Hex, profileDocHash: stored.profileDocHash };
    expect(await acceptPackage(clients, instance, { packageRoot: root, profile: given })).not.toBeNull();
    expect(fieldsOf(signed[0])).toEqual(stored);
    expect(sent).toEqual(["acceptPackage"]);
  });

  it("signs the stored fields of an account when no profile is given", async () => {
    const { clients, signed, sent } = setup(stored);
    expect(await acceptPackage(clients, instance, { packageRoot: root })).not.toBeNull();
    expect(fieldsOf(signed[0])).toEqual(stored);
    expect(sent).toEqual(["acceptPackage"]);
  });

  it("signs the profile given for a wallet with no account, and asks for one when none is given", async () => {
    const fresh = setup(null);
    expect(await acceptPackage(fresh.clients, instance, { packageRoot: root, profile: other })).not.toBeNull();
    expect(fieldsOf(fresh.signed[0])).toEqual(other);
    const none = setup(null);
    await expect(acceptPackage(none.clients, instance, { packageRoot: root })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect([none.signed, none.sent]).toEqual([[], []]);
  });
});
