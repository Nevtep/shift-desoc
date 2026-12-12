import Link from "next/link";
import type { Route } from "next";

import { getDraftsRequestsI18n } from "../../lib/i18n-drafts-requests";
import type { DraftView } from "./types";

export function RequestDetailDrafts({
  drafts,
  draftHrefBuilder,
  draftHrefBasePath,
  createDraftHref
}: {
  drafts: DraftView[];
  draftHrefBuilder?: (draft: DraftView) => string;
  draftHrefBasePath?: string;
  createDraftHref: string;
}) {
  const t = getDraftsRequestsI18n().requestDetail;
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-medium">{t.draftsTitle}</h2>
        <Link className="btn-ghost" href={createDraftHref as Route}>{t.createDraft}</Link>
      </div>
      {drafts.length ? (
        <ul className="space-y-2 text-sm">
          {drafts.map((draft) => (
            <li key={draft.id} className="flex flex-wrap items-center gap-2">
              <Link
                className="underline"
                href={(
                  draftHrefBasePath
                    ? `${draftHrefBasePath}/${draft.id}`
                    : draftHrefBuilder
                      ? draftHrefBuilder(draft)
                      : `/drafts/${draft.id}`
                ) as Route}
              >
                {t.draftLabel(draft.id)}
              </Link>
              <span className="text-muted-foreground">{t.draftStatus(draft.status)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{t.noDrafts}</p>
      )}
    </section>
  );
}
