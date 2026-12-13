import type { ConnectedWallet } from "@privy-io/react-auth";
import { createWalletClient, custom } from "viem";
import { INITIAL_MARGIN_RATE } from "@/lib/forward-quote";
import { getAppChain } from "@/lib/venue/config";
import { type BookTakeOutcome, buildBookTake, interpretBookTakeResponse } from "@/lib/venue/book-take";
import { averageFillPrice, worstFillPrice, type VenueMarket } from "@/lib/venue/market";

/** How far through the worst level a market order's limit goes, as trading-app's tickets do. */
const MAX_SLIPPAGE = 0.005;

export type OrderPlan = {
  side: "buy" | "sell";
  /** Whole venue units: 1,000 cNGN of notional each. */
  units: number;
  /** The signed limit in USDC per cNGN, as a decimal string. */
  limitPrice: string;
  /** The average price the book fills `units` at now, in USDC per cNGN. */
  expectedPrice: number;
  cngn: number;
  notionalUsdc: number;
  feeUsdc: number;
  /** The initial margin the position needs; null on a close. */
  marginUsdc: number | null;
  /** A close: the chain refuses it unless it reduces the position. */
  reduceOnly: boolean;
};

/**
 * The take an amount in the account's currency comes to. A USDC account goes long cNGN, off the asks; a cNGN
 * account goes short, into the bids. Returns a reason instead
 * when there is no order to place.
 */
export function planOrder(market: VenueMarket, currency: "USDC" | "cNGN", amount: number): OrderPlan | string {
  if (!market.isOpen) return "This market isn't trading right now";
  if (!(amount > 0)) return "Enter an amount";

  const feeRate = market.takerFeeBps / 10_000;
  const side = currency === "USDC" ? "buy" : "sell";
  const levels = side === "buy" ? market.asks : market.bids;
  if (levels.length === 0) return "No liquidity right now";

  let units: number;
  if (currency === "cNGN") {
    units = Math.floor(amount / market.unitCngn + 1e-9);
  } else {
    // The amount is the USDC notional to lock: re-price once at the average of the first guess.
    const firstGuess = Math.floor(amount / (levels[0].price * market.unitCngn));
    const average = averageFillPrice(levels, Math.max(firstGuess, 1)) ?? levels[0].price;
    units = Math.floor(amount / (average * market.unitCngn));
  }

  if (units < 1) return `The minimum is ${market.unitCngn.toLocaleString("en-US")} cNGN`;

  const worst = worstFillPrice(levels, units);
  const expectedPrice = averageFillPrice(levels, units);
  if (worst === null || expectedPrice === null) return "Not enough liquidity for this amount";

  const limit = clampToBand(market, side === "buy" ? worst * (1 + MAX_SLIPPAGE) : worst * (1 - MAX_SLIPPAGE));

  const cngn = units * market.unitCngn;
  const notionalUsdc = cngn * expectedPrice;
  return {
    side,
    units,
    limitPrice: limit.toFixed(18),
    expectedPrice,
    cngn,
    notionalUsdc,
    feeUsdc: notionalUsdc * feeRate,
    marginUsdc: notionalUsdc * INITIAL_MARGIN_RATE,
    reduceOnly: false,
  };
}

/**
 * The take that closes a futures position of `cngn` (positive): it sells a long into the bids, or
 * buys a short back off the asks. Returns a reason instead when it can't be placed.
 */
export function planClose(market: VenueMarket, side: "long" | "short", cngn: number): OrderPlan | string {
  if (!market.isOpen) return "This market isn't trading right now";
  const closeSide = side === "long" ? "sell" : "buy";
  const levels = closeSide === "buy" ? market.asks : market.bids;
  if (levels.length === 0) return "No liquidity right now";
  const units = Math.round(cngn / market.unitCngn);
  if (units < 1) return "Nothing to close";

  const worst = worstFillPrice(levels, units);
  const expectedPrice = averageFillPrice(levels, units);
  if (worst === null || expectedPrice === null) return "Not enough liquidity to close it all at once";

  const limit = clampToBand(market, closeSide === "buy" ? worst * (1 + MAX_SLIPPAGE) : worst * (1 - MAX_SLIPPAGE));

  const notionalUsdc = units * market.unitCngn * expectedPrice;
  return {
    side: closeSide,
    units,
    limitPrice: limit.toFixed(18),
    expectedPrice,
    cngn: units * market.unitCngn,
    notionalUsdc,
    feeUsdc: notionalUsdc * (market.takerFeeBps / 10_000),
    marginUsdc: null,
    reduceOnly: true,
  };
}

/** The chain refuses a fill outside the band, so the limit never goes past it. */
function clampToBand(market: VenueMarket, limit: number) {
  return Math.min(market.fillBand.high, Math.max(market.fillBand.low, limit));
}

export type PlacedOrder = { units: number; outcome: BookTakeOutcome };

/**
 * Signs the take with the embedded wallet and sends it to the venue, which submits it on chain and answers with
 * the receipt: it fills whole or not at all, in that one transaction.
 */
export async function placeOrder({
  market,
  plan,
  subaccountId,
  wallet,
}: {
  market: VenueMarket;
  plan: OrderPlan;
  subaccountId: string;
  wallet: ConnectedWallet;
}): Promise<PlacedOrder> {
  const chain = getAppChain();
  await wallet.switchChain(chain.id);
  const walletClient = createWalletClient({ chain, transport: custom(await wallet.getEthereumProvider()) });

  const take = buildBookTake({
    book: market.book,
    marketId: market.marketId,
    contractSize: BigInt(market.contractSize),
    amountScale: BigInt(market.amountScale),
    isBuy: plan.side === "buy",
    limitPrice: plan.limitPrice,
    reduceOnly: plan.reduceOnly,
    subaccountId,
    takerFeeBps: market.takerFeeBps,
    units: plan.units,
    walletAddress: wallet.address,
  });
  const signature = await walletClient.signTypedData({ account: wallet.address as `0x${string}`, ...take.typedData });

  let response: Response;
  try {
    response = await fetch("/api/venue/book-takes", {
      body: JSON.stringify({ ...take.payload, signature }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  } catch {
    return { units: plan.units, outcome: interpretBookTakeResponse(0, null) };
  }
  const body = await response.json().catch(() => null);
  return { units: plan.units, outcome: interpretBookTakeResponse(response.status, body) };
}
