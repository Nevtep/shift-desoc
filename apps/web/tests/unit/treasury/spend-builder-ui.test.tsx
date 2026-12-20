import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { enc } from "./helpers";
import { describe, expect, it, vi } from "vitest";
import { getAddress, stringToHex } from "viem";

import isafe from "../../../abis/ISafe.json" assert { type: "json" };
import { SpendBuilder, type SpendBuilderProps } from "../../../components/treasury/spend-builder";
import type { PreflightChain } from "../../../lib/treasury/preflight";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const ALICE = getAddress("0x00000000000000000000000000000000000000d1");
const reason = (s: string) => stringToHex(s, { size: 32 });

const reader = {
  async buildSafeExecTx(to: `0x${string}`, value: bigint, data: `0x${string}`) {
    return {
      target: SAFE,
      value: 0n,
      data: enc({ abi: isafe.abi as never, functionName: "execTransaction", args: [to, value, data, 0, 0n, 0n, 0n, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", "0x"] }),
    };
  },
};

function chain(over: Partial<PreflightChain> = {}): PreflightChain {
  return {
    isSafeTxAllowed: vi.fn(async () => ({ ok: true, reason: reason("OK") })),
    capBps: vi.fn(async () => 0),
    maxSpendPerTx: vi.fn(async () => 0n),
    windowStatus: vi.fn(async () => ({ active: false, windowStart: 0n, windowCap: 0n, windowSpent: 0n })),
    isPaused: vi.fn(async () => false),
    balanceOf: vi.fn(async () => 1_000_000_000_000n),
    ...over,
  };
}

function setup(over: Partial<SpendBuilderProps> = {}) {
  const persist = vi.fn(() => true);
  const props: SpendBuilderProps = {
    communityId: 7,
    locale: "en",
    context: { safe: SAFE, adapter: ADAPTER, usdc: USDC },
    reader,
    chain: chain(),
    canCreate: { allowed: true, reason: null },
    now: 2000,
    windowSeconds: 3600,
    persist,
    composerHref: "/communities/7/governance/proposals/new?template=treasury_spend",
    ...over,
  };
  render(<SpendBuilder {...props} />);
  return { persist, props };
}

function fillPay(token = USDC, to = ALICE, amount = "100") {
  fireEvent.change(screen.getByLabelText("Token (address)"), { target: { value: token } });
  fireEvent.change(screen.getByLabelText("Recipient (address) 1"), { target: { value: to } });
  fireEvent.change(screen.getByLabelText("Amount (base units) 1"), { target: { value: amount } });
}

const createButton = () => screen.getByRole("button", { name: "Create proposal" }) as HTMLButtonElement;

describe("SpendBuilder", () => {
  it("starts with Create disabled and says why", () => {
    setup();
    expect(createButton().disabled).toBe(true);
    expect(screen.getByText("Run the pre-flight check before creating the proposal.")).toBeTruthy();
  });

  it("checks, shows the row as allowed with limits off, then creates a draft with the ordered actions", async () => {
    const { persist } = setup();
    fillPay();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getAllByText("Allowed").length).toBeGreaterThan(0));
    expect(screen.getByText("No per-transaction cap")).toBeTruthy();
    expect(screen.getByText("No window limit")).toBeTruthy();
    expect(screen.getByText(/Re-checked at execution/)).toBeTruthy();
    expect(createButton().disabled).toBe(false);
    fireEvent.click(createButton());
    expect(persist).toHaveBeenCalledTimes(1);
    const [communityId, actions] = persist.mock.calls[0] as unknown as [number, Array<{ kind: string }>];
    expect(communityId).toBe(7);
    expect(actions.map((a) => a.kind)).toEqual(["spend"]);
    expect(screen.getByRole("link", { name: "Open the composer" }).getAttribute("href")).toContain("treasury_spend");
  });

  it("blocks creation and shows the human reason when a row is rejected", async () => {
    setup({ chain: chain({ isSafeTxAllowed: vi.fn(async () => ({ ok: false, reason: reason("TOKEN_NOT_ALLOWED") })) }) });
    fillPay();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getByText("The token is not allowed")).toBeTruthy());
    expect(screen.getByText("Blocked")).toBeTruthy();
    expect(createButton().disabled).toBe(true);
    expect(screen.getByText("At least one row fails the check; fix it first.")).toBeTruthy();
  });

  it("shows the per-tx cap and window remaining only when active", async () => {
    setup({
      chain: chain({
        capBps: vi.fn(async () => 1000),
        maxSpendPerTx: vi.fn(async () => 5000n),
        windowStatus: vi.fn(async () => ({ active: true, windowStart: 1000n, windowCap: 900n, windowSpent: 300n })),
      }),
    });
    fillPay();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getByText("Per-transaction cap: 5000")).toBeTruthy());
    expect(screen.getByText("Window remaining: 600")).toBeTruthy();
  });

  it("invalidates the check when the form changes", async () => {
    setup();
    fillPay();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(createButton().disabled).toBe(false));
    fireEvent.change(screen.getByLabelText("Amount (base units) 1"), { target: { value: "101" } });
    expect(createButton().disabled).toBe(true);
  });

  it("pay to a NEW destination batches the allowlist action first and checks as if it already ran", async () => {
    const { persist } = setup({ chain: chain({ isSafeTxAllowed: vi.fn(async () => ({ ok: false, reason: reason("DEST_NOT_ALLOWED") })) }) });
    fireEvent.change(screen.getByLabelText("Template"), { target: { value: "payNew" } });
    expect(screen.getByText(/Two ordered actions/)).toBeTruthy();
    fillPay();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getByText("Checked as if the destination were already allowed.")).toBeTruthy());
    fireEvent.click(createButton());
    const [, actions] = persist.mock.calls[0] as unknown as [number, Array<{ kind: string }>];
    expect(actions.map((a) => a.kind)).toEqual(["allowDestination", "spend"]);
  });

  it("limits recipients to 20", () => {
    setup();
    for (let i = 0; i < 25; i++) {
      const add = screen.getByRole("button", { name: "Add recipient" });
      if ((add as HTMLButtonElement).disabled) break;
      fireEvent.click(add);
    }
    expect(screen.getAllByLabelText(/^Recipient \(address\) \d+$/)).toHaveLength(20);
    expect((screen.getByRole("button", { name: "Add recipient" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("At most 20 recipients per proposal.")).toBeTruthy();
  });

  it("off-ramp template prefills USDC and explains it is a normal payment executed by the timelock", () => {
    setup();
    fireEvent.change(screen.getByLabelText("Template"), { target: { value: "offramp" } });
    expect((screen.getByLabelText("Token (address)") as HTMLInputElement).value).toBe(USDC);
    expect(screen.getByText(/executed by the timelock through the Safe/)).toBeTruthy();
  });

  it("explains why Create is disabled when no wallet is connected", async () => {
    setup({ canCreate: { allowed: false, reason: "noWallet" } });
    fillPay();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getAllByText("Allowed").length).toBeGreaterThan(0));
    expect(createButton().disabled).toBe(true);
    expect(screen.getByText("Connect a wallet to create the proposal.")).toBeTruthy();
  });

  it("shows a readable error for invalid input instead of calling the chain", async () => {
    const c = chain();
    setup({ chain: c });
    fireEvent.change(screen.getByLabelText("Token (address)"), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/address/));
    expect(c.isSafeTxAllowed).not.toHaveBeenCalled();
  });

  it("renders in Spanish", () => {
    setup({ locale: "es" });
    expect(screen.getByText("Proponer un pago desde la Safe")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Comprobar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Crear propuesta" })).toBeTruthy();
  });

  it("disables the inputs while a check is in flight and drops a stale result", async () => {
    let release: (v: { target: `0x${string}`; value: bigint; data: `0x${string}` }) => void = () => undefined;
    const slow = {
      buildSafeExecTx: vi.fn(
        () => new Promise<{ target: `0x${string}`; value: bigint; data: `0x${string}` }>((resolve) => { release = resolve; })
      ),
    };
    const { persist } = setup({ reader: slow as never });
    fillPay();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect((screen.getByLabelText("Token (address)") as HTMLInputElement).disabled).toBe(true));
    expect((screen.getByLabelText("Amount (base units) 1") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("combobox") as HTMLSelectElement).disabled).toBe(true);
    release({ target: SAFE, value: 0n, data: "0x1234" });
    await waitFor(() => expect(screen.getAllByText("Allowed").length).toBeGreaterThan(0));
    expect(persist).not.toHaveBeenCalled();
  });

  it("shows a localized message, never a raw revert, when assembling fails unexpectedly", async () => {
    const boom = { buildSafeExecTx: vi.fn(async () => { throw new Error("The contract function \"buildSafeExecTx\" reverted with 0xdeadbeef"); }) };
    setup({ reader: boom as never });
    fillPay();
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("The treasury action could not be assembled. Check the inputs and try again."));
    expect(document.body.textContent).not.toContain("0xdeadbeef");
  });

  it("localizes form validation errors", async () => {
    setup({ locale: "es" });
    fireEvent.change(screen.getByLabelText("Token (address)"), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Comprobar" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Token: se esperaba una dirección 0x"));
  });
});
