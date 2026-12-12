# SHI-234 Chain registry for the Manager
Objective: one typed chain registry in apps/web; every consumer reads it; mainnet is opt-in via env. Branch: claude/imp-shi-234-chain-registry-fd3f70 -> ia/develop. Strategy: ask-on-risk. Runner: `pnpm --filter @shift/web test:unit`.

## Specs
- S1 Registry `apps/web/lib/chains/registry.ts`: id, name, isProduction, explorer base URL, tx/address URL builders, USDC (address+label), enabled set from `NEXT_PUBLIC_CHAIN_IDS` (default `84532`); an unknown id in the env throws loudly.
- S2 Every hardcoded chain fact migrates: `lib/engagements/explorer.ts`, `components/home/deploy-wizard.tsx`, `lib/deploy/stable-tokens.ts`, `hooks/useDeployWizard.ts`, `components/home/deploy-config-steps.tsx`, `components/communities/community-list.tsx`, `components/governance/direct-proposal-create.container.tsx`, `components/wallet/wallet-connect.tsx`, `components/home/onboarding-connect-step.tsx`, `lib/deploy/factory-step-executor.ts`.
- S3 Strict staging guard stays strict on Base Sepolia and never allows a mainnet action unless env explicitly enables that chain.
- S4 Placeholder links (`github.com/Shift-Labs/shift`, `docs.shift.dev`) become configurable (`NEXT_PUBLIC_DOCS_URL`, `NEXT_PUBLIC_REPO_URL`), defaults point to Nevtep/shift-desoc; documented in `.env.example`.
- S5 Guard test fails on raw `84532`, `8453`, `basescan.org`, `etherscan.io` in apps/web source outside the registry (tests, generated ABIs excluded).
- S6 i18n sweep: visible hardcoded English UI strings move to `lib/i18n.ts` (EN/ES parity); non-UI strings left; unmoved list reported.

## Tasks
- T1 (S1) registry + tests, inline
- T2 (S2,S3) migrate consumers, strict guard, inline
- T3 (S4) configurable links, inline
- T4 (S5) guard test, inline
- T5 (S6) i18n sweep, inline
- T6 independent verification (strict-chain guard is a high-risk item 2)

## Log
- L1 SHI-234 issue text and session brief (read the Linear issue; user rules: conventional commits without attribution, EN code, ES+EN UI copy, strict TDD).
- Note: wagmi config lives in `packages/shared/src/wagmi.ts` (Base Sepolia only); adding mainnet transports there is out of scope (needs Base RPC env), listed as follow-up.
- Verification (independent): S1-S5 pass. Fixed: stable-token fallback no longer applies to enabled chains without USDC; invalid docs/repo URL falls back to default with a warning. Accepted: malformed NEXT_PUBLIC_CHAIN_IDS throws loudly by design. Follow-up (out of scope): packages/shared/src/wagmi.ts and lib/contracts.ts remain Base Sepolia only, so enabling 8453 in env fails closed until mainnet transports/addresses are wired.
- i18n: three parallel writers (communities/wallet/deploy -> lib/i18n-chrome.ts; engagements/valuable-actions -> lib/i18n-engagements-ui.ts; drafts/requests -> lib/i18n-drafts-requests.ts). Not moved: strings produced in lib/ (VOTE_BLOCK_MESSAGES, authority-messages, appeal/resolve-expired errors, lib/actions templates, handoff/parameter/module item labels), static metadata titles, enum values, IPFS payload text, developer errors.
