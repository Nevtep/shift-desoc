import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DeployConfigForm } from "../../../../components/home/deploy-config-form";
import { createDefaultDeploymentConfig } from "../../../../lib/deploy/config";

describe("deploy config form (SHI-303)", () => {
  it("has no editable treasury vault input: the deploy creates the treasury Safe", () => {
    render(<DeployConfigForm value={createDefaultDeploymentConfig()} validationErrors={[]} onChange={() => undefined} />);

    expect(screen.getByRole("textbox", { name: /Community name/i })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /Treasury vault/i })).not.toBeInTheDocument();
  });
});
