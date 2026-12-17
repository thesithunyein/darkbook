import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { configVariable, defineConfig } from 'hardhat/config';

import darkbookTasks from './tasks/index.js';

// Optional: point SOLC_PATH at a local solc (native binary or soljson.js) when the
// machine cannot download compilers. Leave it unset to let Hardhat download solc.
const solcPath = process.env.SOLC_PATH;

const optimizedSettings = {
  optimizer: { enabled: true, runs: 200 },
  evmVersion: 'cancun',
};

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin, darkbookTasks],
  solidity: {
    profiles: {
      default: {
        version: '0.8.27',
        ...(solcPath ? { path: solcPath } : {}),
        settings: optimizedSettings,
      },
      production: {
        version: '0.8.27',
        ...(solcPath ? { path: solcPath } : {}),
        settings: optimizedSettings,
      },
    },
  },
  networks: {
    hardhatMainnet: {
      type: 'edr-simulated',
      chainType: 'l1',
    },
    localhost: {
      type: 'http',
      chainType: 'l1',
      chainId: 31337,
      url: 'http://127.0.0.1:8545',
    },
    // BNB Smart Chain testnet — the network for the Zama track of the BNB Privacy Hackathon.
    bscTestnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 97,
      url: configVariable('BSC_TESTNET_RPC_URL'),
      accounts: [configVariable('BSC_TESTNET_PRIVATE_KEY')],
    },
  },
  verify: {
    etherscan: {
      apiKey: configVariable('BSCSCAN_API_KEY'),
    },
  },
});
