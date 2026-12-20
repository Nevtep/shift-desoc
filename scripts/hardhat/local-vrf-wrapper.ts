import hre from "hardhat";

/** Function that only test/mocks/MockVRFWrapper.sol has: tells the mock apart from Chainlink's Wrapper by its code. */
const MOCK_SELECTOR = hre.ethers.id("deliver(address,uint256,uint256,uint256)").slice(2, 10);
const LOCAL_CHAIN_ID = 31337;

/** SHI-348: anybody can answer the mock, so a jury drawn through it can be chosen. It stays on the local chain. */
export function assertNotMockVrfWrapper(chainId: number, code: string): void {
  if (chainId !== LOCAL_CHAIN_ID && code.includes(MOCK_SELECTOR)) {
    throw new Error(`The VRF wrapper is the test mock: it can only be used on chain ${LOCAL_CHAIN_ID}`);
  }
}

/** The mock Wrapper for rehearsals and tests. Refuses any chain but the local one. */
export async function deployMockVrfWrapper(signer: any): Promise<string> {
  const { chainId } = await signer.provider.getNetwork();
  if (Number(chainId) !== LOCAL_CHAIN_ID) {
    throw new Error(`The mock VRF wrapper can only be deployed on chain ${LOCAL_CHAIN_ID} (got ${chainId})`);
  }
  const mock = await (await hre.ethers.getContractFactory("MockVRFWrapper", signer)).deploy();
  await mock.waitForDeployment();
  return mock.getAddress();
}
