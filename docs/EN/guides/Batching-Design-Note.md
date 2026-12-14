# Batching Design Note

> Process description; not legal, tax or financial advice. Contract behavior is as of the deployed ABIs on 2026-12-14. Companion: [Off-Ramp Playbook](Off-Ramp-Playbook.md).

## Decision

No generic `execute` on `CommunityRegistry`. Use purpose-built atomic functions, EIP-5792 wallet batching, Governor multi-call proposals, Safe MultiSend, and OpenZeppelin `Multicall` inside one contract where needed.

This records the decision (owner, 2026-12) so that it stops being re-proposed. It adds no contract and no code. See [CommunityRegistry](../contracts/CommunityRegistry.md).

## Why there is no generic `execute` in the registry

A registry function that forwards an arbitrary call makes the registry the caller. The target contract then sees `msg.sender == CommunityRegistry`, not the user:

- Gates based on `msg.sender` stop working as intended. `CredentialManager.isMember(account)`, AccessManager `canCall` and role checks, and the restricted modifier on module functions all evaluate the registry. They would either fail for legitimate users or, worse, pass for everybody because the registry holds roles in the community's AccessManager.
- The registry would become a confused deputy: any caller allowed to use `execute` could steer calls that only the registry's own authority should make, including restricted functions.
- Every module would have to reason about "called through the registry" as a special case.

This is a design argument, not a code test: it follows from how Solidity and the AccessManager treat `msg.sender`. The mechanisms below keep the caller identity intact or put the batch under an explicit authority.

## The mechanisms

| Mechanism | Use it when | Example in Shift |
|---|---|---|
| Purpose-built atomic function | A flow that must be all-or-nothing is common enough to deserve one function | Mint community tokens and pay an offer in one transaction (`Marketplace.purchaseWithBacking`, SHI-291); investor deposit plus investment SBT in one call (`InvestmentCohortManager.invest`, SHI-289) |
| EIP-5792 `wallet_sendCalls` | A user signs several calls to different contracts and the wallet can batch them | `approve` plus a purchase from the Manager. Feature-detect with `wallet_getCapabilities`; if the wallet or chain does not support it, fall back to two transactions. The Manager does not use it yet (see SHI-319) |
| Governor multi-call proposal | Governance wants several actions to pass or fail together | `ShiftGovernor.propose(targets, values, calldatas, description)` takes arrays, so one proposal can set several parameters or call several modules; the Timelock executes them in order |
| Safe MultiSend | An admin batch from a Safe that is not the community treasury, or a treasury whose policy would allow it | Safe's MultiSend is executed by `delegatecall`. The community treasury guard rejects every operation that is not a plain `Call` (`TreasuryAdapter.isSafeTxAllowed` requires `Call`; the only delegatecall the guard allows is the one-time handoff helper), so MultiSend is **not available for the community treasury today**. Treasury batches are several separate Safe transactions, or one governance proposal with several actions ([Safe Treasury](Safe-Treasury.md)) |
| OpenZeppelin `Multicall` inside one contract | One contract's own functions are batched by the same caller | A module that exposes several of its own functions to be called together. Today no Shift contract inherits `Multicall`; adding it is a per-contract decision |

Notes on `Multicall`: it runs each call as a `delegatecall` to the contract itself, so `msg.sender` is preserved for every inner call (checked against OpenZeppelin Contracts 5.4.0, `utils/Multicall.sol`, which also appends the ERC-2771 context suffix when a trusted forwarder is in use). That is exactly why it is safe for the contract's own gates, and also why the contract must be written for it: any function reachable through `multicall` is callable in a batch, and a function that assumes one call per transaction (for example a check done once per call, or `msg.value` accounting) needs care, because `msg.value` is shared by all inner calls.

## Decision table

| I want to ... | Use ... |
|---|---|
| Let a member buy an offer from USDC in one step | The atomic function `purchaseWithBacking` |
| Let an investor enter a cohort with one transaction | The atomic function `invest` |
| Approve a token and call a contract from the Manager in one wallet prompt | EIP-5792 `wallet_sendCalls`, with a fallback to two transactions |
| Change several parameters or call several modules, with community approval | A Governor multi-call proposal |
| Run several treasury operations from the community Safe | Separate Safe transactions, or one governance proposal with several actions (MultiSend is rejected by the guard) |
| Batch several functions of one contract for the same caller | OpenZeppelin `Multicall` in that contract |
| Call any function of any module from the registry | Not supported: use the module's own entry point or one of the mechanisms above |

## Explicit non-recommendations

- No generic forwarder or arbitrary-call function in `CommunityRegistry` or any other shared contract.
- No meta-transactions or relayer: out of scope for now. A trusted forwarder would change who `msg.sender` is for every module and needs its own design.
- No new batching contract. If a specific flow keeps needing a batch, give it a purpose-built atomic function.
