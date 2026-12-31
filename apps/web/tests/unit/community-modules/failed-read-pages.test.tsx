import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockWagmiHooks, renderWithProviders } from "../utils";

const read = vi.hoisted(() => ({
  value: { modules: null as Record<string, string> | null, isLoading: false, isFetching: false, isError: true, isUnavailable: false, error: null, refetch: vi.fn() },
}));
vi.mock("../../../hooks/useCommunityModules", async (original) => ({
  ...(await original<object>()),
  useCommunityModules: () => read.value,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/communities/1", useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { HousingAdminPanel } from "../../../components/commerce/housing-admin-panel";
import { DisputesPanel } from "../../../components/commerce/disputes-panel";
import { ProjectsPanel } from "../../../components/projects/projects-panel";
import { MembersPanel } from "../../../components/members/members-panel";
import { JoinPanel } from "../../../components/members/join-panel";
import { EconomyHub } from "../../../components/economy/economy-hub";
import { VerificationHub } from "../../../components/verification/verification-hub";
import { CommunitySectionNav } from "../../../components/communities/community-section-nav";
import { VotingPowerPanel } from "../../../components/voting/voting-power-panel";
import { QuorumRule } from "../../../components/governance/quorum-rule";
import { DelayedOperationsPanel } from "../../../components/access-delay/delayed-operations-panel";
import { HandoffPanel } from "../../../components/governance-handoff/handoff-panel";
import { getHousingAdminI18n } from "../../../lib/i18n-commerce-housing-admin";
import { getDisputesI18n } from "../../../lib/i18n-commerce-disputes";
import { getProjectsI18n } from "../../../lib/i18n-projects";
import { getMembersI18n } from "../../../lib/i18n-members";
import { getEconomyI18n } from "../../../lib/i18n-economy";
import { getI18n } from "../../../lib/i18n";
import { getVotingI18n } from "../../../lib/i18n-voting";
import { getQuorumI18n } from "../../../lib/i18n-quorum";
import { getAccessDelayI18n } from "../../../lib/i18n-access-delay";
import { getGovernanceHandoffI18n } from "../../../lib/i18n-governance-handoff";
import { getModuleReadI18n } from "../../../lib/i18n-module-read";

const ME = "0x00000000000000000000000000000000000000a1";
const mr = getModuleReadI18n();

function failing() {
  read.value = { modules: null, isLoading: false, isFetching: false, isError: true, isUnavailable: false, error: null, refetch: vi.fn() };
}
function readWithout() {
  read.value = { modules: {}, isLoading: false, isFetching: false, isError: false, isUnavailable: false, error: null, refetch: vi.fn() };
}
function cannotRun() {
  read.value = { modules: null, isLoading: false, isFetching: false, isError: false, isUnavailable: true, error: null, refetch: vi.fn() };
}

beforeEach(() => mockWagmiHooks({ connected: true, address: ME }));

type Case = { name: string; ui: () => ReactElement; missing: () => string };
const pages: Case[] = [
  { name: "disputes", ui: () => <DisputesPanel communityId={1} />, missing: () => getDisputesI18n().notDeployed },
  { name: "housing", ui: () => <HousingAdminPanel communityId={1} />, missing: () => getHousingAdminI18n().notDeployed },
  { name: "projects", ui: () => <ProjectsPanel communityId={1} />, missing: () => getProjectsI18n().notDeployed },
  { name: "members", ui: () => <MembersPanel communityId={1} />, missing: () => getMembersI18n().moduleMissing },
  { name: "join", ui: () => <JoinPanel communityId={1} />, missing: () => getMembersI18n().moduleMissing },
  { name: "voting power", ui: () => <VotingPowerPanel communityId={1} />, missing: () => getVotingI18n().missingToken },
  { name: "delayed operations", ui: () => <DelayedOperationsPanel communityId={1} />, missing: () => getAccessDelayI18n().moduleMissing },
];

describe("pages while the read of the community modules fails (SHI-358)", () => {
  for (const page of pages) {
    it(`${page.name}: says the read failed with a Retry that reads again, never that the module is missing`, async () => {
      failing();
      renderWithProviders(page.ui());
      const notice = await screen.findByTestId("module-read-failed");
      expect(notice.textContent).toContain(mr.failed);
      expect(screen.queryByText(page.missing())).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: mr.retry }));
      expect(read.value.refetch).toHaveBeenCalledTimes(1);
    });

    it(`${page.name}: a community that really lacks the module keeps today's text`, async () => {
      readWithout();
      renderWithProviders(page.ui());
      expect(await screen.findByText(page.missing())).toBeTruthy();
      expect(screen.queryByTestId("module-read-failed")).toBeNull();
    });
  }

  it("handoff: says the read failed with Retry, not that the module is missing", async () => {
    failing();
    renderWithProviders(<HandoffPanel communityId={1} />);
    await screen.findByTestId("module-read-failed");
    expect(screen.queryByText(getGovernanceHandoffI18n().moduleMissing)).toBeNull();
  });

  it("economy hub: no card says not deployed, and the failure offers Retry", async () => {
    failing();
    renderWithProviders(<EconomyHub communityId={1} />);
    await screen.findByTestId("module-read-failed");
    expect(screen.queryByText(getEconomyI18n().hub.notDeployed)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: mr.retry }));
    expect(read.value.refetch).toHaveBeenCalledTimes(1);
  });

  it("economy hub: a community without the modules keeps today's text", async () => {
    readWithout();
    renderWithProviders(<EconomyHub communityId={1} />);
    expect((await screen.findAllByText(getEconomyI18n().hub.notDeployed)).length).toBeGreaterThan(0);
  });

  it("verification hub: no card says not deployed, and the failure offers Retry", async () => {
    failing();
    renderWithProviders(<VerificationHub communityId={1} />);
    await screen.findByTestId("module-read-failed");
    expect(screen.queryByText(getI18n().verificationHub.notDeployed)).toBeNull();
  });

  it("community menu: the failure ends the loading items in an error with Retry", async () => {
    failing();
    renderWithProviders(<CommunitySectionNav communityId={1} />);
    await screen.findByTestId("module-read-failed");
    expect(screen.queryByText(new RegExp(`· ${getI18n().communityNav.loading}`))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: mr.retry }));
    expect(read.value.refetch).toHaveBeenCalledTimes(1);
  });

  it("quorum rule: the failure ends the loading text in a reason with Retry", async () => {
    failing();
    renderWithProviders(<QuorumRule communityId={1} />);
    await waitFor(() => expect(screen.getByTestId("quorum-rule").textContent).not.toBe(getQuorumI18n().loading));
    fireEvent.click(screen.getByRole("button", { name: mr.retry }));
    expect(read.value.refetch).toHaveBeenCalledTimes(1);
  });

  describe("a read that cannot run ends in its reason (SHI-358 review)", () => {
    const reason = () => screen.findByText(mr.unavailable);
    it("community menu", async () => {
      cannotRun();
      renderWithProviders(<CommunitySectionNav communityId={1} />);
      await reason();
      expect(screen.queryByText(new RegExp(`· ${getI18n().communityNav.loading}`))).toBeNull();
    });
    it("economy hub", async () => {
      cannotRun();
      renderWithProviders(<EconomyHub communityId={1} />);
      await reason();
      expect(screen.queryByText(getEconomyI18n().hub.notDeployed)).toBeNull();
    });
    it("verification hub", async () => {
      cannotRun();
      renderWithProviders(<VerificationHub communityId={1} />);
      await reason();
      expect(screen.queryByText(getI18n().verificationHub.notDeployed)).toBeNull();
    });
    it("governance handoff", async () => {
      cannotRun();
      renderWithProviders(<HandoffPanel communityId={1} />);
      await reason();
      expect(screen.queryByText(getGovernanceHandoffI18n().moduleMissing)).toBeNull();
    });
  });
});
