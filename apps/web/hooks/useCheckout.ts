"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { erc20Abi, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useSwitchChain, useWalletClient } from "wagmi";

import communityTokenArtifact from "../abis/CommunityToken.json" assert { type: "json" };
import marketplaceArtifact from "../abis/Marketplace.json" assert { type: "json" };
import { useCommunityModules } from "./useCommunityModules";
import { useWriteSurface, type WritePhase } from "./useWriteSurface";
import {
  buildCheckoutCalls,
  mapCheckoutError,
  planCheckout,
  sendBatchedCalls,
  supportsBatching,
  type CheckoutErrorKey,
  type CheckoutPlan,
  waitForCallsStatus,
  type WalletRequest,
} from "../lib/commerce/checkout";
import { onchainDecimals } from "../lib/economy/community-token";

const MARKET_ABI = marketplaceArtifact.abi as Abi;
const TOKEN_ABI = communityTokenArtifact.abi as Abi;

/** Write phase -> checkout status: the signature step is its own state, distinct from simulating and from the sent tx. */
const PHASE_STATUS: Record<WritePhase, CheckoutStatus> = {
  simulating: { kind: "simulating" },
  awaiting_signature: { kind: "awaiting_signature" },
  confirming: { kind: "sending" },
};

export type CheckoutStatus =
  | { kind: "idle" }
  | { kind: "approving" }
  | { kind: "simulating" }
  | { kind: "awaiting_signature" }
  | { kind: "sending" }
  | { kind: "done" }
  | { kind: "error"; key: CheckoutErrorKey };

type Reads = {
  decimals: number | null;
  symbol: string;
  usdc: `0x${string}`;
  usdcBalance: bigint;
  allowance: bigint;
  offerActive: boolean;
  communityActive: boolean;
  tokenPaused: boolean;
  marketplacePaused: boolean;
  supplyRoom: bigint;
};

/**
 * Mint+pay checkout for one offer (SHI-291 as shipped: `Marketplace.purchaseWithBacking`): reads the buyer's
 * USDC balance/allowance, simulates before sending, and folds approve+purchase into one wallet confirmation
 * when EIP-5792 atomic batching is available.
 */
