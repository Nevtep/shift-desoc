"use client";

import { useState } from "react";
import type { Abi } from "viem";
import { useAccount, useChainId, useWriteContract } from "wagmi";

import factoryArtifact from "../../abis/ProjectFactory.json" assert { type: "json" };
import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useProjects } from "../../hooks/useProjects";
import { validateProjectInput } from "../../lib/projects/projects";
import { getProjectsI18n } from "../../lib/i18n-projects";

const ABI = factoryArtifact.abi as Abi;

/** ProjectFactory.create is not access-restricted on-chain, so it is a plain wallet call (no AccessManager check). */
export function ProjectsPanel({ communityId }: { communityId: number }) {
  const t = getProjectsI18n();
  const chainId = useChainId();
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const factory = modules?.projectFactory as `0x${string}` | undefined;
  const { data, refetch } = useProjects(communityId);
  const [form, setForm] = useState({ cid: "", token1155: "" });
  const [message, setMessage] = useState<string | null>(null);

  if (!factory) return <p>{t.notDeployed}</p>;
  const error = form.cid || form.token1155 ? validateProjectInput(form) : null;

  async function create() {
    setMessage(null);
    try {
      await writeContractAsync({ address: factory as `0x${string}`, abi: ABI, functionName: "create", args: [form.cid.trim(), form.token1155.trim()] });
      setMessage(t.submitted);
      setForm({ cid: "", token1155: "" });
      void refetch();
    } catch {
      setMessage(t.failed);
    }
  }

  return (
    <div className="space-y-6" data-testid="projects">
      <p className="text-sm">{t.subtitle}</p>
      {data ? (
        <p className="text-sm">
          {t.total}: {data.summary.total}
        </p>
      ) : null}
      {data && data.projects.length === 0 ? <p>{t.none}</p> : null}
      <ul className="space-y-2 text-sm">
        {data?.projects.map((p) => (
          <li key={p.id} className="card-tight" data-testid={`project-${p.projectId}`}>
            #{p.projectId} · {t.creator}: {p.creator} · {t.cid}: {p.cid} · {t.token}: {p.token1155}
          </li>
        ))}
      </ul>

      <section className="card-tight space-y-2 text-sm">
        <h2 className="text-lg font-semibold">{t.createTitle}</h2>
        {!address ? <p>{t.walletDisconnected}</p> : null}
        <label>
          {t.cid}
          <input value={form.cid} onChange={(e) => setForm({ ...form, cid: e.target.value })} />
        </label>
        <label>
          {t.token}
          <input value={form.token1155} onChange={(e) => setForm({ ...form, token1155: e.target.value })} />
        </label>
        {error ? <p role="alert">{t.errors[error]}</p> : null}
        <button type="button" disabled={!address || validateProjectInput(form) !== null} onClick={create}>
          {t.create}
        </button>
        {message ? <p role="status">{message}</p> : null}
      </section>
    </div>
  );
}
