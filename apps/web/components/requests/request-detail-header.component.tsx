
import { getDraftsRequestsI18n } from "../../lib/i18n-drafts-requests";
import { formatDate, statusBadge } from "./helpers";
import type { RequestStatus } from "./types";
import { Select } from "../ui/select";

export type RequestDetailHeaderProps = {
  title: string;
  requestId: number;
  communityId: number;
  author: string;
  status: RequestStatus;
  submittedAt?: string | number | Date | null;
  tags?: string[];
  isWriting: boolean;
  canModerate: boolean;
  statusDraft: string | null;
  statusOptions: { key: string; label: string; value: number }[];
  onStatusDraftChange: (value: string) => void;
  onStatusUpdate: () => void;
  isUpdatingStatus: boolean;
};

export function RequestDetailHeader({
  title,
  requestId,
  communityId,
  author,
  status,
  submittedAt,
  tags,
  isWriting,
  canModerate,
  statusDraft,
  statusOptions,
  onStatusDraftChange,
  onStatusUpdate,
  isUpdatingStatus
}: RequestDetailHeaderProps) {
  const t = getDraftsRequestsI18n().requestDetail;
  return (
    <section className="space-y-3">
      <div className="card">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-medium">{title}</h2>
          <span className="text-xs text-muted-foreground">{t.idLabel(requestId)}</span>
        </div>
        <dl className="mt-3 grid gap-2 text-sm text-muted-foreground">
          <div className="flex items-center gap-2">
            <dt className="font-medium text-foreground">{t.community}</dt>
            <dd>{communityId}</dd>
          </div>
          <div className="flex items-center gap-2">
            <dt className="font-medium text-foreground">{t.author}</dt>
            <dd>{author}</dd>
          </div>
          <div className="flex items-center gap-2">
            <dt className="font-medium text-foreground">{t.status}</dt>
            <dd>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${statusBadge(status).className}`}>
                {statusBadge(status).label}
              </span>
            </dd>
          </div>
          <div className="flex items-center gap-2">
            <dt className="font-medium text-foreground">{t.submitted}</dt>
            <dd>{formatDate(submittedAt)}</dd>
          </div>
        </dl>
        {tags?.length ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {tags.map((tag) => (
              <span key={tag} className="rounded-full bg-muted px-2 py-0.5 text-xs uppercase tracking-wide">
                {tag}
              </span>
            ))}
          </div>
        ) : null}

        {canModerate ? (
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{t.moderation}</span>
            <Select
              value={statusDraft ?? statusOptions[0]?.key}
              onChange={(e) => onStatusDraftChange(e.target.value)}
              className="rounded border border-border bg-background px-2 py-1 text-xs"
              disabled={isUpdatingStatus || isWriting}
            >
              {statusOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </Select>
            <button
              type="button"
              onClick={() => void onStatusUpdate()}
              disabled={isUpdatingStatus || isWriting}
              className="btn-primary-sm"
            >
              {isUpdatingStatus ? t.updating : t.updateStatus}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