export function useCheckout(input: { communityId: number; offerId: string; price: bigint; params?: `0x${string}` }) {
  const { communityId, offerId, price, params = "0x" } = input;
  const chainId = useChainId();
  const { address, chainId: walletChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const client = usePublicClient();
  const { data: walletClient } = useWalletClient();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const market = modules?.marketplace as `0x${string}` | undefined;
  const token = modules?.communityToken as `0x${string}` | undefined;
  const [reads, setReads] = useState<Reads | null>(null);
  // Every direct write goes through the one write surface: simulate first, then the signature phase, then confirmation.
  const buyWriter = useWriteSurface({ communityId, target: market, abi: MARKET_ABI, functionName: "purchaseWithBacking", unrestricted: true });
  const approveWriter = useWriteSurface({ communityId, target: reads?.usdc, abi: erc20Abi as Abi, functionName: "approve", unrestricted: true });
  const [readError, setReadError] = useState(false);
  const [batching, setBatching] = useState(false);
  const [status, setStatus] = useState<CheckoutStatus>({ kind: "idle" });
  const [tick, setTick] = useState(0);
  const clientRef = useRef(client);
  clientRef.current = client;
  // Synchronous guard: React state lags a click, so a double click could otherwise send two purchases.
  const inFlight = useRef(false);

  /** The wallet must be on the configured chain before any write; asks it to switch, or fails with the wallet's own error. */
  const ensureChain = useCallback(async () => {
    if (walletChainId !== undefined && walletChainId !== chainId) await switchChainAsync({ chainId });
  }, [walletChainId, chainId, switchChainAsync]);

  useEffect(() => {
    let cancelled = false;
    if (!market || !token || !client || !address) {
      setReads(null);
      return;
    }
    const read = (address_: `0x${string}`, abi: Abi, functionName: string, args: unknown[] = []) =>
      client.readContract({ address: address_, abi, functionName, args } as never);
    (async () => {
      const usdc = (await read(token, TOKEN_ABI, "USDC")) as `0x${string}`;
      const [decimals, symbol, tokenPaused, totalSupply, maxSupply, marketPaused, communityActive, offer, usdcBalance, allowance] = await Promise.all([
        read(token, TOKEN_ABI, "decimals"),
        read(token, TOKEN_ABI, "symbol"),
        read(token, TOKEN_ABI, "paused"),
        read(token, TOKEN_ABI, "totalSupply"),
        read(token, TOKEN_ABI, "maxSupply"),
        read(market, MARKET_ABI, "paused"),
        read(market, MARKET_ABI, "communityActive"),
        read(market, MARKET_ABI, "getOffer", [BigInt(offerId)]),
        read(usdc, erc20Abi as Abi, "balanceOf", [address]),
        read(usdc, erc20Abi as Abi, "allowance", [address, market]),
      ]);
      if (cancelled) return;
      setReadError(false);
      setReads({
        decimals: onchainDecimals(decimals),
        symbol: String(symbol),
        usdc,
        usdcBalance: usdcBalance as bigint,
        allowance: allowance as bigint,
        offerActive: Boolean((offer as { active?: boolean }).active),
        communityActive: Boolean(communityActive),
        tokenPaused: Boolean(tokenPaused),
        marketplacePaused: Boolean(marketPaused),
        supplyRoom: (maxSupply as bigint) - (totalSupply as bigint),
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
  }, [market, token, client, address, offerId, tick]);

  useEffect(() => {
    let cancelled = false;
    const request = (walletClient as { request?: WalletRequest } | undefined)?.request;
    if (!request || !address) {
      setBatching(false);
      return;
    }
    request.call(walletClient, { method: "wallet_getCapabilities", params: [address] })
      .then((caps) => !cancelled && setBatching(supportsBatching(caps as never, chainId)))
      .catch(() => !cancelled && setBatching(false));
    return () => {
      cancelled = true;
    };
  }, [walletClient, address, chainId]);

  const plan: CheckoutPlan = useMemo(
    () =>
      planCheckout({
        price,
        usdcBalance: reads?.usdcBalance ?? null,
        allowance: reads?.allowance ?? null,
        offerActive: reads?.offerActive ?? false,
        communityActive: reads?.communityActive ?? false,
        tokenPaused: reads?.tokenPaused ?? false,
        marketplacePaused: reads?.marketplacePaused ?? false,
        supplyRoom: reads?.supplyRoom ?? null,
        walletConnected: Boolean(address),
      }),
    [price, reads, address]
  );

  const approve = useCallback(async () => {
    if (!reads || !market || inFlight.current) return;
    inFlight.current = true;
    setStatus({ kind: "approving" });
    try {
      await ensureChain();
      await approveWriter.execute([market, price], {
        onPhase: (phase) => setStatus(phase === "confirming" ? { kind: "approving" } : PHASE_STATUS[phase]),
      });
      setStatus({ kind: "idle" });
      setTick((n) => n + 1);
    } catch (error) {
      setStatus({ kind: "error", key: mapCheckoutError(error) });
    } finally {
      inFlight.current = false;
    }
  }, [reads, market, price, approveWriter.execute, ensureChain]);

  const buy = useCallback(async () => {
    if (!reads || !market || !address || inFlight.current) return;
    inFlight.current = true;
    try {
      await ensureChain();
      if (plan.needsApproval && batching && walletClient) {
        setStatus({ kind: "awaiting_signature" });
        const calls = buildCheckoutCalls({ usdc: reads.usdc, marketplace: market, offerId: BigInt(offerId), params, price, needsApproval: true });
        const request = (walletClient as unknown as { request: WalletRequest }).request.bind(walletClient);
        const id = await sendBatchedCalls(request, { from: address, chainId, calls });
        setStatus({ kind: "sending" });
        await waitForCallsStatus(request, id);
      } else {
        await buyWriter.execute([BigInt(offerId), params, price], { onPhase: (phase) => setStatus(PHASE_STATUS[phase]) });
      }
      setStatus({ kind: "done" });
      setTick((n) => n + 1);
    } catch (error) {
      setStatus({ kind: "error", key: mapCheckoutError(error) });
    } finally {
      inFlight.current = false;
    }
  }, [reads, market, address, plan.needsApproval, batching, walletClient, offerId, params, price, chainId, buyWriter.execute, ensureChain]);

  return { ready: reads !== null, readError, decimals: reads?.decimals ?? null, symbol: reads?.symbol ?? "", usdcBalance: reads?.usdcBalance ?? null, plan, batching, status, approve, buy };
}

export type CheckoutController = ReturnType<typeof useCheckout>;
