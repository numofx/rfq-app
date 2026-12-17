/** Prices are in USDC per base token (cNGN, EURC, MXNB) and sizes in the base token, best price first. */
export interface BookLevel {
  price: number;
  size: number;
}

export interface ForwardBook {
  bids: BookLevel[];
  asks: BookLevel[];
  indexPrice: number;
  takerFeeBps: number;
  // Unix seconds.
  expiresAt: number;
}

export interface ForwardQuote {
  // What the account gets, after the fee, in base token per USDC. The other rates are in the same unit.
  rate: number;
  spot: number;
  // The market's forward rate less spot.
  points: number;
  // The rate's move from the fee: lower when buying the base token, higher when selling it.
  feePoints: number;
  feeRate: number;
  daysToExpiry: number;
  // The forward premium over a year. Null on the day of expiry.
  annualizedPremium: number | null;
  // Null until an amount is entered.
  position: {
    // The base token when locking from USDC, USDC when locking from the base token.
    locked: number;
    feeUsdc: number;
  } | null;
}

/** What an amount is in: USDC (buying the base token forward) or the base token itself (selling it). */
export type AmountIn = "USDC" | "base";

const SECONDS_PER_DAY = 86_400;
const DAYS_PER_YEAR = 365;
const DUST = 1e-9;

/** The average price to fill `amount`, or the best price with no amount. Null when the book is too thin. */
function averagePrice(levels: BookLevel[], amount: number, amountIn: AmountIn): number | null {
  if (amount <= 0) return levels[0]?.price ?? null;

  let remaining = amount;
  let usdc = 0;
  let base = 0;
  for (const { price, size } of levels) {
    const available = amountIn === "USDC" ? size * price : size;
    const taken = Math.min(remaining, available);
    const takenBase = amountIn === "USDC" ? taken / price : taken;
    base += takenBase;
    usdc += takenBase * price;
    remaining -= taken;
    if (remaining <= DUST) return usdc / base;
  }
  return null;
}

/**
 * Locking from USDC buys the base token forward, off the asks. Locking from it sells it, into the bids. `amount` is in the
 * account's currency, and the fee comes out of it. Null when the book cannot fill the amount.
 */
export function quoteForward(
  book: ForwardBook,
  amount: number,
  amountIn: AmountIn,
  nowMs: number
): ForwardQuote | null {
  const isBuying = amountIn === "USDC";
  const price = averagePrice(isBuying ? book.asks : book.bids, amount, amountIn);
  if (price === null) return null;

  const marketRate = 1 / price;
  const spot = 1 / book.indexPrice;
  const feeRate = book.takerFeeBps / 10_000;
  const rate = marketRate * (isBuying ? 1 - feeRate : 1 + feeRate);
  const daysToExpiry = Math.max(0, Math.ceil((book.expiresAt - nowMs / 1000) / SECONDS_PER_DAY));
  const notional = isBuying ? amount : amount * price;

  return {
    rate,
    spot,
    points: marketRate - spot,
    feePoints: rate - marketRate,
    feeRate,
    daysToExpiry,
    annualizedPremium: daysToExpiry > 0 ? ((marketRate / spot - 1) * DAYS_PER_YEAR) / daysToExpiry : null,
    position:
      amount > 0
        ? {
            locked: isBuying ? amount * rate : amount / rate,
            feeUsdc: notional * feeRate,
          }
        : null,
  };
}
