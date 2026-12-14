"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { erc20Abi, type Abi } from "viem";
import { useAccount, useChainId, usePublicClient, useWalletClient, useWriteContract } from "wagmi";

import communityTokenArtifact from "../abis/CommunityToken.json" assert { type: "json" };
import marketplaceArtifact from "../abis/Marketplace.json" assert { type: "json" };
import { useCommunityModules } from "./useCommunityModules";
import {
  buildCheckoutCalls,
  mapCheckoutError,
  planCheckout,
  sendBatchedCalls,
  supportsBatching,
  type CheckoutErrorKey,
  type CheckoutPlan,
  type WalletRequest,
} from "../lib/commerce/checkout";
import { onchainDecimals } from "../lib/economy/community-token";

const MARKET_ABI = marketplaceArtifact.abi as Abi;
const TOKEN_ABI = communityTokenArtifact.abi as Abi;

export type CheckoutStatus =
  | { kind: "idle" }
  | { kind: "approving" }
  | { kind: "simulating" }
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
  const { address } = useAccount();
  const client = usePublicClient();
  const { data: walletClient } = useWalletClient();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const market = modules?.marketplace as `0x${string}` | undefined;
  const token = modules?.communityToken as `0x${string}` | undefined;
  const [reads, setReads] = useState<Reads | null>(null);
  const [readError, setReadError] = useState(false);
  const [batching, setBatching] = useState(false);
  const [status, setStatus] = useState<CheckoutStatus>({ kind: "idle" });
  const [tick, setTick] = useState(0);
  const clientRef = useRef(client);
  clientRef.current = client;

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
    if (!reads || !market) return;
    setStatus({ kind: "approving" });
    try {
      const hash = await writeContractAsync({ address: reads.usdc, abi: erc20Abi, functionName: "approve", args: [market, price] });
      await clientRef.current?.waitForTransactionReceipt({ hash });
      setStatus({ kind: "idle" });
      setTick((n) => n + 1);
    } catch (error) {
      setStatus({ kind: "error", key: mapCheckoutError(error) });
    }
  }, [reads, market, price, writeContractAsync]);

  const buy = useCallback(async () => {
    if (!reads || !market || !address) return;
    try {
      if (plan.needsApproval && batching && walletClient) {
        setStatus({ kind: "sending" });
        const calls = buildCheckoutCalls({ usdc: reads.usdc, marketplace: market, offerId: BigInt(offerId), params, price, needsApproval: true });
        await sendBatchedCalls((walletClient as unknown as { request: WalletRequest }).request.bind(walletClient), { from: address, chainId, calls });
      } else {
        setStatus({ kind: "simulating" });
        const request = { address: market, abi: MARKET_ABI, functionName: "purchaseWithBacking", args: [BigInt(offerId), params, price] };
        const simulation = (await clientRef.current?.simulateContract({ ...request, account: address } as never)) as { request?: unknown } | undefined;
        setStatus({ kind: "sending" });
        await writeContractAsync((simulation?.request ?? request) as never);
      }
      setStatus({ kind: "done" });
      setTick((n) => n + 1);
    } catch (error) {
      setStatus({ kind: "error", key: mapCheckoutError(error) });
    }
  }, [reads, market, address, plan.needsApproval, batching, walletClient, offerId, params, price, chainId, writeContractAsync]);

  return { ready: reads !== null, readError, decimals: reads?.decimals ?? null, symbol: reads?.symbol ?? "", usdcBalance: reads?.usdcBalance ?? null, plan, batching, status, approve, buy };
}

export type CheckoutController = ReturnType<typeof useCheckout>;
