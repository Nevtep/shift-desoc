import { getAbiItem, toFunctionSelector, type Abi, type AbiFunction } from "viem";

import { REVENUE_ROUTER_ABI, WORK_OFFERS_ABI } from "./compiled-abis";

const selectorOf = (abi: Abi, name: string) => toFunctionSelector(getAbiItem({ abi, name }) as AbiFunction);

// The calls every deploy registers in the TreasuryAdapter (`setCallAllowed`), so that the Safe can send them.

/** Publish a work offer (SHI-337). */
export const WORK_OFFERS_PUBLISH_SELECTOR = selectorOf(WORK_OFFERS_ABI, "publish");
/** Collect the treasury's part of the sales (SHI-352). */
export const WITHDRAW_TREASURY_SELECTOR = selectorOf(REVENUE_ROUTER_ABI, "withdrawTreasury");
