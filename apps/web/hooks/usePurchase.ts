"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { erc20Abi, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useSwitchChain } from "wagmi";

import housingArtifact from "../abis/HousingManager.json" assert { type: "json" };
import marketplaceArtifact from "../abis/Marketplace.json" assert { type: "json" };
import storeCatalogArtifact from "../abis/StoreCatalog.json" assert { type: "json" };
import { planPurchase, type PurchasePlan } from "../lib/commerce/purchase";
import { onchainDecimals } from "../lib/economy/amounts";
import { isUserRejection } from "../lib/admin/write-surface";
import { useCommunityModules } from "./useCommunityModules";
import { useWriteSurface, type WritePhase } from "./useWriteSurface";

const MARKET_ABI = marketplaceArtifact.abi as Abi;
const CATALOG_ABI = storeCatalogArtifact.abi as Abi;
const QUOTE_ABI = housingArtifact.abi as Abi;

export type PurchaseStatus =
  | { kind: "idle" }
  | { kind: "simulating" }
  | { kind: "awaiting_signature" }
  | { kind: "confirming" }
  | { kind: "done" }
  | { kind: "error"; reason: "rejected" | "failed" };

type Reads = {
  /** The offer's currency (SHI-331); the zero address on the offer means the investment currency. */
  token: `0x${string}`;
  decimals: number | null;
  symbol: string;
  balance: bigint;
  allowance: bigint;
  quote: bigint | null;
  offerActive: boolean;
  communityActive: boolean;
  storePaused: boolean;
};

const PHASE_STATUS: Record<WritePhase, PurchaseStatus> = {
  simulating: { kind: "simulating" },
  awaiting_signature: { kind: "awaiting_signature" },
  confirming: { kind: "confirming" },
};

/**
 * Buying one unit of an offer: reads the buyer's balance and allowance in the offer's currency, the live price (the stock provider's
 * quote for housing stays, the catalog price otherwise) and sends `approve` then `purchase` through the one write surface.
 */
export function usePurchase(input: { communityId: number; offerId: string; provider?: string | null; productId?: string | null; params: `0x${string}` }) {
  const { communityId, offerId, provider, productId, params } = input;
  const chainId = useChainId();
  const { address, chainId: walletChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const client = usePublicClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const market = modules?.marketplace as `0x${string}` | undefined;
  const catalog = modules?.storeCatalog as `0x${string}` | undefined;
  const [reads, setReads] = useState<Reads | null>(null);
  const [readError, setReadError] = useState(false);
  const [status, setStatus] = useState<PurchaseStatus>({ kind: "idle" });
  const [tick, setTick] = useState(0);
  const inFlight = useRef(false);
  const buyWriter = useWriteSurface({ communityId, target: market, abi: MARKET_ABI, functionName: "purchase", unrestricted: true });
  const approveWriter = useWriteSurface({ communityId, target: reads?.token, abi: erc20Abi as Abi, functionName: "approve", unrestricted: true });

  useEffect(() => {
    let cancelled = false;
    if (!market || !catalog || !client || !address) {
      setReads(null);
      return;
    }
    const read = (target: `0x${string}`, abi: Abi, functionName: string, args: unknown[] = []) =>
      client.readContract({ address: target, abi, functionName, args } as never);
    (async () => {
      const offer = (await read(catalog, CATALOG_ABI, "getOffer", [BigInt(offerId)])) as { basePrice: bigint; active: boolean; currency: `0x${string}` };
      const token = offer.currency && !/^0x0{40}$/i.test(offer.currency) ? offer.currency : ((await read(market, MARKET_ABI, "usdc")) as `0x${string}`);
      const [decimals, symbol, balance, allowance, communityActive, storePaused, quote] = await Promise.all([
        read(token, erc20Abi as Abi, "decimals"),
        read(token, erc20Abi as Abi, "symbol").catch(() => ""),
        read(token, erc20Abi as Abi, "balanceOf", [address]),
        read(token, erc20Abi as Abi, "allowance", [address, market]),
        read(catalog, CATALOG_ABI, "communityActive"),
        read(market, MARKET_ABI, "paused"),
        provider && productId ? read(provider as `0x${string}`, QUOTE_ABI, "quote", [BigInt(productId), params, offer.basePrice]).catch(() => null) : Promise.resolve(offer.basePrice),
      ]);
      if (cancelled) return;
      setReadError(false);
      setReads({
        token,
        decimals: onchainDecimals(decimals),
        symbol: String(symbol),
        balance: balance as bigint,
        allowance: allowance as bigint,
        quote: quote === null ? null : (quote as bigint),
        offerActive: Boolean(offer.active),
        communityActive: Boolean(communityActive),
        storePaused: Boolean(storePaused),
      });
    })().catch(() => {
      if (!cancelled) {
        setReads(null);
        setReadError(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [market, catalog, client, address, offerId, provider, productId, params, tick]);

  const price = reads?.quote ?? null;
  const plan: PurchasePlan = useMemo(
    () =>
      planPurchase({
        price,
        balance: reads?.balance ?? null,
        allowance: reads?.allowance ?? null,
        offerActive: reads?.offerActive ?? false,
        communityActive: reads?.communityActive ?? false,
        storePaused: reads?.storePaused ?? false,
        walletConnected: Boolean(address),
      }),
    [price, reads, address]
  );

  const ensureChain = useCallback(async () => {
    if (walletChainId !== undefined && walletChainId !== chainId) await switchChainAsync({ chainId });
  }, [walletChainId, chainId, switchChainAsync]);

  const run = useCallback(
    async (send: () => Promise<unknown>) => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        await ensureChain();
        await send();
        setStatus({ kind: "done" });
        setTick((n) => n + 1);
      } catch (error) {
        setStatus({ kind: "error", reason: isUserRejection(error) ? "rejected" : "failed" });
      } finally {
        inFlight.current = false;
      }
    },
    [ensureChain]
  );

  const approve = useCallback(
    () => run(() => approveWriter.execute([market, price], { onPhase: (phase) => setStatus(PHASE_STATUS[phase]) })),
    [run, approveWriter, market, price]
  );
  const buy = useCallback(
    () => run(() => buyWriter.execute([BigInt(offerId), params, price], { onPhase: (phase) => setStatus(PHASE_STATUS[phase]) })),
    [run, buyWriter, offerId, params, price]
  );

  return { ready: reads !== null, readError, decimals: reads?.decimals ?? null, symbol: reads?.symbol ?? "", balance: reads?.balance ?? null, price, plan, status, approve, buy };
}
