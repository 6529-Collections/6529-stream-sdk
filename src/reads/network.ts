// SPDX-License-Identifier: Apache-2.0
import { decodeAbiParameters, getAbiItem, isAddressEqual, stringToHex, toFunctionSelector, zeroAddress, type Address, type Client, type Hex } from "viem";
import { call, readContract } from "viem/actions";

import { PRODUCT } from "../constants.js";
import { accessManagerAbi } from "../generated/abis/AccessManager.js";
import { economicsResolverAbi } from "../generated/abis/EconomicsResolver.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { streamDirectory6529Abi } from "../generated/abis/StreamDirectory6529.js";
import { uniformEditionAuctionAbi } from "../generated/abis/UniformEditionAuction.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { chainTime, orOnRevert, scanEvents, type LogScanOptions } from "./chain.js";

/** One module slot of one contract: what is installed, and what is waiting to replace it. */
export interface ModuleSlot {
  /** The contract that has the slot, and its address. */
  readonly on: "Stream6529" | "StreamEditions6529" | "StreamDirectory6529";
  readonly address: Address;
  /** The slot's name, for example `RENDERER`, and what it is for. */
  readonly slot: string;
  readonly what: string;
  /** The module in force, or null for an empty slot. */
  readonly module: Address | null;
  /** A proposed replacement and the Unix time from which it can take effect, or null. */
  readonly pending: { readonly module: Address; readonly readyAt: number } | null;
}

/** A role of the access manager and who holds it. */
export interface RoleState {
  readonly id: bigint;
  readonly name: string;
  /** Seconds between scheduling and executing a call with this role, as set at genesis. */
  readonly executionDelay: number;
  /** The accounts checked, with whether each holds the role now and its own wait, in seconds. */
  readonly holders: readonly { readonly account: Address; readonly label: string; readonly isMember: boolean; readonly executionDelay: number }[];
}

/** A governed function and the role that may call it now. */
export interface GovernedFunction {
  readonly contract: string;
  readonly address: Address;
  readonly signature: string;
  /** The role at genesis, and the role's wait in seconds. */
  readonly role: string;
  readonly delay: number;
  /** The role ID the access manager answers now. */
  readonly roleIdNow: bigint;
  /** False when the role now is not the one set at genesis. */
  readonly unchanged: boolean;
  readonly note: string | null;
}

/** A setting of the network: its value now and at genesis. */
export interface NetworkSetting {
  readonly contract: string;
  readonly address: Address;
  readonly getter: string;
  readonly now: bigint | null;
  readonly atGenesis: bigint;
  readonly changed: boolean;
}

/** A call scheduled in the access manager that has not run yet. */
export interface ScheduledCall {
  readonly operationId: Hex;
  readonly caller: Address;
  readonly target: Address;
  /** The contract and function, when the target and selector are in the governance table. */
  readonly what: string | null;
  readonly data: Hex;
  /** Unix seconds from which it can be executed. */
  readonly executableAt: number;
  /** True when it can be executed now. */
  readonly ready: boolean;
}

/** The state of an instance's governance, read from the chain. */
export interface NetworkState {
  /** The account that governs, as the access manager answers, and a proposed successor if any. */
  readonly network: Address;
  readonly pendingNetwork: Address | null;
  /** True when the network on chain is the one the instance's genesis file names. */
  readonly networkUnchanged: boolean;
  readonly accessManager: Address;
  /** Every module slot of the token contracts and the directory. */
  readonly modules: readonly ModuleSlot[];
  /** How long a proposed module waits on each contract, in seconds. */
  readonly moduleDelays: readonly { readonly on: ModuleSlot["on"]; readonly seconds: number }[];
  readonly roles: readonly RoleState[];
  readonly functions: readonly GovernedFunction[];
  readonly settings: readonly NetworkSetting[];
  /** Calls scheduled in the access manager that are still waiting or ready. */
  readonly scheduled: readonly ScheduledCall[];
  /** Whether new sales are paused on each auction (bids, settling and claims always work). */
  readonly paused: { readonly englishAuction: boolean; readonly editionAuction: boolean; readonly independentEditionAuction: boolean };
  /** Whether each auction may mint on its token contract now. */
  readonly minters: { readonly englishAuctionOnStream: boolean; readonly editionAuctionOnEditions: boolean };
  /** The network's share and the royalty rate for new works of each product, out of 100,000. */
  readonly economics: readonly { readonly product: "stream" | "editions" | "independent"; readonly feeRecipient: Address; readonly feeShare: number; readonly royaltyRate: number }[];
  /** Where unsold curated works go. */
  readonly museum: Address;
  /** The chain's time when this was read, in Unix seconds. */
  readonly readAt: bigint;
}

