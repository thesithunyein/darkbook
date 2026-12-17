import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

/** 1M tokens (6 decimals) per faucet call. */
export const FAUCET_CAP = 1_000_000n * 1_000_000n;

/**
 * Deploys the DarkBook vault with two faucet test tokens:
 *   cDBK  (base)  — the asset being traded
 *   cTUSD (quote) — the asset prices are quoted in
 *
 * To quote in Zama's official cUSDCMock instead, use ignition/modules/DarkBookCUSDC.ts.
 */
export default buildModule('DarkBook', (m) => {
  const baseToken = m.contract('DarkBookTestToken', ['DarkBook Test Token', 'cDBK', FAUCET_CAP], {
    id: 'BaseToken',
  });
  const quoteToken = m.contract('DarkBookTestToken', ['Test USD', 'cTUSD', FAUCET_CAP], { id: 'QuoteToken' });
  const vault = m.contract('DarkBookVault', [baseToken, quoteToken]);

  return { baseToken, quoteToken, vault };
});
