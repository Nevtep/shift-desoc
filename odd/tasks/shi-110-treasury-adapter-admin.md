# SHI-110 TreasuryAdapter admin
Branch feat/SHI-110/treasury-adapter.

## Specs
- S1 Indexer keeps the current policy per (kind, target) from `PolicyUpdated` (bytes32 kind decoded: TOKEN, DEST, ADAPTER, CAP_BPS) and records `TxBuilt`; `/communities/:id/treasury` returns grouped policies + builds.
- S2 `/communities/[id]/economy/treasury` lists policies and offers setTokenAllowed / setDestinationAllowed / setVaultAdapterAllowed / setCapBps through `ModuleCallForm` (direct only on immediate canCall).
- S3 A spend preview calls `validateSpend` then `buildERC20TransferTx` (view) and shows the Safe-ready target/value/data or the decoded rejection reason. The adapter never executes spends.

## Tasks
- T1 (S1) reducer RED/GREEN, handlers, endpoint. T2 (S2,S3) panel, helpers, i18n file.

## Log
- L1 Source Linear SHI-110. Risk: item 2/3 touched read-only plus admin calls through existing AccessManager authority (treasury path).
