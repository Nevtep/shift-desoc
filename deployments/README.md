# Shift DeSoc Deployment Addresses

This directory contains the deployed contract addresses for each network.

## File Structure

Each deployment creates two files:
- `{network}.json` - Network-specific deployment addresses
- `latest.json` - Most recent deployment (any network)

## File Format

```json
{
  "network": "base_sepolia",
  "timestamp": "2025-12-08T00:00:00.000Z",
  "deployer": "0x...",
  "communityId": 1,
  "addresses": {
    "communityRegistry": "0x...",
    "paramController": "0x...",
    // ... all 22 contract addresses
  },
  "configuration": {
    "communityName": "...",
    "votingDelay": 86400,
    "votingPeriod": 432000,
    "executionDelay": 21600,
    "revenueSplit": [60, 30, 10]
  }
}
```

## Usage

### Automatic Loading in Scripts

Management scripts automatically load addresses from these files:

```bash
# Addresses are loaded from deployments/base_sepolia.json
pnpm manage --network base_sepolia status
```

### Manual Loading

```typescript
const fs = require('fs');
const path = require('path');

const deploymentPath = path.join(__dirname, 'deployments', 'base_sepolia.json');
const deployment = JSON.parse(fs.readFileSync(deploymentPath, 'utf8'));

const governorAddress = deployment.addresses.governor;
```

## Networks

- `base_sepolia.json` - Base Sepolia testnet
- `base.json` - Base mainnet (production)
- `ethereum_sepolia.json` - Ethereum Sepolia testnet
- `ethereum.json` - Ethereum mainnet (production)

## Deployment Process

When you run the deployment script:

```bash
pnpm deploy:base-sepolia
```

The script automatically:
1. Deploys all 22 contracts
2. Configures system integration
3. Bootstraps initial community
4. **Saves addresses to `deployments/base_sepolia.json`**
5. **Saves addresses to `deployments/latest.json`**

### Production-grade new-community sequence

For staged, auditable deployments aligned with current interfaces and least-privilege role wiring:

1. `npx hardhat run scripts/hardhat/deploy-shared-infra.ts --network <network>`
2. `npx hardhat run scripts/hardhat/deploy-community-stack.ts --network <network>`
3. `npx hardhat run scripts/hardhat/post-deploy-role-wiring.ts --network <network>`
4. `npx hardhat run scripts/hardhat/verify-community-deployment.ts --network <network>`

Equivalent `pnpm` commands:

1. `pnpm deploy:shared-infra --network <network>`
2. `pnpm deploy:community-stack --network <network>`
3. `pnpm deploy:wire-community --network <network>`
4. `pnpm deploy:verify-community --network <network>`

This sequence writes both `deployments/{network}.json` and `deployments/latest.json` consistently, and verifies module registration plus role grants required for cross-contract restricted calls.

Legacy deployment/setup scripts are stored under `scripts/legacy/hardhat/` and should only be used for historical troubleshooting or reproduction.

## Contract List

Each deployment file contains addresses for:

### Core Infrastructure (2)
- CommunityRegistry
- ParamController

### Governance System (4)
- MembershipToken
- TimelockController
- ShiftGovernor
- CountingMultiChoice

### VPT System (3)
- VerifierPowerToken1155
- VerifierElection
- VerifierManager

### Work Verification (3)
- ValuableActionRegistry
- Engagements
- ValuableActionSBT

### Economic Layer (4)
- CommunityToken
- CohortRegistry
- RevenueRouter
- TreasuryAdapter

### Community Modules (6)
- RequestHub
- DraftsManager
- CommerceDisputes
- Marketplace
- HousingManager
- ProjectFactory

**Total: 22 contracts**

## Security Notes

- These files are **public** and committed to git
- They contain contract addresses only (no private keys)
- Use `.env` for sensitive configuration
- Verify addresses on block explorer before use

## Verification

After deployment, verify addresses on block explorer:
- Base Sepolia: https://sepolia.basescan.org/address/{address}
- Base: https://basescan.org/address/{address}
- Ethereum: https://etherscan.io/address/{address}
