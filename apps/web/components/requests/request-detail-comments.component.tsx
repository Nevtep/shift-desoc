import { useMemo, type FormEvent, type ReactElement } from "react";

import { getDraftsRequestsI18n } from "../../lib/i18n-drafts-requests";
import { CommentContent } from "./comment-content.component";
import { buildCommentTree, commentTreeKey, formatDate } from "./helpers";
import { RoleChip } from "./role-chip.component";
import type { CommentView } from "./types";

export type RequestDetailCommentsProps = {
  comments: CommentView[];
  replyTo: string | null;
  onReplyChange: (value: string | null) => void;
  commentBody: string;
  onCommentBodyChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  commentError?: string | null;
  commentDisabled: boolean;
  isSubmitting: boolean;
  isWriting: boolean;
  isRequestOpen: boolean;
  isModerator: boolean;
  isConnected: boolean;
  hasHiddenComments: boolean;
  requestStatus?: string;
  requestAuthor?: string;
  currentAddress?: string;
  moderatingCommentId?: string | null;
  onModerate: (commentId: string | number, hide: boolean) => void;
  onLoadMore: () => void;
  hasMore: boolean;
  unsupportedNetworkMessage?: string | null;
};

export function RequestDetailComments({
  comments,
  replyTo,
  onReplyChange,
  commentBody,
  onCommentBodyChange,
  onSubmit,
  commentError,
  commentDisabled,
  isSubmitting,
  isWriting,
  isRequestOpen,
  isModerator,
  isConnected,
  hasHiddenComments,
  requestStatus,
  requestAuthor,
  currentAddress,
  moderatingCommentId,
  onModerate,
  onLoadMore,
  hasMore,
  unsupportedNetworkMessage
}: RequestDetailCommentsProps) {
  const t = getDraftsRequestsI18n().requestDetail;
  const commentTree = useMemo(() => buildCommentTree(comments), [comments]);

  const renderCommentTree = (parentKey: string, depth = 0): ReactElement | null => {
    const list = commentTree.get(parentKey) ?? [];
    if (!list.length) return null;

    return (
      <ul className="space-y-2">
        {list.map((comment) => {
          const isHidden = comment.isModerated;
          const isAuthor = requestAuthor && comment.author?.toLowerCase?.() === requestAuthor.toLowerCase();
          const isSelf = currentAddress && comment.author?.toLowerCase?.() === currentAddress.toLowerCase();
          const isModeratorAuthor = isSelf && isModerator;

          return (
            <li key={comment.id} className={`card-tight ${depth ? "ml-4" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{comment.author}</span>
                  {isAuthor ? <RoleChip label={t.roleAuthor} tone="blue" /> : null}
                  {isModeratorAuthor ? <RoleChip label={t.roleModerator} tone="purple" /> : null}
                  {isSelf && !isModeratorAuthor ? <RoleChip label={t.roleYou} tone="slate" /> : null}
                  {comment.status === "pending" ? (
                    <span className="text-xs text-amber-600">{t.pending}</span>
                  ) : null}
                  {comment.status === "failed" ? (
                    <span className="text-xs text-destructive">{t.failed}</span>
                  ) : null}
                  {isHidden ? <span className="text-xs text-amber-700">{t.hidden}</span> : null}
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>{formatDate(comment.createdAt)}</span>
                  <button className="underline" onClick={() => onReplyChange(String(comment.id))}>
                    {t.reply}
                  </button>
                  {isModerator ? (
                    <button
                      className="underline"
                      disabled={Boolean(moderatingCommentId) || isWriting}
                      onClick={() => void onModerate(comment.id, !isHidden)}
                    >
                      {isHidden ? t.unhide : t.hide}
                    </button>
                  ) : null}
                </div>
              </div>
              {isHidden && !isModerator ? (
                <div className="mt-2 rounded border border-dashed border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  {t.hiddenByModerator}
                </div>
              ) : (
                <CommentContent cid={comment.cid} />
              )}
              {renderCommentTree(commentTreeKey(comment.id), depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-medium">{t.commentsTitle}</h2>
        {!isConnected ? <span className="text-xs text-muted-foreground">{t.connectToComment}</span> : null}
      </div>
      {!isModerator && hasHiddenComments ? (
        <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {t.someHidden}
        </div>
      ) : null}

      <form onSubmit={onSubmit} className="space-y-2">
        {replyTo ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{t.replyingTo(replyTo)}</span>
            <button type="button" className="underline" onClick={() => onReplyChange(null)}>
              {t.cancelReply}
            </button>
          </div>
        ) : null}
        {!isRequestOpen ? (
          <p className="text-xs text-muted-foreground">
            {t.commentsClosed(requestStatus?.toLowerCase?.() ?? t.statusUnavailable)}
          </p>
        ) : null}
        <textarea
          required
          value={commentBody}
          onChange={(e) => onCommentBodyChange(e.target.value)}
          disabled={commentDisabled}
          className="min-h-[140px] w-full rounded border border-border bg-background px-3 py-2 text-sm"
          placeholder={t.commentPlaceholder}
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={commentDisabled}
            className="btn-primary"
          >
            {isSubmitting ? t.posting : t.postComment}
          </button>
          {commentError ? <span className="text-xs text-destructive">{commentError}</span> : null}
          {commentDisabled && unsupportedNetworkMessage ? (
            <span className="text-xs text-destructive">{unsupportedNetworkMessage}</span>
          ) : null}
        </div>
      </form>

      {comments.length ? (
        <div className="space-y-2 text-sm">
          {renderCommentTree("root") ?? <p className="text-sm text-muted-foreground">{t.noThreadedComments}</p>}
          <div className="flex items-center gap-3">
            {hasMore ? (
              <button className="text-xs underline" onClick={() => void onLoadMore()}>
                {t.loadMoreComments}
              </button>
            ) : (
              <span className="text-xs text-muted-foreground">{t.endOfThread}</span>
            )}
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t.noComments}</p>
      )}
    </section>
  );
}
