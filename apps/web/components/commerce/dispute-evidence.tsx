"use client";

import { useDisputeEvidence, EVIDENCE_PAGE_SIZE } from "../../hooks/useDisputeEvidence";
import { evidenceHref } from "../../lib/commerce/disputes";
import { getDisputesI18n } from "../../lib/i18n-commerce-disputes";
import { shortAddress } from "../../lib/treasury/format";

/** ERC-1497 evidence of one dispute, as indexed from `CommerceDisputes.Evidence` (SHI-295). */
export function DisputeEvidence({ communityId, disputeId }: { communityId: number; disputeId: string }) {
  const t = getDisputesI18n();
  const { evidence, isLoading, isError } = useDisputeEvidence(communityId, disputeId);

  return (
    <div className="space-y-1">
      <h3 className="font-semibold">{t.evidenceTitle}</h3>
      {isLoading ? <p>{t.evidenceLoading}</p> : null}
      {isError ? <p role="alert">{t.evidenceUnavailable}</p> : null}
      {evidence && evidence.length === 0 ? <p>{t.noEvidence}</p> : null}
      {evidence && evidence.length > 0 ? (
        <ul className="space-y-1">
          {evidence.map((item) => {
            // The URI is written on chain by a party: only web and IPFS schemes become links.
            const href = evidenceHref(item.uri);
            return (
              <li key={item.id} className="break-all">
                {item.party ? <code className="text-xs">{shortAddress(item.party)}</code> : null} · {item.at.slice(0, 10)} ·{" "}
                {href ? (
                  <a className="underline" href={href} target="_blank" rel="noopener noreferrer">
                    {item.uri}
                  </a>
                ) : (
                  <span>{item.uri}</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {evidence && evidence.length >= EVIDENCE_PAGE_SIZE ? <p>{t.evidenceTruncated}</p> : null}
    </div>
  );
}
