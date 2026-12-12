export type OverviewSectionKey =
  | "overview"
  | "coordination"
  | "governance"
  | "verification"
  | "economy"
  | "commerce";

export const MANAGER_CAPABILITY_ROUTE_KEYS = {
  MARKETPLACE: "marketplace",
  MARKETPLACE_OFFERS: "marketplaceOffers",
  MARKETPLACE_OFFER_DETAIL: "marketplaceOfferDetail",
  HOUSING: "housing",
  HOUSING_RESERVATIONS: "housingReservations",
  HOUSING_RESERVATION_DETAIL: "housingReservationDetail"
} as const;

export type ManagerCapabilityRouteKey =
  (typeof MANAGER_CAPABILITY_ROUTE_KEYS)[keyof typeof MANAGER_CAPABILITY_ROUTE_KEYS];

export type ManagerCapabilityRouteEntry = {
  path: string;
  /** "placeholder" pages exist but do not operate yet; the route guard test lists them. */
  status: "operable" | "placeholder";
  overviewSection: OverviewSectionKey;
  requiredEvidence: string;
};

/**
 * Single registry for the global marketplace/housing routes. Availability
 * (enabled / comingSoon) is derived from `status`; there is no second table.
 */
export const MANAGER_CAPABILITY_ROUTES: Record<ManagerCapabilityRouteKey, ManagerCapabilityRouteEntry> = {
  marketplace: {
    path: "/marketplace",
    status: "placeholder",
    overviewSection: "economy",
    requiredEvidence: "Marketplace read models and Manager operator flows are not deployed."
  },
  marketplaceOffers: {
    path: "/marketplace/offers",
    status: "placeholder",
    overviewSection: "commerce",
    requiredEvidence: "Offer listing, creation, and detail read models are not deployed."
  },
  marketplaceOfferDetail: {
    path: "/marketplace/offers/[offerId]",
    status: "placeholder",
    overviewSection: "commerce",
    requiredEvidence: "Offer metadata, pricing, verification stats, and settlement history are not deployed."
  },
  housing: {
    path: "/housing",
    status: "placeholder",
    overviewSection: "economy",
    requiredEvidence: "Housing availability and reservation read models are not deployed."
  },
  housingReservations: {
    path: "/housing/reservations",
    status: "placeholder",
    overviewSection: "economy",
    requiredEvidence: "Reservation listing and operational state read models are not deployed."
  },
  housingReservationDetail: {
    path: "/housing/reservations/[reservationId]",
    status: "placeholder",
    overviewSection: "economy",
    requiredEvidence: "Reservation timeline, payment events, and dispute status are not deployed."
  }
};

export function communityBasePath(communityId: number | string): string {
  return `/communities/${communityId}`;
}

export function communityValuableActionsPath(communityId: number | string): string {
  return `/community/${communityId}/valuable-actions`;
}

export function managerCapabilityRoutePath(key: ManagerCapabilityRouteKey): string {
  return MANAGER_CAPABILITY_ROUTES[key].path;
}

export function buildOverviewRoutes(communityId: number | string) {
  const base = communityBasePath(communityId);
  return {
    actions: {
      viewParameters: `${base}/parameters`,
      // Parameter changes are submitted from the parameters page itself.
      editParameters: `${base}/parameters`,
      valuableActions: communityValuableActionsPath(communityId)
    },
    previews: {
      requests: {
        viewAll: `${base}/coordination/requests`,
        create: `${base}/coordination/requests/new`
      },
      drafts: {
        viewAll: `${base}/coordination/drafts`,
        create: `${base}/coordination/drafts/new`
      },
      proposals: {
        viewAll: `${base}/governance/proposals`,
        create: `${base}/governance/proposals/new`
      }
    },
    tabs: {
      overview: `${base}`,
      coordination: `${base}/coordination`,
      governance: `${base}/governance`,
      verification: `${base}/verification`,
      economy: `${base}/economy`,
      commerce: `${base}/commerce`
    }
  };
}
