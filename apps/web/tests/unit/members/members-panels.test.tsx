import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const CM = "0x1111111111111111111111111111111111111111";
const ME = "0x00000000000000000000000000000000000000a1";
const state = {
  isMember: false as boolean | null,
  members: [] as unknown[],
  requests: [] as unknown[],
  invites: [] as unknown[],
};

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: ME }),
  usePublicClient: () => null,
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => ({ isLoading: false, modules: { credentialManager: CM, accessManager: CM } }),
}));
vi.mock("../../../hooks/useMembers", async (orig) => {
  const actual = await orig<typeof import("../../../hooks/useMembers")>();
  return {
    ...actual,
    useIsMember: () => ({ isMember: state.isMember, isLoading: false, isError: false, refetch: vi.fn() }),
    useMembers: (_id: number, status: string) => ({
      members: status === "member" ? state.members : state.requests,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }),
    useInvites: () => ({ invites: state.invites, isLoading: false, isError: false, refetch: vi.fn() }),
    useMembershipInvitesAddress: () => ({ address: "0x2222222222222222222222222222222222222222", isLoading: false }),
  };
});
vi.mock("../../../components/admin/module-call-form", () => ({ ModuleCallForm: () => <div data-testid="approve-form" /> }));

import { JoinPanel } from "../../../components/members/join-panel";
import { MembersPanel } from "../../../components/members/members-panel";

const member = (account: string, status: string) => ({ id: `1:${account}`, communityId: 1, account, status, tokenId: null, updatedAtBlock: "1" });

describe("members panels", () => {
  beforeEach(() => {
    state.isMember = false;
    state.members = [];
    state.requests = [];
    state.invites = [];
  });

  it("offers a join request to a non-member without a pending request", () => {
    render(<MembersPanel communityId={1} />);
    expect(screen.getByRole("button", { name: /Solicitar unirme|Request to join/ })).toBeInTheDocument();
  });

  it("hides the join button and says so when the request is already pending", () => {
    state.requests = [member(ME, "requested")];
    render(<MembersPanel communityId={1} />);
    expect(screen.queryByRole("button", { name: /Solicitar unirme|Request to join/ })).toBeNull();
    expect(screen.getByText(/pendiente de aprobación|waiting for approval/)).toBeInTheDocument();
  });

  it("lists members and the approval queue", () => {
    state.isMember = true;
    state.members = [member("0x00000000000000000000000000000000000000b2", "member")];
    state.requests = [member("0x00000000000000000000000000000000000000c3", "requested")];
    render(<MembersPanel communityId={1} />);
    expect(screen.getAllByTestId("member-row")).toHaveLength(1);
    expect(screen.getAllByTestId("request-row")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Solicitar unirme|Request to join/ })).toBeNull();
  });

  it("join page shows accept when there is an open invitation for the wallet", () => {
    state.invites = [
      { id: `1:${ME}`, communityId: 1, invitee: ME, inviter: "0x00000000000000000000000000000000000000b2", status: "open", expiresAt: String(Math.floor(Date.now() / 1000) + 1000), tokenId: null },
    ];
    render(<JoinPanel communityId={1} />);
    expect(screen.getByRole("button", { name: /Aceptar invitación|Accept invitation/ })).toBeInTheDocument();
  });

  it("join page falls back to a join request without invitation", () => {
    render(<JoinPanel communityId={1} />);
    expect(screen.getByRole("button", { name: /Solicitar unirme|Request to join/ })).toBeInTheDocument();
  });

  it("join page ignores an expired invitation", () => {
    state.invites = [{ id: "x", communityId: 1, invitee: ME, inviter: ME, status: "open", expiresAt: "1", tokenId: null }];
    render(<JoinPanel communityId={1} />);
    expect(screen.queryByRole("button", { name: /Aceptar invitación|Accept invitation/ })).toBeNull();
  });
});
