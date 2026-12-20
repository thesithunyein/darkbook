# DarkBook web demo

The app uses the existing DarkBook market, cDBK and cTUSD on BNB Smart Chain testnet (chain ID 97). MetaMask or another
injected EVM wallet supplies the account and signs actions. Zama's SDK encrypts order inputs and decrypts permitted
results in the browser. The app requires no backend, deployer key, or frontend API secret.

## Run locally

From the repository root, with Node.js 22.23.4 or newer:

```sh
npm ci --prefix web
npm run dev --prefix web
npm run build --prefix web
```

The root Vercel configuration builds the frontend from `web`. Other HTTPS static hosts can publish `web/dist` after
the build. No contract deployment is required.

## Reproduce a trade

1. Connect a seller wallet funded with test BNB. In **Vault**, claim and deposit at least 1 cDBK. In **Markets**,
   review and place a sell order for 10 lots at 1 cTUSD per lot.
2. Connect a separate buyer wallet funded with test BNB. Claim and deposit at least 10 cTUSD, then review and place
   a buy order for 4 lots at 1 cTUSD per lot. First-time deposits ask for a 15-minute operator approval.
3. In **Orders → Private execution**, reveal using the buyer's order transaction hash. The seller can use the same
   hash after switching wallets. In a quiet book, the expected result is 4 lots (0.04 cDBK) at 1 cTUSD per lot.
4. In the seller wallet, open the seller's order ID to reveal the remainder and cancel the order. Return to **Vault**
   to withdraw available cDBK.

In **Vault**, reveal your balances and select an asset to enable **Max** for a positive balance. **Max** fills the
withdrawal amount. Select **Withdraw** to submit it. **Hide balances** clears the displayed values and any amount
still set by **Max**.

A busy book can change the four orders inspected by a placement. A successful receipt can represent an encrypted
zero transfer or zero fill. Use the reveal controls to confirm the actual outcome. The public faucet claim discloses
its mint amount. Deposit, withdrawal, order price, order size, and fill amounts use ciphertext handles.

Interface icons come from [Lucide](https://lucide.dev). The network badge uses the yellow symbol from the
[BNB Chain brand kit](https://www.bnbchain.org/en/brand-guidelines).
