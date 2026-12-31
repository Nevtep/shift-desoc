import { describe, expect, it } from "vitest";
import { decodeFunctionResult, encodeFunctionResult, zeroAddress, type Abi } from "viem";

import artifact from "../../../abis/WorkOffers.json";
import { offerPath, parseChainOffer, parseOfferDto } from "../../../lib/work-offers/offer";
import { ARBITRATOR, ENGAGEMENTS, FUNDER, MODULE, USDC, WORKER } from "./helpers";

const abi = artifact.abi as Abi;
/** What viem returns for `getOffer`: encoded and decoded with the real ABI. */
function chainOffer(over: Record<string, unknown> = {}) {
  const result = {
    terms: {
      funder: FUNDER, fromTreasury: true, actionTypeId: 3n, currency: USDC, amount: 5n, deliveryPeriod: 86400, reviewPeriod: 172800,
      engagements: ENGAGEMENTS, arbitrator: ARBITRATOR, arbitratorExtraData: "0x", descriptionURI: "ipfs://d",
    },
    status: 1, chosenWorker: zeroAddress, worker: zeroAddress, deadline: 0n, engagementsBefore: 0n, engagementId: 0n, approved: false,
    reviewEnds: 0n, disputedAt: 0n, disputeId: 0n,
    ...over,
  };
  const data = encodeFunctionResult({ abi, functionName: "getOffer", result } as never);
  return decodeFunctionResult({ abi, functionName: "getOffer", data } as never);
}

describe("parseChainOffer", () => {
  it("reads an open offer: the zeros of the contract mean nothing yet", () => {
    expect(parseChainOffer(MODULE, 4n, chainOffer())).toMatchObject({
      moduleAddress: MODULE, offerId: 4n, status: "OPEN", fromTreasury: true, actionTypeId: 3n, amount: 5n, deliveryPeriod: 86400, reviewPeriod: 172800,
      descriptionUri: "ipfs://d", chosenWorker: null, worker: null, deadline: null, engagementId: null, approved: null, reviewEnds: null, disputedAt: null,
    });
  });
  it("reads a taken offer, also when nobody had submitted an engagement before", () => {
    expect(parseChainOffer(MODULE, 4n, chainOffer({ status: 2, worker: WORKER, deadline: 9n }))).toMatchObject({ status: "TAKEN", deadline: 9, engagementsBefore: 0n });
  });
  it("reads a dispute", () => {
    const offer = parseChainOffer(MODULE, 4n, chainOffer({ status: 6, worker: WORKER, engagementId: 8n, approved: true, reviewEnds: 7n, disputedAt: 6n }));
    expect(offer).toMatchObject({ status: "DISPUTED", engagementId: 8n, approved: true, reviewEnds: 7, disputedAt: 6 });
  });
  it("an offer that does not exist is null", () => {
    expect(parseChainOffer(MODULE, 4n, chainOffer({ status: 0 }))).toBeNull();
    expect(parseChainOffer(MODULE, 4n, undefined)).toBeNull();
  });
});

describe("parseOfferDto", () => {
  const dto = {
    id: `${MODULE}:4`, communityId: 1, moduleAddress: MODULE, offerId: "4", status: "TAKEN", funder: FUNDER, fromTreasury: false, actionTypeId: "3",
    currency: USDC, amount: "5", deliveryPeriod: "86400", reviewPeriod: "172800", engagementsAddress: ENGAGEMENTS, arbitrator: ARBITRATOR,
    arbitratorExtraData: "0x", descriptionUri: "ipfs://d", chosenWorker: null, worker: WORKER, deadline: "9", engagementsBefore: null, engagementId: null,
    juryApproved: null, reviewEnds: null, disputeId: null, disputedBy: null, disputedAt: null, ruling: null, ruledForWorker: null, closedHow: null,
    closedBy: null, paidTo: null, paidAmount: null, closedTxHash: null, closedAt: null, cannotTakeAgain: [], publishedTxHash: "0x1", publishedAt: "2026-01-01T00:00:00.000Z",
  };
  it("maps the indexer row to the same shape", () => {
    expect(parseOfferDto(dto)).toMatchObject({ offerId: 4n, status: "TAKEN", worker: WORKER, deadline: 9, amount: 5n, engagementsBefore: null });
  });
  it("a status it does not know is null, not a guess", () => {
    expect(parseOfferDto({ ...dto, status: "SOMETHING" })).toBeNull();
  });
});

it("offerPath carries the module, so offers of a replaced module keep their page", () => {
  expect(offerPath(7, MODULE, 4n)).toBe(`/communities/7/coordination/work-offers/${MODULE}/4`);
});
