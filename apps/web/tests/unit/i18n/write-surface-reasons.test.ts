import { describe, expect, it } from "vitest";

import { describeWriteSurface, describeWriteSurfaceReason, getWriteSurfaceI18n } from "../../../lib/i18n-write-surface";
import type { WriteSurfaceReason } from "../../../lib/admin/write-surface";

const EN: Record<WriteSurfaceReason, string> = {
  wallet_disconnected: "Connect a wallet",
  module_unresolved: "This module is not available for this community",
  modules_unavailable: "The community modules cannot be read on this network; writes are not available",
  modules_unreadable: "The community modules could not be read from the network; who can write is not known yet",
  timelock_without_governor: "Writes go through the community timelock; no governor is registered",
  delayed_grant: "Delayed grant: scheduling is not supported yet",
  needs_role: "Disabled: needs role Credentials: approver",
  needs_function_role: "Disabled: needs the role that guards grantCredential",
  checking: "Checking authority...",
  unverifiable: "Authority could not be verified",
};

describe("write surface reason text (S12)", () => {
  for (const [reason, text] of Object.entries(EN) as [WriteSurfaceReason, string][]) {
    it(`${reason}: EN text, and a different non-empty ES text`, () => {
      const options = { roleId: 16, functionName: "grantCredential" };
      expect(describeWriteSurfaceReason(reason, { ...options, locale: "en" })).toBe(text);
      const es = describeWriteSurfaceReason(reason, { ...options, locale: "es" });
      expect(es).not.toBe("");
      expect(es).not.toBe(text);
      expect(es).not.toContain("{");
    });
  }

  it("names an unknown role id instead of leaving the placeholder", () => {
    expect(describeWriteSurfaceReason("needs_role", { roleId: 999, locale: "en" })).toBe("Disabled: needs role #999");
  });

  it("banner text for direct and proposal surfaces", () => {
    expect(describeWriteSurface({ kind: "direct" }, { locale: "en" })).toBe(getWriteSurfaceI18n("en").banner.direct);
    expect(describeWriteSurface({ kind: "proposal" }, { locale: "es" })).toBe(getWriteSurfaceI18n("es").banner.proposal);
  });
});

describe("write phase text (SHI-301)", () => {
  it("has distinct EN and ES text for simulating, awaiting the signature and confirming", () => {
    for (const locale of ["en", "es"] as const) {
      const t = getWriteSurfaceI18n(locale);
      const texts = [t.simulating, t.awaitingSignature, t.confirming];
      expect(new Set(texts).size).toBe(3);
      texts.forEach((text) => expect(text).not.toBe(""));
    }
    expect(getWriteSurfaceI18n("en").awaitingSignature).toBe("Waiting for your signature…");
    expect(getWriteSurfaceI18n("es").awaitingSignature).toBe("Esperando tu firma…");
  });
});

describe("signature rejected text", () => {
  it("exists in EN and ES and is neutral (no 'simulation')", () => {
    const en = getWriteSurfaceI18n("en").signatureRejected;
    const es = getWriteSurfaceI18n("es").signatureRejected;
    expect(en).toBe("You rejected the signature in your wallet; nothing was sent.");
    expect(es).toBe("Rechazaste la firma en tu wallet; no se envió nada.");
  });
});
