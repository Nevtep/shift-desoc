# SHI-215 Community registry settings (metadata, parent, status)
Branch: imp/SHI-215/registry-edit. Runner: vitest. Risk: item 3 (allowlist gains CommunityRegistry signatures).

## Specs
- S1: Settings page edits metadata via IPFS upload then `updateCommunityMetadataURI` (governance draft; timelock-only).
- S2: Parent form `updateParentCommunity`, validated (non-negative, not self).
- S3: Status form `setCommunityStatus` (direct for community admin, else draft).
- S4: Registry setters are in the proposal allowlist (generator supplement, deterministic).

## Tasks
- T1 allowlist supplement + regenerate (S4)
- T2 metadata helpers + tests (S1, S2)
- T3 SettingsPanel, page, nav item, EN/ES i18n (S1-S3)

## Log
- Verified: web unit suite 584 passed; tsc clean for new files.
