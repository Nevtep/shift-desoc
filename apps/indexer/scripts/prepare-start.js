const path = require("node:path");
const dotenv = require("dotenv");
const { Client } = require("pg");
const { indexerNetwork } = require("../src/discovery/indexer-network.js");

dotenv.config({ path: path.join(__dirname, "../../../.env") });

const START_BLOCK_META_KEY = "shift_start_block";
// Five tries in about a minute at most: Railway gives a new deploy 5 minutes to pass its health check
const RPC_TIMEOUT_MS = 10_000;
const RPC_PAUSES_MS = [1_000, 2_000, 4_000, 8_000];
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

async function tableExists(client, name) {
  const result = await client.query("select to_regclass($1) as reg", [name]);
  return Boolean(result.rows[0] && result.rows[0].reg);
}

/** The answer of the node, asked again after a pause while it does not give one. */
async function askNode({ rpcVariable, rpcUrl }, method, params, checked) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
      const { result } = await response.json();
      if (response.ok && result) return result;
    } catch {
      // Not answered: the error below says it. The cause is left out because it can hold the address of the node.
    }
    if (attempt === RPC_PAUSES_MS.length) {
      throw new Error(`The node of ${rpcVariable} did not answer ${method}, so ${checked} could not be checked. Try again or use another RPC.`);
    }
    await new Promise((resolve) => setTimeout(resolve, RPC_PAUSES_MS[attempt]));
  }
}

/** The tables would fill with the events of another network, and the health check would still pass. */
async function assertRpcNetwork(network) {
  const { key, chainId, rpcVariable } = network;
  const answered = Number(await askNode(network, "eth_chainId", [], "the network"));
  if (answered !== chainId) {
    throw new Error(`PONDER_NETWORK is "${key}" (chain ${chainId}), but ${rpcVariable} answers for chain ${answered}. Correct one of them.`);
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const startBlockRaw = process.env.COMMUNITY_REGISTRY_START_BLOCK;
  const registryAddressRaw = process.env.COMMUNITY_REGISTRY_ADDRESS;
  const network = indexerNetwork();

  if (!registryAddressRaw) {
    throw new Error("Missing required env COMMUNITY_REGISTRY_ADDRESS");
  }

  if (!/^0x[a-fA-F0-9]{40}$/.test(registryAddressRaw) || registryAddressRaw.toLowerCase() === ZERO_ADDRESS) {
    throw new Error("Invalid COMMUNITY_REGISTRY_ADDRESS");
  }

  if (!startBlockRaw) {
    throw new Error("Missing required env COMMUNITY_REGISTRY_START_BLOCK");
  }

  const startBlock = Number.parseInt(startBlockRaw, 10);
  if (!Number.isFinite(startBlock) || startBlock < 0) {
    throw new Error("Invalid COMMUNITY_REGISTRY_START_BLOCK");
  }

  await assertRpcNetwork(network);

  const code = await askNode(network, "eth_getCode", [registryAddressRaw, "latest"], "the registry");
  if (code === "0x") {
    throw new Error("COMMUNITY_REGISTRY_ADDRESS has no deployed bytecode on selected network");
  }

  if (!databaseUrl || !startBlockRaw) {
    return;
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    const hasMetaTable = await tableExists(client, "_ponder_meta");
    if (!hasMetaTable) {
      return;
    }

    const existing = await client.query(
      'select value from "_ponder_meta" where key = $1 limit 1',
      [START_BLOCK_META_KEY]
    );

    const previousStartBlock = Number(existing.rows[0]?.value?.startBlock);
    const startBlockChanged =
      existing.rowCount === 0 || !Number.isFinite(previousStartBlock) || previousStartBlock !== startBlock;

    if (!startBlockChanged) {
      return;
    }

    await client.query("begin");

    // Reset app/status metadata so Ponder re-initializes from the configured start block.
    await client.query('delete from "_ponder_meta" where key like $1 or key like $2', ["app_%", "status_%"]);

    await client.query(
      'insert into "_ponder_meta" (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value',
      [START_BLOCK_META_KEY, JSON.stringify({ startBlock })]
    );

    await client.query("commit");

    console.log(
      `[indexer] PONDER_START_BLOCK changed (${Number.isFinite(previousStartBlock) ? previousStartBlock : "unset"} -> ${startBlock}). Cleared Ponder app/status metadata so indexing restarts from the configured block.`
    );
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("[indexer] Failed to prepare Ponder startup:", error);
  process.exit(1);
});
