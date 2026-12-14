import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CredentialApplicationsQueue } from "./credential-applications-queue";
import { courseIdFromLabel } from "../../lib/credentials/credentials";

const COURSE = courseIdFromLabel("solidity-101");
const apps = [
  { appId: "4", applicant: "0x" + "a".repeat(40), courseId: COURSE, status: "pending" as const },
  { appId: "3", applicant: "0x" + "b".repeat(40), courseId: COURSE, status: "approved" as const }
];

function setup(over: Partial<React.ComponentProps<typeof CredentialApplicationsQueue>> = {}) {
  const execute = vi.fn().mockResolvedValue({ txHash: "0xabc" });
  render(<CredentialApplicationsQueue applications={apps} authority={{ approveApplication: "verified" }} chainId={84532} execute={execute} {...over} />);
  return { execute };
}

describe("CredentialApplicationsQueue", () => {
  it("shows only pending applications", () => {
    setup();
    expect(screen.getByTestId("credential-application-4")).toBeInTheDocument();
    expect(screen.queryByTestId("credential-application-3")).not.toBeInTheDocument();
  });

  it("never lists rejected or withdrawn applications as pending", () => {
    setup({ applications: [...apps, { appId: "7", applicant: "0x" + "c".repeat(40), courseId: COURSE, status: "rejected" as const }, { appId: "8", applicant: "0x" + "d".repeat(40), courseId: COURSE, status: "withdrawn" as const }] });
    expect(screen.queryByTestId("credential-application-7")).not.toBeInTheDocument();
    expect(screen.queryByTestId("credential-application-8")).not.toBeInTheDocument();
    expect(screen.getByTestId("credential-application-4")).toBeInTheDocument();
  });

  it("says plainly when the queue is empty", () => {
    setup({ applications: [apps[1]!] });
    expect(screen.getByText("No pending credential applications.")).toBeInTheDocument();
  });

  it("approves directly with approveApplication(appId)", async () => {
    const { execute } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith({ functionName: "approveApplication", args: [4n] }));
    expect(await screen.findByText(/Transaction confirmed/)).toBeInTheDocument();
  });

  it("disables approval with the authority reason when the wallet cannot call", () => {
    setup({ authority: { approveApplication: "unauthorized" } });
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByText(/not authorized for this action/)).toBeInTheDocument();
  });

  it("prepares a governance proposal draft when the wallet cannot call directly", async () => {
    const prepare = vi.fn().mockReturnValue(true);
    const { execute } = setup({ authority: { approveApplication: "unauthorized" }, proposal: { available: true, href: "/p", prepare } });
    fireEvent.click(screen.getByRole("button", { name: "Create governance proposal" }));
    await waitFor(() => expect(prepare).toHaveBeenCalledWith({ functionName: "approveApplication", args: [4n] }, expect.stringContaining("#4")));
    expect(execute).not.toHaveBeenCalled();
    expect(await screen.findByRole("link", { name: "Open the proposal builder" })).toHaveAttribute("href", "/p");
  });
});
