import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ValuableActionPendingList } from "../../../../components/valuable-actions/valuable-action-pending-list";

const MEMBER = "0x00000000000000000000000000000000000000aa";
const OTHER = "0x00000000000000000000000000000000000000bb";

function renderList(overrides: Partial<Parameters<typeof ValuableActionPendingList>[0]> = {}) {
  const onCancel = vi.fn();
  render(
    <ValuableActionPendingList
      communityId={7}
      items={[
        { actionId: 1, title: "Mine", proposalRef: "0x01", proposer: MEMBER, expiresAt: 5000 },
        { actionId: 2, title: "Theirs", proposalRef: "0x02", proposer: OTHER, expiresAt: 5000 },
        { actionId: 3, title: "Old", proposalRef: "0x03", proposer: OTHER, expiresAt: 500 },
      ]}
      isLoading={false}
      nowSeconds={1000}
      account={MEMBER}
      cancellingId={null}
      statusMessage={null}
      errorMessage={null}
      onCancel={onCancel}
      {...overrides}
    />
  );
  return onCancel;
}

describe("ValuableActionPendingList", () => {
  it("offers cancel for the proposer's own action and for expired actions only", () => {
    const onCancel = renderList();
    expect(screen.getByTestId("pending-action-1").textContent).toContain("Cancel");
    expect(screen.getByTestId("pending-action-2").textContent).not.toContain("Cancel");
    expect(screen.getByTestId("pending-action-3").textContent).toContain("Cancel");

    fireEvent.click(screen.getByTestId("pending-action-1").querySelector("button") as HTMLButtonElement);
    expect(onCancel).toHaveBeenCalledWith(1);
  });

  it("links non-expired actions to their single activation proposal and hides it once expired", () => {
    renderList();
    const link = screen.getByTestId("pending-action-1").querySelector("a") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toContain("/communities/7/governance/proposals/new");
    expect(link.getAttribute("href")).toContain("operation=activate");
    expect(link.getAttribute("href")).toContain("actionId=1");
    expect(screen.getByTestId("pending-action-3").querySelector("a")).toBeNull();
  });

  it("shows the empty state", () => {
    renderList({ items: [] });
    expect(screen.getByText("No Valuable Actions are pending activation.")).toBeTruthy();
  });
});
