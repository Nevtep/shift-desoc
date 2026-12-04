export const CommunitiesQuery = /* GraphQL */ `
  query Communities($limit: Int = 20, $after: String) {
    communities: communitiess(orderBy: "createdAt", orderDirection: "desc", after: $after, limit: $limit) {
      nodes: items {
        id
        chainId
        name
        metadataUri
        createdAt
      }
      pageInfo {
        endCursor
        hasNextPage
      }
    }
  }
`;

export type CommunityNode = {
  id: string;
  chainId: number;
  name?: string | null;
  metadataUri?: string | null;
  createdAt: string;
};

export type CommunitiesQueryResult = {
  communities: {
    nodes: CommunityNode[];
    pageInfo: {
      endCursor?: string | null;
      hasNextPage: boolean;
    };
  };
};

export const CommunitiesByCreatorQuery = /* GraphQL */ `
  query CommunitiesByCreator($creator: String!, $chainId: Int!, $limit: Int = 100, $after: String) {
    communities: communitiess(
      where: { creator: $creator, chainId: $chainId }
      orderBy: "createdAt"
      orderDirection: "desc"
      after: $after
      limit: $limit
    ) {
      nodes: items {
        id
      }
      pageInfo {
        endCursor
        hasNextPage
      }
    }
  }
`;

export type CommunitiesByCreatorQueryResult = {
  communities: {
    nodes: Array<{ id: number }>;
    pageInfo: {
      endCursor?: string | null;
      hasNextPage: boolean;
    };
  };
};

export const RequestsQuery = /* GraphQL */ `
  query Requests($communityId: Int, $limit: Int = 20, $after: String) {
    requests: requestss(
      where: { communityId: $communityId }
      orderBy: "createdAt"
      orderDirection: "desc"
      after: $after
      limit: $limit
    ) {
      nodes: items {
        id
        communityId
        author
        status
        cid
        tags
        createdAt
      }
      pageInfo {
        endCursor
        hasNextPage
      }
    }
  }
`;

export type RequestNode = {
  id: string;
  communityId: string;
  author: string;
  status: string;
  cid: string;
  tags: string[];
  createdAt: string;
};

export type RequestsQueryResult = {
  requests: {
    nodes: RequestNode[];
    pageInfo: {
      endCursor?: string | null;
      hasNextPage: boolean;
    };
  };
};

export const RequestQuery = /* GraphQL */ `
  query Request($id: String!) {
    request: requests(id: $id) {
      id
      requestId
      communityId
      author
      status
      cid
      tags
      createdAt
    }
  }
`;

export type RequestQueryResult = {
  request: {
    id: string;
    requestId: number;
    communityId: string;
    author: string;
    status: string;
    cid: string;
    tags: string[];
    createdAt: string;
  } | null;
};

export const DraftQuery = /* GraphQL */ `
  query Draft($id: Int!) {
    draft: drafts(id: $id) {
      id
      requestId
      status
      latestVersionCid
      escalatedProposalId
      updatedAt
      createdAt
    }
  }
`;

export type DraftQueryResult = {
  draft: {
    id: string;
    requestId: string;
    status: string;
    latestVersionCid?: string | null;
    escalatedProposalId?: string | null;
    updatedAt: string;
    createdAt: string;
  } | null;
};

export const DraftsQuery = /* GraphQL */ `
  query Drafts($communityId: Int, $requestId: Int, $status: [String!], $limit: Int = 20, $after: String) {
    drafts: draftss(
      where: { communityId: $communityId, requestId: $requestId, status_in: $status }
      orderBy: "updatedAt"
      orderDirection: "desc"
      after: $after
      limit: $limit
    ) {
      nodes: items {
        id
        communityId
        requestId
        status
        latestVersionCid
        escalatedProposalId
        updatedAt
      }
      pageInfo {
        endCursor
        hasNextPage
      }
    }
  }
`;

export type DraftNode = {
  id: string;
  requestId: string;
  status: string;
  latestVersionCid?: string | null;
  escalatedProposalId?: string | null;
  updatedAt: string;
};

export type DraftsQueryResult = {
  drafts: {
    nodes: DraftNode[];
    pageInfo: {
      endCursor?: string | null;
      hasNextPage: boolean;
    };
  };
};

