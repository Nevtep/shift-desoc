import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { delegationLag } from "../../../lib/voting/delegations";
import { shortKey } from "../../../lib/params/history";

const hist = { items: [] as unknown[], isLoading: false, isError: false };
const deleg = { data: null as unknown, isLoading: false, isError: false };

vi.mock("../../../hooks/useParamHistory", () => ({
  useParamHistory: () => ({ items: hist.items, isLoading: hist.isLoading, isError: hist.isError }),
}));
vi.mock("../../../hooks/useDelegations", () => ({
  useDelegations: () => ({ data: deleg.data, isLoading: deleg.isLoading, isError: deleg.isError }),
}));

import { ParamHistoryPanel } from "../../../components/params/param-history-panel";
import { DelegationsPanel } from "../../../components/voting/delegations-panel";

describe("lib", () => {
  it("shortKey truncates bytes32 keys", () => {
    expect(shortKey("0x" + "ab".repeat(32))).toBe("0xabababab…abab");
    expect(shortKey("0x12")).toBe("0x12");
  });
  it("delegationLag flags a mismatch between chain and indexer, case-insensitively", () => {
    expect(delegationLag("0xAA", "0xaa")).toBe("in_sync");
    expect(delegationLag("0xAA", "0xbb")).toBe("lagging");
    expect(delegationLag("0xAA", null)).toBe("not_indexed");
    expect(delegationLag(null, "0xbb")).toBe("in_sync");
  });
});

describe("ParamHistoryPanel", () => {
  beforeEach(() => Object.assign(hist, { items: [], isLoading: false, isError: false }));
  it("shows an unavailable state when the indexer fails", () => {
    hist.isError = true;
    render(<ParamHistoryPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toMatch(/indexer/i);
  });
  it("shows an empty state, not a fake history", () => {
    render(<ParamHistoryPanel communityId={1} />);
    expect(screen.getByText(/No indexed changes|Sin cambios indexados/)).toBeTruthy();
  });
  it("lists changes with value and tx", () => {
    hist.items = [{ id: "0x1:0", paramKey: "0x" + "cd".repeat(32), kind: "uint", value: "172800", blockNumber: "10", txHash: "0xdeadbeef", timestamp: "2026-01-01T00:00:00.000Z" }];
    render(<ParamHistoryPanel communityId={1} />);
    expect(screen.getByText("172800")).toBeTruthy();
    expect(screen.getByText("0xcdcdcdcd…cdcd")).toBeTruthy();
  });
});

describe("DelegationsPanel", () => {
  beforeEach(() => Object.assign(deleg, { data: null, isLoading: false, isError: false }));
  it("shows an unavailable state when the indexer fails", () => {
    deleg.isError = true;
    render(<DelegationsPanel communityId={1} />);
    expect(screen.getByRole("alert")).toBeTruthy();
  });
  it("lists top delegates by votes", () => {
    deleg.data = { delegations: [], votes: [{ delegate: "0x00000000000000000000000000000000000000b2", votes: "5000000000000000000" }] };
    render(<DelegationsPanel communityId={1} decimals={18} />);
    expect(screen.getByText("5")).toBeTruthy();
  });
  it("warns when the indexer lags behind the chain for the connected account", () => {
    deleg.data = { delegations: [{ delegator: "0xaa", delegatee: "0xbb" }], votes: [] };
    render(<DelegationsPanel communityId={1} account="0xAA" chainDelegatee="0xcc" />);
    expect(screen.getByRole("status").textContent).toMatch(/lag|retras/i);
  });
});
