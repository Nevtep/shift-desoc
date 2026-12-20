// CommonJS, because scripts/prepare-start.js runs on plain Node before Ponder starts.
const list = require("../../../../config/networks.json");

/**
 * SHI-349: the one network of this indexer, from PONDER_NETWORK and its RPC variable in config/networks.json.
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ key: string; chainId: number; rpcVariable: string; rpcUrl: string }}
 */
function indexerNetwork(env = process.env) {
  const key = env.PONDER_NETWORK || list.default;
  if (!Object.hasOwn(list.networks, key)) {
    throw new Error(`Unknown PONDER_NETWORK "${key}". Use one of ${Object.keys(list.networks).join(", ")}.`);
  }
  const network = list.networks[key];
  return { key, chainId: network.id, rpcVariable: network.rpcEnv, rpcUrl: env[network.rpcEnv] || network.publicRpc };
}

module.exports = { indexerNetwork };
