# SHI-150 Split the verification layer deploy under the EIP-7825 gas cap
Branch feat/SHI-150/split-verification-layer. Runner: forge test + vitest. Delivery: ask-on-risk.

## Specs
- S1 `VerificationLayerFactory.deployLayer` (8 creation codes, ~16.2M gas, 3.3% under the 16,777,216 cap) is replaced by `deployCore` (VPT, election, verifier manager, action registry, SBT) and `deployOperations` (engagements, positions, credentials).
- S2 A Foundry test asserts each transaction stays under a budget (11M) so growth cannot silently cross the cap.
- S3 The wizard sends the two transactions, publishes the core addresses after the first (resume skips it) and still reads the final `VerificationLayerDeployed` event / `lastDeploymentByCaller`.
- S4 Hardhat deploy/benchmark scripts follow the split. The wizard already clamps every gas limit to the cap.

## Tasks
- T1 (S1,S2) factory + `test/VerificationLayerFactory.t.sol`. Done (core 10.4M, ops 6.0M).
- T2 (S3,S4) executor + scripts + regenerated bundled artifacts. Done.

## Log
- L1 Source: Linear SHI-150 root-cause evidence (deployLayer 16,218,937 gas).
- L2 Risk: item 3/5 (factory ABI consumed by wizard and scripts; deploy flow). Existing executor suite 127 passing.
