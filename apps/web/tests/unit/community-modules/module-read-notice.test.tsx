import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ModuleReadProblem, moduleReadFallback } from "../../../components/ui/module-read-notice";
import { moduleMissingText, moduleReadState } from "../../../lib/community-module-read";
import { getModuleReadI18n } from "../../../lib/i18n-module-read";

const ADDR = "0x00000000000000000000000000000000000000d1";
const t = getModuleReadI18n();

describe("moduleReadState (SHI-358)", () => {
  it("tells a failed read apart from a missing module", () => {
    expect(moduleReadState({ modules: null, isError: true })).toBe("failed");
    expect(moduleReadState({ modules: {} })).toBe("missing");
    expect(moduleReadState({ modules: null })).toBe("loading");
    expect(moduleReadState({ modules: { x: ADDR } }, ADDR)).toBe("ready");
  });
});

describe("moduleReadFallback (SHI-358)", () => {
  it("a failed read shows its own text and a Retry that reads again, never the missing text", () => {
    const refetch = vi.fn();
    render(<>{moduleReadFallback({ modules: null, isError: true, refetch }, undefined, <p>not deployed</p>)}</>);
    expect(screen.queryByText("not deployed")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(t.failed);
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("a module that is really missing keeps the text of the page", () => {
    render(<>{moduleReadFallback({ modules: {} }, undefined, <p>not deployed</p>)}</>);
    expect(screen.getByText("not deployed")).toBeTruthy();
  });

  it("the EN and ES texts differ from each other", () => {
    expect(getModuleReadI18n("en").failed).not.toBe(getModuleReadI18n("es").failed);
    expect(getModuleReadI18n("en").retry).toBe("Retry");
  });
});

describe("moduleMissingText (SHI-358)", () => {
  it("says the read failed or is running, and keeps the missing text only after a read", () => {
    expect(moduleMissingText({ modules: null, isError: true }, "missing", "en")).toBe(getModuleReadI18n("en").failed);
    expect(moduleMissingText({ modules: null }, "missing", "en")).toBe(getModuleReadI18n("en").loading);
    expect(moduleMissingText({ modules: {} }, "missing", "en")).toBe("missing");
  });
});

describe("a read that cannot run (SHI-358)", () => {
  it("ends in a reason, never an endless loading", () => {
    expect(moduleReadState({ modules: null, isUnavailable: true })).toBe("unavailable");
    expect(moduleMissingText({ modules: null, isUnavailable: true }, "missing", "en")).toBe(getModuleReadI18n("en").unavailable);
    render(<>{moduleReadFallback({ modules: null, isUnavailable: true }, undefined, <p>not deployed</p>)}</>);
    expect(screen.getByRole("alert").textContent).toBe(getModuleReadI18n().unavailable);
    expect(screen.queryByText(getModuleReadI18n().loading)).toBeNull();
    expect(getModuleReadI18n("en").unavailable).not.toBe(getModuleReadI18n("es").unavailable);
  });
});

describe("ModuleReadProblem (SHI-358 review)", () => {
  it("shows the failed read with Retry or the unavailable reason, and nothing otherwise", () => {
    const refetch = vi.fn();
    const { rerender, container } = render(<ModuleReadProblem read={{ modules: null, isError: true, refetch }} />);
    fireEvent.click(screen.getByRole("button", { name: t.retry }));
    expect(refetch).toHaveBeenCalledTimes(1);
    rerender(<ModuleReadProblem read={{ modules: null, isUnavailable: true }} />);
    expect(screen.getByRole("alert").textContent).toBe(t.unavailable);
    rerender(<ModuleReadProblem read={{ modules: {} }} />);
    expect(container.textContent).toBe("");
    rerender(<ModuleReadProblem read={{ modules: null }} />);
    expect(container.textContent).toBe("");
  });
});
