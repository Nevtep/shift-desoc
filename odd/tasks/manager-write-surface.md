# manager-write-surface
Objective: fix black form controls (SHI-239), shared form primitives (SHI-240), one write-surface pattern with a distinct "waiting for signature" state (SHI-301).
Branch: fix/manager-write-surface (base ia/develop). Delivery: single PR. Runner: vitest (`pnpm --filter @shift/web exec vitest run tests/unit --exclude "**/engagement-lifecycle.test.tsx"`).

## Specs
- S1 (SHI-239): form controls (select, input, textarea, option) render with the theme background (cream) and never black; covered by a test over the compiled CSS, not source text.
- S2 (SHI-240): shared primitives `Input`, `Select`, `Button`, `Field` in `apps/web/components/ui`, carrying theme classes explicitly; adopted incrementally (role change form, module call form first).
- S3 (SHI-301): every write is direct, proposal, or disabled with a reason (already `useWriteSurface`); `execute` always simulates first.
- S4 (SHI-301): while the wallet asks for a signature the UI shows "Waiting for your signature…" / "Esperando tu firma…", distinct from "Simulating…" and from "Transaction sent". Phases: simulating, awaiting_signature, confirming.
- S5: every new UI text exists in EN and ES in `lib/i18n-write-surface.ts`.

## Tasks
- [x] T1 (S1) compiled-CSS test + `option` in the base control rule
- [x] T2 (S2) primitives + test; adopt in RoleChangeForm and ModuleCallForm
- [x] T3 (S4, S5) `execute({ onPhase })`, i18n keys, RoleChangeForm and ModuleCallForm phase status
- [ ] T4 (S2, S3) remaining panels still on raw controls or own simulate flows (checkout, invest, params, valuable-actions, projects): follow-up, not in this PR

## Log
- L1 request: SHI-239/240/301 combined branch; strict TDD; EN+ES; other agent owns governance handoff screens.
- L2 finding: `useWriteSurface`, `decideWriteSurface`, banners and proposal drafts already exist on ia/develop; SHI-301 residual work is the signing-phase defect.
- L3 finding: the existing global rule (`@layer base ... bg-background`) is present in the compiled CSS of a local build, so the black controls on staging are not reproducible from source; the new compiled-CSS test pins it, and primitives stop depending on the cascade. Staging may predate that fix; verify after deploy.
- L4 RED observed: hook phase test, role form signature test, i18n test, compiled CSS (option) and primitives tests failed before implementation; GREEN after.
