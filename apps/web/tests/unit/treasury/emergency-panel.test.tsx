import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";

import { EmergencyPanel, type EmergencyPanelProps } from "../../../components/treasury/emergency-panel";

const GUARD = getAddress("0x00000000000000000000000000000000000000a3");
const PC = getAddress("0x00000000000000000000000000000000000000e1");
const ADAPTER = getAddress("0x00000000000000000000000000000000000000a2");
const NOW = 10_000;
const idle = { paused: false, pausedUntil: 0, repauseAvailableAt: 0 };

function setup(over: Partial<EmergencyPanelProps> = {}) {
  const persist = { guardCall: vi.fn(() => true), moduleCall: vi.fn(() => true) };
  const onPause = vi.fn(async () => "0xabc");
  const props: EmergencyPanelProps = {
    communityId: 7,
    locale: "en",
    authority: { canPause: false, isAdmin: false },
    pause: idle,
    now: NOW,
    guard: GUARD,
    adapter: ADAPTER,
    paramController: PC,
    tokens: [],
    adminOp: null,
    onPause,
    persist,
    guardiansHref: "/communities/7/roles",
    ...over,
  };
  const view = render(<EmergencyPanel {...props} />);
  return { ...view, persist, onPause };
}

describe("EmergencyPanel", () => {
  it("renders nothing for a member", () => {
    const { container } = setup();
    expect(container.textContent).toBe("");
  });

  it("renders nothing while roles are unknown (fail closed)", () => {
    const { container } = setup({ authority: { canPause: null, isAdmin: null } });
    expect(container.textContent).toBe("");
  });

  it("guardian: can pause, sees no unpause or limits helper", () => {
    const { onPause } = setup({ authority: { canPause: true, isAdmin: false } });
    const pause = screen.getByRole("button", { name: "Pause treasury" });
    expect((pause as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(pause);
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /Resume/ })).toBeNull();
    expect(screen.queryByText("Limits helper")).toBeNull();
  });

  it("explains in text why pause is disabled during the cooldown, with a countdown", () => {
    setup({ authority: { canPause: true, isAdmin: false }, pause: { paused: false, pausedUntil: NOW - 1, repauseAvailableAt: NOW + 3700 } });
    expect((screen.getByRole("button", { name: "Pause treasury" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Wait for the cooldown between pauses.")).toBeTruthy();
    expect(screen.getByText(/Next pause available in 1h 01m/)).toBeTruthy();
  });

  it("shows the pause state with pausedUntil and remaining time", () => {
    setup({ authority: { canPause: true, isAdmin: false }, pause: { paused: true, pausedUntil: NOW + 600, repauseAvailableAt: NOW + 5000 } });
    expect(screen.getByText(/Paused until/)).toBeTruthy();
    expect(screen.getByText("10m 00s left")).toBeTruthy();
  });

  it("ADMIN: resume is disabled with a reason while running, enabled while paused and opens the composer draft with unpause()", () => {
    const first = setup({ authority: { canPause: false, isAdmin: true } });
    expect((screen.getByRole("button", { name: "Resume (proposal)" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("The treasury can only be resumed while it is paused.")).toBeTruthy();
    first.unmount();

    const { persist } = setup({ authority: { canPause: false, isAdmin: true }, pause: { paused: true, pausedUntil: NOW + 600, repauseAvailableAt: NOW + 5000 } });
    fireEvent.click(screen.getByRole("button", { name: "Resume (proposal)" }));
    expect(persist.guardCall).toHaveBeenCalledWith(expect.objectContaining({ functionName: "unpause", args: [] }));
    expect(screen.getByRole("link", { name: "Open the proposal composer" }).getAttribute("href")).toBe("/communities/7/governance/proposals/new?template=module_call");
  });

  it("ADMIN: announces a guard-replacement operation by hash and shows its ETA countdown", () => {
    const { persist } = setup({
      authority: { canPause: false, isAdmin: true },
      adminOp: { hash: `0x${"11".repeat(32)}`, status: { kind: "waiting", remaining: 90 } },
    });
    expect(screen.getByText("ETA in 1m 30s")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Operation hash (bytes32)"), { target: { value: `0x${"22".repeat(32)}` } });
    fireEvent.click(screen.getByRole("button", { name: "Announce (proposal)" }));
    expect(persist.guardCall).toHaveBeenCalledWith(expect.objectContaining({ functionName: "announceAdminOp", args: [`0x${"22".repeat(32)}`] }));
    expect(screen.getByRole("link", { name: "Open the proposal composer" }).getAttribute("href")).toContain("template=module_call");
  });

  it("ADMIN: rejects an invalid operation hash with a message instead of saving", () => {
    const { persist } = setup({ authority: { canPause: false, isAdmin: true } });
    fireEvent.change(screen.getByLabelText("Operation hash (bytes32)"), { target: { value: "0x12" } });
    fireEvent.click(screen.getByRole("button", { name: "Announce (proposal)" }));
    expect(persist.guardCall).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/32 bytes/);
  });

  it("ADMIN: the limits helper prepares a ParamController proposal and says off is the default", () => {
    const { persist } = setup({ authority: { canPause: false, isAdmin: true } });
    expect(screen.getByText(/off by default/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Window cap (bps of the balance)"), { target: { value: "2500" } });
    fireEvent.click(screen.getByRole("button", { name: "Prepare proposal: Window cap (bps of the balance)" }));
    expect(persist.moduleCall).toHaveBeenCalledWith(expect.objectContaining({ targetId: "paramController", functionName: "setUint256" }));
    expect(screen.getByRole("link", { name: "Open the proposal composer" }).getAttribute("href")).toContain("template=module_call");
  });

  it("does not offer the composer link when the draft could not be saved", () => {
    const persist = { guardCall: vi.fn(() => false), moduleCall: vi.fn(() => false) };
    setup({ authority: { canPause: false, isAdmin: true }, persist });
    fireEvent.change(screen.getByLabelText("Window cap (bps of the balance)"), { target: { value: "2500" } });
    fireEvent.click(screen.getByRole("button", { name: "Prepare proposal: Window cap (bps of the balance)" }));
    expect(screen.queryByRole("link", { name: "Open the proposal composer" })).toBeNull();
  });

  it("links to the guardian role proposal shortcut", () => {
    setup({ authority: { canPause: false, isAdmin: true } });
    expect(screen.getByRole("link", { name: "Propose a guardian change" }).getAttribute("href")).toBe("/communities/7/roles");
  });

  it("renders in Spanish", () => {
    setup({ locale: "es", authority: { canPause: true, isAdmin: false } });
    expect(screen.getByRole("button", { name: "Pausar tesorería" })).toBeTruthy();
    expect(screen.getByText("Panel de emergencia")).toBeTruthy();
  });

  it("shows the state as unavailable and disables pause when the pause read failed (never 'running')", () => {
    setup({ authority: { canPause: true, isAdmin: false }, pause: { paused: null, pausedUntil: null, repauseAvailableAt: null } });
    expect(screen.queryByText("Active")).toBeNull();
    expect(screen.getByText(/Unavailable/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Pause treasury" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("The pause state could not be read.")).toBeTruthy();
  });

  it("localizes the limits token label and the validation errors", () => {
    setup({ locale: "es", authority: { canPause: false, isAdmin: true } });
    expect(screen.getAllByText("Token").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Preparar propuesta: Tope de ventana absoluto por token" }));
    expect(screen.getByRole("alert").textContent).toBe("Token: se esperaba una dirección 0x");
  });
});
