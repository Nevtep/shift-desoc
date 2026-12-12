import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ElectionActionsPanel } from "./election-actions-panel";
import type { ElectionDto } from "../../lib/verifiers/election-actions";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);

const election = (over: Partial<ElectionDto> = {}): ElectionDto => ({
  electionId: "1", seats: 2, applyEnd: "1000", voteEnd: "2000", termDuration: "86400", termEnd: null, snapshot: "77", metadataCid: "bafyRules",
  phase: "applying", winners: [], candidates: [], voterCount: 0, ...over
});

function setup(over: Partial<React.ComponentProps<typeof ElectionActionsPanel>> = {}) {
  const execute = vi.fn().mockResolvedValue({ txHash: "0xabc" });
  render(
    <ElectionActionsPanel
      elections={[election()]}
      wallet={"0x" + "c".repeat(40)}
      authority={{ createElection: "verified" }}
      chainId={84532}
      execute={execute}
      {...over}
    />
  );
  return { execute };
}

describe("ElectionActionsPanel", () => {
  it("creates an election with windows in hours and the term in days", async () => {
    const { execute } = setup({ elections: [] });
    fireEvent.change(screen.getByLabelText("Seats"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Application window (hours)"), { target: { value: "24" } });
    fireEvent.change(screen.getByLabelText("Voting window (hours)"), { target: { value: "48" } });
    fireEvent.change(screen.getByLabelText("Term (days)"), { target: { value: "90" } });
    fireEvent.change(screen.getByLabelText("Rules CID"), { target: { value: "bafyRules" } });
    fireEvent.click(screen.getByRole("button", { name: "Open election" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "createElection", args: [3, 86_400n, 172_800n, 7_776_000n, "bafyRules"] }));
    expect(await screen.findByText(/Transaction confirmed/)).toBeInTheDocument();
  });

  it("disables creating with the authority reason when the wallet cannot call", () => {
    setup({ elections: [], authority: { createElection: "unauthorized" } });
    expect(screen.getByRole("button", { name: "Open election" })).toBeDisabled();
    expect(screen.getByText(/not authorized for this action/)).toBeInTheDocument();
  });

  it("prepares a governance proposal draft for createElection when the wallet cannot call directly", async () => {
    const prepare = vi.fn().mockReturnValue(true);
    const { execute } = setup({ elections: [], authority: { createElection: "unauthorized" }, proposal: { available: true, href: "/p", prepare } });
    fireEvent.change(screen.getByLabelText("Rules CID"), { target: { value: "bafyRules" } });
    fireEvent.click(screen.getByRole("button", { name: "Create governance proposal" }));
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    expect(prepare.mock.calls[0][0].functionName).toBe("createElection");
    expect(execute).not.toHaveBeenCalled();
    expect(await screen.findByRole("link", { name: "Open the proposal builder" })).toHaveAttribute("href", "/p");
  });

  it("lets a wallet apply with a platform CID while applications are open", async () => {
    const { execute } = setup();
    const card = screen.getByTestId("election-1");
    fireEvent.change(within(card).getByLabelText("Platform CID"), { target: { value: "bafyPlatform" } });
    fireEvent.click(within(card).getByRole("button", { name: "Apply as candidate" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "applyAsCandidate", args: [1n, "bafyPlatform"] }));
  });

  it("shows candidates and a vote button per candidate during voting, with the delegation note", async () => {
    const { execute } = setup({
      elections: [election({ phase: "voting", candidates: [{ candidate: A, platformCid: "p1", tally: "40", elected: false }, { candidate: B, platformCid: "p2", tally: "90", elected: false }] })]
    });
    const card = screen.getByTestId("election-1");
    expect(within(card).getByText(/delegate/i)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Apply as candidate" })).not.toBeInTheDocument();
    fireEvent.click(within(card).getAllByRole("button", { name: "Vote" })[1]!);
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "vote", args: [1n, B] }));
  });

  it("offers finalize to anyone once voting ended", async () => {
    const { execute } = setup({ elections: [election({ phase: "awaiting_finalize" })], authority: { createElection: "unauthorized" } });
    fireEvent.click(within(screen.getByTestId("election-1")).getByRole("button", { name: "Finalize" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "finalize", args: [1n] }));
  });

  it("shows the results of a finalized election with elected candidates marked", () => {
    setup({
      elections: [election({ phase: "finalized", winners: [A], termEnd: "9999", candidates: [{ candidate: A, platformCid: "p1", tally: "90", elected: true }, { candidate: B, platformCid: "p2", tally: "40", elected: false }] })]
    });
    const card = screen.getByTestId("election-1");
    expect(within(card).getByText(/Elected/)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Finalize" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Vote" })).not.toBeInTheDocument();
  });

  it("blocks permissionless actions without a wallet and shows readable reverts", async () => {
    const execute = vi.fn().mockRejectedValue({ shortMessage: "execution reverted: No voting power at snapshot" });
    setup({ execute, elections: [election({ phase: "voting", candidates: [{ candidate: A, platformCid: "p1", tally: "0", elected: false }] })] });
    fireEvent.click(screen.getByRole("button", { name: "Vote" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/delegate/i);
  });

  it("disables permissionless actions when no wallet is connected", () => {
    setup({ wallet: undefined, elections: [election({ phase: "awaiting_finalize" })] });
    expect(screen.getByRole("button", { name: "Finalize" })).toBeDisabled();
  });
});
