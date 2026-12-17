# DarkBook — Specification and Threat Model

Status: v0.1 (Steps 1–3 built: vault and test tokens. Order book and matching designed here, built in Steps 4–5.)

## 1. What DarkBook is

DarkBook is a peer-to-peer dark pool on BNB Smart Chain. Traders post limit orders whose **price and size are
encrypted** with Zama FHE. The contract matches a new order against resting orders by comparing the encrypted prices
directly, computes encrypted fill amounts, and settles by moving encrypted balances. **Nothing is decrypted to
settle**: there is no price oracle, no keeper, and no public "matched" flag.

Target users: funds, DAO treasuries, token teams and large holders on BNB who need to trade size without being
front-run or revealing their strategy.

## 2. Architecture

```
 wallet (ERC-7984 tokens)
     │  deposit / withdraw  (the only token transfers)
     ▼
 ┌──────────────────────────── DarkBook ────────────────────────────┐
 │ DarkBookVault        encrypted balances per user and token        │  Step 3 (done)
 │ DarkBook (extends)   encrypted orders, matching, settlement      │  Steps 4–5
 └──────────────────────────────────────────────────────────────────┘
```

- `DarkBookVault` holds one trading pair: `baseToken` (asset traded) and `quoteToken` (asset prices are quoted in).
  Both are ERC-7984 confidential tokens.
- Tokens move only on deposit and withdrawal. Every fill only changes encrypted numbers inside the contract. This
  keeps matching cheap enough to fit Zama's per-transaction limits (section 6).
- Test assets: `DarkBookTestToken` (cDBK, cTUSD) is an ERC-7984 token with a public faucet. On BSC testnet the quote
  token can be Zama's official `cUSDCMock` instead (`ignition/modules/DarkBookCUSDC.ts`).

## 3. Flows

### 3.1 Deposit (built)

1. User calls `token.setOperator(darkbook, until)` once.
2. User encrypts an amount in the browser and calls `deposit(token, encAmount, proof)`.
3. The vault asks the token to move that amount (`confidentialTransferFrom`) and credits what the token actually
   moved. If the wallet balance is too small the token moves zero, the vault credits zero, and **the transaction
   still succeeds**.

### 3.2 Withdraw (built)

1. User calls `withdraw(token, encAmount, proof)`.
2. The vault removes the amount only if fully available (`select(requested <= balance, requested, 0)`), then sends
   it with `confidentialTransfer`. Asking for too much moves zero and still succeeds.

### 3.3 Place order (Step 4–5)

`placeOrder(side, encPrice, encSize, proofs)` where `side` is Buy or Sell.

1. **Lock funds.** Sell locks `size × LOT` base units. Buy locks `size × price` quote units. Locking uses the vault's
   `_debitUpTo`: if funds are insufficient, the order is locked with size zero (it rests as an empty order and can
   never fill). No revert, no visible difference.
2. **Match.** The new order is compared against a window of up to `MATCH_WINDOW = 4` resting orders on the opposite
   side (section 4).
3. **Rest.** Whatever is left stays on the book as a resting order.

### 3.4 Cancel and expiry (Step 4)

- `cancelOrder(id)`: owner only. Refunds the encrypted remainder to the owner's vault balance.
- Every order has a public expiry (`expiresAt`, max TTL e.g. 24 h). After expiry anyone may call `sweep(id)`, which
  refunds the remainder to the owner and removes the order from the book.

## 4. Matching rules

### 4.1 Units

- Sizes are in **lots** (`LOT` base units, e.g. 0.01 cDBK). Prices are **quote units per lot**.
- Quote amount of a fill = `fillLots × makerPrice` (one encrypted multiplication, no division).
- Base amount of a fill = `fillLots × LOT` (scalar multiplication).

### 4.2 One match step (taker T against maker M), all on encrypted values

```
crosses   = (T is Buy)  ? T.price >= M.price : T.price <= M.price      // ebool
fill      = select(crosses, min(T.remaining, M.remaining), 0)          // lots
quoteAmt  = fill × M.price                                             // trade at maker's price
T.remaining -= fill ;  M.remaining -= fill
credit buyer base  += fill × LOT ;  credit seller quote += quoteAmt
(buy taker) refund  (T.price − M.price) × fill  from its locked quote (price improvement)
```

Every step runs the same operations whether `fill` is zero or not. Nothing branches on encrypted values; nothing is
decrypted.

### 4.3 Which resting orders are in the window

Fill amounts are secret, so the contract never knows publicly when an order is fully filled. A strict "4 oldest" rule
would let fully-filled (but not yet cancelled) orders block the front of the book forever.

Decision: **round-robin window over live orders.** Each side keeps a cursor. A match visits the next
`MATCH_WINDOW` live orders after the cursor and advances it. Every live order gets a turn, nothing can stall the book,
and expired orders are skipped and swept. The frontend also prompts makers to cancel when their decrypted remainder
is zero.

