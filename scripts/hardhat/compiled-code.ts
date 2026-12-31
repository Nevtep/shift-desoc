import hre from "hardhat";

const { artifacts, ethers } = hre;

/** The metadata solc appends to the code: it changes with comments and file names, not with behaviour. */
const METADATA = /a2646970667358221220[0-9a-f]{64}64736f6c6343[0-9a-f]{6}0033/g;

type ImmutableReferences = Record<string, Array<{ start: number; length: number }>>;

/** Immutables are zeros in the compiled code and real values on chain. */
async function maskImmutables(contractName: string): Promise<(code: string) => string> {
  const { sourceName } = await artifacts.readArtifact(contractName);
  const info = await artifacts.getBuildInfo(`${sourceName}:${contractName}`);
  const deployed = info?.output.contracts[sourceName]?.[contractName]?.evm.deployedBytecode as
    | { immutableReferences?: ImmutableReferences }
    | undefined;
  const spans = Object.values(deployed?.immutableReferences ?? {}).flat();
  return (code) =>
    spans.reduce((masked, { start, length }) => {
      const from = 2 + start * 2;
      return masked.slice(0, from) + "0".repeat(length * 2) + masked.slice(from + length * 2);
    }, code);
}

/** Whether `address` runs the code this repository compiles for `contractName`, whatever its metadata and immutables. */
export async function runsCompiledCode(contractName: string, address: string): Promise<boolean> {
  const [onChain, { deployedBytecode }] = await Promise.all([ethers.provider.getCode(address), artifacts.readArtifact(contractName)]);
  if (onChain.length !== deployedBytecode.length) return false;
  const strip = (code: string) => code.toLowerCase().replace(METADATA, "");
  if (strip(onChain) === strip(deployedBytecode)) return true;
  const mask = await maskImmutables(contractName);
  return strip(mask(onChain)) === strip(mask(deployedBytecode));
}
