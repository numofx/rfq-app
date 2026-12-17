import type { BookLevel } from "@/lib/forward-quote";

/**
 * GET /book-depth: what a take on the series' onchain book would fill now, each side, at a ladder of sizes in
 * contracts. Futures liquidity is there: makers quote curves on the OnchainBook, not on the off-chain matcher.
 */
export type BookDepth = {
  market: string;
  /** The series' OnchainBook. */
  book: string;
  /** The series' market on that book. */
  market_id: number;
  bids: BookDepthRung[];
  asks: BookDepthRung[];
};

type BookDepthRung = { contracts: string; filled: string; avg_price?: string };

/**
 * The depth ladder as book levels: each rung's marginal price, the average over the slice between it and the rung
 * before, (avg_i·filled_i − avg_{i−1}·filled_{i−1}) / (filled_i − filled_{i−1}), and its size times `perContract`
 * (cNGN, or venue units). Rungs smaller than the book's lot fill nothing and are skipped; after the first fill, a
 * rung that adds nothing (the curve ran out) ends the side, and so does the first slice
 * outside the fill band: the chain refuses a fill there, and every slice after it is worse.
 */
export function depthToLevels(
  side: BookDepthRung[],
  perContract: number,
  band: { low: number; high: number } | null,
): BookLevel[] {
  const levels: BookLevel[] = [];
  let prevFilled = 0;
  let prevCost = 0;
  for (const rung of side) {
    const filled = Number(rung.filled);
    if (filled === 0 && prevFilled === 0) continue;
    const avg = rung.avg_price === undefined ? Number.NaN : Number(rung.avg_price);
    if (!(filled > prevFilled) || !Number.isFinite(avg)) break;
    const cost = avg * filled;
    const price = (cost - prevCost) / (filled - prevFilled);
    if (!(price > 0) || (band !== null && (price < band.low || price > band.high))) break;
    levels.push({ price, size: (filled - prevFilled) * perContract });
    prevFilled = filled;
    prevCost = cost;
  }
  return levels;
}
