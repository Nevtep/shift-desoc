"use client";

import { useCallback, useRef, useState } from "react";
import { erc20Abi, formatUnits, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import communityTokenArtifact from "../../abis/CommunityToken.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useCommunityTokenOnchain, useTokenHolder } from "../../hooks/useCommunityTokenData";
import { previewRedemption } from "../../lib/economy/community-token";
import { amountInputError, needsApproval, parseTokenAmount, previewMint, redeemBlockReason } from "../../lib/economy/token-member";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { Input } from "../ui/input";

const TOKEN_ABI = communityTokenArtifact.abi as Abi;

export function TokenMemberPanel({ communityId }: { communityId: number }) {
  const t = getEconomyI18n().token;
  const chainId = useChainId();
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const token = modules?.communityToken as `0x${string}` | undefined;
  const [tick, setTick] = useState(0);
  const { state } = useCommunityTokenOnchain(token, tick);
  const holder = useTokenHolder(token, state?.usdc, address, tick);
  const [mintInput, setMintInput] = useState("");
  const [redeemInput, setRedeemInput] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Synchronous guard: state lags a click, so a double click could otherwise send two transactions.
  const inFlight = useRef(false);

  const run = useCallback(
    async (fn: () => Promise<`0x${string}`>) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      setMessage(null);
      try {
        const hash = await fn();
        const receipt = await client?.waitForTransactionReceipt({ hash });
        if (receipt && receipt.status !== "success") throw new Error("Transaction reverted");
        setMessage({ ok: true, text: t.submitted });
        setTick((n) => n + 1);
      } catch {
        setMessage({ ok: false, text: t.failed });
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [t, client]
  );

  if (!address) return <p>{t.walletDisconnected}</p>;
  if (!state || !holder || !token || state.decimals === null) return null;

  const dec = state.decimals;
  const fmt = (v: bigint) => formatUnits(v, dec);
  const mintAmount = parseTokenAmount(mintInput, dec);
  const redeemAmount = parseTokenAmount(redeemInput, dec);
  const mintPreview = mintAmount ? previewMint(mintAmount, state.totalSupply, state.maxSupply) : null;
  const redeemPreview = redeemAmount ? previewRedemption(redeemAmount, state.redemptionFeeBps) : null;
  const redeemBlocked = redeemAmount ? redeemBlockReason({ amount: redeemAmount, balance: holder.balance, paused: state.paused }) : state.paused ? "paused" : null;
  const mintReason = state.paused
    ? t.reasons.paused
    : mintAmount === null
      ? t.reasons.amount
      : mintPreview?.exceedsMaxSupply
        ? t.reasons["max-supply"]
        : mintAmount > holder.usdcBalance
          ? t.reasons["insufficient-usdc"]
          : null;
  const mintInputError = amountInputError(mintInput, dec);
  const redeemInputError = amountInputError(redeemInput, dec);
  const inputErrorText = (kind: "invalid" | "decimals") => (kind === "decimals" ? t.tooManyDecimals(dec) : t.invalid);
  const redeemReason = redeemBlocked ? t.reasons[redeemBlocked] : redeemAmount === null ? t.reasons.amount : null;
  const approvalNeeded = mintAmount ? needsApproval(holder.allowance, mintAmount) : false;

  return (
    <section className="card-tight space-y-4 text-sm" data-testid="token-member">
      <h2 className="text-lg font-semibold">{t.memberTitle}</h2>
      <p>
        {t.balance}: {fmt(holder.balance)} {state.symbol}
      </p>
      {state.paused ? <p role="status">{t.reasons.paused}</p> : null}
      <div className="space-y-2">
        <h3 className="font-semibold">{t.mintTitle}</h3>
        <Input aria-label={t.amountLabel} value={mintInput} onChange={(e) => setMintInput(e.target.value)} inputMode="decimal" aria-describedby="mint-reason" />
        {mintInputError ? <p role="alert">{inputErrorText(mintInputError)}</p> : null}
        {mintPreview ? (
          <p>
            {t.previewMint}: {fmt(mintPreview.tokens)} {state.symbol}
          </p>
        ) : null}
        {approvalNeeded && mintAmount ? (
          <button type="button" disabled={busy || mintReason !== null} onClick={() => run(() => writeContractAsync({ address: state.usdc, abi: erc20Abi, functionName: "approve", args: [token, mintAmount] }))}>
            {t.approve}
          </button>
        ) : (
          <button type="button" disabled={busy || mintReason !== null} aria-describedby="mint-reason" onClick={() => mintAmount && run(() => writeContractAsync({ address: token, abi: TOKEN_ABI, functionName: "mint", args: [mintAmount] }))}>
            {t.mint}
          </button>
        )}
        {mintReason ? <p id="mint-reason">{mintReason}</p> : null}
      </div>
      <div className="space-y-2">
        <h3 className="font-semibold">{t.redeemTitle}</h3>
        <Input aria-label={t.amountLabel} value={redeemInput} onChange={(e) => setRedeemInput(e.target.value)} inputMode="decimal" aria-describedby="redeem-reason" />
        {redeemInputError ? <p role="alert">{inputErrorText(redeemInputError)}</p> : null}
        {redeemPreview ? (
          <p data-testid="redeem-preview">
            {t.previewRedeem}: {fmt(redeemPreview.gross)} / {fmt(redeemPreview.fee)} / {fmt(redeemPreview.net)} ({t.feeLabel}: {String(state.redemptionFeeBps)} bps)
          </p>
        ) : null}
        <p>{t.feeGoesToTreasury}</p>
        <button type="button" disabled={busy || redeemReason !== null} aria-describedby="redeem-reason" onClick={() => redeemAmount && run(() => writeContractAsync({ address: token, abi: TOKEN_ABI, functionName: "redeem", args: [redeemAmount] }))}>
          {t.redeem}
        </button>
        {redeemReason ? <p id="redeem-reason">{redeemReason}</p> : null}
      </div>
      {message ? <p role={message.ok ? "status" : "alert"}>{message.text}</p> : null}
    </section>
  );
}
