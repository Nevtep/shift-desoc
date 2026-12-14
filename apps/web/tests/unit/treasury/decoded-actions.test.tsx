import { render, screen } from "@testing-library/react";
import { enc } from "./helpers";
import { describe, expect, it } from "vitest";
import { getAddress } from "viem";

import isafe from "../../../abis/ISafe.json" assert { type: "json" };
import adapterAbi from "../../../abis/TreasuryAdapter.json" assert { type: "json" };
import { DecodedTreasuryActions } from "../../../components/treasury/decoded-treasury-actions";
import { buildPayActions } from "../../../lib/treasury/spend-builder";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const ALICE = getAddress("0x00000000000000000000000000000000000000d1");
const reader = {
  async buildSafeExecTx(to: `0x${string}`, value: bigint, data: `0x${string}`) {
    return { target: SAFE, value: 0n, data: enc({ abi: isafe.abi as never, functionName: "execTransaction", args: [to, value, data, 0, 0n, 0n, 0n, "0x0000000000000000000000000000000000000000", "0x0000000000000000000000000000000000000000", "0x"] }) };
  },
};
const ctx = { safe: SAFE, adapter: ADAPTER };

describe("DecodedTreasuryActions", () => {
  it("shows decoded actions instead of raw calldata", async () => {
    const actions = await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 1234n }], newDestinations: [ALICE] });
    render(<DecodedTreasuryActions locale="en" actions={actions} ctx={ctx} window={{ kind: "off" }} executedHref={null} />);
    expect(screen.getByText(`Allow destination ${ALICE}`)).toBeTruthy();
    expect(screen.getByText(`Pay 1234 of ${USDC} to ${ALICE}`)).toBeTruthy();
    expect(screen.queryByText(/execTransaction|0x[0-9a-f]{64,}/)).toBeNull();
  });

  it("shows resulting window usage only when the window is active", async () => {
    const actions = await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 100n }] });
    const active = { kind: "active", started: true, expired: false, spent: 200n, cap: 500n, remaining: 300n, percentUsed: 40, startedAt: 1, resetAt: 9 } as const;
    const { rerender } = render(<DecodedTreasuryActions locale="en" actions={actions} ctx={ctx} window={active} windowToken={USDC} executedHref={null} />);
    expect(screen.getByText("Resulting window usage: 300 of 500")).toBeTruthy();
    rerender(<DecodedTreasuryActions locale="en" actions={actions} ctx={ctx} window={{ kind: "off" }} executedHref={null} />);
    expect(screen.queryByText(/Resulting window usage/)).toBeNull();
  });

  it("projects only the outflows of the window's own token", async () => {
    const OTHER = getAddress("0x00000000000000000000000000000000000000c2");
    const a = await buildPayActions(reader, { adapter: ADAPTER, token: OTHER, rows: [{ to: ALICE, amount: 400n }] });
    const b = await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 100n }] });
    const active = { kind: "active", started: true, expired: false, spent: 200n, cap: 500n, remaining: 300n, percentUsed: 40, startedAt: 1, resetAt: 9 } as const;
    render(<DecodedTreasuryActions locale="en" actions={[...a, ...b]} ctx={ctx} window={active} windowToken={USDC} executedHref={null} />);
    const lines = screen.getAllByText(/Resulting window usage/);
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toBe("Resulting window usage: 300 of 500");
  });

  it("links to the executed spend after execution", async () => {
    const actions = await buildPayActions(reader, { adapter: ADAPTER, token: USDC, rows: [{ to: ALICE, amount: 100n }] });
    render(<DecodedTreasuryActions locale="es" actions={actions} ctx={ctx} window={{ kind: "off" }} executedHref="https://sepolia.basescan.org/tx/0xabc" />);
    expect(screen.getByRole("link", { name: "Ver el gasto ejecutado" }).getAttribute("href")).toBe("https://sepolia.basescan.org/tx/0xabc");
  });

  it("labels what it cannot decode as unrecognized, never raw guesses", () => {
    render(<DecodedTreasuryActions locale="en" actions={[{ target: ALICE, data: "0xdeadbeef" }]} ctx={ctx} window={{ kind: "off" }} executedHref={null} />);
    expect(screen.getByText(`Unrecognized action on ${ALICE}`)).toBeTruthy();
  });

  it("decodes setDestinationAllowed(false) as a block", () => {
    render(
      <DecodedTreasuryActions
        locale="en"
        actions={[{ target: ADAPTER, data: enc({ abi: adapterAbi.abi as never, functionName: "setDestinationAllowed", args: [ALICE, false] }) }]}
        ctx={ctx}
        window={{ kind: "off" }}
        executedHref={null}
      />
    );
    expect(screen.getByText(`Block destination ${ALICE}`)).toBeTruthy();
  });
});
