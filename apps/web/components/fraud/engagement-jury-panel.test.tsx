import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EngagementJuryPanel } from "./engagement-jury-panel";
import type { FraudReportDto, JurorDto, JurySelectionDto } from "../../lib/fraud/fraud";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);

const selection: JurySelectionDto = {
  seed: "42", weighted: true, jurorCount: 2, totalPower: "150", selectedAtBlock: "123", selectedTxHash: "0xsel", selectedAt: "2026-01-02T00:00:00.000Z"
};
const jurors: JurorDto[] = [
  { id: "1", juror: A, weight: "100", decision: "approve", decidedAt: null },
  { id: "2", juror: B, weight: "50", decision: null, decidedAt: null }
];
const report: FraudReportDto = {
  id: "0x1:0", engagementId: 7, evidenceCid: "bafyEvidence", reportedAtBlock: "130", txHash: "0xrep", reportedAt: "2026-01-03T00:00:00.000Z", resolved: false,
  offenders: [{ address: A, status: "BANNED" }, { address: B, status: "ACTIVE" }]
};

const allowed = { reportFraud: "verified" } as const;
const denied = { reportFraud: "unauthorized" } as const;

function setup(overrides: Partial<React.ComponentProps<typeof EngagementJuryPanel>> = {}) {
  const execute = vi.fn().mockResolvedValue({ txHash: "0xabc" });
  render(
    <EngagementJuryPanel
      engagementId={7}
      selection={selection}
      jurors={jurors}
      reports={[report]}
      authority={allowed}
      chainId={84532}
      execute={execute}
      {...overrides}
    />
  );
  return { execute };
}

describe("EngagementJuryPanel", () => {
  it("shows the selection block, seed, mode and total power", () => {
    setup();
    expect(screen.getByText(/Block 123/)).toBeInTheDocument();
    expect(screen.getByText(/Random number 42/)).toBeInTheDocument();
    expect(screen.getByText(/Weighted/)).toBeInTheDocument();
    expect(screen.getByText(/Total power 150/)).toBeInTheDocument();
  });

  it("says plainly when no selection was indexed", () => {
    setup({ selection: null, jurors: [], reports: [] });
    expect(screen.getByText("No juror selection has been indexed for this engagement yet.")).toBeInTheDocument();
    expect(screen.getByText("No fraud reports for this engagement.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Report fraud" })).not.toBeInTheDocument();
  });

  it("lists fraud reports with offender statuses and resolution", () => {
    setup();
    const item = screen.getByTestId("fraud-report-0x1:0");
    expect(within(item).getByText(/bafyEvidence/)).toBeInTheDocument();
    expect(within(item).getByText(/Banned/)).toBeInTheDocument();
    expect(within(item).getByText(/Active/)).toBeInTheDocument();
    expect(within(item).getByText(/· Open/)).toBeInTheDocument();
  });

  it("reports fraud for the selected jurors only", async () => {
    const { execute } = setup();
    fireEvent.click(screen.getByLabelText(new RegExp(B.slice(0, 8))));
    fireEvent.change(screen.getByLabelText("Evidence CID"), { target: { value: "bafyNew" } });
    fireEvent.click(screen.getByRole("button", { name: "Report fraud" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "reportFraud", args: [7n, [B], "bafyNew"] }));
    expect(await screen.findByText(/Transaction confirmed/)).toBeInTheDocument();
  });

  it("asks for an offender and evidence before sending", async () => {
    const { execute } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Report fraud" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/offender/i);
    expect(execute).not.toHaveBeenCalled();
  });

  it("disables the form with the authority reason when the wallet cannot call", () => {
    setup({ authority: denied });
    expect(screen.getByRole("button", { name: "Report fraud" })).toBeDisabled();
    expect(screen.getByText(/not authorized for this action/)).toBeInTheDocument();
  });

  it("prepares a governance proposal instead of executing when the wallet cannot call directly", async () => {
    const prepare = vi.fn().mockReturnValue(true);
    const { execute } = setup({ authority: denied, proposal: { available: true, href: "/p", prepare } });
    fireEvent.click(screen.getByLabelText(new RegExp(A.slice(0, 8))));
    fireEvent.change(screen.getByLabelText("Evidence CID"), { target: { value: "bafyNew" } });
    fireEvent.click(screen.getByRole("button", { name: "Create governance proposal" }));
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    expect(prepare.mock.calls[0][0]).toEqual({ functionName: "reportFraud", args: [7n, [A], "bafyNew"] });
    expect(execute).not.toHaveBeenCalled();
    expect(await screen.findByRole("link", { name: "Open the proposal builder" })).toBeInTheDocument();
  });
});
