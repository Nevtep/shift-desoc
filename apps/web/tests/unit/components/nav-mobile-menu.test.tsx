import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { NavMobileMenu } from "../../../components/layout/nav-mobile-menu";

describe("NavMobileMenu (hamburger menu for phones)", () => {
  it("starts closed, with an accessible toggle button and no links in the page", () => {
    render(<NavMobileMenu />);
    const toggle = screen.getByRole("button", { name: /open menu|abrir menu/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: /Marketplace/i })).not.toBeInTheDocument();
  });

  it("opens to show every top-level link and the governance links in one flat list", () => {
    render(<NavMobileMenu />);
    fireEvent.click(screen.getByRole("button", { name: /open menu|abrir menu/i }));

    expect(screen.getByRole("button", { name: /close menu|cerrar menu/i })).toHaveAttribute("aria-expanded", "true");
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([
      "/communities",
      "/requests",
      "/drafts",
      "/governance/proposals",
      "/engagements",
      "/marketplace",
      "/profile"
    ]);
  });

  it("closes when a link is chosen", () => {
    render(<NavMobileMenu />);
    fireEvent.click(screen.getByRole("button", { name: /open menu|abrir menu/i }));
    fireEvent.click(screen.getByRole("link", { name: /Marketplace/i }));
    expect(screen.queryByRole("link", { name: /Marketplace/i })).not.toBeInTheDocument();
  });

  it("closes with the Escape key", () => {
    render(<NavMobileMenu />);
    fireEvent.click(screen.getByRole("button", { name: /open menu|abrir menu/i }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("link", { name: /Marketplace/i })).not.toBeInTheDocument();
  });

  it("is only for phones: the toggle is hidden from md up", () => {
    const { container } = render(<NavMobileMenu />);
    expect(container.querySelector("button")?.className).toMatch(/md:hidden/);
  });
});

describe("root layout header", () => {
  const layout = readFileSync(resolve(__dirname, "../../../app/layout.tsx"), "utf8");

  it("renders the hamburger menu and hides the inline nav on phones", () => {
    expect(layout).toMatch(/<NavMobileMenu\s*\/>/);
    expect(layout).toMatch(/<nav className="hidden[^"]*md:flex/);
  });

  it("keeps the header from wrapping into uneven rows", () => {
    expect(layout).not.toMatch(/flex min-w-0 flex-1 flex-wrap/);
  });
});
