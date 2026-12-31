import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let cookieValue: string | undefined;

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "shift_locale" && cookieValue ? { value: cookieValue } : undefined) })
}));

async function loadServerLocale(appLocale?: string) {
  vi.resetModules();
  if (appLocale === undefined) vi.stubEnv("NEXT_PUBLIC_APP_LOCALE", "");
  else vi.stubEnv("NEXT_PUBLIC_APP_LOCALE", appLocale);
  return (await import("../../../lib/server-locale")).getServerLocale;
}

describe("getServerLocale", () => {
  beforeEach(() => {
    cookieValue = undefined;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the configured default when there is no locale cookie", async () => {
    expect(await (await loadServerLocale("en"))()).toBe("en");
    expect(await (await loadServerLocale("es"))()).toBe("es");
    expect(await (await loadServerLocale(undefined))()).toBe("es");
  });

  it("the cookie wins over the configured default", async () => {
    cookieValue = "es";
    expect(await (await loadServerLocale("en"))()).toBe("es");
    cookieValue = "en";
    expect(await (await loadServerLocale("es"))()).toBe("en");
  });

  it("an unknown cookie value falls back to Spanish like the client", async () => {
    cookieValue = "fr";
    expect(await (await loadServerLocale("en"))()).toBe("es");
  });
});