const OPERATION_SCHEDULED = /*#__PURE__*/ getAbiItem({ abi: accessManagerAbi, name: "OperationScheduled" });
const ROLE_GRANTED = /*#__PURE__*/ getAbiItem({ abi: accessManagerAbi, name: "RoleGranted" });

/** One `RoleGranted` event of the access manager: a grant that was made, not proof the account still holds the role. */
export interface RoleGrant {
  readonly roleId: bigint;
  readonly account: Address;
  /** True when the account did not hold the role before this grant (false: its delay was changed). */
  readonly newMember: boolean;
  readonly blockNumber: bigint;
  readonly transactionHash: Hex;
}

/**
 * Every role grant the access manager has logged since the instance was deployed, oldest
 * first. The access manager cannot list a role's members; its events can.
 *
 * A grant may have been revoked since: ask `hasRole` (as `readNetwork` does) before showing an
 * account as a holder.
 *
 * Contract: event `RoleGranted` of
 * [`AccessManager`](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/master/contracts/access/manager/AccessManager.sol).
 */
export async function readRoleGrants(client: Client, instance: StreamInstance, options: LogScanOptions = {}): Promise<RoleGrant[]> {
  await assertInstanceChain(client, instance);
  const logs = await scanEvents(client, instance, { address: instance.addresses.accessManager, event: ROLE_GRANTED }, options);
  return logs.map((log) => ({ roleId: log.args.roleId, account: log.args.account, newMember: log.args.newMember, blockNumber: log.blockNumber, transactionHash: log.transactionHash }));
}

/**
 * A read-only view of how an instance is governed at the latest block: its network account,
 * modules, roles and their holders, the role each governed function needs, its settings and
 * its scheduled calls.
 *
 * The modules are the ones in force and any waiting to replace them. The scheduled calls are
 * those in the access manager, each with the time it can run.
 *
 * The roles, functions and settings to look at come from the instance's genesis table
 * (`instance.governance`). Each is then read from the chain, and a value that differs from
 * genesis is flagged (`unchanged: false`, `changed: true`). The access manager cannot list a
 * role's members. The holders checked are therefore the network, the genesis holders, the open
 * gate if there is one, any `extraAccounts`, and every account a `RoleGranted` event names. The
 * last are accounts granted a role after launch, and are labeled as such. Each is then asked of
 * the chain with `hasRole`, so a grant that was revoked since is not listed. `discoverHolders:
 * false` leaves the event scan out.
 *
 * Contract:
 * [`AccessManager`](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/master/contracts/access/manager/AccessManager.sol)
 * `hasRole`, `getTargetFunctionRole`, `getSchedule`, events `OperationScheduled` and
 * `RoleGranted`;
 * [`StreamDirectory6529`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamDirectory6529.sol)
 * and the token contracts' `moduleOf`, `pendingModule`, `moduleDelay`;
 * [`EconomicsResolver.economics`,
 * `museum`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/EconomicsResolver.sol).
 */
