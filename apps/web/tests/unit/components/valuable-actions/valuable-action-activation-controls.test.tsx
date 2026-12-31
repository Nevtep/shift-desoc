import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ValuableActionActivationControls } from "../../../../components/valuable-actions/valuable-action-activation-controls";

describe("valuable action activation controls", () => {
  it("disables direct toggle for governance-required mode", () => {
    const onToggle = vi.fn();
    render(<ValuableActionActivationControls communityId={1} isActive={false} mode="governance_required" onToggle={onToggle} />);

    const button = screen.getByRole("button", { name: /Activate/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(0);
  });
});
