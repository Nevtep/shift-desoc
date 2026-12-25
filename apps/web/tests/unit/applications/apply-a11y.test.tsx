import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MemberApplyPanel } from "../../../components/applications/member-apply-panel";

const base = {
  kind: "position" as const,
  options: [{ id: "0x" + "01".repeat(32), label: "Role A", active: true }],
  applications: [],
  wallet: "0x00000000000000000000000000000000000000a1",
  chainId: 84532,
};

describe("MemberApplyPanel accessibility", () => {
  it("links the evidence input to the error alert and marks it invalid", async () => {
    render(<MemberApplyPanel {...base} execute={vi.fn().mockRejectedValue(new Error("revert"))} />);
    fireEvent.click(screen.getByRole("button", { name: /Aplicar|Apply|Postular/ }));
    const alert = await screen.findByRole("alert");
    const input = screen.getByLabelText(/Evidencia|Evidence/);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("announces the sending state politely", async () => {
    let resolve!: (v: { txHash: string }) => void;
    const execute = vi.fn().mockReturnValue(new Promise((r) => (resolve = r)));
    render(<MemberApplyPanel {...base} execute={execute} />);
    fireEvent.change(screen.getByLabelText(/Evidencia|Evidence/), { target: { value: "ipfs://bafyevidence" } });
    fireEvent.click(screen.getByRole("button", { name: /Aplicar|Apply|Postular/ }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    resolve({ txHash: "0x1" });
  });
});
