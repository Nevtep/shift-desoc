import type { CommunityDeploymentConfig } from "../../lib/deploy/config";
import { getChromeI18n } from "../../lib/i18n-chrome";

type Props = {
  value: CommunityDeploymentConfig;
  deployerAddress?: `0x${string}`;
  validationErrors: string[];
  onChange: (next: CommunityDeploymentConfig) => void;
};

function updateField(
  value: CommunityDeploymentConfig,
  onChange: (next: CommunityDeploymentConfig) => void,
  key: keyof CommunityDeploymentConfig,
  nextValue: string
) {
  onChange({
    ...value,
    [key]: nextValue
  });
}

export function DeployConfigForm({ value, deployerAddress, validationErrors, onChange }: Props) {
  const c = getChromeI18n().deployForm;
  return (
    <section className="card space-y-3">
      <h3 className="text-base font-semibold">{c.title}</h3>
      <p className="text-sm text-muted-foreground">
        {c.intro}
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span>{c.communityName}</span>
          <input
            className="w-full rounded border border-border bg-background px-2 py-1.5"
            value={value.communityName}
            onChange={(event) => updateField(value, onChange, "communityName", event.target.value)}
            placeholder={c.communityNamePlaceholder}
          />
        </label>

        <label className="space-y-1 text-sm">
          <span>{c.treasuryVault}</span>
          <input
            className="w-full rounded border border-border bg-background px-2 py-1.5 font-mono text-xs"
            value={value.treasuryVault}
            onChange={(event) => updateField(value, onChange, "treasuryVault", event.target.value)}
            placeholder="0x..."
          />
        </label>

        <label className="space-y-1 text-sm sm:col-span-2">
          <span>{c.communityDescription}</span>
          <textarea
            className="min-h-20 w-full rounded border border-border bg-background px-2 py-1.5"
            value={value.communityDescription}
            onChange={(event) => updateField(value, onChange, "communityDescription", event.target.value)}
            placeholder={c.communityDescriptionPlaceholder}
          />
        </label>

        <label className="space-y-1 text-sm sm:col-span-2">
          <span>{c.metadataUri}</span>
          <input
            className="w-full rounded border border-border bg-background px-2 py-1.5"
            value={value.communityMetadataUri}
            onChange={(event) => updateField(value, onChange, "communityMetadataUri", event.target.value)}
            placeholder="ipfs://..."
          />
        </label>

        <label className="space-y-1 text-sm">
          <span>{c.stableToken}</span>
          <input
            className="w-full rounded border border-border bg-background px-2 py-1.5 font-mono text-xs"
            value={value.treasuryStableToken}
            onChange={(event) => updateField(value, onChange, "treasuryStableToken", event.target.value)}
            placeholder="0x..."
          />
        </label>

        <label className="space-y-1 text-sm">
          <span>{c.supportedTokens}</span>
          <input
            className="w-full rounded border border-border bg-background px-2 py-1.5 font-mono text-xs"
            value={value.supportedTokensCsv}
            onChange={(event) => updateField(value, onChange, "supportedTokensCsv", event.target.value)}
            placeholder="0xTokenA,0xTokenB"
          />
        </label>

        <fieldset className="space-y-2 rounded border border-border p-3 sm:col-span-2">
          <legend className="px-1 text-sm font-medium">{c.initialSetup}</legend>
          <p className="text-xs text-muted-foreground">
            {c.initialSetupHint}
          </p>
          <label className="space-y-1 text-sm">
            <span>{c.initialMembers}</span>
            <input
              className="w-full rounded border border-border bg-background px-2 py-1.5 font-mono text-xs"
              value={value.initialMembersCsv ?? ""}
              onChange={(event) => updateField(value, onChange, "initialMembersCsv", event.target.value)}
              placeholder="0xMember1:100,0xMember2:50"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>{c.initialVerifiers}</span>
            <input
              className="w-full rounded border border-border bg-background px-2 py-1.5 font-mono text-xs"
              value={value.initialVerifiersCsv ?? ""}
              onChange={(event) => updateField(value, onChange, "initialVerifiersCsv", event.target.value)}
              placeholder="0xVerifier1,0xVerifier2,0xVerifier3"
            />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={Boolean(value.includeStarterAction)}
              onChange={(event) => onChange({ ...value, includeStarterAction: event.target.checked })}
            />
            <span>{c.starterAction}</span>
          </label>
        </fieldset>
      </div>

      <p className="text-xs text-muted-foreground">{c.deployerWallet}: {deployerAddress ?? c.notConnected}</p>

      {validationErrors.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-xs text-destructive">
          {validationErrors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-emerald-600">{c.looksValid}</p>
      )}
    </section>
  );
}
