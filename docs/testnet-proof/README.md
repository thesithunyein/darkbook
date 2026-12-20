# DarkBook two-wallet testnet proof

[Live app](https://darkbook-three.vercel.app/) · [DarkBook repository](https://github.com/thesithunyein/darkbook) ·
[Deployed contract](https://testnet.bscscan.com/address/0xc9e15e9033007a8113d2Bc3ad5F7403A01E01F36)

On 2026-12-20 UTC, two funded wallets traded through the DarkBook web app on BNB Smart Chain
testnet. The seller posted 10 lots at a limit of 1 cTUSD per lot, and the buyer posted 4 lots at the same price.
Both wallets independently revealed a fill of **4 lots (0.04 cDBK) for 4 cTUSD**. The seller revealed **6 lots
remaining**, canceled them, then withdrew **0.96 cDBK** of the original 1 cDBK deposit.

Seller [0x4305eb5865a71Ab10a72f527660cAa1e363d6B20](https://testnet.bscscan.com/address/0x4305eb5865a71Ab10a72f527660cAa1e363d6B20)

Buyer [0x0480D83f6Ac273502E775873c0199c78e009d360](https://testnet.bscscan.com/address/0x0480D83f6Ac273502E775873c0199c78e009d360)

## Confirmed receipts

| Wallet | Action                                                | BSC testnet receipt                                                                                                                |
| ------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Seller | Claim cDBK from the faucet                            | [Transaction](https://testnet.bscscan.com/tx/0xf35cafc92c527633442aa0b12ae194fe80f038aeae56d85b20cbaeb62e05a861) · block 149312960 |
| Seller | Approve DarkBook as the cDBK operator                 | [Transaction](https://testnet.bscscan.com/tx/0x139875d9a16f6910e4d95f7eea9f431e522b56645bef7f0d39323dea8e58cec0) · block 149312966 |
| Seller | Deposit 1 cDBK                                        | [Transaction](https://testnet.bscscan.com/tx/0xf7023724bcfd3bbac6e5080d0d8add84d89f06a4688eebec6446dfd3528b1762) · block 149313076 |
| Buyer  | Claim cTUSD from the faucet                           | [Transaction](https://testnet.bscscan.com/tx/0xf2ce9afe4905af48870c327f63a1ee7ce952d966020538018da3ec0aa73bfd21) · block 149312960 |
| Buyer  | Approve DarkBook as the cTUSD operator                | [Transaction](https://testnet.bscscan.com/tx/0x179379995d4cf7c5b2e532f15712daa52807f7c2c60283c9f7ddc1deb455ed91) · block 149312966 |
| Buyer  | Deposit 10 cTUSD                                      | [Transaction](https://testnet.bscscan.com/tx/0x297ac7ae850fe8fb2c119ed6a6fbf947d202d2ec05a4a447ca2b4a58e152db34) · block 149313076 |
| Seller | Place sell order #2 for 10 lots                       | [Transaction](https://testnet.bscscan.com/tx/0x74688aa5e7108569b70cac3786ea3a40823cbdf4c20d27d85e2edda5b7b10906) · block 149598432 |
| Buyer  | Place buy order #3 for 4 lots and trigger settlement  | [Transaction](https://testnet.bscscan.com/tx/0xe1636b80279c2c5b1152e6ef76eaf4e55101cf1ac722795a452dbabe64b29a4a) · block 149598494 |
| Seller | Cancel the remaining 6 lots                           | [Transaction](https://testnet.bscscan.com/tx/0xff3b2c254a9591bf0dbe59a48987c2fb2cb39f93598e9939ed707664f787bbdf) · block 149598537 |
| Buyer  | Remove the fully filled order from the public listing | [Transaction](https://testnet.bscscan.com/tx/0x76bbb11237b953a4f133959c12142a8e2f3ecc2420ec95728e3250cc4f229a99) · block 149598536 |
| Seller | Withdraw 0.96 cDBK                                    | [Transaction](https://testnet.bscscan.com/tx/0x87c157141dd27a650a11527876fba21f47a8f80bf553696443412cc386d4d2ac) · block 149598820 |

## What the receipts prove

- The buyer’s order transaction contains a public comparison between orders #3 and #2.
  Its fill and quote fields contain encrypted handles. The receipt confirms the contract call and comparison.
- The same transaction hash was used to reveal the fill in the two connected wallets. Those reveals happened offchain
  and did not create additional transactions.
- A read of Zama’s deployed testnet ACL confirmed that both wallets had access to the fill handle and an unrelated
  third address did not. Designated auditors can also be granted access under DarkBook’s contract rules.
- At the end, the buyer’s vault held **0.04 cDBK and 6 cTUSD**. The seller’s vault held **4 cTUSD** and **0 cDBK**
  after the withdrawal.

## Proof screenshots

- [Seller’s private fill](DarkBook-Seller-Fill.png)
- [Buyer’s private fill](DarkBook-Buyer-Fill.png)
- [Seller’s six lots remaining](DarkBook-Seller-Remainder.png)

## Three-minute pitch outline

- **0:00–0:35** Explain who needs to place a large spot order without broadcasting the terms. Show the public book.
- **0:35–1:25** Show the funded seller posting 10 lots and the buyer crossing 4. Compare the display in the wallet with
  the buyer’s public BscScan receipt.
- **1:25–2:20** Reveal the same fill in both wallets. Show the seller’s six remaining lots, cancellation, and withdrawal.
- **2:20–3:00** Explain who can decrypt, what metadata remains public, and the four-order round-robin matching window.
