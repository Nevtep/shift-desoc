import { describe, expect, it } from "vitest";

import { getI18n } from "../../../lib/i18n";

describe("deploy wizard authority step copy", () => {
  it("does not mention staging in the admin-managed description (es)", () => {
    const text = JSON.stringify(getI18n("es").deployConfig);
    expect(text).not.toMatch(/staging/i);
    expect(getI18n("es").deployConfig.authorityAdminManagedDesc).toBe(
      "Tu wallet de despliegue conserva el rol ADMIN. El timelock no lo recibe.",
    );
  });

  it("does not mention staging in the admin-managed description (en)", () => {
    expect(getI18n("en").deployConfig.authorityAdminManagedDesc).toBe(
      "Your deploy wallet keeps the ADMIN role. The timelock does not receive it.",
    );
  });
});
