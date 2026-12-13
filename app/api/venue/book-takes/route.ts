import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
/**
 * A take waits on the executor, which waits up to 30s for the receipt. Above markets-service's 45s executor timeout,
 * so the answer is the venue's, not a platform timeout that leaves the outcome unknown.
 */
export const maxDuration = 60;

const MARKETS_API_URL = process.env.MARKETS_API_URL || "https://api.numofx.com";

/**
 * Forwards a signed take on the onchain book to the venue (`POST /book-takes`), which sends no CORS headers. The
 * browser signs; markets-service verifies the signature and the account's recorded owner before submitting it.
 */
export async function POST(request: Request) {
  const body = await request.text();
  try {
    const response = await fetch(`${MARKETS_API_URL}/book-takes`, {
      body,
      cache: "no-store",
      headers: { accept: "application/json", "content-type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(55_000),
    });
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { "cache-control": "no-store", "content-type": response.headers.get("content-type") ?? "application/json" },
    });
  } catch (error) {
    // Sent, maybe: the venue may have submitted it. The client reads 502 as unknown, not refused.
    console.error("Failed to forward a book take", error);
    return NextResponse.json({ error: "The venue could not be reached." }, { status: 502 });
  }
}
