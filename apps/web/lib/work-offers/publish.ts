import { erc20Abi, parseEventLogs, zeroAddress, type Abi, type Address, type Hex } from "viem";

import adapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import tokenArtifact from "../../abis/MembershipTokenERC20Votes.json" assert { type: "json" };
import guardArtifact from "../../abis/TreasuryPolicyGuard.json" assert { type: "json" };
import { preflightRows, type PreflightChain, type RowCode } from "../treasury/preflight";
import type { SafeWrapReader, TreasuryAction } from "../treasury/spend-builder";
import { createTokenMetaReader } from "../treasury/token-meta";
import { WORK_OFFERS_ABI, treasuryPublishCalls, type PublishTerms } from "./calls";
import { sameAddress } from "./offer";

type ReadClient = { readContract(args: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] }): Promise<unknown> };

/** `publish` with the standard errors of the currency it moves, which are not in the module's own ABI. */
export const PUBLISH_ABI = (WORK_OFFERS_ABI as Abi).concat(
  (tokenArtifact.abi as Abi).filter((item) => item.type === "error" && (item.name === "ERC20InsufficientBalance" || item.name === "ERC20InsufficientAllowance"))
) as Abi;

export type OfferCurrency = {
  address: Address;
  decimals: number;
  symbol: string | null;
  /** The account's balance; null when nobody is connected or it was not read. */
  balance: bigint | null;
  treasuryBalance: bigint | null;
  /** The treasury guard limits what is spent in a period. null = it could not be read. */
  limitsActive: boolean | null;
};

export type PublishContext = { hasArbitrator: boolean; paused: boolean; currencies: OfferCurrency[] };

const orNull = <T>(read: Promise<unknown>): Promise<T | null> => read.then((value) => value as T, () => null);

/** What has to be known before anyone fills the form. A failed read of the module or of the allowed currencies throws. */
export async function readPublishContext(
  client: ReadClient,
  input: { moduleAddress: Address; treasuryAdapter: Address; treasuryVault?: Address; account?: Address }
): Promise<PublishContext> {
  const adapter = (functionName: string) => client.readContract({ address: input.treasuryAdapter, abi: adapterArtifact.abi as Abi, functionName });
  const [arbitrator, paused, tokens, guard] = (await Promise.all([
    client.readContract({ address: input.moduleAddress, abi: WORK_OFFERS_ABI, functionName: "arbitrator" }),
    client.readContract({ address: input.moduleAddress, abi: WORK_OFFERS_ABI, functionName: "paused" }),
    adapter("allowedTokens"),
    orNull<Address>(adapter("guard")),
  ])) as [Address, boolean, readonly Address[], Address | null];

  const meta = createTokenMetaReader(client as never);
  const balance = (token: Address, owner?: Address) =>
    owner ? orNull<bigint>(client.readContract({ address: token, abi: erc20Abi as Abi, functionName: "balanceOf", args: [owner] })) : null;
  const limits = async (token: Address): Promise<boolean | null> => {
    if (guard === null) return null;
    if (guard === zeroAddress) return false;
    const status = await orNull<readonly [boolean]>(client.readContract({ address: guard, abi: guardArtifact.abi as Abi, functionName: "windowStatus", args: [token] }));
    return status ? status[0] : null;
  };
  const currencies = await Promise.all(
    tokens.map(async (address): Promise<OfferCurrency[]> => {
      const token = await meta(address);
      if (!token) return [];
      const [mine, treasuryBalance, limitsActive] = await Promise.all([balance(address, input.account), balance(address, input.treasuryVault), limits(address)]);
      return [{ address, ...token, balance: mine, treasuryBalance, limitsActive }];
    })
  );
  return { hasArbitrator: arbitrator !== zeroAddress, paused, currencies: currencies.flat() };
}

/** The offer id of a confirmed `publish`; null when the receipt does not carry the module's event. */
export function publishedOfferId(logs: readonly { address: string; topics: readonly Hex[]; data: Hex }[], moduleAddress: Address): bigint | null {
  const own = logs.filter((log) => sameAddress(log.address, moduleAddress));
  const [event] = parseEventLogs({ abi: WORK_OFFERS_ABI, eventName: "OfferPublished", logs: own as never }) as unknown as Array<{ args: { offerId: bigint } }>;
  return event?.args.offerId ?? null;
}

type TreasuryOfferInput = {
  moduleAddress: Address;
  terms: Omit<PublishTerms, "descriptionUri">;
  chain: PreflightChain;
  reader: SafeWrapReader;
  /** Stores the description and returns its URI. Only called once the treasury's rules allow the offer. */
  upload: () => Promise<string>;
  now: number;
  windowSeconds: number | null;
  summaries: { approve: string; publish: string };
};

/** The two actions of a proposal that pays an offer from the treasury, or the rule that would stop it. */
export async function prepareTreasuryOffer(input: TreasuryOfferInput): Promise<{ ok: true; actions: TreasuryAction[] } | { ok: false; code: RowCode }> {
  const { moduleAddress, terms } = input;
  const spend = { token: terms.currency, amount: terms.amount };
  // The rules do not look at the description, so they are checked before storing it
  const [approve, publish] = treasuryPublishCalls(moduleAddress, { ...terms, descriptionUri: "ipfs://" });
  const check = await preflightRows(
    input.chain,
    [
      { inner: approve, spend: { ...spend, staysInSafe: true } },
      { inner: publish, spend },
    ],
    { now: input.now, windowSeconds: input.windowSeconds }
  );
  const refused = check.rows.find((row) => !row.ok);
  if (refused) return { ok: false, code: refused.code };

  const calls = treasuryPublishCalls(moduleAddress, { ...terms, descriptionUri: await input.upload() });
  const summaries = [input.summaries.approve, input.summaries.publish];
  const actions = await Promise.all(
    calls.map(async (inner, row): Promise<TreasuryAction> => ({ kind: "spend", ...(await input.reader.buildSafeExecTx(inner.to, 0n, inner.data)), summary: summaries[row]!, row, inner }))
  );
  return { ok: true, actions };
}
