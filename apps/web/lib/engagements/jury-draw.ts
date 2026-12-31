import { formatUnits, zeroAddress, type Abi, type Address } from "viem";

import { offerErrorName } from "../work-offers/errors";
import { JURY_CALL_ABI, VALUABLE_ACTION_REGISTRY_ABI, VERIFIER_ELECTION_ABI, VERIFIER_MANAGER_ABI } from "./jury-abi";

// Submitting work and appealing request the random number of their jury in the same transaction, and whoever sends it
// pays for it (SHI-348). The contracts decide; this reads beforehand what they would answer.

/**
 * How many times the quote is sent, and how far over the gas price of the quote the transaction may go.
 *
 * The contract charges by the gas price of the block that includes the transaction, and reverts when the payment is
 * short. Between the quote and that block the person signs, and a base fee can rise 12.5% per block on Ethereum: 1.2
 * times the price is short after two full blocks, twice lasts five. Wallets also allow up to twice the current fee.
 * Limiting the gas price to twice the quoted one makes twice the quote always enough: the part that depends on gas can
 * at most double. A large margin costs nothing, because the rest comes back in the same transaction.
 */
export const DRAW_MARGIN = 2n;

type ReadClient = {
  readContract(args: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
};
export type DrawReadClient = ReadClient & {
  getGasPrice(): Promise<bigint>;
  getBalance(args: { address: Address }): Promise<bigint>;
};

export type DrawBlocker =
  | { reason: "noProvider" | "unknownAction" }
  | { reason: "fewVerifiers"; needed: number; available: number }
  | { reason: "tooManyVerifiers"; count: number; max: number }
  | { reason: "panelTooBig"; panelSize: number };

export type DrawFacts =
  | { blocker: DrawBlocker }
  /** `price`: the quote at the current gas price. `balance`: null without a wallet. */
  | { blocker: null; price: bigint; balance: bigint | null };

export type DrawInput = {
  engagements: Address;
  typeId: bigint;
  participant?: Address;
  /** The engagement an appeal is about: its jurors cannot be in the new panel. */
  appealOf?: bigint;
};

const quote = (client: ReadClient, engagements: Address, typeId: bigint, gasPrice: bigint) =>
  client.readContract({ address: engagements, abi: JURY_CALL_ABI, functionName: "juryPrice", args: [typeId, gasPrice] }) as Promise<bigint>;

/** What a request would cost, or why the contract would refuse it, in the order it checks. Throws when it cannot read. */
export async function readJuryDraw(client: DrawReadClient, { engagements, typeId, participant, appealOf }: DrawInput): Promise<DrawFacts> {
  const read = (address: Address, abi: Abi, functionName: string, ...args: unknown[]) => client.readContract({ address, abi, functionName, args });
  const ask = (functionName: string, ...args: unknown[]) => read(engagements, JURY_CALL_ABI, functionName, ...args);

  const [randomness, manager, registry, jurors] = (await Promise.all([
    ask("juryRandomness"),
    ask("verifierManager"),
    ask("actionRegistry"),
    appealOf === undefined ? [] : ask("getEngagementJurors", appealOf),
  ])) as [Address, Address, Address, Address[]];
  if (randomness === zeroAddress) return { blocker: { reason: "noProvider" } };

  let panelSize: number;
  try {
    const action = (await read(registry, VALUABLE_ACTION_REGISTRY_ABI, "getValuableAction", typeId)) as { panelSize: bigint | number };
    panelSize = Number(action.panelSize);
  } catch (error) {
    if (offerErrorName(error) === "InvalidValuableAction") return { blocker: { reason: "unknownAction" } };
    throw error;
  }

  const [election, max] = (await Promise.all([read(manager, VERIFIER_MANAGER_ABI, "verifierElection"), read(manager, VERIFIER_MANAGER_ABI, "MAX_CANDIDATES")])) as [Address, bigint];
  const [verifiers] = (await read(election, VERIFIER_ELECTION_ABI, "getEligibleVerifiers")) as [Address[], bigint[]];
  if (verifiers.length > Number(max)) return { blocker: { reason: "tooManyVerifiers", count: verifiers.length, max: Number(max) } };
  const excluded = new Set([...jurors, ...(participant ? [participant] : [])].map((a) => a.toLowerCase()));
  const available = verifiers.filter((verifier) => !excluded.has(verifier.toLowerCase())).length;
  if (available < panelSize) return { blocker: { reason: "fewVerifiers", needed: panelSize, available } };

  try {
    const [price, balance] = await Promise.all([
      client.getGasPrice().then((gasPrice) => quote(client, engagements, typeId, gasPrice)),
      participant ? client.getBalance({ address: participant }) : null,
    ]);
    return { blocker: null, price, balance };
  } catch (error) {
    // Each provider has its own limit, so it is asked instead of compared here
    if (offerErrorName(error) === "CallbackGasTooHigh") return { blocker: { reason: "panelTooBig", panelSize } };
    throw error;
  }
}

export type DrawAssessment =
  | { ok: true; price: bigint; payment: bigint }
  | { ok: false; reason: "lowBalance"; price: bigint; payment: bigint }
  | ({ ok: false } & DrawBlocker);

export function assessDraw(facts: DrawFacts): DrawAssessment {
  if (facts.blocker) return { ok: false, ...facts.blocker };
  const { price, balance } = facts;
  const payment = price * DRAW_MARGIN;
  return balance !== null && balance < payment ? { ok: false, reason: "lowBalance", price, payment } : { ok: true, price, payment };
}

/** The wallet cannot pay the draw and the network fee. */
export class NotEnoughBalanceError extends Error {}

export type DrawPayClient = DrawReadClient & {
  estimateMaxPriorityFeePerGas(): Promise<bigint>;
  estimateContractGas(args: never): Promise<bigint>;
};

type PaidCall = { address: Address; functionName: "submit" | "submitAppeal"; args: readonly unknown[]; typeId: bigint; account: Address };

/** Signs a call that requests a jury, with the price read at that moment. A call the contract would refuse is not sent. */
export async function payForJury<Hash>(client: DrawPayClient, write: (request: never) => Promise<Hash>, { typeId, account, ...call }: PaidCall): Promise<Hash> {
  const [gasPrice, tip, balance] = await Promise.all([client.getGasPrice(), client.estimateMaxPriorityFeePerGas(), client.getBalance({ address: account })]);
  const price = await quote(client, call.address, typeId, gasPrice);
  const withMargin = { value: price * DRAW_MARGIN, maxFeePerGas: gasPrice * DRAW_MARGIN, maxPriorityFeePerGas: tip < gasPrice ? tip : gasPrice };
  // With both limits at the same value the gas price is that one, so the quote is the price
  const exact = { value: price, maxFeePerGas: gasPrice, maxPriorityFeePerGas: gasPrice };

  // Estimating runs the call with its gas price and its payment. `simulateContract` has no gas price, so the contract
  // would ask for almost nothing and a short payment would look fine.
  const check = async (payment: typeof exact) => {
    if (balance < payment.value) throw new NotEnoughBalanceError();
    const gas = await client.estimateContractGas({ ...call, ...payment, abi: JURY_CALL_ABI, account } as never).catch((error: unknown) => {
      if (/insufficient funds|exceeds allowance|exceeds the balance/i.test(error instanceof Error ? error.message : "")) throw new NotEnoughBalanceError();
      throw error;
    });
    if (balance < payment.value + gas * payment.maxFeePerGas) throw new NotEnoughBalanceError();
    return payment;
  };
  const payment = await check(withMargin).catch((error: unknown) => {
    // Some contract wallets cannot receive the change
    if (offerErrorName(error) === "RefundFailed") return check(exact);
    throw error;
  });
  return write({ ...call, ...payment, abi: JURY_CALL_ABI } as never);
}

const DIGITS = 4;

/** An amount of the network's currency with four significant digits, rounded up so that it never shows less than it is. */
export function formatNative(amount: bigint, currency: { symbol: string; decimals: number }): string {
  const unit = 10n ** BigInt(Math.max(0, amount.toString().length - DIGITS));
  const rounded = ((amount + unit - 1n) / unit) * unit;
  const whole = 10n ** BigInt(currency.decimals);
  // Above 1,000 the decimals say nothing
  return `${formatUnits(rounded >= 1_000n * whole ? ((amount + whole - 1n) / whole) * whole : rounded, currency.decimals)} ${currency.symbol}`;
}

type JuryErrorTexts = { cancelled: string; lowBalance: string } & Record<string, string>;

/** Why requesting a jury or finishing its draw failed, from the contract's error name. */
export function juryErrorText(error: unknown, texts: JuryErrorTexts): string {
  if (error instanceof NotEnoughBalanceError) return texts.lowBalance;
  const { shortMessage, message } = error as { shortMessage?: string; message?: string };
  if (/user rejected|user denied/i.test(`${shortMessage} ${message}`)) return texts.cancelled;
  return texts[offerErrorName(error) ?? ""] ?? shortMessage ?? message ?? String(error);
}
