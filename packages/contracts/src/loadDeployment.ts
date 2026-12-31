import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import { CHAIN_ID_TO_NETWORK, DEFAULT_NETWORK, KNOWN_NETWORKS } from "./networks";
import {
  Deployment,
  DeploymentLoadOptions,
  deploymentSchema
} from "./types";

function defaultDeploymentsDir(): string {
  if (process.env.SHIFT_DEPLOYMENTS_PATH) {
    return process.env.SHIFT_DEPLOYMENTS_PATH;
  }

  const pkgDir = path.dirname(fileURLToPath(new URL("../", import.meta.url)));
  return path.resolve(pkgDir, "../../deployments");
}

async function readJson(filePath: string): Promise<unknown> {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw) as unknown;
}

async function tryReadDeployment(filePath: string): Promise<Deployment | null> {
  try {
    const data = await readJson(filePath);
    return deploymentSchema.parse(data);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** The network asked for, or the default one when none is. A network out of the list is refused, never replaced. */
function resolveNetwork(options: DeploymentLoadOptions): string {
  const asked = options.network ?? options.chainId;
  if (asked === undefined) return DEFAULT_NETWORK;
  const network = options.network ?? CHAIN_ID_TO_NETWORK[options.chainId as number];
  if (!network || !KNOWN_NETWORKS.has(network)) {
    throw new Error(`Unknown network "${asked}". Known networks: ${[...KNOWN_NETWORKS].join(", ")}.`);
  }
  return network;
}

export async function loadDeployment(
  options: DeploymentLoadOptions = {}
): Promise<Deployment> {
  const deploymentsDir = options.deploymentsDir ?? defaultDeploymentsDir();
  const networks = [resolveNetwork(options), options.fallbackNetwork].filter((value): value is string => Boolean(value));
  for (const network of networks) {
    const deployment = await tryReadDeployment(path.join(deploymentsDir, `${network}.json`));
    if (deployment) return deployment;
  }
  throw new Error(`No deployment of ${networks.join(" or ")} in ${deploymentsDir}.`);
}

export async function loadAddressBook(
  options: DeploymentLoadOptions = {}
): Promise<Deployment["addresses"]> {
  const deployment = await loadDeployment(options);
  return deployment.addresses;
}

export const loadDeploymentSchema = deploymentSchema;
export const loadDeploymentOptionsSchema = z.object({
  network: z.string().optional(),
  chainId: z.number().int().optional(),
  deploymentsDir: z.string().optional(),
  fallbackNetwork: z.string().optional()
});
