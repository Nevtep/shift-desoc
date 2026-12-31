# JuryRandomness Contract

JuryRandomness gets the **random number that draws each jury**. It asks Chainlink VRF v2.5 for the number, stores it and assigns the jury with it. [Engagements](Engagements.md) asks for one number per submitted work and one per appeal.

## Purpose & Role

- Nobody chooses or predicts a jury: not the person who submits the work, the verifiers, the community or the network.
- Whoever submits work or an appeal pays the draw **in the network's native currency, in the same transaction**. Nobody needs LINK and nobody sends a second transaction.
- What is paid above the price comes back in that same transaction.
- If the jury cannot be assigned when the number arrives, the number stays stored and anyone finishes the assignment later with that same number.

One JuryRandomness is deployed per community. Engagements keeps its address in `juryRandomness`. Code: `contracts/modules/JuryRandomness.sol`.

## Core Architecture

```solidity
constructor(address manager, address wrapper_, uint16 confirmations_)

uint256 public constant MAX_CALLBACK_GAS = 2_400_000;  // most gas an answer can use

IVRFV2PlusWrapper public immutable wrapper;            // Chainlink's contract on this network
uint16 public immutable confirmations;                 // blocks the oracle waits before answering

mapping(uint256 => Request) public requests;           // request id => assigner, status, selectionId, number
```

`selectionId` is the engagement id for the jury of a submitted work, and `2^128 + appealId` for the jury of an appeal.

| Status of a request | Meaning |
| --- | --- |
| `NONE` (0) | The request does not exist |
| `REQUESTED` (1) | Paid, the number has not arrived |
| `ANSWERED` (2) | The number is stored, the jury is not assigned |
| `FINISHED` (3) | The jury is assigned, or the work was already closed and the number was ignored |

## How a Jury Is Drawn

```mermaid
sequenceDiagram
    participant P as Participant
    participant E as Engagements
    participant VM as VerifierManager
    participant JR as JuryRandomness
    participant V as Chainlink VRF

    P->>E: submit or submitAppeal, with the payment
    E->>VM: freezeJury(selectionId, panelSize, excluded)
    VM-->>E: number of candidates
    E->>JR: price(callbackGas)
    E->>JR: request(selectionId, callbackGas) with the exact price
    JR->>V: requestRandomWordsInNative
    E-->>P: what was paid above the price
    Note over V: waits for the configured confirmations
    V->>JR: rawFulfillRandomWords(requestId, number)
    JR->>JR: stores the number
    JR->>E: assignJury(selectionId, number)
    alt The jury can be assigned
        E->>VM: drawJury(selectionId, number)
        VM-->>E: jurors
        Note over E: the time to vote starts now
    else The assignment fails
        Note over JR: AssignmentFailed, the number stays stored
        P->>JR: finishAssignment(requestId), open to anyone
        JR->>E: assignJury(selectionId, number)
    end
```

1. **The work is submitted.** `Engagements.submit` or `Engagements.submitAppeal` is called with a payment.
2. **The candidates are fixed.** [VerifierManager](VerifierManager.md) stores who can be drawn, with which weights and who is excluded. With too few verifiers the transaction reverts, so nobody pays for a draw that cannot succeed.
3. **The draw is paid.** Engagements computes the gas the answer needs, asks the price, pays exactly that and returns the rest to the caller.
4. **The number arrives** in another transaction, sent by Chainlink. The wait is short: the Manager calls a draw late after 5 minutes.
5. **The jury is assigned** in that same transaction, and the time to vote starts.

## Paying for the Draw

- The price is in the network's native currency. It depends on the gas price of the transaction, the number of verifiers and the size of the panel.
- `Engagements.juryPrice(typeId, gasPrice)` gives the price before sending. Send a margin: the gas price can rise until the transaction is included, and the excess comes back.
- With too little payment the transaction reverts with `InsufficientPayment(required)`.
- A contract wallet that cannot receive native currency cannot receive the excess, and the transaction reverts with `RefundFailed`. It must send **the exact price**.
- The Manager shows the price before signing, sends twice the quote, and sends the exact price when the wallet cannot receive the excess.

## Key Functions & Logic

