"use client";

import { useState } from "react";
import type { Abi } from "viem";
import { useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useCommunityRegistryRecord } from "../../hooks/useCommunityRegistryRecord";
import { getSettingsI18n } from "../../lib/i18n-settings";
import { buildCommunityMetadata, cidToUri, validateParentId } from "../../lib/settings/metadata";
import { ModuleCallForm, type ModuleCallFormLabels } from "../admin/module-call-form";
import { SbtAddOnsPanel } from "./sbt-add-ons-panel";

export function SettingsPanel({ communityId }: { communityId: number }) {
  const t = getSettingsI18n();
  const chainId = useChainId();
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { registry, record, isLoading, isError } = useCommunityRegistryRecord(communityId);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [image, setImage] = useState("");
  const [uri, setUri] = useState<string | null>(null);
  const [uploadState, setUploadState] = useState<{ busy: boolean; error?: string }>({ busy: false });

  if (!registry) return <p role="alert">{t.moduleMissing}</p>;

  const labels = (title: string): ModuleCallFormLabels => ({
    title,
    submitDirect: t.submitDirect,
    submitGovernance: t.submitGovernance,
    authorityVerified: t.authorityVerified,
    authorityGovernance: t.authorityGovernance,
    authorityChecking: t.authorityChecking,
    walletDisconnected: t.walletDisconnected,
    moduleMissing: t.moduleMissing,
    success: t.success,
    draftSaved: t.draftSaved,
    draftFailed: t.draftFailed,
    governanceLink: t.governanceLink,
  });
  const abi = registry.abi as Abi;
  const common = { communityId, targetId: "communityRegistry" as const, target: registry.address, accessManager: modules?.accessManager, abi };

  async function upload() {
    setUploadState({ busy: true });
    try {
      const res = await fetch("/api/ipfs/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payload: buildCommunityMetadata({ name, description, image }) }),
      });
      const json = (await res.json()) as { cid?: string; error?: string };
      if (!res.ok || !json.cid) throw new Error(json.error ?? "upload failed");
      setUri(cidToUri(json.cid));
      setUploadState({ busy: false });
    } catch (error) {
      setUploadState({ busy: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      {isLoading ? <p>{t.loading}</p> : null}
      {isError ? <p role="alert">{t.readError}</p> : null}

      <section className="card-tight space-y-3" data-testid="settings-metadata">
        <h2 className="text-lg font-semibold">{t.metadataTitle}</h2>
        {record ? (
          <p className="text-xs text-muted-foreground">
            {t.current}: <span className="font-mono break-all">{record.metadataURI || "—"}</span>
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span className="font-medium">{t.nameLabel}</span>
            <input className="w-full rounded-md border px-2 py-1" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="space-y-1 text-sm">
            <span className="font-medium">{t.imageLabel}</span>
            <input className="w-full rounded-md border px-2 py-1" value={image} onChange={(e) => setImage(e.target.value)} />
          </label>
          <label className="space-y-1 text-sm sm:col-span-2">
            <span className="font-medium">{t.descriptionLabel}</span>
            <textarea className="w-full rounded-md border px-2 py-1" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
        </div>
        <button className="btn-ghost" onClick={() => void upload()} disabled={uploadState.busy || !(name || description || image)}>
          {uploadState.busy ? t.uploading : t.uploadButton}
        </button>
        {uploadState.error ? <p role="alert" className="text-sm text-red-700">{`${t.uploadFailed} ${uploadState.error}`}</p> : null}
        {uri ? (
          <ModuleCallForm
            key={uri}
            {...common}
            functionName="updateCommunityMetadataURI"
            timelockGated
            fields={[{ name: "uri", label: t.uriLabel, kind: "text", defaultValue: uri }]}
            buildArgs={(v) => [BigInt(communityId), v.uri]}
            summary={(v) => `${t.summaryMetadata}: ${String(v.uri)}`}
            labels={labels(t.metadataTitle)}
          />
        ) : null}
      </section>

      <section className="space-y-2" data-testid="settings-parent">
        {record ? (
          <p className="text-xs text-muted-foreground">
            {t.current}: {record.parentCommunityId === 0n ? t.parentNone : String(record.parentCommunityId)}
          </p>
        ) : null}
        <ModuleCallForm
          {...common}
          functionName="updateParentCommunity"
          timelockGated
          fields={[{ name: "parent", label: t.parentLabel, kind: "text", defaultValue: record ? String(record.parentCommunityId) : "0" }]}
          buildArgs={(v) => {
            const parsed = validateParentId(String(v.parent), communityId);
            if (!parsed.ok) throw new Error(`${t.parentLabel}: ${parsed.reason}`);
            return [BigInt(communityId), parsed.value];
          }}
          summary={(v) => `${t.summaryParent}: ${String(v.parent)}`}
          labels={labels(t.parentTitle)}
        />
      </section>

      <section data-testid="settings-status">
        <ModuleCallForm
          {...common}
          functionName="setCommunityStatus"
          fields={[{ name: "active", label: t.statusLabel, kind: "bool", defaultValue: record ? String(record.active) : "true" }]}
          buildArgs={(v) => [BigInt(communityId), v.active]}
          summary={(v) => `${t.summaryStatus}: ${String(v.active)}`}
          labels={labels(t.statusTitle)}
        />
      </section>

      <SbtAddOnsPanel communityId={communityId} />
    </div>
  );
}
