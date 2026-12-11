// The ledger read is ported from trading-app useSubaccountBalance.ts.
import { getAddress, isAddressEqual, parseAbi } from "viem";
import {
  CNGN_ASSET,
  SUBACCOUNT_EVENT_FLOOR_BLOCK,
  USDC_CASH_ASSET,
  createBasePublicClient,
  getMatchingAddress,
  getSubaccountsAddress,
} from "@/lib/venue/config";

/** Accounts read per multicall: two calls each, far under any RPC's batch limit. */
const LOOKUP_CHUNK = 500;

/** The SubAccounts ledger keeps every asset in 18 decimals, USDC included. */
export const LEDGER_DECIMALS = 18;

const subAccountsLookupAbi = parseAbi([
  "function lastAccountId() view returns (uint256)",
  "function manager(uint256 accountId) view returns (address)",
]);
const matchingOwnerAbi = parseAbi(["function subAccountToOwner(uint256 accountId) view returns (address)"]);

const getAccountBalancesAbi = parseAbi([
  "struct AssetBalance { address asset; uint256 subId; int256 balance; }",
  "function getAccountBalances(uint256 accountId) view returns (AssetBalance[])",
]);

/**
 * The owner's newest subaccount held by Matching under `manager`, or null. Reads every account's
 * Matching owner and manager by multicall, newest first, rather than scanning deposit logs: a log
 * scan from the venue's first block needs a wide `eth_getLogs` range, which keyed free-tier RPCs
 * refuse (Alchemy's allows 10 blocks), and every lookup then failed. An account's manager is fixed
 * when it is opened, so one under a retired manager is skipped: it could never settle these markets.
 */
export async function findTradingSubaccountId(ownerAddress: string, manager: `0x${string}`) {
  const owner = getAddress(ownerAddress);
  const client = createBasePublicClient();
  const subAccounts = getSubaccountsAddress();
  const matching = getMatchingAddress();
  const last = await client.readContract({ abi: subAccountsLookupAbi, address: subAccounts, functionName: "lastAccountId" });

  for (let high = last; high >= 1n; high -= BigInt(LOOKUP_CHUNK)) {
    const ids: bigint[] = [];
    for (let id = high; id >= 1n && id > high - BigInt(LOOKUP_CHUNK); id--) ids.push(id);
    const results = await client.multicall({
      allowFailure: false,
      contracts: ids.flatMap((id) => [
        { abi: matchingOwnerAbi, address: matching, functionName: "subAccountToOwner", args: [id] } as const,
        { abi: subAccountsLookupAbi, address: subAccounts, functionName: "manager", args: [id] } as const,
      ]),
    });
    for (let i = 0; i < ids.length; i++) {
      if (isAddressEqual(results[2 * i] as `0x${string}`, owner) && isAddressEqual(results[2 * i + 1] as `0x${string}`, manager)) {
        return ids[i].toString();
      }
    }
  }
  return null;
}

/** One asset's balance on the subaccount, in the ledger's 1e18 units. Absent from the ledger is zero. */
export async function readLedgerBalances(subaccountId: string, blockNumber?: bigint) {
  const rows = await createBasePublicClient().readContract({
    abi: getAccountBalancesAbi,
    address: getSubaccountsAddress(),
    args: [BigInt(subaccountId)],
    blockNumber,
    functionName: "getAccountBalances",
  });
  return (asset: `0x${string}`) => {
    let balance = 0n;
    for (const row of rows) {
      if (isAddressEqual(row.asset, asset)) balance = row.balance;
    }
    return balance;
  };
}

/**
 * Base's block time has changed over the venue's life (it is no longer two seconds), so a time maps
 * to a block by interpolating between real block timestamps. Anchors sit at doubling distances back
 * from the head, so recent times, the ones a chart shows most of, land within a few hundred blocks.
 */
const NEAREST_ANCHOR_BLOCKS = 512n;
const HISTORY_CONCURRENCY = 8;

async function blockClock() {
  const client = createBasePublicClient();
  const head = await client.getBlock();
  const numbers = [SUBACCOUNT_EVENT_FLOOR_BLOCK];
  for (let distance = head.number - SUBACCOUNT_EVENT_FLOOR_BLOCK; distance >= NEAREST_ANCHOR_BLOCKS; distance /= 2n) {
    numbers.push(head.number - distance);
  }
  numbers.push(head.number);
  const anchors = await Promise.all(
    numbers.map(async (blockNumber) =>
      blockNumber === head.number ? head : client.getBlock({ blockNumber })
    )
  );
  const points = anchors.map((block) => ({ number: block.number, ms: Number(block.timestamp) * 1000 }));

  /** The last block at or before `ms`, or null before Matching was deployed. */
  return function blockAt(ms: number): bigint | null {
    if (ms < points[0].ms) return null;
    for (let index = 1; index < points.length; index += 1) {
      const low = points[index - 1];
      const high = points[index];
      if (ms <= high.ms) {
        const fraction = (ms - low.ms) / Math.max(1, high.ms - low.ms);
        return low.number + BigInt(Math.floor(Number(high.number - low.number) * fraction));
      }
    }
    return points[points.length - 1].number;
  };
}

export type BalancePoint = { time: number; usdc: number; cngn: number };

/**
 * The account's USDC and cNGN at `points` evenly spaced times from `startMs` to now, read from the
 * ledger at the block for each time. Before the account existed, or before Matching was deployed,
 * a point is zero.
 */
export async function readBalanceHistory(subaccountId: string, startMs: number, points: number): Promise<BalancePoint[]> {
  const blockAt = await blockClock();
  const nowMs = Date.now();
  const step = (nowMs - startMs) / (points - 1);
  const times = Array.from({ length: points }, (_, index) => Math.round(startMs + step * index));

  const results: BalancePoint[] = new Array(points);
  let next = 0;
  async function worker() {
    while (next < points) {
      const index = next++;
      const time = times[index];
      const block = index === points - 1 ? undefined : blockAt(time);
      if (block === null) {
        results[index] = { time, usdc: 0, cngn: 0 };
        continue;
      }
      const balanceOf = await readLedgerBalances(subaccountId, block).catch(() => null);
      results[index] = {
        time,
        usdc: balanceOf ? Number(balanceOf(USDC_CASH_ASSET)) / 1e18 : 0,
        cngn: balanceOf ? Number(balanceOf(CNGN_ASSET)) / 1e18 : 0,
      };
    }
  }
  await Promise.all(Array.from({ length: HISTORY_CONCURRENCY }, worker));
  return results;
}