| Function | Caller | Effect |
| --- | --- | --- |
| `request(selectionId, callbackGas)` (payable) | `JURY_RANDOMNESS_CALLER_ROLE` (23), held by Engagements | Requests one number and pays it. Returns the request id |
| `rawFulfillRandomWords(requestId, randomWords)` | Only the Wrapper | Stores the number and tries to assign the jury. A repeated or unknown answer changes nothing |
| `finishAssignment(requestId)` | Anyone | Assigns a jury whose number is stored. Reverts with `NothingToFinish` in any other status |
| `price(callbackGas)` | View | Price inside a transaction: it uses that transaction's gas price |
| `quote(callbackGas, gasPrice)` | View | Price at a given gas price, for a quote outside a transaction |
| `requests(requestId)` | View | Who asked, the status, the selection id and the number |

`Engagements.assignJury(selectionId, number)` is restricted to `ENGAGEMENTS_JURY_ASSIGNER_ROLE` (24), held by JuryRandomness. The roles are in the [Access Role Matrix](../guides/Access-Role-Matrix.md).

### Events

| Event | Emitted by | When |
| --- | --- | --- |
| `JuryRequested(engagementId, appealId, requestId, randomness, price)` | Engagements | The number was requested and paid. `appealId` is 0 for the first jury |
| `NumberReceived(requestId, selectionId, number)` | JuryRandomness | The number arrived and is stored |
| `AssignmentFailed(requestId, selectionId)` | JuryRandomness | The number is stored but the jury was not assigned |
| `JurorsSelected(selectionId, communityId, jurors, powers, seed, weighted)` | VerifierManager | The jury was drawn. `seed` is the random number |
| `JurorsAssigned(engagementId, jurors)` | Engagements | The jury of a submitted work was assigned |
| `AppealJurorsAssigned(appealId, engagementId, jurors)` | Engagements | The jury of an appeal was assigned |
| `JuryRandomnessSet(oldRandomness, newRandomness)` | Engagements | The community changed its JuryRandomness |

## Settings

Both settings are fixed in the constructor. Changing one means deploying another JuryRandomness and pointing Engagements to it with `setJuryRandomness`.

- **Wrapper:** Chainlink's `VRFV2PlusWrapper` of the network.
- **Confirmations:** blocks the oracle waits before it answers. The four networks below accept 0.

| Network | Wrapper |
| --- | --- |
| Base | `0xb0407dbe851f8318bd31404A49e658143C982F23` |
| Base Sepolia | `0x7a1BaC17Ccc5b313516C5E16fb24f7659aA5ebed` |
| Arbitrum One | `0x14632CD5c12eC5875D41350B55e825c54406BaaB` |
| Arbitrum Sepolia | `0x29576aB8152A09b9DC634804e4aDE73dA1f3a3CC` |

Checked on 2026-12-20 against Chainlink's list of supported networks and by calling each contract (`VRFV2PlusWrapper 1.0.0`). Check the address again before deploying. Any other network needs its own Wrapper.

As a reference, at the gas prices of that day an answer of 1,000,000 gas cost 0.000011 ETH on Base and 0.000036 ETH on Arbitrum One.

## What Is Fixed When Requesting

| Fixed when the work or the appeal is submitted | Read when the number arrives |
| --- | --- |
| The eligible verifiers and their power | The VerifierManager that Engagements uses |
| Who is excluded: the participant, and for an appeal also every original juror | Whether the work or the appeal is still open |
| The panel size and the approvals required | |
| Whether the draw is weighted, and the cap of a weight | |
| The time to vote | |
| The JuryRandomness that was used | |

A change to the verifiers, a ban, a parameter or an update of the action type does not change a jury that was already requested. A verifier banned after the request can still be drawn.

The time to vote is at least **1 hour** and starts when the jury is assigned.

## When Something Is Late or Fails

| Situation | What happens |
| --- | --- |
| The number is late | The work waits. It cannot be requested again |
| The time to vote passes and the jury of a work was not assigned | Anyone can call `Engagements.resolveExpired`. The work ends **rejected**, and the person has to appeal and pay another draw |
| 7 days pass and the jury of an appeal was not assigned | Anyone can call `Engagements.resolveExpiredAppeal`. The rejection becomes final |
| The number arrives after the work or the appeal was closed | It is ignored |
| The number arrives while the work is open but past its time | The jury is assigned and has its full time to vote |
| The assignment fails | The number stays stored. Anyone calls `finishAssignment(requestId)`, as many times as needed, until it works |

