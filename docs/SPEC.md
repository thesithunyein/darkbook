# DarkBook — Specification and Threat Model

Status: v0.3 (Steps 1–5 built: vault, test tokens, encrypted orders, and encrypted matching.)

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
 │ DarkBook (extends)   encrypted orders, matching, settlement      │  Steps 4–5 (done)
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

### 3.3 Place order (built)

`placeOrder(side, encPrice, encSize, inputProof, ttl)`. `side` (Buy/Sell) and `ttl` are public; price and size are
encrypted together in the browser with one proof.

1. **Bounds.** `size ≤ MAX_LOTS (1e9)` and `price ≤ MAX_PRICE (1e9)`, checked on encrypted values. This guarantees
   `size × price ≤ 1e18 < 2^64`, so the encrypted multiplication can never overflow and lock too little.
2. **Lock funds.** Sell locks `size × lotSize` base units. Buy locks `size × price` quote units. If the order is out
   of bounds or the balance is too small, nothing is locked and the order rests with size zero (it can never fill).
   No revert, same events, same FHE operations: tested.
3. **Match.** The new order is compared against up to `matchWindow` (1–4, set at deployment) resting orders on the
   opposite side (section 4). Fills move encrypted balances immediately.
4. **Rest.** Whatever is left stays on the book.

### 3.4 Cancel and expiry (built)

- `cancelOrder(id)`: owner only. Refunds the encrypted locked amount to the owner's vault balance and removes the
  order from the book. A cancel looks the same whether the order was filled, partly filled or empty.
- Every order has a public expiry: `ttl` between 1 second and `MAX_TTL` (7 days). After expiry anyone may call
  `sweep(id)`, which refunds the owner (never the caller) and removes the order.
- `releaseExcess(id)` (buy orders, owner only): returns price improvement. A buy order locks `size × its limit price`
  but fills settle at the maker's lower-or-equal price; this call releases everything above
  `remaining × price`. It is a separate call so `placeOrder` stays well inside the HCU depth limit (section 9). The
  frontend calls it after a buy order trades; cancel and sweep return the full locked amount anyway.

## 4. Matching rules

### 4.1 Units

- Sizes are in **lots** (`lotSize` base units; the deployment uses 0.01 cDBK). Prices are **quote units per lot**.
- Quote amount of a fill = `fillLots × makerPrice` (one encrypted multiplication, no division).
- Base amount of a fill = `fillLots × LOT` (scalar multiplication).

### 4.2 One match step (taker T against maker M), all on encrypted values

```
crosses    = (T is Buy) ? T.price >= M.price : T.price <= M.price      // ebool
fill       = select(crosses, min(T.remaining, M.remaining), 0)          // lots
quoteAmt   = fill × M.price                                             // settle at the maker's price
baseAmt    = fill × lotSize
T.remaining -= fill ;  M.remaining -= fill
buyer.locked  -= quoteAmt ;  seller.locked -= baseAmt
buyer balance (base)  += baseAmt ;  seller balance (quote) += quoteAmt
emit Matched(takerId, makerId, fill, quoteAmt)   // encrypted handles for both traders and their configured auditors
```

Every step runs the same operations whether `fill` is zero or not. Nothing branches on encrypted values; nothing is
decrypted. Local mock tests compare event structure and HCU for a crossing and a non-crossing placement.

