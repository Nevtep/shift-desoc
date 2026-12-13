import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ValuableActionParamsForm } from "../../../components/governance/valuable-action-params-form.component";
import { VALUABLE_ACTION_FIELDS, getValuableActionFormDefaults } from "../../../lib/valuable-actions/proposal-fields";

describe("ValuableActionParamsForm", () => {
  it("renders one labeled control per struct field", () => {
    render(<ValuableActionParamsForm values={getValuableActionFormDefaults()} errors={{}} onChange={() => {}} />);
    for (const field of VALUABLE_ACTION_FIELDS) {
      expect(document.getElementById(`va-field-${field.key}`)).not.toBeNull();
    }
    expect(screen.queryByText(/params JSON/i)).toBeNull();
  });

  it("shows inline errors and reports changes", () => {
    const onChange = vi.fn();
    render(
      <ValuableActionParamsForm
        values={getValuableActionFormDefaults()}
        errors={{ titleTemplate: "required" }}
        onChange={onChange}
      />
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    fireEvent.change(document.getElementById("va-field-panelSize")!, { target: { value: "7" } });
    expect(onChange).toHaveBeenCalledWith("panelSize", "7");
  });
});