export const CommentsByRequestQuery = /* GraphQL */ `
  query CommentsByRequest($requestId: Int!, $limit: Int = 50, $after: String) {
    comments: commentss(
      where: { requestId: $requestId }
      orderBy: "createdAt"
      orderDirection: "desc"
      after: $after
      limit: $limit
    ) {
      nodes: items {
        id
        requestId
        author
        cid
        parentId
        createdAt
        isModerated
      }
      pageInfo {
        endCursor
        hasNextPage
      }
    }
  }
`;

export type CommentNode = {
  id: string;
  requestId: number;
  author: string;
  cid: string;
  parentId?: number | null;
  createdAt: string;
  isModerated?: boolean;
};

export type CommentsByRequestResult = {
  comments: {
    nodes: CommentNode[];
    pageInfo: {
      endCursor?: string | null;
      hasNextPage: boolean;
    };
  };
};

export const ProposalQuery = /* GraphQL */ `
  query Proposal($id: String!, $proposalNumericId: String!) {
    proposal: proposals(id: $id) {
      id
      proposalId
      communityId
      proposer
      descriptionCid
      descriptionHash
      targets
      values
      calldatas
      state
      createdAt
      queuedAt
      executedAt
      multiChoiceOptions
    }
    proposalVotes: proposalVotess(
      where: { proposalId: $proposalNumericId }
      orderBy: "castAt"
      orderDirection: "desc"
      limit: 200
    ) {
      nodes: items {
        voter
        weight
        optionIndex
        castAt
      }
    }
  }
`;

export type ProposalQueryResult = {
  proposal: {
    id: string;
    proposalId?: string | null;
    communityId: number;
    proposer: string;
    descriptionCid?: string | null;
    descriptionHash?: string | null;
    targets?: string[] | null;
    values?: string[] | null;
    calldatas?: string[] | null;
    state: string;
    createdAt: string;
    queuedAt?: string | null;
    executedAt?: string | null;
    multiChoiceOptions?: string[] | null;
    votes?: {
      voter: string;
      weight: string;
      optionIndex?: number | null;
      castAt: string;
    }[];
  } | null;
  proposalVotes?: {
    nodes: {
      voter: string;
      weight: string;
      optionIndex?: number | null;
      castAt: string;
    }[];
  };
};

export const ProposalsQuery = /* GraphQL */ `
  query Proposals($communityId: Int, $state: [String!], $limit: Int = 20, $after: String) {
    proposals: proposalss(
      where: { communityId: $communityId, state_in: $state }
      orderBy: "createdAt"
      orderDirection: "desc"
      after: $after
      limit: $limit
    ) {
      nodes: items {
        id
        communityId
        proposer
        state
        createdAt
        queuedAt
        executedAt
      }
      pageInfo {
        endCursor
        hasNextPage
      }
    }
  }
`;

export type ProposalNode = {
  id: string;
  communityId: number;
  proposer: string;
  state: string;
  createdAt: string;
  queuedAt?: string | null;
  executedAt?: string | null;
};

export type ProposalsQueryResult = {
  proposals: {
    nodes: ProposalNode[];
    pageInfo: {
      endCursor?: string | null;
      hasNextPage: boolean;
    };
  };
};

export const CommunityOverviewRequestsQuery = /* GraphQL */ `
  query CommunityOverviewRequests($communityId: Int!, $limit: Int = 3) {
    requests: requestss(
      where: { communityId: $communityId }
      orderBy: "createdAt"
      orderDirection: "desc"
      limit: $limit
    ) {
      nodes: items {
        id
        communityId
        status
        cid
        createdAt
      }
    }
  }
`;

export type CommunityOverviewRequestsResult = {
  requests: {
    nodes: {
      id: string;
      communityId: string;
      status: string;
      cid?: string | null;
      createdAt: string;
    }[];
  };
};

export const CommunityOverviewDraftsQuery = /* GraphQL */ `
  query CommunityOverviewDrafts($communityId: Int!, $limit: Int = 3) {
    drafts: draftss(
      where: { communityId: $communityId }
      orderBy: "updatedAt"
      orderDirection: "desc"
      limit: $limit
    ) {
      nodes: items {
        id
        requestId
        status
        latestVersionCid
        updatedAt
      }
    }
  }
`;

