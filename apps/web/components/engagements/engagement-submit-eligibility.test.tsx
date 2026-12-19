import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SubmitEligibilityNotice } from "./engagement-submit-eligibility";

describe("SubmitEligibilityNotice", () => {
  it("renders nothing when eligible or unknown", () => {
    const { container, rerender } = render(<SubmitEligibilityNotice eligibility={{ ok: true }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<SubmitEligibilityNotice eligibility={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("explains the cooldown", () => {
    render(<SubmitEligibilityNotice eligibility={{ ok: false, reason: "cooldown", until: 4102444800n }} />);
    expect(screen.getByRole("status")).toHaveTextContent(/in cooldown for this action until/i);
  });

  it("explains the concurrent limit", () => {
    render(<SubmitEligibilityNotice eligibility={{ ok: false, reason: "concurrent", active: 2n, max: 2n }} />);
    expect(screen.getByRole("status")).toHaveTextContent(/2 of 2 allowed pending engagements/i);
  });
});
