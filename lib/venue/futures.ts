/**
 * The futures a rate can be locked on, one per currency, all on the v3 OnchainBook and margined in USDC. Prices on
 * chain are USDC per unit of the base token; the app shows rates the other way up, the currency per USD.
 *
 * Margin rates are MarginEngine v2's futureMarginRequirements, read on chain 2026-12-16: market 1 (cNGN) IM 25% /
 * MM 15%, markets 2 and 3 (EURC, MXNB) IM 15% / MM 10%. /markets does not serve them.
 *
 * `lotUnits` is the book's lot in venue units (a thousandth of a contract), OnchainBook v3 markets(id).lotSize read
 * on chain 2026-12-17: 1e15 for cNGN and EURC, 1e17 (100 MXNB) for MXNB. A take that is not whole lots fills short
 * and reverts OB_BelowMinFill, so every size the app signs is a multiple of it.
 *
 * `series` are the dated futures listed on that currency, soonest first, each on its own book market: the month the
 * Lock rate dialog shows it under, its symbol on /markets, and its expiry (unix seconds, /markets expiry_timestamp).
 * Every series of a currency shares its future asset, contract size, lot and margin.
 */
export const LOCK_FUTURES = [
  {
    code: "NGN",
    lotUnits: 1,
    name: "Nigerian Naira",
    sign: "₦",
    base: "cNGN",
    series: [{ month: "Dec", symbol: "cNGN-31DEC26", expiresAt: 1798725600 }],
    futureAsset: "0xcacee66ad41fd1472a47d7d5fe372ffbfac9aa75",
    contractSize: 1_000_000,
    initialMarginRate: 0.25,
    maintenanceMarginRate: 0.15,
    rateDigits: 2,
    flagSrc: "/flags/ng.svg",
    iconSrc: "/tokens/cngn.png",
  },
  {
    code: "MXN",
    lotUnits: 100,
    name: "Mexican Peso",
    sign: "MX$",
    base: "MXNB",
    series: [
      { month: "Dec", symbol: "MXNB-31DEC26", expiresAt: 1798732800 },
      // Listed 2026-12-16, open on book market 4 since 2026-12-17
      { month: "Mar", symbol: "MXNB-31MAR27", expiresAt: 1806508800 },
    ],
    futureAsset: "0x48c99ae6cb20af12ea676c4eb32147ac2429926e",
    contractSize: 1_000,
    initialMarginRate: 0.15,
    maintenanceMarginRate: 0.1,
    rateDigits: 4,
    flagSrc: "/flags/mx.svg",
    iconSrc: "/tokens/mxnb.png",
  },
  {
    code: "EUR",
    lotUnits: 1,
    name: "Euro",
    sign: "€",
    base: "EURC",
    series: [{ month: "Dec", symbol: "EURC-31DEC26", expiresAt: 1798729200 }],
    futureAsset: "0xc350243c1d07ff598770ece12323799d2efbb227",
    contractSize: 1_000,
    initialMarginRate: 0.15,
    maintenanceMarginRate: 0.1,
    rateDigits: 4,
    flagSrc: "/flags/eu.svg",
    iconSrc: "/tokens/eurc.png",
  },
] as const;

export type LockFuture = (typeof LOCK_FUTURES)[number];
export type LockCode = LockFuture["code"];
export type LockSeries = LockFuture["series"][number];
export type FutureSymbol = LockSeries["symbol"];

export function isFutureSymbol(symbol: string): symbol is FutureSymbol {
  return LOCK_FUTURES.some((future) => future.series.some((series) => series.symbol === symbol));
}

/** The future a listed series belongs to, or null for a symbol the app does not list. */
export function futureOfSymbol(symbol: string): LockFuture | null {
  return LOCK_FUTURES.find((future) => future.series.some((series) => series.symbol === symbol)) ?? null;
}

/** A currency's series still open to lock into at `nowMs`, soonest first. */
export function openSeries(future: LockFuture, nowMs: number): LockSeries[] {
  return future.series.filter((series) => series.expiresAt * 1000 > nowMs);
}

export function futureByCode(code: LockCode): LockFuture {
  return LOCK_FUTURES.find((future) => future.code === code) ?? LOCK_FUTURES[0];
}

/** The future a series belongs to, by its base token (any expiry), or null for one the app does not list. */
export function futureOfMarket(market: string): LockFuture | null {
  const base = market.split("-")[0];
  return LOCK_FUTURES.find((future) => future.base === base) ?? null;
}

/** A rate as the app shows it: the currency per USD, from the chain's USDC per base token. */
export function formatRate(future: LockFuture, usdcPerBase: number) {
  return (1 / usdcPerBase).toLocaleString("en-US", { minimumFractionDigits: future.rateDigits, maximumFractionDigits: future.rateDigits });
}

/** An amount of the currency, e.g. ₦1,000,000 or €1,000. */
export function formatBase(future: LockFuture, amount: number, digits = 0) {
  return `${future.sign}${amount.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