export type CommunityOverviewDraftsResult = {
  drafts: {
    nodes: {
      id: string;
      requestId: string;
      status: string;
      latestVersionCid?: string | null;
      updatedAt: string;
    }[];
  };
};

export const CommunityOverviewProposalsQuery = /* GraphQL */ `
  query CommunityOverviewProposals($communityId: Int!, $limit: Int = 3) {
    proposals: proposalss(
      where: { communityId: $communityId }
      orderBy: "createdAt"
      orderDirection: "desc"
      limit: $limit
    ) {
      nodes: items {
        id
        communityId
        proposer
        state
        createdAt
        queuedAt
        executedAt
      }
    }
  }
`;

export type CommunityOverviewProposalsResult = {
  proposals: {
    nodes: {
      id: string;
      communityId: number;
      proposer: string;
      state: string;
      createdAt: string;
      queuedAt?: string | null;
      executedAt?: string | null;
    }[];
  };
};

export const EngagementsQuery = /* GraphQL */ `
  query Engagements($communityId: Int, $status: [String], $limit: Int = 20, $after: String) {
    engagements: engagementss(
      where: { communityId: $communityId, status_in: $status }
      orderBy: "submittedAt"
      orderDirection: "desc"
      after: $after
      limit: $limit
    ) {
      nodes: items {
        id
        engagementId
        communityId
        valuableActionId
        participant
        status
        evidenceManifestCid
        submittedAt
        resolvedAt
      }
      pageInfo {
        endCursor
        hasNextPage
      }
    }
  }
`;

// Indexer ids are text: "<communityId>:<engagementId>" (apps/indexer/src/index.ts).
export type EngagementNode = {
  // Lifecycle evidence (SHI-19); null/absent until the indexer projects the related event.
  approvalsCount?: number | null;
  rejectionsCount?: number | null;
  revokedBy?: string | null;
  resolvedTxHash?: string | null;
  lastEventName?: string | null;
  lastEventTxHash?: string | null;
  lastEventBlock?: string | null;
  id: string;
  engagementId: number;
  communityId: number;
  valuableActionId: number;
  participant: string;
  status: string;
  evidenceManifestCid?: string | null;
  submittedAt: string;
  resolvedAt?: string | null;
};

export type EngagementsQueryResult = {
  engagements: {
    nodes: EngagementNode[];
    pageInfo: {
      endCursor?: string | null;
      hasNextPage: boolean;
    };
  };
};

export const EngagementQuery = /* GraphQL */ `
  query Engagement($id: String!, $communityId: Int!, $engagementId: Int!) {
    engagement: engagements(id: $id) {
      id
      engagementId
      communityId
      valuableActionId
      participant
      status
      evidenceManifestCid
      submittedAt
      resolvedAt
      approvalsCount
      rejectionsCount
      revokedBy
      resolvedTxHash
      lastEventName
      lastEventTxHash
      lastEventBlock
    }
    appeals: engagementAppealss(
      where: { communityId: $communityId, engagementId: $engagementId }
      orderBy: "appealId"
      orderDirection: "desc"
    ) {
      items {
        id
        appealId
        appellant
        reason
        status
        submittedAt
        txHash
      }
    }
    jurors: jurorAssignmentss(
      where: { communityId: $communityId, engagementId: $engagementId }
      orderBy: "weight"
      orderDirection: "desc"
    ) {
      items {
        id
        juror
        weight
        decision
        decidedAt
      }
    }
  }
`;

export type EngagementJurorAssignment = {
  id: string;
  juror: string;
  weight?: string | null;
  decision?: string | null;
  decidedAt?: string | null;
};

export type EngagementAppeal = {
  id: string;
  appealId: number;
  appellant: string;
  reason: string;
  status: string;
  submittedAt: string;
  txHash: string;
};

export type EngagementQueryResult = {
  engagement: EngagementNode | null;
  jurors: { items: EngagementJurorAssignment[] };
  appeals: { items: EngagementAppeal[] };
};

