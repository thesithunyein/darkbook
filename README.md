# DarkBook

**A peer-to-peer confidential dark pool on BNB Chain, built with Zama FHE.**

Traders post limit orders whose price and size are encrypted. DarkBook matches orders by comparing encrypted prices
directly and settles by moving encrypted balances, so **nothing is ever decrypted to trade**: no price oracle, no
keeper, no public "matched" flag. The two counterparties and their designated auditors can decrypt the fill and
settlement amounts.

Built for the Zama track of the [BNB Privacy Hackathon](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon)
(Zama Developer Program Mainnet Season 6). Network: BNB Smart Chain testnet (chain 97).

[Open the live DarkBook demo](https://darkbook-three.vercel.app/)

## Verified BSC testnet trade

Sell order #2 offered 10 lots. Buy order #3 filled 4 lots (0.04 cDBK) for 4 cTUSD. Both wallets independently
revealed the fill, and the seller revealed the 6 lots remaining before canceling the order.
[Matching transaction](https://testnet.bscscan.com/tx/0xe1636b80279c2c5b1152e6ef76eaf4e55101cf1ac722795a452dbabe64b29a4a) ·
[Receipts and screenshots](docs/testnet-proof/README.md)

> Status: work in progress. The confidential vault, limit orders, and matching contract are deployed on BSC testnet.
> The [web demo setup and two-wallet walkthrough](web/README.md) use the existing testnet market.

## Why it needs confidentiality

On a public order book, a large order is visible before it fills. Bots front-run it, the price moves, and the market
learns the trader's strategy. DarkBook would not work at all with public data: the whole point is that nobody can
see the price or size.

## What stays encrypted, and who can decrypt it

| Data                           | Public | Counterparty         | Owner | Owner's auditor |
| ------------------------------ | ------ | -------------------- | ----- | --------------- |
| Vault balances                 | ✗      | ✗                    | ✓     | ✓               |
| Order price and size           | ✗      | ✗                    | ✓     | ✓               |
| Fill amount of a trade         | ✗      | ✓ (their own trades) | ✓     | ✓               |
| That an order exists, its side | ✓      | ✓                    | ✓     | ✓               |
| Which orders were compared     | ✓      | ✓                    | ✓     | ✓               |

Full threat model, leak table and HCU budget: [docs/SPEC.md](docs/SPEC.md).

## Contracts

| Contract                               | Purpose                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------- |
| `contracts/DarkBookVault.sol`          | Deposits/withdrawals of ERC-7984 tokens, encrypted balances, auditor access |
| `contracts/test/DarkBookTestToken.sol` | ERC-7984 test token with a public faucet (test asset only)                  |

## How matching works

When a new order arrives, DarkBook compares it with up to 4 resting orders on the other side:

```
crosses = buyer's limit >= seller's limit          (compared encrypted)
fill    = crosses ? min(both remaining sizes) : 0  (computed encrypted)
trade at the resting order's price, move encrypted balances
```

Each comparison uses the same FHE operations whether the fill is zero or positive. Local mock tests compare event
structure and HCU for both outcomes. The two counterparties and their configured auditors can decrypt the fill and
quote amount. A nonzero fill reveals the execution price to those readers, which equals the resting order’s limit.
Details: [docs/SPEC.md](docs/SPEC.md#4-matching-rules).

## Run it locally

Requires Node.js ≥ 22.

```bash
npm install
npm run compile
npm test               # 60 tests, local FHE mock
npm run test:coverage
```

If your machine cannot download the Solidity compiler, use the bundled solcjs:
`SOLC_PATH=$PWD/node_modules/solc/soljson.js npm test`.

## Deploy to BSC testnet

Step-by-step guide: [docs/DEPLOY.md](docs/DEPLOY.md). In short:

```bash
npx hardhat keystore set BSC_TESTNET_RPC_URL
npx hardhat keystore set BSC_TESTNET_PRIVATE_KEY   # a testnet-only key
npx hardhat keystore set BSCSCAN_API_KEY
npm run limits:bscTestnet    # reads Zama's HCU limits on chain 97, recommends a match window
npm run deploy:bscTestnet    # deploys cDBK + cTUSD test tokens and DarkBook
npm run verify:bscTestnet
```

Deployed on BNB Smart Chain testnet (chain 97), match window 4. Source verified on Sourcify.

| Contract            | Address                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| DarkBook            | [`0xc9e15e9033007a8113d2Bc3ad5F7403A01E01F36`](https://testnet.bscscan.com/address/0xc9e15e9033007a8113d2Bc3ad5F7403A01E01F36) |
| cDBK (base, test)   | [`0x58A6B4c212A3B069b637643456eD683A6Ee52945`](https://testnet.bscscan.com/address/0x58A6B4c212A3B069b637643456eD683A6Ee52945) |
| cTUSD (quote, test) | [`0xdf45ba93cA63f1cA5520040C22CfF093991e71d9`](https://testnet.bscscan.com/address/0xdf45ba93cA63f1cA5520040C22CfF093991e71d9) |

Verified source: [DarkBook](https://sourcify.dev/server/repo-ui/97/0xc9e15e9033007a8113d2Bc3ad5F7403A01E01F36) ·
[cDBK](https://sourcify.dev/server/repo-ui/97/0x58A6B4c212A3B069b637643456eD683A6Ee52945) ·
[cTUSD](https://sourcify.dev/server/repo-ui/97/0xdf45ba93cA63f1cA5520040C22CfF093991e71d9)

## Credits

Scaffolded from [zama-ai/fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template)
(BSD-3-Clause-Clear, see `LICENSE-fhevm-hardhat-template`). Uses
[OpenZeppelin Confidential Contracts](https://github.com/OpenZeppelin/openzeppelin-confidential-contracts) (ERC-7984).
DarkBook code is MIT licensed.
