import { getAbiItem, toFunctionSelector, type AbiFunction } from "viem";

import { WORK_OFFERS_ABI } from "./compiled-abis";

/** The one call the TreasuryAdapter must allow for the treasury to publish a work offer (SHI-337). */
export const WORK_OFFERS_PUBLISH_SELECTOR = toFunctionSelector(getAbiItem({ abi: WORK_OFFERS_ABI, name: "publish" }) as AbiFunction);
