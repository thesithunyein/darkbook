import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

/** 1M tokens (6 decimals) per faucet call. */
export const FAUCET_CAP = 1_000_000n * 1_000_000n;

/** Base units per lot: 0.01 cDBK (6 decimals). */
export const LOT_SIZE = 10_000n;

/**
 * Deploys DarkBook with two faucet test tokens:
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
  const darkbook = m.contract('DarkBook', [baseToken, quoteToken, LOT_SIZE]);

  return { baseToken, quoteToken, darkbook };
});
