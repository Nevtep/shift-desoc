# SHI-113 Housing admin

Objective: an admin creates housing units and publishes their booking offers; reservations and occupancy are visible. Branch: feat/SHI-113/housing-admin (stacked on SHI-221). Runner: vitest.

## Specs
- S1: `createUnit` form through ModuleCallForm with the `housingManager` allowlist target (direct when AccessManager grants, otherwise governance proposal); cancellation bps validated 0..10000.
- S2: Unit owner publishes the HOUSING offer (`Marketplace.createOffer` kind 1, stablecoin only) for each unit.
- S3: Admin sees units, reservations and totals from the SHI-221 projection.

## Tasks
- T1 (S1,S2) `housing-admin` helpers + tests (RED first).
- T2 (S1-S3) admin panel, EN/ES strings, route `commerce/housing/admin`.

## Log
- L1: Closes the gap noted in SHI-221: HOUSING offers can now be created from the Manager.
- Risk: item 2 (createUnit is AccessManager-restricted; fail-closed via canCall).
