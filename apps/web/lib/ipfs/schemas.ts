import { z } from "zod";

export const AttachmentSchema = z.object({
  cid: z.string().min(1),
  type: z.enum(["image", "file", "link"]).default("image"),
  label: z.string().optional(),
  description: z.string().optional()
});

export const BaseDocumentSchema = z.object({
  type: z.enum(["request", "draftVersion", "claimEvidence", "comment", "governanceProposal", "workOffer", "workOfferEvidence"]),
  version: z.string().min(1),
  createdAt: z.string().optional(),
  createdBy: z.string().optional()
});

const GovernanceProposalActionSchema = z.object({
  target: z.string(),
  value: z.string(),
  calldata: z.string(),
  functionSignature: z.string().optional(),
  targetId: z.string().optional(),
  targetLabel: z.string().optional(),
  argsPreview: z.array(z.string()).optional()
});

export const GovernanceProposalDocumentSchema = BaseDocumentSchema.extend({
  type: z.literal("governanceProposal"),
  title: z.string().min(1),
  summary: z.string().optional(),
  bodyMarkdown: z.string().min(1),
  mode: z.enum(["binary", "multi_choice"]),
  numOptions: z.number().int().nullable().optional(),
  communityId: z.number().int().optional(),
  actions: z.array(GovernanceProposalActionSchema).default([])
});

export const RequestDocumentSchema = BaseDocumentSchema.extend({
  type: z.literal("request"),
  title: z.string().min(1),
  summary: z.string().optional(),
  bodyMarkdown: z.string().min(1),
  tags: z.array(z.string()).default([]),
  attachments: z.array(AttachmentSchema).optional()
});

export const DraftVersionDocumentSchema = BaseDocumentSchema.extend({
  type: z.literal("draftVersion"),
  draftId: z.string().min(1),
  author: z.string().min(1),
  bodyMarkdown: z.string().min(1),
  changelog: z.array(z.string()).default([]),
  actionBundlePreview: z.object({
    targets: z.array(z.string()),
    values: z.array(z.string()),
    signatures: z.array(z.string())
  })
});

export const EvidenceItemSchema = z.object({
  cid: z.string().min(1),
  type: z.enum(["file", "image", "link", "text"]).default("file"),
  title: z.string().optional(),
  description: z.string().optional(),
  timestamp: z.string().optional(),
  geo: z
    .object({
      lat: z.number(),
      lng: z.number()
    })
    .optional()
});

export const ClaimEvidenceDocumentSchema = BaseDocumentSchema.extend({
  type: z.literal("claimEvidence"),
  claimId: z.string().min(1),
  submittedAt: z.string(),
  evidence: z.array(EvidenceItemSchema)
});

export const CommentDocumentSchema = BaseDocumentSchema.extend({
  type: z.literal("comment"),
  requestId: z.union([z.string(), z.number()]).transform((v) => v.toString()),
  parentId: z.union([z.string(), z.number()]).optional().nullable().transform((v) => (v === null || v === undefined ? undefined : v.toString())),
  bodyMarkdown: z.string().min(1)
});

/** What has to be done in a work offer (SHI-337); its URI is `descriptionURI` on chain. */
export const WorkOfferDocumentSchema = BaseDocumentSchema.extend({
  type: z.literal("workOffer"),
  title: z.string().min(1),
  bodyMarkdown: z.string().min(1)
});

/** Evidence for the arbitrator of a work offer. */
export const WorkOfferEvidenceDocumentSchema = BaseDocumentSchema.extend({
  type: z.literal("workOfferEvidence"),
  bodyMarkdown: z.string().min(1)
});

export const DocumentSchema = z.discriminatedUnion("type", [
  RequestDocumentSchema,
  DraftVersionDocumentSchema,
  ClaimEvidenceDocumentSchema,
  CommentDocumentSchema,
  GovernanceProposalDocumentSchema,
  WorkOfferDocumentSchema,
  WorkOfferEvidenceDocumentSchema
]);

export type Attachment = z.infer<typeof AttachmentSchema>;
export type RequestDocument = z.infer<typeof RequestDocumentSchema>;
export type DraftVersionDocument = z.infer<typeof DraftVersionDocumentSchema>;
export type ClaimEvidenceDocument = z.infer<typeof ClaimEvidenceDocumentSchema>;
export type CommentDocument = z.infer<typeof CommentDocumentSchema>;
export type GovernanceProposalDocument = z.infer<typeof GovernanceProposalDocumentSchema>;
export type Document = z.infer<typeof DocumentSchema>;
