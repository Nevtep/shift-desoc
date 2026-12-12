import { afterEach, describe, expect, it } from "vitest";

import { getDocsUrl, getRepoUrl } from "../../../lib/external-links";

const saved = { docs: process.env.NEXT_PUBLIC_DOCS_URL, repo: process.env.NEXT_PUBLIC_REPO_URL };

afterEach(() => {
  for (const [key, value] of [
    ["NEXT_PUBLIC_DOCS_URL", saved.docs],
    ["NEXT_PUBLIC_REPO_URL", saved.repo]
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("external links", () => {
  it("defaults to the real repository and its docs folder", () => {
    delete process.env.NEXT_PUBLIC_DOCS_URL;
    delete process.env.NEXT_PUBLIC_REPO_URL;
    expect(getRepoUrl()).toBe("https://github.com/Nevtep/shift-desoc");
    expect(getDocsUrl()).toBe("https://github.com/Nevtep/shift-desoc/tree/main/docs");
  });

  it("derives docs from a configured repo and honours an explicit docs url", () => {
    process.env.NEXT_PUBLIC_REPO_URL = "https://github.com/acme/fork/";
    delete process.env.NEXT_PUBLIC_DOCS_URL;
    expect(getDocsUrl()).toBe("https://github.com/acme/fork/tree/main/docs");
    process.env.NEXT_PUBLIC_DOCS_URL = "https://docs.acme.org";
    expect(getDocsUrl()).toBe("https://docs.acme.org");
  });

  it("ignores non-http(s) values and falls back to the default", () => {
    process.env.NEXT_PUBLIC_DOCS_URL = "javascript:alert(1)";
    delete process.env.NEXT_PUBLIC_REPO_URL;
    expect(getDocsUrl()).toBe("https://github.com/Nevtep/shift-desoc/tree/main/docs");
  });
});
