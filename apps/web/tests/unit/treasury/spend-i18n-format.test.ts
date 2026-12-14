import { getAddress } from "viem";
import { describe, expect, it } from "vitest";

import { getTreasurySpendI18n } from "../../../lib/i18n-treasury-spend";
import { buildLimitsProposalAction } from "../../../lib/treasury/emergency";
import { TreasuryFormError, formErrorText } from "../../../lib/treasury/errors";
import { createSafeWrapReader } from "../../../lib/treasury/chain-readers";
import { assembleSpend, emptySpendForm, type SpendContext } from "../../../lib/treasury/spend-form";
import { buildPayActions } from "../../../lib/treasury/spend-builder";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const TIMELOCK = getAddress("0x00000000000000000000000000000000000000a4");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const ALICE = getAddress("0x00000000000000000000000000000000000000d1");
const PC = getAddress("0x00000000000000000000000000000000000000e1");

const reader = createSafeWrapReader({ safe: SAFE, timelock: TIMELOCK });
const es = getTreasurySpendI18n("es");

describe("summaries come from i18n and show token decimals", () => {
  it("formats the pay summary with decimals/symbol and the active locale", async () => {
    const ctx: SpendContext = {
      safe: SAFE,
      adapter: ADAPTER,
      summaries: es.summaries,
      tokenMeta: async () => ({ decimals: 6, symbol: "USDC" }),
    };
    const form = { ...emptySpendForm("pay", ctx), token: USDC, rows: [{ to: ALICE, amount: "1500000" }] };
    const { actions } = await assembleSpend(reader, form, ctx);
    expect(actions[0].summary).toBe(`Pagar 1.5 USDC a ${ALICE}`);
  });

  it("falls back to raw base units (never guessed) when the token metadata is unknown", async () => {
    const [a] = await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 7n }] });
    expect(a.summary).toBe(`Pay 7 to ${ALICE}`);
  });

  it("limits summaries use the locale templates", () => {
    const a = buildLimitsProposalAction({ kind: "windowBps", communityId: 1, paramController: PC, value: 0n, summaries: es.summaries });
    expect(a.summary).toBe("Apagar el tope de ventana (bps del saldo)");
  });

  it("window length 0 restores the 30-day default instead of turning anything off (TreasuryPolicyGuard._windowSeconds)", () => {
    const a = buildLimitsProposalAction({ kind: "windowSeconds", communityId: 1, paramController: PC, value: 0n, summaries: es.summaries });
    expect(a.summary).toBe("Restaurar la duración de la ventana (segundos) a su valor por defecto (30 días)");
    const en = buildLimitsProposalAction({ kind: "windowSeconds", communityId: 1, paramController: PC, value: 0n });
    expect(en.summary).toBe("Restore the window length (seconds) to its default (30 days)");
    expect(en.summary).not.toMatch(/off/i);
    const set = buildLimitsProposalAction({ kind: "windowSeconds", communityId: 1, paramController: PC, value: 3600n });
    expect(set.summary).toBe("Set the window length (seconds) to 3600");
  });
});

describe("TreasuryFormError", () => {
  it("is mapped to the active locale and carries an English fallback message", () => {
    const e = new TreasuryFormError("addressExpected", { field: "recipient", n: 2 });
    expect(e.message).toBe("Recipient 2: expected a 0x address");
    expect(formErrorText(e, es)).toBe("Destinatario 2: se esperaba una dirección 0x");
  });
  it("assembleSpend throws typed errors", async () => {
    const ctx: SpendContext = { safe: SAFE, adapter: ADAPTER };
    const form = { ...emptySpendForm("pay", ctx), token: "nope", rows: [{ to: ALICE, amount: "1" }] };
    await expect(assembleSpend(reader, form, ctx)).rejects.toBeInstanceOf(TreasuryFormError);
  });
  it("an unexpected error is never shown raw", () => {
    expect(formErrorText(new Error("execution reverted: 0xdeadbeef"), es)).toBe(es.builder.errors.wrapFailed);
  });
});
