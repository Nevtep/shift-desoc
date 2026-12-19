import { getChainName, getDefaultChainId } from "../../lib/chains/registry";
import { getDraftsRequestsI18n } from "../../lib/i18n-drafts-requests";

export type RequestDetailBodyProps = {
  cid?: string | null;
  hasRequestHubConfig: boolean;
  isIpfsLoading: boolean;
  isIpfsError: boolean;
  ipfsHtml?: string | null;
  onRetryIpfs: () => void;
};

export function RequestDetailBody({
  cid,
  hasRequestHubConfig,
  isIpfsLoading,
  isIpfsError,
  ipfsHtml,
  onRetryIpfs
}: RequestDetailBodyProps) {
  const t = getDraftsRequestsI18n().requestDetail;
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-medium">{t.discussion}</h2>
        {!hasRequestHubConfig ? (
          <span className="text-xs text-destructive">{t.unsupportedNetwork(getChainName(getDefaultChainId()))}</span>
        ) : null}
        {cid ? (
          <a className="text-xs underline" href={`https://gateway.pinata.cloud/ipfs/${cid}`} target="_blank" rel="noreferrer">
            {t.viewOriginal}
          </a>
        ) : null}
      </div>
      {isIpfsLoading ? (
        <p className="text-sm text-muted-foreground">{t.contentLoading}</p>
      ) : isIpfsError ? (
        <div className="space-y-2 text-sm">
          <p className="text-destructive">{t.ipfsLoadFailed}</p>
          <button className="text-xs underline" onClick={() => void onRetryIpfs()}>
            {t.retry}
          </button>
        </div>
      ) : ipfsHtml ? (
        <article
          className="prose prose-sm max-w-none dark:prose-invert"
          dangerouslySetInnerHTML={{ __html: ipfsHtml }}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {t.ipfsNoBody}
        </p>
      )}
    </section>
  );
}