export async function readNetwork(
  client: Client,
  instance: StreamInstance,
  options: LogScanOptions & {
    readonly extraAccounts?: readonly { readonly account: Address; readonly label: string }[];
    /** Whether to look for accounts granted a role after launch in the `RoleGranted` events. Default: true. */
    readonly discoverHolders?: boolean;
  } = {}
): Promise<NetworkState> {
  await assertInstanceChain(client, instance);
  const a = instance.addresses;
  const manager = { address: a.accessManager, abi: accessManagerAbi } as const;
  const now = await chainTime(client);

  // --- modules
  const holdersOfSlots = [
    { on: "Stream6529", address: a.stream, kind: "token" },
    { on: "StreamEditions6529", address: a.streamEditions, kind: "token" },
    { on: "StreamDirectory6529", address: a.streamDirectory, kind: "directory" },
  ] as const;
  const slotReads = holdersOfSlots.flatMap((holder) =>
    instance.protocol.slots.filter((slot) => slot.on === holder.kind).map((slot) => ({ holder, slot, key: stringToHex(slot.name, { size: 32 }) }))
  );
  const modules = await Promise.all(
    slotReads.map(async ({ holder, slot, key }): Promise<ModuleSlot> => {
      // The token contracts and the directory answer the same two functions.
      const on = { address: holder.address, abi: streamDirectory6529Abi } as const;
      const [module, pending] = await Promise.all([
        // Both answer zero for an empty slot and revert for none: a revert is a failed read.
        readContract(client, { ...on, functionName: "moduleOf", args: [key] }),
        readContract(client, { ...on, functionName: "pendingModule", args: [key] }),
      ]);
      return {
        on: holder.on,
        address: holder.address,
        slot: slot.name,
        what: slot.what,
        module: isAddressEqual(module, zeroAddress) ? null : module,
        pending: isAddressEqual(pending.module, zeroAddress) ? null : { module: pending.module, readyAt: pending.readyAt },
      };
    })
  );
  const moduleDelays = await Promise.all(
    holdersOfSlots.map(async (holder) => ({
      on: holder.on,
      seconds: await readContract(client, { address: holder.address, abi: streamDirectory6529Abi, functionName: "moduleDelay" }),
    }))
  );

  // --- roles
  const granted = options.discoverHolders === false ? [] : await readRoleGrants(client, instance, options);
  const candidates = [
    { account: instance.network, label: "The network" },
    ...instance.governance.holdersAtGenesis.map((holder) => ({ account: holder.account, label: holder.label })),
    ...(instance.openGate ? [{ account: instance.openGate, label: "The test-only open gate" }] : []),
    ...(options.extraAccounts ?? []),
    // Named before these when known: the first label wins below.
    ...granted.map((grant) => ({ account: grant.account, label: "Granted a role after launch" })),
  ].filter((candidate, index, all) => all.findIndex((other) => isAddressEqual(other.account, candidate.account)) === index);
  const roles = await Promise.all(
    instance.governance.roles.map(async (role): Promise<RoleState> => {
      const id = BigInt(role.id);
      const checked = await Promise.all(
        candidates.map(async (candidate) => {
          const [isMember, executionDelay] = await readContract(client, { ...manager, functionName: "hasRole", args: [id, candidate.account] });
          return { ...candidate, isMember, executionDelay };
        })
      );
      return { id, name: role.name, executionDelay: role.executionDelay, holders: checked.filter((holder) => holder.isMember) };
    })
  );

  // --- governed functions
  const roleIds = new Map(instance.governance.roles.map((role) => [role.name, BigInt(role.id)]));
  const functions = await Promise.all(
    instance.governance.functions.map(async (governed): Promise<GovernedFunction> => {
      const roleIdNow = isAddressEqual(governed.address, a.accessManager)
        ? (roleIds.get(governed.role) ?? 0n)
        : await readContract(client, { ...manager, functionName: "getTargetFunctionRole", args: [governed.address, governed.selector as Hex] });
      return {
        contract: governed.contract,
        address: governed.address,
        signature: governed.signature,
        role: governed.role,
        delay: governed.delay,
        roleIdNow,
        unchanged: roleIdNow === roleIds.get(governed.role),
        note: governed.note ?? null,
      };
    })
  );

  // --- settings: each getter takes no arguments and answers one number
  const settings = await Promise.all(
    instance.governance.settings.map(async (setting): Promise<NetworkSetting> => {
      // Unnamed on purpose: a raw call decodes no error name. A getter that reverts gives no
      // number, and the setting is reported as changed (`now` is null).
      const answer = await orOnRevert(call(client, { to: setting.address, data: toFunctionSelector(setting.getter) }), null);
      const value = answer?.data ? decodeAbiParameters([{ type: "uint256" }], answer.data)[0] : null;
      const atGenesis = BigInt(setting.atGenesis);
      return { contract: setting.contract, address: setting.address, getter: setting.getter, now: value, atGenesis, changed: value !== atGenesis };
    })
  );

  // --- scheduled calls: every OperationScheduled whose schedule is still set
  const scheduledLogs = await scanEvents(client, instance, { address: a.accessManager, event: OPERATION_SCHEDULED }, options);
  const lastById = new Map(scheduledLogs.map((log) => [log.args.operationId, log.args]));
  const scheduled = (
    await Promise.all(
      [...lastById.values()].map(async (operation): Promise<ScheduledCall | null> => {
        const executableAt = await readContract(client, { ...manager, functionName: "getSchedule", args: [operation.operationId] });
        if (executableAt === 0) return null;
        const governed = instance.governance.functions.find(
          (entry) => isAddressEqual(entry.address, operation.target) && operation.data.toLowerCase().startsWith(entry.selector.toLowerCase())
        );
        return {
          operationId: operation.operationId,
          caller: operation.caller,
          target: operation.target,
          what: governed ? `${governed.contract}.${governed.signature}` : null,
          data: operation.data,
          executableAt,
          ready: BigInt(executableAt) <= now,
        };
      })
    )
  ).filter((operation): operation is ScheduledCall => operation !== null);

  // --- the rest
  const [network, pendingNetwork, englishPaused, editionPaused, independentPaused, auctionMints, editionMints, museum, ...economics] = await Promise.all([
    readContract(client, { ...manager, functionName: "network" }),
    readContract(client, { ...manager, functionName: "pendingNetwork" }),
    readContract(client, { address: a.englishAuction, abi: englishAuctionAbi, functionName: "paused" }),
    readContract(client, { address: a.editionAuction, abi: uniformEditionAuctionAbi, functionName: "paused" }),
    readContract(client, { address: a.independentEditionAuction, abi: uniformEditionAuctionAbi, functionName: "paused" }),
    readContract(client, { address: a.stream, abi: stream6529Abi, functionName: "isMinter", args: [a.englishAuction] }),
    readContract(client, { address: a.streamEditions, abi: stream6529Abi, functionName: "isMinter", args: [a.editionAuction] }),
    readContract(client, { address: a.economics, abi: economicsResolverAbi, functionName: "museum" }),
    ...(["STREAM", "EDITIONS", "INDEPENDENT"] as const).map((product) =>
      readContract(client, { address: a.economics, abi: economicsResolverAbi, functionName: "economics", args: [PRODUCT[product]] })
    ),
  ]);
  const products = ["stream", "editions", "independent"] as const;
  return {
    network,
    pendingNetwork: isAddressEqual(pendingNetwork, zeroAddress) ? null : pendingNetwork,
    networkUnchanged: isAddressEqual(network, instance.network),
    accessManager: a.accessManager,
    modules,
    moduleDelays,
    roles,
    functions,
    settings,
    scheduled,
    paused: { englishAuction: englishPaused, editionAuction: editionPaused, independentEditionAuction: independentPaused },
    minters: { englishAuctionOnStream: auctionMints, editionAuctionOnEditions: editionMints },
    economics: economics.map((terms, index) => ({
      product: products[index] ?? "stream",
      feeRecipient: terms.feeRecipient,
      feeShare: terms.feeShare,
      royaltyRate: terms.royaltyRate,
    })),
    museum,
    readAt: now,
  };
}
