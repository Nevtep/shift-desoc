import { useIpfsDocument } from "../../hooks/useIpfsDocument";
import { isIpfsDocumentResponse } from "./helpers";
import { getDraftsRequestsI18n } from "../../lib/i18n-drafts-requests";

export function CommentContent({ cid }: { cid: string }) {
  const t = getDraftsRequestsI18n().requestDetail;
  const { data, isLoading, isError, refetch } = useIpfsDocument(cid, Boolean(cid));
  const commentDoc = isIpfsDocumentResponse(data) ? data : null;

  if (isLoading) {
    return <p className="mt-2 text-xs text-muted-foreground">{t.commentLoading}</p>;
  }
  if (isError) {
    return (
      <div className="mt-2 space-y-1 text-xs">
        <p className="text-destructive">{t.commentLoadFailed}</p>
        <button className="underline" onClick={() => void refetch()}>
          {t.retry}
        </button>
      </div>
    );
  }
  if (!commentDoc?.html?.body) {
    return <p className="mt-2 text-xs text-muted-foreground">{t.commentNoBody}</p>;
  }
  return (
    <article
      className="prose prose-xs mt-2 max-w-none dark:prose-invert"
      dangerouslySetInnerHTML={{ __html: commentDoc.html.body }}
    />
  );
}
