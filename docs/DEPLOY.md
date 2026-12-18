# Deploying DarkBook to BNB Smart Chain testnet

Commands are for PowerShell on Windows. Run them from the project folder (`cd $HOME\Projects\darkbook`).

## 1. Make a testnet-only wallet

Create a **new account** in MetaMask (or any wallet) that you use for testnet only. Never put real funds on it: its
private key will be stored on this computer for deployment.

Add BNB Smart Chain testnet to the wallet if it is not there: chain ID `97`, currency `tBNB`, explorer
`https://testnet.bscscan.com`.

## 2. Get test BNB (tBNB)

Paste the new address into a faucet, for example:

- https://www.bnbchain.org/en/testnet-faucet (official)
- https://faucet.quicknode.com/binance-smart-chain/bnb-testnet
- https://faucet.chainstack.com/bnb-testnet-faucet

Faucets give small amounts and have cooldowns. Collect from more than one if needed. FHE transactions use more gas
than ordinary ones, so the more tBNB the better for the demo.

## 3. Store the settings in Hardhat's encrypted keystore

Each command asks for the value, and the first one also asks you to choose a keystore password.

```powershell
npx hardhat keystore set BSC_TESTNET_RPC_URL
```

Use `https://data-seed-prebsc-1-s1.bnbchain.org:8545`, or a private RPC URL (QuickNode, Chainstack, Alchemy) if the
public one is slow. The URL is not secret, so you can instead set it for the current PowerShell window only, which
avoids pasting the wrong clipboard content into a hidden prompt (an environment variable takes priority over the
keystore):

```powershell
$env:BSC_TESTNET_RPC_URL = "https://data-seed-prebsc-1-s1.bnbchain.org:8545"
```

```powershell
npx hardhat keystore set BSC_TESTNET_PRIVATE_KEY
```

The private key of the **testnet-only** account (MetaMask: account menu → Account details → Show private key).

```powershell
npx hardhat keystore set BSCSCAN_API_KEY
```

An Etherscan API key (https://etherscan.io/apis). Etherscan's API v2 uses one key across chains, including BscScan.
If your key's plan does not cover BNB Chain, verification on BscScan will be refused; the source can still be
verified on Sourcify, and step 6 says how.

## 4. Check the network's FHE limits and your balance

```powershell
npm run limits:bscTestnet
```

This reads Zama's per-transaction HCU limits on chain 97 and prints the recommended `matchWindow` and your tBNB
balance. If it recommends something other than 4, open `ignition/parameters/bscTestnet.json` and change
`"matchWindow"` to that number.

## 5. Deploy

```powershell
npm run deploy:bscTestnet
```

This deploys the two faucet test tokens (cDBK and cTUSD) and DarkBook. The addresses are printed at the end and
saved in `ignition/deployments/chain-97/deployed_addresses.json`.

To quote in Zama's official cUSDCMock instead of cTUSD, deploy `ignition/modules/DarkBookCUSDC.ts` the same way.

## 6. Verify the contracts on BscScan

```powershell
npm run verify:bscTestnet
```

Verified contracts show their source code on testnet.bscscan.com, which judges can read. If BscScan refuses the key,
the same command still verifies the contracts on Sourcify, which is what the README links to.

## 7. Record the addresses

Copy the three addresses from step 5 into the README's deployment table, then commit and push.
