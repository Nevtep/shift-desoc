import { beforeEach, describe, expect, test, vi } from "vitest";
import { storeOffers } from "../../ponder.schema";
import { emit } from "../support/ponder-stub";
import { createFakeDb, fakeEvent } from "../support/fake-indexing-db";

import "../../src/commerce/store-handlers";

const CATALOG = "0x5c00000000000000000000000000000000000001";
const ROLE = `0x${"0".repeat(64)}`;
let db: any;
const readContract = vi.fn();
const context = () => ({ db, network: { chainId: 84532 }, client: { readContract } });
const ev = (args: Record<string, unknown>, logIndex: number) => fakeEvent(args, { emitter: CATALOG, logIndex });
const offer = () => db.__rows(storeOffers)[0];
const create = () =>
  emit("StoreCatalog:OfferCreated", ev({ offerId: 1n, communityId: 1n, deliveryRole: ROLE, stockType: 1, provider: CATALOG, productId: 0n }, 0), context());

beforeEach(async () => {
  db = createFakeDb();
  db.__seedWindow({ emitterAddress: CATALOG, communityId: 1, moduleKey: "STORE_CATALOG" });
  readContract.mockReset();
  readContract.mockResolvedValue({ basePrice: 25_000_000n, projectId: 0n, currency: "0x0000000000000000000000000000000000000000" });
});

describe("store offer price", () => {
  test("a new offer carries the price read from the catalog, since OfferCreated has none", async () => {
    await create();
    expect(offer().basePrice).toBe(25_000_000n);
    expect(readContract).toHaveBeenCalledWith(expect.objectContaining({ address: CATALOG, functionName: "getOffer", args: [1n] }));
  });

  test("an update with price 0 keeps the price (the contract did not change it)", async () => {
    await create();
    await emit("StoreCatalog:OfferUpdated", ev({ offerId: 1n, active: false, basePrice: 0n }, 1), context());
    expect(offer()).toMatchObject({ active: false, basePrice: 25_000_000n });
  });

  test("an update with a price replaces it", async () => {
    await create();
    await emit("StoreCatalog:OfferUpdated", ev({ offerId: 1n, active: true, basePrice: 30_000_000n }, 1), context());
    expect(offer()).toMatchObject({ active: true, basePrice: 30_000_000n });
  });
});
