import type { BookLevel } from "@/lib/forward-quote";
import type { FutureSymbol } from "@/lib/venue/futures";

export type VenueSymbol = FutureSymbol;

/**
 * What a take on the series' onchain book needs, from `/markets` and `/book-depth`. Prices are USDC per base token.
 * Book sizes are in venue units, a thousandth of a contract: 1,000 cNGN, or 1 EURC or MXNB, of notional.
 */
export interface VenueMarket {
  symbol: VenueSymbol;
  /** The series' OnchainBook and its market there. */
  book: `0x${string}`;
  marketId: number;
  /** What one venue unit is signed as, out of 1e18 a contract. */
  amountScale: string;
  /** The base token in one venue unit. */
  unitBase: number;
  /** Venue units in one book lot: every take is a whole number of them. */
  lotUnits: number;
  /** The base token in one contract, which the fee bound is computed per. */
  contractSize: number;
  takerFeeBps: number;
  /** The band the chain accepts fills inside. */
  fillBand: { low: number; high: number };
  /** Unix seconds after which the book takes no orders. */
  lastTradeTime: number;
  /** False when the series is not trading, or its band cannot be read. */
  isOpen: boolean;
  /** Sizes in venue units, best price first. Empty when the book is crossed or closed. */
  bids: BookLevel[];
  asks: BookLevel[];
}

/** The price `units` venue units fill at the worst level of, or null when the book is too thin. */
export function worstFillPrice(levels: BookLevel[], units: number) {
  let remaining = units;
  for (const level of levels) {
    remaining -= level.size;
    if (remaining <= 1e-9) return level.price;
  }
  return null;
}

/** USDC per base token averaged over the levels `units` fill, or null when the book is too thin. */
export function averageFillPrice(levels: BookLevel[], units: number) {
  let remaining = units;
  let cost = 0;
  for (const level of levels) {
    const taken = Math.min(remaining, level.size);
    cost += taken * level.price;
    remaining -= taken;
    if (remaining <= 1e-9) return cost / units;
  }
  return null;
}
