import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { formatUnits, getAddress, parseAbi } from "viem";
import { CurrencyIcon } from "@/components/dashboard/currency-icon";
import { accountHoldings, WithTradeSession, type TradeSession } from "@/components/dashboard/trade-session";
import { useUsdPerCngn } from "@/lib/hooks/useExchangeRate";
import { useForwardBook } from "@/lib/hooks/useForwardRate";
import { useWalletTokens, WALLET_DUST } from "@/lib/hooks/useWalletTokens";
import { createBasePublicClient } from "@/lib/venue/config";
import { futureByCode, openSeries } from "@/lib/venue/futures";
import { EXCHANGE_TOKENS } from "@/lib/zeroex";

export const ACCOUNTS = [
  { iconSrc: "/tokens/usdc.svg", flagSrc: "/flags/us.svg", currency: "USDC", fiat: "USD", name: "US Dollar", symbol: "$", balance: "0.00" },
  { iconSrc: "/tokens/cngn.png", flagSrc: "/flags/ng.svg", currency: "cNGN", fiat: "NGN", name: "Nigerian Naira", symbol: "₦", balance: "0.00" },
] as const;

/**
 * Mexican pesos, held as MXNB (Bitso's peso stablecoin) on Base. Shown beside the accounts, not one of ACCOUNTS (which
 * the Lock, Exchange and Withdraw pickers list): the trading account holds no MXNB, since the MXNB future settles in
 * USDC, so the balance is the wallet's own MXNB.
 */
const MXN_CARD = { iconSrc: "/tokens/mxnb.png", flagSrc: "/flags/mx.svg", name: "Mexican Peso", symbol: "MX$" } as const;
/** MXNB on Base: symbol "MXNB", 6 decimals, read on chain 2026-12-17. */
const MXNB_TOKEN = "0xF197FFC28c23E0309B5559e7a166f2c6164C80aA";
const MXNB_DECIMALS = 6;
const balanceOfAbi = parseAbi(["function balanceOf(address owner) view returns (uint256)"]);

/** The wallet's MXNB in whole tokens. Null until read, or with no wallet. */
function useWalletMxnb(walletAddress: string | null) {
  const { data } = useQuery({
    queryKey: ["wallet-mxnb", walletAddress],
    queryFn: async () => {
      const raw = await createBasePublicClient().readContract({
        abi: balanceOfAbi,
        address: MXNB_TOKEN,
        functionName: "balanceOf",
        args: [getAddress(walletAddress as string)],
      });
      return Number(formatUnits(raw, MXNB_DECIMALS));
    },
    enabled: walletAddress !== null,
    refetchInterval: 15_000,
    retry: 1,
  });
  return data ?? null;
}

const formatBalance = (value: number) =>
  value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const CARD = "flex items-center gap-4 rounded-[20px] bg-[#FDFBF7] p-5 ring-1 ring-inset ring-black/[0.06] dark:bg-[#1A1A1A] dark:ring-white/[0.08]";

export function AccountCards() {
  return (
    <section>
      <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-[#141414] dark:text-white">Accounts</h2>
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <WithTradeSession>{(session) => <Cards session={session} />}</WithTradeSession>
      </div>
    </section>
  );
}

function Card({
  account,
  name,
  amount,
  note,
}: {
  account: { flagSrc: string; iconSrc: string };
  name: string;
  amount: string;
  note: string;
}) {
  return (
    <div className={CARD}>
      <CurrencyIcon account={account} size={40} />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] text-black/60 dark:text-white/60">{name}</p>
        <p className="mt-0.5 truncate font-mono text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[#141414] dark:text-white">
          {amount}
        </p>
        <p className="mt-0.5 h-[18px] truncate text-[13px] text-black/60 dark:text-white/60">{note}</p>
      </div>
      <ChevronRight className="h-4 w-4 shrink-0 text-black/40 dark:text-white/50" strokeWidth={1.75} aria-hidden="true" />
    </div>
  );
}

function Cards({ session }: { session: TradeSession | null }) {
  const holdings = accountHoldings(session);
  const walletAddress = session?.wallet?.address ?? null;
  const walletTokens = useWalletTokens(walletAddress);
  const usdPerCngn = useUsdPerCngn();
  const mxnb = useWalletMxnb(walletAddress);
  // USDC per MXNB: the index of the soonest MXNB series still open. Every MXNB series shares one index (MXN/USD),
  // so this moves to the next series at expiry; past the last listed one it keeps that one.
  const mxnSeries = futureByCode("MXN").series;
  const indexSeries = openSeries(futureByCode("MXN"), Date.now())[0] ?? mxnSeries[mxnSeries.length - 1];
  const usdPerMxnb = useForwardBook(indexSeries.symbol).book?.indexPrice ?? null;

  const accounts = ACCOUNTS.map(({ currency, name, symbol, balance, ...account }) => {
    const held = holdings === null || holdings === "none" ? null : currency === "USDC" ? holdings.usdc : holdings.cngn;
    const amount = holdings === "none" ? balance : held === null ? "—" : formatBalance(held);
    const inWallet = walletTokens !== null && walletTokens[currency] >= WALLET_DUST[currency] ? walletTokens[currency] : null;

    // One line under the balance: money waiting in the wallet first, else naira's dollar value at the 0x rate.
    let note = "";
    if (inWallet !== null) note = `+ ${formatBalance(Number(formatUnits(inWallet, EXCHANGE_TOKENS[currency].decimals)))} in your wallet`;
    else if (currency === "cNGN" && held !== null && held > 0 && usdPerCngn !== null) note = `≈ $${formatBalance(held * usdPerCngn)}`;

    return <Card key={currency} account={account} name={name} amount={`${symbol}${amount}`} note={note} />;
  });

  const mxnAmount = walletAddress !== null && mxnb === null ? "—" : formatBalance(mxnb ?? 0);
  const mxnNote = mxnb !== null && mxnb > 0 && usdPerMxnb !== null ? `≈ $${formatBalance(mxnb * usdPerMxnb)}` : "";
  return [
    ...accounts,
    <Card key="MXN" account={MXN_CARD} name={MXN_CARD.name} amount={`${MXN_CARD.symbol}${mxnAmount}`} note={mxnNote} />,
  ];
}