To find a request, read its `JuryRequested` event or ask the indexer: `GET /communities/:communityId/jury-requests?status=NUMBER_RECEIVED` lists the juries waiting for `finishAssignment`. See the [Developer Integration Guide](../guides/Developer-Integration-Guide.md#jury-draws).

## Safety Rules

- Each work and each appeal gets one request, ever. Nobody can ask for a second number, not even when the first one never arrives.
- Everything that decides the result is fixed before the number exists.
- The number is stored before anything else. A failed assignment never loses it, and it is always finished with that same number.
- Only the Wrapper can deliver a number. Only JuryRandomness can assign a jury, and only Engagements can ask for a number.
- Answers are matched by request id, in any order. A request id that was already used is refused (`RequestIdUsed`).
- An answer that needs more gas than `MAX_CALLBACK_GAS` is refused before paying (`CallbackGasTooHigh`).
- The contract holds no money: it passes the payment to the Wrapper.

## Integration Points

- **Engagements:** requests the number (`submit`, `submitAppeal`) and assigns the jury (`assignJury`).
- **VerifierManager:** fixes the candidates (`freezeJury`) and draws from them (`drawJury`).
- **Chainlink:** any contract that implements `IVRFV2PlusWrapper`. Another provider is another contract that implements `IJuryRandomness`, with no change in Engagements.
- **Deployment:** see the [redeploy checklist](../guides/Base-Sepolia-Redeploy-Checklist.md). To test a draw, see the [validation runbook](../guides/BaseSepolia-Admin-Validation-Runbook.md#27-test-a-jury-draw).
- **Indexer:** stores each request and its state, with the routes in the [Developer Integration Guide](../guides/Developer-Integration-Guide.md#jury-draws).

## Operating Notes

- **Replacing JuryRandomness.** Call `Engagements.setJuryRandomness(newRandomness)` and give the new contract the role 24 and map its `request` function to the role 23, which Engagements already holds. Requests already made finish in the contract they used, so it must keep the role 24 until none is waiting. Until you revoke that role, VERIFY, the deploy wizard and the handoff page fail: they accept only the current provider as holder, because the role lets its holder choose a jury. The message gives the command that revokes it. Finish the replacement before a handoff.
- **Replacing VerifierManager.** The candidates of a waiting jury are stored in the VerifierManager that fixed them. After a change, the waiting juries cannot be assigned until the previous VerifierManager is set again. Then anyone calls `finishAssignment`. Replace it when no jury is waiting.
- **Replacing Engagements.** Deploy a new VerifierManager with it: the engagement ids start again at 1 and the previous VerifierManager already used them.

## Accepted Limits

- **Verifiers for each panel size.** An answer can use a limited amount of gas, so a large panel can only be drawn from a shorter list:

  | Panel size | Largest list of eligible verifiers |
  | --- | --- |
  | Up to 7 | 767 |
  | 9 | 664 |
  | 15 | 319 |
  | 20 | 164 |
  | 25 | 63 |
  | 27 | 31 |
  | 28 or more | None |

  Above the limit, submitting work and appealing revert with `TooManyCandidates` or `CallbackGasTooHigh`. Nobody pays. The community has to lower the panel size of the action or the number of verifiers.
- **Gas of the first submission after the list of verifiers changes.** That transaction stores the new list, and the next ones reuse it. It costs about 0.61 million gas with 10 verifiers, 2.15 million with 100 and 13.7 million with 767.
- **A number that never arrives.** The work ends rejected. The person has to appeal and pay again. What was paid for the first draw does not come back.
- **A late number can be seen before it is used.** The participant could close the work with `resolveExpired` to avoid that jury, but only after the time to vote passed without an answer, which is at least 1 hour, and an appeal has to be paid.
- **The authority can stop a jury it already knows**, by replacing VerifierManager or removing a role. A community trusts its governance for this.
- **A change of gas costs on the network** can make the answers run out of gas. The number stays stored and the jury is assigned with `finishAssignment`.
