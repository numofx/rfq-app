import { type Address, parseAbi, type PublicClient } from "viem";

/**
 * OnchainBook's `markets(id)` getter: lotSize is field 7 (position units per lot, 1e18 a contract). A market's lot is
 * set once, by createMarket, and never changes, so it is read once per (book, market).
 */
const BOOK_ABI = parseAbi([
  "function markets(uint256) view returns (address,address,uint96,uint64,uint64,address,uint256,uint256,uint256,uint32,uint32,uint16,bool)",
]);

const cache = new Map<string, bigint>();

export async function readLotSize(client: Pick<PublicClient, "readContract">, book: Address, marketId: number): Promise<bigint> {
  const key = `${book.toLowerCase()}:${marketId}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  const market = await client.readContract({ address: book, abi: BOOK_ABI, functionName: "markets", args: [BigInt(marketId)] });
  const lotSize = market[7];
  if (lotSize === BigInt(0)) throw new Error(`${book} market ${marketId} does not exist`);
  cache.set(key, lotSize);
  return lotSize;
}

/** Venue units (`amountScale` each) in one lot: every take is a whole number of them. */
export function lotUnitsOf(lotSize: bigint, amountScale: bigint): number {
  if (amountScale <= BigInt(0) || lotSize % amountScale !== BigInt(0)) {
    throw new Error(`lot ${lotSize} is not a whole number of venue units of ${amountScale}`);
  }
  return Number(lotSize / amountScale);
}
