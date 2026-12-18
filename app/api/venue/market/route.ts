import { NextResponse } from "next/server";
import { getAddress, isAddress } from "viem";
import { type BookDepth, depthToLevels } from "@/lib/venue/book-depth";
import { lotUnitsOf, readLotSize } from "@/lib/venue/book-lot";
import { createBasePublicClient } from "@/lib/venue/config";
import { isFutureSymbol } from "@/lib/venue/futures";
import type { VenueMarket } from "@/lib/venue/market";

export const dynamic = "force-dynamic";

const MARKETS_API_URL = process.env.MARKETS_API_URL || "https://api.numofx.com";
const TIMEOUT_MS = 4000;
const chain = createBasePublicClient();

interface Listing {
  market: string;
  amount_scale?: string;
  contract_multiplier?: string;
  taker_fee_bps?: number;
  fill_band_low?: string | null;
  fill_band_high?: string | null;
  future?: {
    trading_open?: boolean;
    band_status?: string;
    last_trade_time?: number;
    contract_size?: string;
  } | null;
}

async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(`${MARKETS_API_URL}${path}`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`markets service ${path} responded ${response.status}`);
  return (await response.json()) as T;
}

/** The series' take parameters and what its onchain book fills now, for signing a take against. */
export async function GET(request: Request) {
  const symbol = new URL(request.url).searchParams.get("symbol") ?? "";
  if (!isFutureSymbol(symbol)) {
    return NextResponse.json({ error: "unknown market" }, { status: 400 });
  }

  try {
    const [depth, listings] = await Promise.all([
      fetchJson<BookDepth>(`/book-depth?symbol=${encodeURIComponent(symbol)}`),
      fetchJson<Listing[]>("/markets"),
    ]);
    const listing = listings.find(({ market }) => market === symbol);
    if (!listing || typeof listing.taker_fee_bps !== "number" || !listing.amount_scale) {
      throw new Error(`${symbol} is missing from /markets or incomplete`);
    }
    if (!isAddress(depth.book) || !Number.isInteger(depth.market_id)) {
      throw new Error(`${symbol} has no onchain book`);
    }

    const low = Number(listing.fill_band_low);
    const high = Number(listing.fill_band_high);
    const contractSize = Number(listing.future?.contract_size);
    const unitBase = (Number(listing.contract_multiplier) * Number(listing.amount_scale)) / 1e18;
    const lastTradeTime = listing.future?.last_trade_time;
    if (!(unitBase > 0) || !(contractSize > 0) || typeof lastTradeTime !== "number") {
      throw new Error(`${symbol} has no usable size`);
    }
    // The lot of the market depth routes to, read on chain: a series can move to a market with another lot.
    const book = getAddress(depth.book);
    const lotUnits = lotUnitsOf(await readLotSize(chain, book, depth.market_id), BigInt(listing.amount_scale));
    const bandReadable = low > 0 && high > low;
    const fillBand = { low: bandReadable ? low : 0, high: bandReadable ? high : 0 };

    // Venue units per contract: 1,000 at a thousandth of a contract each.
    const unitsPerContract = contractSize / unitBase;
    const bids = depthToLevels(depth.bids, unitsPerContract, fillBand);
    const asks = depthToLevels(depth.asks, unitsPerContract, fillBand);
    const isCrossed = bids.length > 0 && asks.length > 0 && bids[0].price >= asks[0].price;
    const isOpen =
      !isCrossed &&
      bandReadable &&
      listing.future?.trading_open === true &&
      listing.future?.band_status === "ok" &&
      Date.now() / 1000 < lastTradeTime;

    const market: VenueMarket = {
      symbol,
      book,
      marketId: depth.market_id,
      amountScale: listing.amount_scale,
      unitBase,
      lotUnits,
      contractSize,
      takerFeeBps: listing.taker_fee_bps,
      fillBand,
      lastTradeTime,
      isOpen,
      bids: isOpen ? bids : [],
      asks: isOpen ? asks : [],
    };
    return NextResponse.json(market, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(`Failed to read ${symbol}`, error);
    return NextResponse.json({ error: "market unavailable" }, { status: 502 });
  }
}