// Correlation rule (see apps/indexer/src/engagements/sbt-correlation.ts): SBT issued to the participant
// in the EngagementResolved transaction of an APPROVED engagement.
export const EngagementSbtsQuery = /* GraphQL */ `
  query EngagementSbts($communityId: Int!, $subject: String!, $txHash: String!) {
    sbts: engagementSbtss(where: { communityId: $communityId, subject: $subject, txHash: $txHash }) {
      items {
        id
        tokenId
        kind
        txHash
      }
    }
  }
`;

export type EngagementSbtsQueryResult = {
  sbts: { items: { id: string; tokenId: number; kind: string; txHash: string }[] };
};

export const ValuableActionCatalogQuery = /* GraphQL */ `
  query ValuableActionCatalog($communityId: Int!, $limit: Int = 100, $after: String) {
    valuableActions: valuable_actionss(
      where: { communityId: $communityId }
      orderBy: "actionId"
      orderDirection: "asc"
      limit: $limit
      after: $after
    ) {
      nodes: items {
        id
        communityId
        actionId
        titleTemplate
        evidenceSpecCid
        metadataSchemaId
        isActive
        createdAtBlock
        updatedAtBlock
        activatedAtBlock
        deactivatedAtBlock
        lastEventTxHash
        lastEventName
        createdAt
        updatedAt
      }
      pageInfo {
        endCursor
        hasNextPage
      }
    }
  }
`;

export const ValuableActionDetailQuery = /* GraphQL */ `
  query ValuableActionDetail($id: String!) {
    valuableAction: valuable_actions(id: $id) {
      id
      communityId
      actionId
      titleTemplate
      evidenceSpecCid
      metadataSchemaId
      isActive
      createdAtBlock
      updatedAtBlock
      activatedAtBlock
      deactivatedAtBlock
      lastEventTxHash
      lastEventName
      createdAt
      updatedAt
    }
  }
`;

export type ValuableActionNode = {
  id: string;
  communityId: number;
  actionId: number;
  titleTemplate?: string | null;
  evidenceSpecCid?: string | null;
  metadataSchemaId?: string | null;
  isActive: boolean;
  createdAtBlock: string;
  updatedAtBlock: string;
  activatedAtBlock?: string | null;
  deactivatedAtBlock?: string | null;
  lastEventTxHash: string;
  lastEventName: string;
  createdAt: string;
  updatedAt: string;
};

export type ValuableActionCatalogResult = {
  valuableActions: {
    nodes: ValuableActionNode[];
    pageInfo: {
      endCursor?: string | null;
      hasNextPage: boolean;
    };
  };
};

export type ValuableActionDetailResult = {
  valuableAction: ValuableActionNode | null;
};

export type ValuableActionDto = {
  id: string;
  communityId: number;
  actionId: number;
  title: string;
  evidenceSpecCid: string | null;
  metadataSchemaId: string | null;
  isActive: boolean;
  lifecycle: {
    createdAtBlock: string;
    updatedAtBlock: string;
    activatedAtBlock: string | null;
    deactivatedAtBlock: string | null;
    lastEventTxHash: string;
    lastEventName: string;
  };
  timestamps: {
    createdAt: string;
    updatedAt: string;
  };
};

export function mapValuableActionNodeToDto(node: ValuableActionNode): ValuableActionDto {
  return {
    id: node.id,
    communityId: Number(node.communityId),
    actionId: Number(node.actionId),
    title: node.titleTemplate?.trim() || `Action #${node.actionId}`,
    evidenceSpecCid: node.evidenceSpecCid ?? null,
    metadataSchemaId: node.metadataSchemaId ?? null,
    isActive: Boolean(node.isActive),
    lifecycle: {
      createdAtBlock: String(node.createdAtBlock),
      updatedAtBlock: String(node.updatedAtBlock),
      activatedAtBlock: node.activatedAtBlock ? String(node.activatedAtBlock) : null,
      deactivatedAtBlock: node.deactivatedAtBlock ? String(node.deactivatedAtBlock) : null,
      lastEventTxHash: node.lastEventTxHash,
      lastEventName: node.lastEventName,
    },
    timestamps: {
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    },
  };
}
