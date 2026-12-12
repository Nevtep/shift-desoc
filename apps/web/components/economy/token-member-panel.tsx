"use client";

import { useCallback, useEffect, useState } from "react";
import { erc20Abi, formatUnits, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useWriteContract } from "wagmi";

import communityTokenArtifact from "../../abis/CommunityToken.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useCommunityTokenState } from "../../hooks/useCommunityTokenState";
import { backingModeLabel, previewRedemption } from "../../lib/economy/community-token";
import { needsApproval, parseTokenAmount, previewMint, redeemBlockReason } from "../../lib/economy/token-member";
import { getTokenMemberI18n } from "../../lib/i18n-economy-token-member";

const TOKEN_ABI = communityTokenArtifact.abi as Abi;

type Holder = { decimals: number; symbol: string; balance: bigint; usdc: `0x${string}`; allowance: bigint };

export function TokenMemberPanel({ communityId }: { communityId: number }) {
  const t = getTokenMemberI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const client = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const token = modules?.communityToken as `0x${string}` | undefined;
  const [tick, setTick] = useState(0);
  const state = useCommunityTokenState(token, tick);
  const [holder, setHolder] = useState<Holder | null>(null);
  const [mintInput, setMintInput] = useState("");
  const [redeemInput, setRedeemInput] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const backed = backingModeLabel(state?.backingMode) === "single-asset";

  useEffect(() => {
    let cancelled = false;
    if (!token || !client || !address) {
      setHolder(null);
      return;
    }
    const read = (fn: string, args: unknown[] = []) => client.readContract({ address: token, abi: TOKEN_ABI, functionName: fn, args } as never);
    (async () => {
      const [decimals, symbol, balance] = await Promise.all([read("decimals"), read("symbol"), read("balanceOf", [address])]);
      let usdc = "0x0000000000000000000000000000000000000000" as `0x${string}`;
      let allowance = 0n;
      if (backed) {
        usdc = (await read("USDC")) as `0x${string}`;
        allowance = (await client.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [address, token] })) as bigint;
      }
      if (!cancelled) setHolder({ decimals: Number(decimals), symbol: String(symbol), balance: balance as bigint, usdc, allowance });
    })().catch(() => !cancelled && setHolder(null));
    return () => {
      cancelled = true;
    };
  }, [token, client, address, backed, tick]);

  const run = useCallback(
    async (fn: () => Promise<unknown>) => {
      setMessage(null);
      try {
        await fn();
        setMessage(t.submitted);
        setTick((n) => n + 1);
      } catch {
        setMessage(t.failed);
      }
    },
    [t],
  );

  if (!address) return <p>{t.walletDisconnected}</p>;
  if (!state || !holder || !token) return null;

  const dec = holder.decimals;
  const mintAmount = parseTokenAmount(mintInput, dec);
  const redeemAmount = parseTokenAmount(redeemInput, dec);
  const mintPreview = mintAmount ? previewMint(mintAmount, state.totalSupply, state.maxSupply) : null;
  const redeemPreview = redeemAmount ? previewRedemption(redeemAmount, state.redemptionFeeBps, backed) : null;
  const blocked = redeemAmount ? redeemBlockReason({ amount: redeemAmount, balance: holder.balance, paused: state.paused, backed }) : null;
  const approvalNeeded = mintAmount ? needsApproval(holder.allowance, mintAmount) : false;
  const fmt = (v: bigint) => formatUnits(v, dec);

  return (
    <section className="card-tight space-y-4 text-sm" data-testid="token-member">
      <h2 className="text-lg font-semibold">{t.title}</h2>
      <p>
        {t.balance}: {fmt(holder.balance)} {holder.symbol}
      </p>
      {!backed ? <p data-testid="member-unbacked">{t.unbackedNote}</p> : null}
      {state.paused ? <p>{t.pausedNote}</p> : null}
      {backed && !state.paused ? (
        <>
          <div className="space-y-2">
            <h3 className="font-semibold">{t.mintTitle}</h3>
            <input aria-label={t.amount} value={mintInput} onChange={(e) => setMintInput(e.target.value)} inputMode="decimal" />
            {mintInput && !mintAmount ? <p role="alert">{t.invalid}</p> : null}
            {mintPreview ? (
              <p>
                {t.previewMint}: {fmt(mintPreview.tokens)} {holder.symbol}
                {mintPreview.exceedsMaxSupply ? ` · ${t.exceedsMax}` : ""}
              </p>
            ) : null}
            {approvalNeeded && mintAmount ? (
              <button type="button" onClick={() => run(() => writeContractAsync({ address: holder.usdc, abi: erc20Abi, functionName: "approve", args: [token, mintAmount] }))}>
                {t.approve}
              </button>
            ) : (
              <button type="button" disabled={!mintAmount || mintPreview?.exceedsMaxSupply} onClick={() => mintAmount && run(() => writeContractAsync({ address: token, abi: TOKEN_ABI, functionName: "mint", args: [mintAmount] }))}>
                {t.mint}
              </button>
            )}
          </div>
          <div className="space-y-2">
            <h3 className="font-semibold">{t.redeemTitle}</h3>
            <input aria-label={t.amount} value={redeemInput} onChange={(e) => setRedeemInput(e.target.value)} inputMode="decimal" />
            {redeemInput && !redeemAmount ? <p role="alert">{t.invalid}</p> : null}
            {redeemPreview ? (
              <p>
                {t.previewRedeem}: {fmt(redeemPreview.gross)} / {fmt(redeemPreview.fee)} / {fmt(redeemPreview.net)} ({t.feeLabel}: {String(state.redemptionFeeBps)} bps)
              </p>
            ) : null}
            {blocked === "insufficient-balance" ? <p role="alert">{t.insufficient}</p> : null}
            <button type="button" disabled={!redeemAmount || blocked !== null} onClick={() => redeemAmount && run(() => writeContractAsync({ address: token, abi: TOKEN_ABI, functionName: "redeem", args: [redeemAmount] }))}>
              {t.redeem}
            </button>
          </div>
        </>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}
