import { futureOfMarket } from "@/lib/venue/futures";

export type FuturePosition = {
  market: string;
  status: string;
  side: "long" | "short";
  /** Contracts held, positive either way. */
  contracts: number;
  /** The position in the base token (cNGN, EURC, MXNB) of notional, positive either way. */
  base: number;
  notionalUsdc: number;
  /** USDC per base token. */
  markPrice: number;
  markUpdatedAt: string | null;
  pendingVmUsdc: number;
  expiresAt: number | null;
};

export type PositionsResponse = {
  futures: FuturePosition[];
  imSurplusUsd: number | null;
  mmSurplusUsd: number | null;
};

/**
 * MarginEngine v2's dated-futures requirements for a series, as fractions of notional at the mark (futures.ts). A
 * series the app does not list takes the highest rates there are, so the account never reads healthier than it is.
 */
function marginRates(market: string) {
  const future = futureOfMarket(market);
  return future
    ? { initial: future.initialMarginRate, maintenance: future.maintenanceMarginRate }
    : { initial: 0.25, maintenance: 0.15 };
}

export type HealthLevel = "healthy" | "watch" | "at-risk";

export type CollateralHealth = {
  /** What the account is worth to the margin engine: its collateral plus the futures' value. */
  equityUsd: number;
  /** Margin held against the open futures, at the initial rate. */
  marginInUseUsd: number;
  /** Free to withdraw or to back new positions. */
  availableUsd: number;
  /** How far equity can fall before the account can be liquidated. */
  bufferUsd: number;
  /** The buffer as a share of equity, 0 to 1. */
  bufferShare: number;
  level: HealthLevel;
};

/**
 * The account's margin position, from the venue's two surpluses. Equity is the maintenance surplus
 * plus the maintenance requirement, each series' maintenance rate times its notional.
 */
export function collateralHealth(positions: PositionsResponse): CollateralHealth | null {
  const { imSurplusUsd, mmSurplusUsd, futures } = positions;
  if (imSurplusUsd === null || mmSurplusUsd === null) return null;
  const maintenanceUsd = futures.reduce((total, p) => total + p.notionalUsdc * marginRates(p.market).maintenance, 0);
  const initialUsd = futures.reduce((total, p) => total + p.notionalUsdc * marginRates(p.market).initial, 0);
  const equityUsd = mmSurplusUsd + maintenanceUsd;
  const bufferUsd = mmSurplusUsd;
  const bufferShare = equityUsd > 0 ? Math.min(Math.max(bufferUsd / equityUsd, 0), 1) : 0;
  let level: HealthLevel = "healthy";
  if (bufferUsd <= 0 || bufferShare < 0.2) level = "at-risk";
  else if (bufferShare < 0.5) level = "watch";
  return {
    equityUsd,
    marginInUseUsd: initialUsd,
    availableUsd: Math.max(imSurplusUsd, 0),
    bufferUsd,
    bufferShare,
    level,
  };
}

/**
 * The mark at which the account reaches maintenance margin if only this position's price moves,
 * in USDC per base token, or null when no price gets there. An estimate: it holds the rest of the account
 * fixed, including any cNGN collateral.
 */
export function liquidationPrice(position: FuturePosition, health: CollateralHealth): number | null {
  const { base, markPrice } = position;
  if (!(base > 0)) return null;
  const mm = marginRates(position.market).maintenance;
  // Long: equity + base·(p − mark) = MM·base·p. Short: equity − base·(p − mark) = MM·base·p.
  const price =
    position.side === "long"
      ? (base * markPrice - health.equityUsd) / (base * (1 - mm))
      : (health.equityUsd + base * markPrice) / (base * (1 + mm));
  return price > 0 ? price : null;
}
