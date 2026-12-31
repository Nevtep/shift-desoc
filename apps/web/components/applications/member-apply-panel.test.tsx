import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MemberApplyPanel } from "./member-apply-panel";
import { courseIdFromLabel } from "../../lib/credentials/credentials";

const WALLET = "0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa";
const COURSE = courseIdFromLabel("solidity-101");
const options = [
  { id: COURSE, label: "solidity-101", active: true },
  { id: courseIdFromLabel("closed-course"), label: "closed-course", active: false }
];

function setup(over: Partial<React.ComponentProps<typeof MemberApplyPanel>> = {}) {
  const execute = vi.fn().mockResolvedValue({ txHash: "0xabc" });
  render(
    <MemberApplyPanel
      kind="credential"
      options={options}
      applications={[
        { appId: "2", applicant: WALLET, optionId: COURSE, status: "pending" },
        { appId: "1", applicant: WALLET, optionId: COURSE, status: "approved" },
        { appId: "9", applicant: "0x" + "b".repeat(40), optionId: COURSE, status: "pending" }
      ]}
      wallet={WALLET}
      chainId={84532}
      execute={execute}
      {...over}
    />
  );
  return { execute };
}

describe("MemberApplyPanel", () => {
  it("lists only active options and only my applications with their status", () => {
    setup();
    expect(screen.queryByRole("option", { name: "closed-course" })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "solidity-101" })).toBeInTheDocument();
    const mine = screen.getByTestId("my-applications");
    expect(within(mine).getAllByRole("listitem")).toHaveLength(2);
    expect(within(mine).getByText(/#2/)).toHaveTextContent("Pending");
    expect(within(mine).getByText(/#1/)).toHaveTextContent("Approved");
  });

  it("applies with the chosen option and evidence", async () => {
    const { execute } = setup();
    fireEvent.change(screen.getByLabelText("Evidence (IPFS CID or link)"), { target: { value: "ipfs://bafyEvidence" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    expect(execute.mock.calls[0][0]).toMatchObject({ functionName: "applyForCredential" });
    expect(execute.mock.calls[0][0].args[0]).toBe(COURSE);
    expect(await screen.findByText(/Transaction confirmed/)).toBeInTheDocument();
  });

  it("uses applyForPosition for the position kind", async () => {
    const { execute } = setup({ kind: "position" });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    expect(execute.mock.calls[0][0].functionName).toBe("applyForPosition");
  });

  it("asks to connect a wallet and blocks applying without one", () => {
    setup({ wallet: undefined });
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(screen.getByText("Connect a wallet to apply.")).toBeInTheDocument();
  });

  it("shows a readable reason when the contract reverts", async () => {
    const execute = vi.fn().mockRejectedValue({ shortMessage: "execution reverted: Application already pending" });
    setup({ execute });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/already pending/i);
  });

  it("explains when nothing is open for applications", () => {
    setup({ options: [options[1]!] });
    expect(screen.getByText("Nothing is open for applications right now.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  });
});
