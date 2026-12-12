# SHI-231 Wizard: founder wallets and a mandatory initial governance token amount

Objective: the community deploy wizard collects founder wallets plus a required initial MembershipToken amount, so a Governance-managed community can never be created with zero voting power.
Branch: `claude/feat-shi-231-wizard-founders-8cb8c4` → PR against `ia/develop`. Delivery: single PR, work-unit commits. Runner: `pnpm --filter @shift/web test:unit` (vitest).
Mirror: Engram project `shift-desoc`, topic `odd/shi-231-wizard-founder-power/tasks`.

## Specs

- S1. Issue: "a list of founder wallets (addresses validated, deduplicated) and a required initial amount per wallet; the deployer wallet is always included and receives the same initial amount. The amount must be greater than zero." The config carries `founderWalletsCsv` and `initialTokenAmount` (whole tokens, integer). Founder addresses are valid 0x addresses, case-insensitively deduplicated; a founder equal to the deployer collapses into the deployer entry.
- S2. Issue: "Governance-managed mode must refuse to continue without a positive initial amount and at least one founder." `validateDeploymentConfig` reports an error in `governance_managed` when the amount is missing/zero/non-integer or no founder is listed; the wizard founders step blocks Next with a clear message. Admin-managed keeps the step optional but still validates whatever was typed (an amount without founders is valid; founders without an amount are rejected).
- S3. Issue: "mint the founder tokens through `MembershipToken.mint` or `batchMint` BEFORE the authority handoff, using a temporary minter role that is revoked right after ... prefer one `batchMint`." Already provided on chain by `BootstrapCoordinator.bootstrapInitialization` (one `batchMint` with a borrowed-then-restored MEMBERSHIP_TOKEN_MINTER_ROLE, run while the coordinator still holds ADMIN). The wizard feeds it the deployer + founders at the same amount (deployer first), merged with the optional SHI-203 extra members (founders win on duplicates). No Solidity changes.
- S4. Issue: "Votes must be usable: check whether delegation is required". Verified: `MembershipTokenERC20Votes._update` self-delegates on first receipt, so no separate delegate transaction is needed. The deploy plan and docs state this.
- S5. Planned transactions: `bootstrapInitialization` is planned whenever the amount is positive (always for Governance-managed), so the stepper count matches what the executor sends.
- S6. Access inspection / verification: tests pin that the membership-token `mint`/`batchMint` selectors map to the minter role in access inspection, and a verification check `FOUNDER_VOTING_POWER` (Governance-managed only) passes only when MembershipToken total supply is greater than zero.
- S7. UI copy through `apps/web/lib/i18n.ts` in EN and ES for the new founders step; docs in EN and ES (deploy wizard guide + MembershipTokenERC20Votes doc).

## Non-goals

- No Solidity, no hardhat scripts (SHI-232 owns `scripts/hardhat/*`), no on-chain transactions from this session.
- No per-founder amounts (the issue specifies one amount for all).

## Tasks

- [x] T1 (S1, S2, S5): config fields, validation, plan merge, `hasInitialization`. Inline. Done (see git log)
- [x] T2 (S3, S5): executor feeds deployer + founders into `bootstrapInitialization`; planned-tx test. Inline. Done (see git log)
- [x] T3 (S2, S7): founders wizard step + EN/ES i18n. Inline. Done (see git log)
- [x] T4 (S6): verification check + access-inspection test. Inline. Done (see git log)
- [x] T5 (S4, S7): docs EN/ES. Inline. Done (see git log)
- [x] T6: independent verification pass done; fixes: zero-address founder, amount cap vs MAX_SUPPLY (100M), visible message when a legacy saved session lacks founders. PR pending

## Checks

`pnpm --filter @shift/web test:unit`; `pnpm --filter @shift/web exec tsc --noEmit` (known pre-existing errors in `lib/graphql/queries.test.ts` and `tests/unit/components/deploy-wizard.test.tsx`).

## Open questions

None.

## Log

- L1 (2026-12-12) user request: "Implement Linear SHI-231 'Wizard: founder wallets and a mandatory initial governance token amount at community deploy' ... the deployer wallet always receives the same initial amount too. The deploy sequence must mint the MembershipToken founder power (prefer a single `batchMint`) BEFORE the authority handoff ... handle delegation if the governor snapshot needs it."
- L2 Finding: SHI-203 already ships `bootstrapInitialization` (single batchMint, temp role, auto-delegation in `_update`), so this is a web-only change reusing that path.

- L3 Independent review (read-only subagent): no findings on the authority/handoff path; 3 real findings fixed (zero-address founder, supply-cap validation, silent resume block for legacy sessions).