Trade-off, stated openly: this is fair rotation, not strict price-time priority. Sorting by price is impossible
without decrypting prices. A better-priced order may wait one or more rounds.

## 5. Who can decrypt what (access-control plan)

| Value                              | Stored as | Decryptable by                                |
| ---------------------------------- | --------- | --------------------------------------------- |
| Vault balance (user, token)        | `euint64` | user, user's auditor, contract                |
| Deposit / withdraw amount          | `euint64` | user (and the token contract)                 |
| Order price                        | `euint64` | order owner, owner's auditor, contract        |
| Order size and remaining size      | `euint64` | order owner, owner's auditor, contract        |
| Fill amount of a match step        | `euint64` | the two counterparties of that step, contract |
| Quote amount of a match step       | `euint64` | the two counterparties of that step, contract |
| Anything, by the public / deployer | —         | nobody                                        |

Auditor: each user may name one auditor (`setAuditor`). The auditor can decrypt that user's balances and orders
created while the auditor is set. **Limitation:** FHE access grants cannot be revoked, so clearing the auditor only
stops access to values created afterwards (tested in `test/DarkBookVault.ts`).

## 6. What is public (leak table)

| Public information                                      | Why                                    | Mitigation / note                      |
| ------------------------------------------------------- | -------------------------------------- | -------------------------------------- |
| That an address deposits / withdraws, which token, when | Token transfers are on-chain           | Use a fresh address per strategy       |
| That an order exists: owner, side, timestamp, expiry    | Needed for the window and for sweeping | Side is public in v1 (see section 9)   |
| Which orders were in a match window                     | Window is deterministic                | Whether they filled stays secret       |
| Cancellations                                           | Owner action                           | Looks the same for filled and unfilled |
| Prices, sizes, fills, balances                          | —                                      | **Never public**                       |

Same-shape guarantee: a successful and an "insufficient funds" deposit/withdraw/order produce the same events,
the same FHE operations and the same HCU. This is asserted in tests by comparing receipts' logs and HCU. Gas is not
compared in local tests because the local mock writes plaintexts to an on-chain `CleartextDB` (value-dependent gas);
on BSC testnet the coprocessor computes off-chain, and gas parity will be measured there in Step 7.

## 7. Threat model

| Adversary                        | Can see / do                                             | Cannot                                               |
| -------------------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| Chain observer / MEV searcher    | Everything in section 6                                  | Learn price or size to front-run                     |
| Another trader (counterparty)    | Their own fill amount and the quote amount they got      | Other orders, the other side's limit price, balances |
| Contract deployer                | Same as an observer. No admin keys, no upgrade path      | Decrypt anything, move funds                         |
| Malicious taker probing the book | Post tiny orders to discover prices by whether they fill | See section 8                                        |
| Auditor                          | Balances/orders of users who chose them                  | Anything else                                        |

Trust assumptions: Zama's protocol (coprocessors and KMS threshold decryption) is honest; ERC-7984 token contracts are
honest. DarkBook has no owner, no pause and no upgrade.

## 8. Known limitations (stated, not hidden)

- **Probing.** A trader can post small orders at different prices and decrypt their own fills to estimate where the
  book is. Mitigations to evaluate: minimum order size, per-order fee, rate limits. Same weakness exists in every
  dark pool, on- or off-chain.
- **Rotation, not strict priority** (section 4.3).
- **Side and owner address are public** in v1.
- **Auditor access is not revocable** for existing values.
- **Throughput** is bounded by Zama's HCU limits (section 9).

## 9. HCU budget

Limits (Zama defaults, read on-chain from `HCULimit`): 20,000,000 HCU per transaction, 5,000,000 HCU sequential depth.

Measured (local mock, `fhevm.computeTransactionHCU`):

| Function   | HCU total | HCU depth | % of tx limit |
| ---------- | --------- | --------- | ------------- |
| `deposit`  | 748,096   | 369,000   | 3.7%          |
| `withdraw` | 1,276,064 | 735,000   | 6.4%          |

Estimated per match step from Zama's euint64 cost table: ge/le 152k, min 219k, select 55k, mul 596k, scalar mul
365k, 2–4 add/sub at 162k → about 2.5M HCU. Four steps ≈ 10M HCU total (50%). The taker's remaining size is the only
value chained across steps, so depth stays near 2.5–3M (under 5M). Target: **under 60% of both limits**, measured in
Step 5. If not met, `MATCH_WINDOW` drops to 3.

Stretch (v2): hidden side. Each order would carry an encrypted direction and every step would evaluate both
directions with `select`, roughly doubling HCU per step.

## 10. Open questions for the Zama team (workshop, Dec 22)

1. Is an open, resting-order dark pool with encrypted-vs-encrypted matching sufficiently different from Confidential
   RFQ for this track?
2. Actual `getMaxHCUPerTx` / `getMaxHCUDepthPerTx` on chain 97?
3. Typical user-decryption latency through the testnet relayer?
4. Any recommended pattern to mitigate probing?
