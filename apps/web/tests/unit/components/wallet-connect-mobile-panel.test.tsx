import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { WalletConnect } from "../../../components/wallet/wallet-connect";
import { setWagmiMockState } from "../mocks/wagmiMock";
import { mockWagmiHooks, TestWrapper } from "../utils";

describe("WalletConnect connected panel on phones", () => {
  async function openPanel() {
    mockWagmiHooks({ connected: true });
    setWagmiMockState({ connected: true });
    render(<WalletConnect showAddress />, { wrapper: TestWrapper });
    await userEvent.click(await screen.findByRole("button", { name: /Wallet connected/i }));
    return screen.getByRole("menu");
  }

  it("does not force a 420 px minimum width below md (it overflowed a 393 px screen)", async () => {
    const panel = await openPanel();
    const cls = panel.className.split(/\s+/);
    expect(cls).not.toContain("min-w-[420px]");
    expect(cls).toContain("md:min-w-[420px]");
  });

  it("anchors to the header edges on phones and to the button from md up", async () => {
    const panel = await openPanel();
    expect(panel.className).toMatch(/inset-x-4/);
    expect(panel.className).toMatch(/md:inset-x-auto/);
    expect(panel.className).toMatch(/md:right-0/);
    expect(panel.parentElement?.className.split(/\s+/)).toContain("md:relative");
    expect(panel.parentElement?.className.split(/\s+/)).not.toContain("relative");
  });

  it("lets the address break instead of widening the panel", async () => {
    const panel = await openPanel();
    expect(panel.querySelector(".break-all")).not.toBeNull();
  });
});
