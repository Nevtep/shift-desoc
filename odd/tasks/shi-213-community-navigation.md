# SHI-213 Per-community navigation and capability flags
Branch feat/SHI-213/community-navigation. Runner: vitest (apps/web). Delivery: single PR into ia/develop.

## Specs
- S1 One in-community navigation with sections Coordination, Governance, Members, Verification, Economy, Commerce, driven by `lib/community-overview/navigation.ts`.
- S2 An item is a link only when the community has every module in `requires` AND the Manager route exists (`implemented`); otherwise it is "unavailable" (hidden) or "coming soon" (non-link). No dead links.
- S3 A section with only unavailable items is hidden; while modules load every item is a non-link "loading".
- S4 EN/ES labels in `communityNav` (lib/i18n.ts). Responsive: stacked on phones, columns from md.
- S5 Legacy `/requests`, `/drafts`, `/governance/proposals` with `?communityId=N` redirect to the community-scoped page.

## How other sessions add a page
Flip `implemented: true` (and adjust `path`) on the item in `COMMUNITY_NAV_ITEMS`; add a new item + `communityNav.items.<key>` EN/ES strings if it does not exist.

## Tasks
- T1 (S1-S3) navigation model + tests. Done.
- T2 (S4) `CommunitySectionNav` in `app/communities/[communityId]/layout.tsx`; removed the overview's dead-link tabs. Done.
- T3 (S5) redirects in next.config.mjs + test. Done.

## Log
- L1 2026-12-12 Source: Linear SHI-213. Valuable actions keep `/community/[id]/valuable-actions` (owned by the verification session); global /engagements, /marketplace, /housing stay until their community-scoped replacements land.
- L2 Risk: none.
