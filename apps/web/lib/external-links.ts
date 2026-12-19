/** Configurable outbound links (SHI-234): no placeholder repositories or docs hosts in the UI. */

const DEFAULT_REPO_URL = "https://github.com/Nevtep/shift-desoc";

function readUrl(name: string, value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (!/^https?:\/\//i.test(trimmed)) {
    // A cosmetic footer link must not take the page down: warn and use the default.
    console.warn(`${name} must be an http(s) URL; ignoring "${trimmed}".`);
    return undefined;
  }
  return trimmed.replace(/\/+$/, "");
}

export function getRepoUrl(): string {
  return readUrl("NEXT_PUBLIC_REPO_URL", process.env.NEXT_PUBLIC_REPO_URL) ?? DEFAULT_REPO_URL;
}

export function getDocsUrl(): string {
  return readUrl("NEXT_PUBLIC_DOCS_URL", process.env.NEXT_PUBLIC_DOCS_URL) ?? `${getRepoUrl()}/tree/main/docs`;
}
