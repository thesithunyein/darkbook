<p align="center">
  <a href="https://darkbook.sithunyein.com/">
    <img src="web/public/darkbook.svg" width="96" height="96" alt="DarkBook logo" />
  </a>
</p>

<h1 align="center">DarkBook</h1>

<p align="center"><strong>Confidential spot trading on BNB Smart Chain.</strong></p>
<p align="center">Post a limit order without publishing its price or size. DarkBook matches and settles on encrypted values with Zama FHE.

**If price/size were public, the product fails (front-run / strategy leak).** Every order limit, vault balance, and fill amount stays encrypted end-to-end on BSC testnet without an oracle or keeper.</p>

<p align="center">
  <a href="https://darkbook.sithunyein.com/"><img alt="Live web app" src="https://img.shields.io/badge/demo-live-236BC1?style=flat-square" /></a>
  <a href="https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon"><img alt="BNB Smart Chain testnet, chain 97" src="https://img.shields.io/badge/BNB_Smart_Chain-testnet_97-F0B90B?style=flat-square" /></a>
  <a href="https://docs.zama.org/protocol"><img alt="Zama FHE" src="https://img.shields.io/badge/Zama-FHE-E8D53E?style=flat-square" /></a>
  <a href="https://github.com/thesithunyein/darkbook/actions/workflows/ci.yml"><img alt="GitHub Actions CI" src="https://github.com/thesithunyein/darkbook/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-155BA6?style=flat-square" /></a>
</p>

<p align="center">
  <a href="#for-judges">For judges</a> · <a href="#how-it-works">Architecture</a> ·
  <a href="#what-stays-private">Confidentiality</a> · <a href="#run-locally">Run locally</a> ·
  <a href="SECURITY.md">Security</a>
</p>

## For judges

DarkBook is an entry for **Zama — Confidential Onchain Finance** at the [BNB Privacy Hackathon](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon). The live app runs on **BNB Smart Chain testnet, chain ID 97**, using the cDBK/cTUSD test market.

**Start with the verified trade.** Sell order **#2** offered 10 lots at 1 cTUSD per lot. Buy order **#3** took **4 lots (0.04 cDBK) for 4 cTUSD**. Both wallets independently revealed that fill. The seller revealed **6 lots** remaining, canceled the rest, and withdrew **0.96 cDBK** from the vault.