No underflow: `fill` never exceeds either remainder, and each order's locked amount always covers its remainder at
the settlement price (the maker price is never above a buyer's limit). A token-conservation test checks that the sum
of all balances and locked amounts never changes across a busy book.

### 4.3 Which resting orders are in the window

Fill amounts are secret, so the contract never knows publicly when an order is fully filled. A strict "4 oldest" rule
would let fully-filled (but not yet cancelled) orders block the front of the book forever.

Decision: **round-robin window over live orders.** Each side keeps a cursor. A match visits the next `matchWindow`
live orders after the cursor and advances it. Own orders (no self-trading) and expired orders are skipped, and at
most `MAX_SCAN = 16` entries are looked at per placement so gas stays bounded. Every live order gets a turn and
nothing can stall the book. The frontend also prompts makers to cancel when their decrypted remainder is zero.

Trade-off, stated openly: this is fair rotation, not strict price-time priority. Sorting by price is impossible
without decrypting prices. A better-priced order may wait one or more rounds.

## 5. Who can decrypt what (access-control plan)

| Value                              | Stored as | Decryptable by                                    |
| ---------------------------------- | --------- | ------------------------------------------------- |
| Vault balance (user, token)        | `euint64` | user, user's auditor, contract                    |
| Deposit / withdraw amount          | `euint64` | user (and the token contract)                     |
| Order price                        | `euint64` | order owner, owner's auditor, contract            |
| Order size and remaining size      | `euint64` | order owner, owner's auditor, contract            |
| Fill amount of a match step        | `euint64` | both counterparties and their configured auditors |
| Quote amount of a match step       | `euint64` | both counterparties and their configured auditors |
| Anything, by the public / deployer | —         | nobody                                            |

An authorized reader can divide the quote amount by a nonzero fill to learn the execution price. The execution price
equals the maker’s limit. The contract uses the encrypted values for computation.

Each user may name an auditor (`setAuditor`). The auditor can decrypt that user’s balances and order or fill values
granted while the auditor is set. Clearing the auditor stops new grants. Existing grants persist
(`test/DarkBookVault.ts`).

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

| Adversary                        | Can see / do                                                           | Cannot                                             |
| -------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------- |
| Chain observer / MEV searcher    | Everything in section 6                                                | Learn price or size to front-run                   |
| Another trader (counterparty)    | Their own fill and quote amounts, implying the maker’s price on a fill | Decrypt another trader’s order handles or balances |
| Contract deployer                | Same as an observer. No admin keys, no upgrade path                    | Decrypt anything, move funds                       |
| Malicious taker probing the book | Post tiny orders to discover prices by whether they fill               | See section 8                                      |
| Auditor                          | Granted balances, order values and fills for users who chose them      | Decrypt values outside those grants                |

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

Measured (local mock, `fhevm.computeTransactionHCU`, asserted in tests):

| Function            | HCU total  | HCU depth | % of tx limit   |
| ------------------- | ---------- | --------- | --------------- |
| `deposit`           | 748,096    | 369,000   | 3.7%            |
| `withdraw`          | 1,301,096  | 760,000   | 6.5%            |
| `placeOrder` (Sell) | 1,074,064  | 756,000   | 5.4%            |
| `placeOrder` (Buy)  | 1,305,064  | 987,000   | 6.5%            |
| `cancelOrder`       | 162,032    | 162,000   | 0.8%            |
| Buy + 3 match steps | 8,382,160  | 2,729,000 | 42% (depth 55%) |
| Buy + 4 match steps | 10,741,192 | 3,165,000 | 54% (depth 63%) |

Each match step adds about 2.36M HCU in total but only about 436k to the depth: the taker's remaining size is the one
value chained across steps (min, select, sub). The deepest path runs through the last step's `fill × makerPrice`
multiplication. The buyer's price-improvement refund was moved out of `placeOrder` into `releaseExcess` to keep it off
that path.

`matchWindow` is set at deployment (1–4). The plan is 4 on BSC testnet if `getMaxHCUDepthPerTx()` there matches the
5M default, otherwise 3.

Stretch (v2): hidden side. Each order would carry an encrypted direction and every step would evaluate both
directions with `select`, roughly doubling HCU per step.

## 10. Open questions for the Zama team (workshop, Dec 22)

1. Is an open, resting-order dark pool with encrypted-vs-encrypted matching sufficiently different from Confidential
   RFQ for this track?
2. Actual `getMaxHCUPerTx` / `getMaxHCUDepthPerTx` on chain 97?
3. Typical user-decryption latency through the testnet relayer?
4. Any recommended pattern to mitigate probing?
