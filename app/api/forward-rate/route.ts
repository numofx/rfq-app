import { NextResponse } from "next/server";
import type { ForwardBook } from "@/lib/forward-quote";
import { type BookDepth, depthToLevels } from "@/lib/venue/book-depth";
import { FUTURE_SYMBOL } from "@/lib/venue/market";

export const dynamic = "force-dynamic";

// The markets service sends no CORS headers, so the browser reads it through here.
const MARKETS_API_URL = process.env.MARKETS_API_URL || "https://api.numofx.com";
const MARKET = FUTURE_SYMBOL;
const TIMEOUT_MS = 4000;

interface MarketListing {
  market: string;
  taker_fee_bps?: number;
  expiry_timestamp?: number;
  contract_multiplier?: string;
  amount_scale?: string;
  fill_band_low?: string;
  fill_band_high?: string;
  future?: { trading_open?: boolean; band_status?: string; index_price?: string };
}

async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(`${MARKETS_API_URL}${path}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`markets service ${path} responded ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function GET() {
  try {
    const [depth, listings] = await Promise.all([
      fetchJson<BookDepth>(`/book-depth?symbol=${MARKET}`),
      fetchJson<MarketListing[]>("/markets"),
    ]);

    const listing = listings.find(({ market }) => market === MARKET);
    const indexPrice = Number(listing?.future?.index_price);
    const contractSize = Number(listing?.contract_multiplier);
    const takerFeeBps = listing?.taker_fee_bps;
    const expiresAt = listing?.expiry_timestamp;

    // A quote missing any of these would understate the cost, so there is no quote at all.
    if (!listing || !(indexPrice > 0) || !(contractSize > 0) || typeof takerFeeBps !== "number" || !expiresAt) {
      throw new Error(`${MARKET} is missing from /markets or incomplete`);
    }

    const low = Number(listing.fill_band_low ?? 0);
    const high = Number(listing.fill_band_high ?? 0);
    const band = low > 0 && high > low ? { low, high } : null;
    // Sizes in cNGN; what the onchain book fills now, cut at the band the chain accepts.
    const bids = depthToLevels(depth.bids, contractSize, band);
    const asks = depthToLevels(depth.asks, contractSize, band);
    const isOpen = band !== null && listing.future?.trading_open === true && listing.future?.band_status === "ok";
    const isCrossed = bids.length > 0 && asks.length > 0 && bids[0].price >= asks[0].price;
    const isQuotable = isOpen && !isCrossed;

    const payload: ForwardBook = {
      bids: isQuotable ? bids : [],
      asks: isQuotable ? asks : [],
      indexPrice,
      takerFeeBps,
      expiresAt,
    };
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Failed to read the forward book", error);
    return NextResponse.json({ error: "forward rate unavailable" }, { status: 502 });
  }
}
