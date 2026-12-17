import { encodeAbiParameters, getAddress } from "viem";
import { BOOK_TAKE_MODULE_ADDRESS, getAppChain, getMatchingAddress } from "@/lib/venue/config";
import { createActionNonce } from "@/lib/venue/nonce";

/**
 * A take on the venue's onchain book for an account Matching holds, as trading-app's lib/book-take-submission.ts
 * builds it: the wallet signs a BookTakeModule `Action`, and the venue's executor submits it through
 * `Matching.verifyAndMatch` (`POST /book-takes`). It fills whole or reverts in that one transaction: nothing rests.
 */

/** How long a signed take stays valid: the wallet prompt and the venue's submission. */
const SIGNATURE_LIFETIME_SECONDS = 120;
/** How long the book itself accepts the take, from signing: past it, the book refuses rather than fill late. */
const BOOK_DEADLINE_SECONDS = 90;
/** Fee headroom over the published rate, so a schedule change between quote and fill does not refuse it. */
const FEE_HEADROOM_BPS = 5n;
const WAD = 10n ** 18n;

const ACTION_TYPES = {
  Action: [
    { name: "subaccountId", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "module", type: "address" },
    { name: "data", type: "bytes" },
    { name: "expiry", type: "uint256" },
    { name: "owner", type: "address" },
    { name: "signer", type: "address" },
  ],
} as const;

/** IBookTakeModule.BookTakeData: book, marketId, isBuy, amount, limitPrice, minFill, maxFee, deadline, maxSteps, reduceOnly. */
const BOOK_TAKE_DATA = [
  { type: "address" },
  { type: "uint256" },
  { type: "bool" },
  { type: "uint256" },
  { type: "uint256" },
  { type: "uint256" },
  { type: "uint256" },
  { type: "uint64" },
  { type: "uint16" },
  { type: "bool" },
] as const;

/** A decimal string as an 18-dp integer, exactly; rejects more than 18 places rather than round. */
export function toWad(decimal: string): bigint {
  const [whole, fraction = ""] = decimal.trim().split(".");
  if (!/^\d+$/.test(whole ?? "") || !/^\d*$/.test(fraction) || fraction.length > 18) {
    throw new Error(`Not a price: ${decimal}`);
  }
  return BigInt(whole as string) * WAD + BigInt(fraction.padEnd(18, "0"));
}

export function buildBookTake({
  book,
  marketId,
  contractSize,
  amountScale,
  isBuy,
  limitPrice,
  reduceOnly,
  subaccountId,
  takerFeeBps,
  units,
  walletAddress,
  nowSeconds = Math.floor(Date.now() / 1000),
}: {
  book: string;
  marketId: number;
  /** The base token per contract: 1,000,000 cNGN, or 1,000 EURC or MXNB. */
  contractSize: bigint;
  /** One venue unit as position units: 1e15, a thousandth of a contract. */
  amountScale: bigint;
  isBuy: boolean;
  /** The worst price, USDC per base token, as a decimal. */
  limitPrice: string;
  reduceOnly: boolean;
  subaccountId: string;
  takerFeeBps: number;
  units: number;
  walletAddress: string;
  nowSeconds?: number;
}) {
  if (!/^\d+$/.test(subaccountId)) throw new Error(`Invalid subaccount id: ${subaccountId}`);
  if (!Number.isInteger(units) || units <= 0) throw new Error("Enter a size of at least one unit.");
  const owner = getAddress(walletAddress);
  const amount = BigInt(units) * amountScale;
  const price = toWad(limitPrice);
  if (price <= 0n) throw new Error("Enter a price above zero.");
  // The fee at the limit price bounds the fee of every fill inside it.
  const maxFee = (amount * contractSize * price * (BigInt(Math.round(takerFeeBps)) + FEE_HEADROOM_BPS)) / (WAD * 10_000n);
  const data = encodeAbiParameters(BOOK_TAKE_DATA, [
    getAddress(book),
    BigInt(marketId),
    isBuy,
    amount,
    price,
    amount, // minFill: all of it or nothing, so a lock never half-fills unseen
    maxFee,
    BigInt(nowSeconds + BOOK_DEADLINE_SECONDS),
    255,
    reduceOnly,
  ]);
  const nonce = createActionNonce();
  const expiry = BigInt(nowSeconds + SIGNATURE_LIFETIME_SECONDS);
  const takeModule = getAddress(BOOK_TAKE_MODULE_ADDRESS);
  return {
    payload: {
      action: {
        data,
        expiry: expiry.toString(),
        module: takeModule,
        nonce: nonce.toString(),
        owner,
        signer: owner,
        subaccount_id: subaccountId,
      },
    },
    typedData: {
      primaryType: "Action" as const,
      types: ACTION_TYPES,
      domain: { chainId: getAppChain().id, name: "Matching" as const, verifyingContract: getMatchingAddress(), version: "1.0" as const },
      message: { data, expiry, module: takeModule, nonce, owner, signer: owner, subaccountId: BigInt(subaccountId) },
    },
  };
}

export type BookTakeOutcome =
  | { kind: "filled"; txHash: string }
  | { kind: "pending"; txHash: string }
  | { kind: "rejected"; reason: string }
  | { kind: "unknown"; reason: string };

const REVERT_COPY: Record<string, string> = {
  BM_NonceAlreadyUsed: "This order was already submitted",
  BTM_BookNotAllowed: "This book is not available for trading",
  BTM_NotReducing: "There is no open position to close",
  OB_BelowMinFill: "Not enough liquidity at this price for the whole amount",
  OB_Expired: "The order expired before it could be submitted",
  OB_FeeTooHigh: "The fee would exceed the bound you signed",
  OB_MarketDisabled: "Trading on this series is paused",
  OB_TradingClosed: "Trading on this series has stopped",
};

const UNKNOWN_OUTCOME = "The venue could not confirm whether the order went through. Check your positions before trying again.";

function rejected(reason: string): BookTakeOutcome {
  return { kind: "rejected", reason: `${reason.replace(/\.?$/, ".")} Nothing was traded.` };
}

/**
 * markets-service's answer to `POST /book-takes`. A take settles in the request: 200 carries its receipt. Any
 * refusal says nothing was traded; an outcome the venue could not confirm says to check rather than sign again,
 * since a second signed take is a second trade.
 */
export function interpretBookTakeResponse(httpStatus: number, body: unknown): BookTakeOutcome {
  const record = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const error = typeof record.error === "string" ? record.error : undefined;
  if (httpStatus === 200) {
    const txHash = record.tx_hash;
    if (typeof txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) return { kind: "unknown", reason: UNKNOWN_OUTCOME };
    if (record.receipt_status === "reverted") return rejected("The order reverted on chain");
    if (record.receipt_status === "success" && record.accepted === true) return { kind: "filled", txHash };
    return { kind: "pending", txHash };
  }
  switch (httpStatus) {
    case 400:
      return rejected(error ?? "The venue refused the order");
    case 401:
      return rejected("Your signature was not accepted");
    case 403:
      return rejected("This wallet is not the recorded owner of the trading account");
    case 404:
    case 503:
      return rejected(error ?? "Trading is temporarily unavailable");
    case 422: {
      const revert = typeof record.revert === "string" ? record.revert : undefined;
      return rejected((revert && REVERT_COPY[revert]) ?? error ?? "The venue refused the order");
    }
    case 429:
      return rejected("An order from this account is already in progress. Wait for it to finish, then try again");
    default:
      return { kind: "unknown", reason: UNKNOWN_OUTCOME };
  }
}
