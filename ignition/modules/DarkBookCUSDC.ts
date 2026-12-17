import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

import { FAUCET_CAP } from './DarkBook.js';

/** Zama's cUSDCMock on BSC testnet (wrap USDCMock to get some). */
const CUSDC_MOCK_BSC_TESTNET = '0xbD875FBC6048461f703691793049Da082CeF9e78';

/**
 * Deploys the DarkBook vault quoting in Zama's official cUSDCMock (BSC testnet only).
 * Override the address with: --parameters '{"DarkBookCUSDC":{"quoteToken":"0x..."}}'
 */
export default buildModule('DarkBookCUSDC', (m) => {
  const baseToken = m.contract('DarkBookTestToken', ['DarkBook Test Token', 'cDBK', FAUCET_CAP], {
    id: 'BaseToken',
  });
  const quoteToken = m.contractAt('DarkBookTestToken', m.getParameter('quoteToken', CUSDC_MOCK_BSC_TESTNET), {
    id: 'QuoteToken',
  });
  const vault = m.contract('DarkBookVault', [baseToken, quoteToken]);

  return { baseToken, quoteToken, vault };
});
