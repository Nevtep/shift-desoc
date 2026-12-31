import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const CM = "0x1111111111111111111111111111111111111111";
const ME = "0x00000000000000000000000000000000000000a1";
const MEMBER = "0x00000000000000000000000000000000000000B2";
const APPLICANT = "0x00000000000000000000000000000000000000c3";

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: ME }),
  usePublicClient: () => null,
  useWriteContract: () => ({ writeContractAsync: vi.fn() })
}));
vi.mock("../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: { credentialManager: CM, accessManager: CM } })
}));
vi.mock("../../hooks/useMembers", async (orig) => {
  const actual = await orig<typeof import("../../hooks/useMembers")>();
  const row = (account: string, status: string) => ({ id: `1:${account}`, communityId: 1, account, status, tokenId: null, updatedAtBlock: "1" });
  return {
    ...actual,
    useIsMember: () => ({ isMember: true, isLoading: false, isError: false, refetch: vi.fn() }),
    useMembers: (_id: number, status: string) => ({
      members: status === "member" ? [row(MEMBER, "member")] : [row(APPLICANT, "requested")],
      isLoading: false,
      isError: false,
      refetch: vi.fn()
    })
  };
});
vi.mock("../admin/module-call-form", () => ({ ModuleCallForm: () => null }));

import { MembersPanel } from "./members-panel";

describe("MembersPanel public profile links", () => {
  it("links each member address to its public profile page (lowercase, additive)", () => {
    render(<MembersPanel communityId={1} />);
    const row = screen.getByTestId("member-row");
    expect(within(row).getByRole("link", { name: /Public profile of/i })).toHaveAttribute("href", `/profile/${MEMBER.toLowerCase()}`);
  });

  it("also links applicants in the approval queue", () => {
    render(<MembersPanel communityId={1} />);
    const row = screen.getByTestId("request-row");
    expect(within(row).getByRole("link", { name: /Public profile of/i })).toHaveAttribute("href", `/profile/${APPLICANT.toLowerCase()}`);
  });
});
