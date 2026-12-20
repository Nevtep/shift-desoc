import { describe, expect, it, vi } from "vitest";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, erc20Abi, getAddress, stringToHex, zeroAddress, type Abi, type Address } from "viem";

import artifact from "../../../abis/WorkOffers.json";
import safeArtifact from "../../../abis/ISafe.json";
import { offerErrorName } from "../../../lib/work-offers/errors";
import { PUBLISH_ABI, prepareTreasuryOffer, publishedOfferId, readPublishContext } from "../../../lib/work-offers/publish";
import { createSafeWrapReader } from "../../../lib/treasury/chain-readers";
import { parseSpendDraft, spendDraftKey, persistSpendDraft, validateSpendDraftTargets } from "../../../lib/treasury/draft";
import type { PreflightChain } from "../../../lib/treasury/preflight";
import { WriteFailedError } from "../../../lib/admin/write-surface";
import { BaseError, ContractFunctionRevertedError, encodeErrorResult } from "viem";
import { ARBITRATOR, DAY, FUNDER, MODULE, NOW, SAFE, USDC } from "./helpers";

const abi = artifact.abi as Abi;
const ADAPTER = "0x00000000000000000000000000000000000000d5" as Address;
const GUARD = "0x00000000000000000000000000000000000000d6" as Address;
const TIMELOCK = "0x00000000000000000000000000000000000000d7" as Address;

describe("readPublishContext", () => {
  const client = (over: Record<string, unknown> = {}) => {
    const reads: Record<string, unknown> = {
      arbitrator: ARBITRATOR, paused: false, allowedTokens: [USDC], guard: GUARD, decimals: 6, symbol: "USDC",
      balanceOf: (args: readonly unknown[]) => (args[0] === SAFE ? 900n : 100n), windowStatus: [true, 0n, 0n, 0n], ...over,
    };
    return {
      readContract: vi.fn(async ({ functionName, args = [] }: { functionName: string; args?: readonly unknown[] }) => {
        const value = reads[functionName];
        const out = typeof value === "function" ? (value as (a: readonly unknown[]) => unknown)(args) : value;
        if (out instanceof Error) throw out;
        return out;
      }),
    };
  };
  const input = { moduleAddress: MODULE, treasuryAdapter: ADAPTER, treasuryVault: SAFE, account: FUNDER };

  it("reads if it can be published and the currencies the treasury allows", async () => {
    expect(await readPublishContext(client(), input)).toEqual({
      hasArbitrator: true,
      paused: false,
      currencies: [{ address: USDC, decimals: 6, symbol: "USDC", balance: 100n, treasuryBalance: 900n, limitsActive: true }],
    });
  });
  it("without an arbitrator nothing can be published", async () => {
    expect((await readPublishContext(client({ arbitrator: zeroAddress }), input)).hasArbitrator).toBe(false);
  });
  it("a limit that could not be read is unknown, not off", async () => {
    expect((await readPublishContext(client({ windowStatus: new Error("x") }), input)).currencies[0].limitsActive).toBeNull();
  });
  it("without a treasury guard there are no limits", async () => {
    expect((await readPublishContext(client({ guard: zeroAddress }), input)).currencies[0].limitsActive).toBe(false);
  });
  it("leaves out a currency whose decimals cannot be read: its amount would be a guess", async () => {
    expect((await readPublishContext(client({ decimals: new Error("x") }), input)).currencies).toEqual([]);
  });
});

