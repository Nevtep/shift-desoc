import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Select } from "../../../components/ui/select";

describe("form primitives (SHI-240)", () => {
  it("Input and Select carry the theme background and text explicitly, so they never depend on the cascade", () => {
    render(
      <>
        <Input aria-label="acct" />
        <Select aria-label="role">
          <option>a</option>
        </Select>
      </>
    );
    for (const el of [screen.getByLabelText("acct"), screen.getByLabelText("role")]) {
      expect(el.className).toMatch(/\bbg-background\b/);
      expect(el.className).toMatch(/\btext-foreground\b/);
      expect(el.className).toMatch(/\bborder-border\b/);
    }
  });

  it("merges a custom className and forwards native props", () => {
    render(<Input aria-label="x" className="font-mono" placeholder="0x…" disabled />);
    const input = screen.getByLabelText("x");
    expect(input.className).toMatch(/font-mono/);
    expect(input).toBeDisabled();
    expect(input).toHaveAttribute("placeholder", "0x…");
  });

  it("Field wires label, hint and error to the control with aria", () => {
    render(
      <Field label="Account" hint="Wallet address" error="Invalid address">
        {(props) => <Input {...props} />}
      </Field>
    );
    const input = screen.getByLabelText("Account");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Invalid address");
    expect(screen.getByText("Wallet address")).toBeTruthy();
  });

  it("Button defaults to type=button, supports variants and a busy state", () => {
    render(<Button busy>Save</Button>);
    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.className).toMatch(/btn-primary/);
  });
});
