import { describe, expect, it, vi } from "vitest";

import { assessDraw, formatNative, juryErrorText, NotEnoughBalanceError, payForJury, readJuryDraw, type DrawFacts } from "../../../../lib/engagements/jury-draw";
import { getEngagementsUiI18n } from "../../../../lib/i18n-engagements-ui";
import { ENGAGEMENTS, NO_PROVIDER, juryChain, revert, who } from "../../mocks/jury-chain";

const ME = who(50);
const GWEI = 1_000_000_000n;
const input = (over = {}) => ({ engagements: ENGAGEMENTS, typeId: 3n, participant: ME, ...over });

describe("readJuryDraw: what the contract would say before signing", () => {
  it("quotes with the gas price of the moment, because a call without one answers for zero", async () => {
    const chain = juryChain();
    const facts = await readJuryDraw(chain, input());
    expect(facts).toEqual({ blocker: null, price: 1_000n * GWEI, balance: 10n ** 18n });
    expect(chain.readContract).toHaveBeenCalledWith(expect.objectContaining({ address: ENGAGEMENTS, functionName: "juryPrice", args: [3n, GWEI] }));
  });

  it("without a provider nothing can be submitted", async () => {
    expect((await readJuryDraw(juryChain({ juryRandomness: NO_PROVIDER }), input())).blocker).toEqual({ reason: "noProvider" });
  });

  it.each([
    ["exactly enough", [1, 2, 3].map(who), null],
    ["one missing", [1, 2].map(who), { reason: "fewVerifiers", needed: 3, available: 2 }],
    ["the participant does not count, whatever the case", [who(1), who(2), ME.toUpperCase().replace("0X", "0x")], { reason: "fewVerifiers", needed: 3, available: 2 }],
    ["nobody", [], { reason: "fewVerifiers", needed: 3, available: 0 }],
  ])("verifiers for submitted work: %s", async (_name, verifiers, blocker) => {
    expect((await readJuryDraw(juryChain({ getEligibleVerifiers: [verifiers, []] }), input())).blocker).toEqual(blocker);
  });

  it("an appeal also leaves out the original jurors, and submitted work does not read them", async () => {
    const reads = { getEligibleVerifiers: [[...[1, 2, 3, 4].map(who), ME], []], getEngagementJurors: [who(1), who(2)] };
    const appeal = juryChain(reads);
    expect((await readJuryDraw(appeal, input({ appealOf: 12n }))).blocker).toEqual({ reason: "fewVerifiers", needed: 3, available: 2 });
    expect(appeal.readContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: "getEngagementJurors", args: [12n] }));
    expect((await readJuryDraw(juryChain({ ...reads, getEligibleVerifiers: [[1, 2, 3, 4, 5].map(who), []] }), input({ appealOf: 12n }))).blocker).toBeNull();
    expect((await readJuryDraw(juryChain(reads), input())).blocker).toBeNull();
  });

  it("a list longer than the contract stores", async () => {
    const reads = { getEligibleVerifiers: [[1, 2, 3, 4, 5].map(who), []] };
    expect((await readJuryDraw(juryChain({ ...reads, MAX_CANDIDATES: 5n }), input())).blocker).toBeNull();
    expect((await readJuryDraw(juryChain({ ...reads, MAX_CANDIDATES: 4n }), input())).blocker).toEqual({ reason: "tooManyVerifiers", count: 5, max: 4 });
  });

  it("a panel that needs more gas than the provider gives", async () => {
    const chain = juryChain({ juryPrice: revert("CallbackGasTooHigh", [2_600_000n, 2_400_000n]) });
    expect((await readJuryDraw(chain, input())).blocker).toEqual({ reason: "panelTooBig", panelSize: 3 });
  });

  it("an action that does not exist", async () => {
    expect((await readJuryDraw(juryChain({ getValuableAction: revert("InvalidValuableAction", [3n]) }), input())).blocker).toEqual({ reason: "unknownAction" });
  });

  it("a read that fails is not a blocker: it is unknown", async () => {
    for (const name of ["juryRandomness", "getEligibleVerifiers", "juryPrice"]) {
      await expect(readJuryDraw(juryChain({ [name]: new Error("rpc") }), input())).rejects.toThrow("rpc");
    }
  });

  it("without a wallet there is a price and no balance", async () => {
    expect(await readJuryDraw(juryChain(), input({ participant: undefined }))).toEqual({ blocker: null, price: 1_000n * GWEI, balance: null });
  });
});

describe("assessDraw", () => {
  const facts = (over: Partial<Extract<DrawFacts, { blocker: null }>> = {}): DrawFacts => ({ blocker: null, price: 100n, balance: 200n, ...over });
  it("sends twice the price, and the balance has to cover it", () => {
    expect(assessDraw(facts())).toEqual({ ok: true, price: 100n, payment: 200n });
    expect(assessDraw(facts({ balance: 199n }))).toEqual({ ok: false, reason: "lowBalance", price: 100n, payment: 200n });
  });
  it("does not claim anything about a balance nobody connected", () => {
    expect(assessDraw(facts({ balance: null }))).toMatchObject({ ok: true });
  });
  it("passes on what blocks it", () => {
    expect(assessDraw({ blocker: { reason: "noProvider" } })).toEqual({ ok: false, reason: "noProvider" });
  });
});