describe("prepareTreasuryOffer", () => {
  const terms = { actionTypeId: 3n, currency: USDC, amount: 450n, deliveryDays: 7, chosenWorker: null };
  const OK = stringToHex("OK", { size: 32 });
  const chain = (over: Partial<PreflightChain> = {}): PreflightChain => ({
    isSafeTxAllowed: vi.fn(async () => ({ ok: true, reason: OK })),
    capBps: async () => 0,
    maxSpendPerTx: async () => 0n,
    windowStatus: async () => ({ active: false, windowStart: 0n, windowCap: 0n, windowSpent: 0n }),
    isPaused: async () => false,
    balanceOf: async () => 1000n,
    windowPolicy: async () => ({ abs: 0n, bps: 1000n }),
    ...over,
  });
  const run = (c: PreflightChain, upload = vi.fn(async () => "ipfs://d")) =>
    prepareTreasuryOffer({ moduleAddress: MODULE, terms, chain: c, reader: createSafeWrapReader({ safe: SAFE, timelock: TIMELOCK }), upload, now: NOW, windowSeconds: 100, summaries: { approve: "A", publish: "P" } });

  it("two Safe executions, approve and publish, that the composer accepts", async () => {
    const result = await run(chain());
    if (!result.ok) throw new Error(result.code);
    expect(result.actions.map((a) => [a.kind, a.target, a.value, a.summary])).toEqual([["spend", SAFE, 0n, "A"], ["spend", SAFE, 0n, "P"]]);
    const inner = result.actions.map((a) => (decodeFunctionData({ abi: safeArtifact.abi as Abi, data: a.data }) as unknown as { args: unknown[] }).args.slice(0, 4));
    expect(inner.map((i) => i[0])).toEqual([getAddress(USDC), getAddress(MODULE)]);
    expect(inner.map((i) => [i[1], i[3]])).toEqual([[0n, 0], [0n, 0]]);
    expect(decodeFunctionData({ abi: erc20Abi, data: inner[0][2] as `0x${string}` })).toEqual({ functionName: "approve", args: [getAddress(MODULE), 450n] });
    expect(decodeFunctionData({ abi, data: inner[1][2] as `0x${string}` })).toEqual({ functionName: "publish", args: [3n, getAddress(USDC), 450n, 7 * DAY, zeroAddress, "ipfs://d"] });
    expect(persistSpendDraft(1, result.actions)).toBe(true);
    const draft = parseSpendDraft(window.sessionStorage.getItem(spendDraftKey(1)))!;
    expect(validateSpendDraftTargets(draft, { safe: SAFE, adapter: ADAPTER })).toBe(true);
  });

  it("counts the offer twice against the period's limit, and uploads nothing when it does not fit", async () => {
    const upload = vi.fn(async () => "ipfs://d");
    const limited = (cap: bigint) => chain({ windowStatus: async () => ({ active: true, windowStart: BigInt(NOW - 10), windowCap: cap, windowSpent: 0n }) });
    expect(await run(limited(899n), upload)).toEqual({ ok: false, code: "WINDOW_EXCEEDED" });
    expect(upload).not.toHaveBeenCalled();
    expect((await run(limited(900n), upload)).ok).toBe(true);
  });

  it("refuses an offer the treasury cannot pay, with every limit off, and uploads nothing", async () => {
    const upload = vi.fn(async () => "ipfs://d");
    expect(await run(chain({ balanceOf: async () => 449n }), upload)).toEqual({ ok: false, code: "INSUFFICIENT_BALANCE" });
    expect(upload).not.toHaveBeenCalled();
    expect((await run(chain({ balanceOf: async () => 450n }))).ok).toBe(true);
  });

  it("says why the treasury would refuse", async () => {
    const refused = chain({ isSafeTxAllowed: async () => ({ ok: false, reason: stringToHex("CALL_NOT_ALLOWED", { size: 32 }) }) });
    expect(await run(refused)).toEqual({ ok: false, code: "CALL_NOT_ALLOWED" });
  });
});

it("publishedOfferId comes from the event of the module, not from any other log", () => {
  const terms = { funder: FUNDER, fromTreasury: false, actionTypeId: 3n, currency: USDC, amount: 5n, deliveryPeriod: 1, reviewPeriod: 1, engagements: FUNDER, arbitrator: ARBITRATOR, arbitratorExtraData: "0x", descriptionURI: "u" };
  const event = (artifact.abi as Array<{ name?: string; type: string; inputs: Array<{ name: string; indexed: boolean; type: string }> }>).find((x) => x.type === "event" && x.name === "OfferPublished")!;
  const args: Record<string, unknown> = { offerId: 8n, funder: FUNDER, actionTypeId: 3n, terms, chosenWorker: zeroAddress };
  const topics = encodeEventTopics({ abi, eventName: "OfferPublished", args } as never) as `0x${string}`[];
  const plain = event.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain as never, plain.map((i) => args[i.name]) as never);
  expect(publishedOfferId([{ address: USDC, topics, data }], MODULE)).toBeNull();
  expect(publishedOfferId([{ address: USDC, topics: [], data: "0x" }, { address: MODULE, topics, data }], MODULE)).toBe(8n);
});

describe("offerErrorName", () => {
  it("finds the contract's error inside what viem throws", () => {
    const cause = new ContractFunctionRevertedError({ abi, data: encodeErrorResult({ abi, errorName: "HoldsTask", args: [2n] } as never), functionName: "take" });
    expect(offerErrorName(new WriteFailedError("x", { cause: new BaseError("failed", { cause }) }))).toBe("HoldsTask");
    expect(offerErrorName(new Error("network"))).toBeNull();
  });
  it("publishing also understands the errors of the currency", () => {
    const names = PUBLISH_ABI.flatMap((item) => (item.type === "error" ? [item.name] : []));
    expect(names.filter((name) => name.startsWith("ERC20")).sort()).toEqual(["ERC20InsufficientAllowance", "ERC20InsufficientBalance"]);
  });
});