| What to review                                     | Evidence                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Live demo without connecting a wallet              | [DarkBook Docs](https://darkbook.sithunyein.com/#docs) shows the verified trade and links to its receipt                                                                                                                                                                                                     |
| Public comparison and encrypted handles            | [Buy order and matching transaction](https://testnet.bscscan.com/tx/0xe1636b80279c2c5b1152e6ef76eaf4e55101cf1ac722795a452dbabe64b29a4a)                                                                                                                                                                      |
| Private execution from two wallets                 | [Buyer screenshot](docs/testnet-proof/DarkBook-Buyer-Fill.png) · [Seller screenshot](docs/testnet-proof/DarkBook-Seller-Fill.png)                                                                                                                                                                            |
| The partial remainder and funds recovery           | [Six lots remaining](docs/testnet-proof/DarkBook-Seller-Remainder.png) · [Cancellation](https://testnet.bscscan.com/tx/0xff3b2c254a9591bf0dbe59a48987c2fb2cb39f93598e9939ed707664f787bbdf) · [Withdrawal](https://testnet.bscscan.com/tx/0x87c157141dd27a650a11527876fba21f47a8f80bf553696443412cc386d4d2ac) |
| Reproduce the flow with two funded testnet wallets | [Setup and two-wallet steps](web/README.md#reproduce-a-trade) · [Full receipt trail and pitch outline](docs/testnet-proof/README.md)                                                                                                                                                                         |

The matching receipt identifies the orders that were compared. Both fill fields remain encrypted, and the same event is emitted for a zero fill. The screenshots document the two wallet-authorized reveals. The test also checked Zama’s onchain access list, which granted the fill handle to both traders and denied an unrelated address.

### Submission checklist

- [x] Live web app and functioning BSC testnet contracts
- [x] Contract source, frontend source, and local setup instructions
- [x] Confirmed testnet receipts, two independent wallet reveals, and a documented access-control check
- [ ] Three-minute pitch video
- [ ] X thread or article

**Test coverage & measured HCU budget (local FHE mock, asserted in tests)**

DarkBook ships **59 contract tests** across three suites: `DarkBookMatching.ts` (**20** tests), `DarkBookOrders.ts` (**18** tests), and `DarkBookVault.ts` (**21** tests), including **4 auditor ACL tests** (`setAuditor` grants, clear stops new grants, self-auditor rejected, pre-deposit setup) and indistinguishability checks (zero-fill vs positive fill, funded vs unfunded orders, failed vs succeeded withdrawals).

| Function            |    HCU total |   HCU depth | % of Zama default (`20M` / `5M`) |
| ------------------- | -----------: | ----------: | -------------------------------- |
| `deposit`           |    `748,096` |   `369,000` | `3.7%`                           |
| `withdraw`          |  `1,301,096` |   `760,000` | `6.5%`                           |
| `placeOrder` (Sell) |  `1,074,064` |   `756,000` | `5.4%`                           |
| `placeOrder` (Buy)  |  `1,305,064` |   `987,000` | `6.5%`                           |
| `cancelOrder`       |    `162,032` |   `162,000` | `0.8%`                           |
| Buy + 3 match steps |  `8,382,160` | `2,729,000` | `42%` (depth `55%`)              |
| Buy + 4 match steps | `10,741,192` | `3,165,000` | `54%` (depth `63%`)              |

## Problem and intended users

Public limit orders expose a trader’s intended size and price before execution. For a DAO treasury rebalancing a position, a fund moving inventory, or a large holder managing exposure, those terms can reveal a strategy while the order is still open. DarkBook lets a trader leave a funded order available for a counterparty without publishing those terms.

Confidentiality matters through execution. Zama FHE compares the buyer’s and seller’s encrypted limits, calculates the fill, and updates encrypted vault balances. Orders can rest until another trader crosses them. The contract uses no external price feed or keeper to decide whether to trade.

## How it works

```mermaid
flowchart LR
    subgraph Client["Trader's browser"]
        Ticket["Limit order and amount inputs"]
        SDK["Zama SDK: encrypt inputs and decrypt permitted results"]
        Wallet["Wallet: sign transactions and decryption permits"]
        Result["Private balance, remainder and execution"]
        Ticket --> SDK
        SDK --> Wallet
        SDK --> Result
    end

    subgraph BSC["BNB Smart Chain testnet · chain 97"]
        Tokens["ERC-7984 test assets: cDBK and cTUSD"]
        Vault["DarkBook vault: encrypted available and reserved balances"]
        Book["Encrypted order book: bounded round-robin window"]
        Match["FHE compare, size and settle at maker price"]
        Event["Public receipt: order IDs and encrypted result handles"]
        ACL["Zama ACL: permissions for ciphertext handles"]
        Tokens -->|Deposit| Vault
        Vault -->|Withdraw| Tokens
        Vault -->|Reserve funds| Book
        Book -->|Compare up to four resting orders| Match
        Match -->|Credit encrypted balances| Vault
        Match -->|Every comparison| Event
        Match -->|Grant result access| ACL
    end

    subgraph Zama["Zama Protocol"]
        FHE["FHE coprocessor evaluates operations"]
        Relayer["Relayer and KMS: authorized user decryption"]
    end

    Wallet -->|Encrypted inputs and proof| Book
    Wallet -->|Encrypted token movement| Vault
    Match -->|Encrypted operations| FHE
    ACL -->|Access checks| Relayer
    SDK <-->|Signed permit and authorized result| Relayer
    Event -.->|Ciphertext handles| SDK
```

1. **Fund the vault.** The wallet authorizes DarkBook as an operator and deposits confidential ERC-7984 test tokens.
2. **Submit an order.** The browser encrypts the price and size. The vault reserves the needed balance without exposing the amount.
3. **Compare and settle.** The new order visits up to four eligible orders on the other side in round-robin order. When limits cross, the smaller remaining size fills at the resting order’s price. The contract records the settlement in encrypted vault balances.
4. **Reveal or exit.** A trader can authorize decryption in the app, cancel any remaining order, and withdraw available tokens.

[Matching rules, custody model, and HCU budget](docs/SPEC.md)

## What stays private

| Data                                                             | Public visibility                          | Authorized readers                                |
| ---------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------- |
| Limit price, size, and remainder                                 | Encrypted handles                          | Order owner and their configured auditor          |
| Available vault balances                                         | Encrypted handles                          | Vault owner and their configured auditor          |
| Fill lots and quote amount                                       | Encrypted handles in each comparison event | Both counterparties and their configured auditors |
| Deposit and withdrawal amounts                                   | Encrypted token transfer handles           | The transferring wallet                           |
| Order owner, side, timestamps, and compared order IDs            | Public metadata                            | Anyone                                            |
| Cancellation and the timing and token of a deposit or withdrawal | Public metadata                            | Anyone                                            |

On a positive fill, authorized readers can derive the execution price from the fill lots and quote amount. That price is the maker’s limit. A zero fill uses the same encrypted comparison path. Known limitations include price inference through probing, public order metadata, bounded matching without strict price-time priority, and persistent access to previously granted handles. [Threat model and limitations](docs/SPEC.md#7-threat-model)

## Deployment

The demo uses **BNB Smart Chain testnet**, a four-order matching window, and faucet-minted test assets. Source verification links are available on Sourcify.

| Contract                                      | Purpose                                                             | Testnet deployment                                                                                                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [DarkBook](contracts/DarkBook.sol)            | Encrypted limit orders, comparisons and settlement                  | [BscScan](https://testnet.bscscan.com/address/0xc9e15e9033007a8113d2Bc3ad5F7403A01E01F36) · [Source verification](https://sourcify.dev/server/repo-ui/97/0xc9e15e9033007a8113d2Bc3ad5F7403A01E01F36) |
| [DarkBookVault](contracts/DarkBookVault.sol)  | Custody, withdrawals and balance permissions, inherited by DarkBook | Included in the DarkBook deployment                                                                                                                                                                  |
| [cDBK](contracts/test/DarkBookTestToken.sol)  | Base token and test faucet                                          | [BscScan](https://testnet.bscscan.com/address/0x58A6B4c212A3B069b637643456eD683A6Ee52945) · [Source verification](https://sourcify.dev/server/repo-ui/97/0x58A6B4c212A3B069b637643456eD683A6Ee52945) |
| [cTUSD](contracts/test/DarkBookTestToken.sol) | Quote token and test faucet                                         | [BscScan](https://testnet.bscscan.com/address/0xdf45ba93cA63f1cA5520040C22CfF093991e71d9) · [Source verification](https://sourcify.dev/server/repo-ui/97/0xdf45ba93cA63f1cA5520040C22CfF093991e71d9) |

[Deployment and verification guide](docs/DEPLOY.md)

## Run locally

Use Node.js **22.23.4 or newer** and npm **10 or newer**.

```bash
npm ci
npm run compile
npm test
```

Start the web app against the existing testnet market:

```bash
npm ci --prefix web
npm run dev --prefix web
```

Run `npm run test:coverage` for local mock coverage and `npm run build --prefix web` for the static frontend build. The contract tests exercise partial fills, price improvement, balance conservation, and decryption access controls in the local FHE mock. The [testnet proof](docs/testnet-proof/README.md) records the separate live-wallet run.

## Security and mainnet status

DarkBook is a testnet prototype. The matching design relies on Zama’s coprocessor and threshold decryption and on the configured ERC-7984 assets. Before mainnet, DarkBook needs an independent review of accounting and access control, load testing at the matching-window limit, and validation with production assets. See the [security policy](SECURITY.md) for private reporting and the [specification](docs/SPEC.md) for the threat model.

**Immutability & trust posture:** All three contracts (`DarkBook`, `DarkBookVault`, `DarkBookTestToken`) are **immutable and non-upgradeable** with **no owner, no admin keys, no pause switch, and no proxy**. Core parameters (`lotSize`, `matchWindow`, `baseToken`, `quoteToken`, `faucetCap`) are `immutable`, and `MAX_SCAN = 16` bounds per-placement iteration. `ReentrancyGuardTransient` guards vault custody transitions.

**What changes for mainnet:**

- Replace faucet-minted `cDBK` / `cTUSD` with audited production ERC-7984 assets and verified wrappers.
- Complete an independent security review of FHE accounting, ACL persistence, and rounding bounds.
- Measure BSC mainnet gas parity (local mock gas includes `CleartextDB` plaintext writes and is not representative of coprocessor execution).
- Load-test full-book rotation under concurrent `matchWindow = 4` fills, cancels, and `sweep` calls.
- Document empty/full-book behavior clearly for integrators (out-of-bounds or unfunded orders rest with encrypted size `0` and emit identical events).

## License and conduct

DarkBook’s code is [MIT licensed](LICENSE). The [Zama Hardhat template license](LICENSE-fhevm-hardhat-template) remains in the repository. The project uses [OpenZeppelin Confidential Contracts](https://github.com/OpenZeppelin/openzeppelin-confidential-contracts) and the [Zama Protocol](https://docs.zama.org/protocol).

Project discussions and contributions follow the [Code of Conduct](CODE_OF_CONDUCT.md).
