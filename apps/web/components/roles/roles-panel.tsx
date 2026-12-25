"use client";

import { useState } from "react";
import { useAccount, useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useRoles } from "../../hooks/useRoles";
import { getRolesI18n } from "../../lib/i18n-roles";
import { shortAddress } from "../../lib/members/members";
import { ADMIN_ROLE_ID, accessRoleLabelKey, communityRoleLabelKey } from "../../lib/roles/roles";
import { RoleChangeForm } from "./role-change-form";

export function RolesPanel({ communityId }: { communityId: number }) {
  const t = getRolesI18n();
  const names = t.roleNames as Record<string, string>;
  const chainId = useChainId();
  const account = useAccount();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { roles, isLoading, isError, refetch } = useRoles(communityId);
  const [revoking, setRevoking] = useState<{ source: "access" | "community"; roleKey: string; account: string } | null>(null);

  const adminHolders = roles.filter((r) => r.source === "access" && r.roleKey === String(ADMIN_ROLE_ID)).map((r) => r.account);
  const protectedAccounts = [modules?.timelock, account.address].filter(Boolean) as string[];
  const context = { adminHolders, protectedAccounts };

  const label = (source: "access" | "community", key: string) =>
    source === "access"
      ? `${key} · ${names[accessRoleLabelKey(Number(key)) ?? ""] ?? "?"}`
      : names[communityRoleLabelKey(key) ?? ""] ?? shortAddress(key);

  const renderTable = (source: "access" | "community") => {
    const rows = roles.filter((r) => r.source === source);
    if (rows.length === 0) return <p>{t.empty}</p>;
    return (
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left">
            <th>{t.colRole}</th>
            <th>{t.colHolder}</th>
            {source === "access" ? <th>{t.colDelay}</th> : null}
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-testid="role-row">
              <td className="py-1">{label(source, r.roleKey)}</td>
              <td className="font-mono">{shortAddress(r.account)}</td>
              {source === "access" ? <td>{r.delay}</td> : null}
              <td>
                <button className="btn-ghost" onClick={() => setRevoking({ source, roleKey: r.roleKey, account: r.account })}>
                  {t.revoke}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  };

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      {isLoading ? <p>{t.loading}</p> : null}
      {isError ? <p role="alert">{t.indexerError}</p> : null}

      <section className="card-tight space-y-3 overflow-x-auto">
        <h2 className="text-lg font-semibold">{t.accessTitle}</h2>
        {renderTable("access")}
        <RoleChangeForm communityId={communityId} source="access" action="grant" accessManager={modules?.accessManager} context={context} onDone={() => void refetch()} />
      </section>

      <section className="card-tight space-y-3 overflow-x-auto">
        <h2 className="text-lg font-semibold">{t.communityTitle}</h2>
        {renderTable("community")}
        <RoleChangeForm communityId={communityId} source="community" action="grant" accessManager={modules?.accessManager} context={context} onDone={() => void refetch()} />
      </section>

      {revoking ? (
        <RoleChangeForm
          key={`${revoking.source}:${revoking.roleKey}:${revoking.account}`}
          communityId={communityId}
          source={revoking.source}
          action="revoke"
          accessManager={modules?.accessManager}
          context={context}
          initial={{ roleKey: revoking.roleKey, account: revoking.account }}
          onDone={() => {
            setRevoking(null);
            void refetch();
          }}
        />
      ) : null}
    </div>
  );
}