describe("payForJury: the exact call and value", () => {
  const call = { address: ENGAGEMENTS, functionName: "submit", args: [3n, "cid"], typeId: 3n, account: ME } as const;

  it("sends double the quote and never lets the gas price go over double, after checking the same call", async () => {
    const chain = juryChain();
    const write = vi.fn(async (_request: Record<string, unknown>) => "0xhash" as const);
    expect(await payForJury(chain, write, call)).toBe("0xhash");
    const sent = { address: ENGAGEMENTS, functionName: "submit", args: [3n, "cid"], value: 2_000n * GWEI, maxFeePerGas: 2n * GWEI, maxPriorityFeePerGas: GWEI / 10n };
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatchObject(sent);
    expect(write.mock.calls[0][0]).not.toHaveProperty("gas");
    expect(chain.estimateContractGas.mock.calls[0][0]).toMatchObject({ ...sent, account: ME });
  });

  it("the most the contract can ask for at that gas price is covered, even when part of the price is fixed", async () => {
    const price = (gasPrice: bigint) => 7n + gasPrice * 1_000n;
    const chain = juryChain({ juryPrice: (args: readonly unknown[]) => price(args[1] as bigint) });
    const write = vi.fn(async (_request: Record<string, unknown>) => "0xhash" as const);
    await payForJury(chain, write, call);
    const { value, maxFeePerGas } = write.mock.calls[0][0] as { value: bigint; maxFeePerGas: bigint };
    expect(value).toBeGreaterThanOrEqual(price(maxFeePerGas));
  });

  it("a tip above the gas price does not make an invalid transaction", async () => {
    const write = vi.fn(async (_request: Record<string, unknown>) => "0xhash" as const);
    await payForJury(juryChain({}, { tip: 5n * GWEI }), write, call);
    expect(write.mock.calls[0][0]).toMatchObject({ maxFeePerGas: 2n * GWEI, maxPriorityFeePerGas: GWEI });
  });

  it("a wallet that cannot receive the change pays the exact price, with the gas price fixed", async () => {
    const chain = juryChain();
    chain.estimateContractGas.mockRejectedValueOnce(revert("RefundFailed"));
    const write = vi.fn(async (_request: Record<string, unknown>) => "0xhash" as const);
    await payForJury(chain, write, call);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatchObject({ value: 1_000n * GWEI, maxFeePerGas: GWEI, maxPriorityFeePerGas: GWEI });
    expect(chain.estimateContractGas).toHaveBeenCalledTimes(2);
  });

  it("sends nothing when the contract refuses", async () => {
    const chain = juryChain();
    chain.estimateContractGas.mockRejectedValue(revert("CooldownActive"));
    const write = vi.fn();
    await expect(payForJury(chain, write, call)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });

  it("sends nothing when the balance does not cover the payment and the network fee", async () => {
    const payment = 2_000n * GWEI;
    const fee = 500_000n * 2n * GWEI;
    const write = vi.fn(async (_request: Record<string, unknown>) => "0xhash" as const);
    for (const balance of [payment - 1n, payment + fee - 1n]) {
      await expect(payForJury(juryChain({}, { balance }), write, call)).rejects.toBeInstanceOf(NotEnoughBalanceError);
    }
    expect(write).not.toHaveBeenCalled();
    await payForJury(juryChain({}, { balance: payment + fee }), write, call);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("a node that refuses to estimate for lack of funds says the same", async () => {
    const chain = juryChain();
    chain.estimateContractGas.mockRejectedValue(new Error("gas required exceeds allowance (21000)"));
    await expect(payForJury(chain, vi.fn(), call)).rejects.toBeInstanceOf(NotEnoughBalanceError);
  });
});

describe("formatNative", () => {
  it.each([
    [11_000_000_000_000n, "0.000011 POL"],
    [11_234_567_000_000n, "0.00001124 POL"],
    [1_500_000_000_000_000_000n, "1.5 POL"],
    [1_234_567_800_000_000_000_000n, "1235 POL"],
    [0n, "0 POL"],
    [1n, "0.000000000000000001 POL"],
  ])("%s wei is %s: four digits, rounded up", (wei, text) => {
    expect(formatNative(wei, { symbol: "POL", decimals: 18 })).toBe(text);
  });
});

describe("juryErrorText: every way it can fail has a reason in the person's language", () => {
  it.each([
    ["InsufficientVerifiers", [1n, 3n]],
    ["TooManyCandidates", [800n, 767n]],
    ["CallbackGasTooHigh", [3n, 2n]],
    ["JuryRandomnessUnavailable", []],
    ["InsufficientPayment", [3n]],
    ["RefundFailed", []],
    ["CooldownActive", []],
    ["TooManyConcurrent", []],
    ["ActionNotActive", []],
    ["AlreadyAppealed", []],
    ["AppealWindowClosed", []],
    ["NotAuthorized", [ME]],
    ["NotRejected", []],
    ["EmptyAppealReason", []],
    ["NothingToFinish", [3n]],
  ])("%s", (name, args) => {
    for (const locale of ["es", "en"] as const) {
      const texts = getEngagementsUiI18n(locale).juryErrors;
      expect(juryErrorText(revert(name, args), texts)).toBe(texts[name as keyof typeof texts]);
      expect(texts[name as keyof typeof texts]).toBeTruthy();
    }
  });
  it("the wallet's own reasons", () => {
    const texts = getEngagementsUiI18n("es").juryErrors;
    expect(juryErrorText(new NotEnoughBalanceError(), texts)).toBe(texts.lowBalance);
    expect(juryErrorText(Object.assign(new Error("x"), { shortMessage: "User rejected the request." }), texts)).toBe(texts.cancelled);
    expect(juryErrorText(new Error("boom"), texts)).toBe("boom");
  });
});
