import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ADD_ON = "0x00000000000000000000000000000000000000a1";
const SBT = "0x00000000000000000000000000000000000000b2";

const state = vi.hoisted(() => ({
  forms: [] as Array<Record<string, any>>,
  modules: { valuableActionSBT: "0x00000000000000000000000000000000000000b2", accessManager: "0x00000000000000000000000000000000000000c3" } as Record<string, string> | undefined,
  addOns: null as unknown,
  failures: null as unknown,
  refetchAddOns: vi.fn(),
  refetchFailures: vi.fn(),
}));

vi.mock("wagmi", () => ({ useChainId: () => 84532 }));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: state.modules }) }));
vi.mock("../../../hooks/useSbtAddOns", () => ({
  useSbtAddOns: () => ({ data: state.addOns, isLoading: false, isError: false, refetch: state.refetchAddOns }),
  useSbtAddOnFailures: () => ({ data: state.failures, isLoading: false, isError: false, refetch: state.refetchFailures }),
}));
vi.mock("../../../components/admin/module-call-form", () => ({
  ModuleCallForm: (props: Record<string, any>) => {
    state.forms.push(props);
    return <div data-testid={`form-${props.functionName}`} />;
  },
}));

import { SbtAddOnsPanel } from "../../../components/settings/sbt-add-ons-panel";
import { getSbtAddOnsI18n } from "../../../lib/i18n-sbt-add-ons";

const t = getSbtAddOnsI18n();
const addOnsResponse = (items: unknown[]) => ({ communityId: 1, items });

beforeEach(() => {
  state.forms = [];
  state.modules = { valuableActionSBT: SBT, accessManager: "0x00000000000000000000000000000000000000c3" };
  state.addOns = addOnsResponse([]);
  state.failures = { communityId: 1, items: [], nextOffset: 0 };
  state.refetchAddOns.mockReset();
  state.refetchFailures.mockReset();
});

describe("SbtAddOnsPanel", () => {
  it("registers and removes add-ons through the SBT module call, never through a manager role", () => {
    render(<SbtAddOnsPanel communityId={1} />);
    const add = state.forms.find((f) => f.functionName === "addAddOn")!;
    const remove = state.forms.find((f) => f.functionName === "removeAddOn")!;
    for (const form of [add, remove]) {
      expect(form).toMatchObject({ communityId: 1, targetId: "valuableActionSBT", target: SBT });
      expect(form.abi.some((i: any) => i.type === "function" && i.name === form.functionName)).toBe(true);
    }
    expect(add.buildArgs({ addOn: ADD_ON })).toEqual([ADD_ON]);
    expect(remove.buildArgs({ addOn: ADD_ON })).toEqual([ADD_ON]);
    expect(add.fields).toEqual([expect.objectContaining({ name: "addOn", kind: "address" })]);
  });

  it("maps contract reverts to readable messages and refreshes the list after a write", () => {
    render(<SbtAddOnsPanel communityId={1} />);
    const add = state.forms.find((f) => f.functionName === "addAddOn")!;
    expect(add.mapError("reverted with the following reason: Too many add-ons")).toBe(t.errors.tooMany);
    add.onSuccess("0xhash");
    expect(state.refetchAddOns).toHaveBeenCalled();
  });

  it("lists the registered add-ons and marks the removed ones", () => {
    state.addOns = addOnsResponse([
      { id: `1:${ADD_ON}`, addOn: ADD_ON, active: true },
      { id: "1:0xdead", addOn: "0x000000000000000000000000000000000000dead", active: false },
    ]);
    render(<SbtAddOnsPanel communityId={1} />);
    expect(screen.getByTestId(`add-on-${ADD_ON}`).textContent).toContain(t.active);
    expect(screen.getByTestId("add-on-0x000000000000000000000000000000000000dead").textContent).toContain(t.removed);
  });

  it("shows the empty states", () => {
    render(<SbtAddOnsPanel communityId={1} />);
    expect(screen.getByText(t.noAddOns)).toBeTruthy();
    expect(screen.getByText(t.noFailures)).toBeTruthy();
  });

  it("lists recent failures with the token and whether it was an issuance or an ending", () => {
    state.failures = {
      communityId: 1,
      nextOffset: 2,
      items: [
        { id: "0xa:1", addOn: ADD_ON, tokenId: 7, ended: false, txHash: "0xa", blockNumber: "150" },
        { id: "0xb:2", addOn: ADD_ON, tokenId: 9, ended: true, txHash: "0xb", blockNumber: "151" },
      ],
    };
    render(<SbtAddOnsPanel communityId={1} />);
    expect(screen.getByTestId("add-on-failure-0xa:1").textContent).toContain(`#7`);
    expect(screen.getByTestId("add-on-failure-0xa:1").textContent).toContain(t.issued);
    expect(screen.getByTestId("add-on-failure-0xb:2").textContent).toContain(t.ended);
  });

  it("renders only the missing-module notice when the community has no SBT module", () => {
    state.modules = {};
    render(<SbtAddOnsPanel communityId={1} />);
    expect(screen.getByRole("alert").textContent).toBe(t.moduleMissing);
    expect(state.forms).toEqual([]);
  });
});
