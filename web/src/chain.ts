import {
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  formatUnits,
  http,
  isAddressEqual,
  parseAbi,
  zeroAddress,
  type Address,
  type EIP1193Provider,
  type Hex,
} from 'viem';
import { bscTestnet, sepolia } from 'viem/chains';

export const market = '0xc9e15e9033007a8113d2Bc3ad5F7403A01E01F36';
export const tokens = {
  cDBK: '0x58A6B4c212A3B069b637643456eD683A6Ee52945',
  cTUSD: '0xdf45ba93cA63f1cA5520040C22CfF093991e71d9',
} as const;
export type Token = keyof typeof tokens;
export const lotSize = 10_000n;
export const decimals = 6;
export const chain = bscTestnet;
export const explorer = 'https://testnet.bscscan.com';
export const zeroHandle = '0x' + '0'.repeat(64);

export const marketAbi = parseAbi([
  'function baseToken() view returns (address)',
  'function quoteToken() view returns (address)',
  'function lotSize() view returns (uint64)',
  'function matchWindow() view returns (uint256)',
  'function balanceOf(address user, address token) view returns (bytes32)',
  'function deposit(address token, bytes32 encAmount, bytes proof) returns (bytes32)',
  'function withdraw(address token, bytes32 encAmount, bytes proof) returns (bytes32)',
  'function placeOrder(uint8 side, bytes32 encryptedPrice, bytes32 encryptedSize, bytes inputProof, uint64 ttl) returns (uint256)',
  'function cancelOrder(uint256 id)',
  'function sweep(uint256 id)',
  'function liveOrders(uint8 side) view returns (uint256[])',
  'function getOrder(uint256 id) view returns ((address owner, uint8 side, bool live, uint64 createdAt, uint64 expiresAt, bytes32 price, bytes32 remaining, bytes32 locked))',
  'event OrderPlaced(uint256 indexed id, address indexed owner, uint8 side, uint64 expiresAt)',
  'event Matched(uint256 indexed takerId, uint256 indexed makerId, bytes32 fillLots, bytes32 quoteAmount)',
]);
export const tokenAbi = parseAbi([
  'function faucet(uint64 amount)',
  'function isOperator(address holder, address spender) view returns (bool)',
  'function setOperator(address operator, uint48 until)',
  'event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)',
]);

const endpoint = 'https://bsc-testnet-rpc.publicnode.com';
export const publicClient = createPublicClient({
  chain,
  transport: fallback([
    http(endpoint, { timeout: 12_000 }),
    http('https://data-seed-prebsc-1-s1.bnbchain.org:8545', { timeout: 12_000 }),
  ]),
});

export function makeWallet(provider: EIP1193Provider, account: Address) {
  return createWalletClient({ account, chain, transport: custom(provider) });
}

async function openFhe() {
  const [{ bscTestnet: fheChain, sepolia: keyChain }, { createFhevmClient, initFhevmRuntime, setFhevmRuntimeConfig }] =
    await Promise.all([import('@fhevm/sdk/chains'), import('@fhevm/sdk/viem')]);
  setFhevmRuntimeConfig({ singleThread: true, wasmAssetLoadMode: 'embedded-base64' });
  await initFhevmRuntime();
  // BSC testnet shares Zama's testnet keys, which are published on Sepolia.
  const keyClient = createPublicClient({
    chain: sepolia,
    transport: fallback([
      http('https://ethereum-sepolia-rpc.publicnode.com', { timeout: 12_000 }),
      http('https://rpc.sepolia.org', { timeout: 12_000 }),
    ]),
  });
  return createFhevmClient({
    publicClient,
    chain: fheChain,
    options: { keyVerification: { chain: keyChain, client: keyClient } },
  });
}

let fhe: ReturnType<typeof openFhe> | undefined;
function getFhe() {
  fhe ??= openFhe().catch((error: unknown) => {
    fhe = undefined;
    throw error;
  });
  return fhe;
}

export async function encrypt(account: Address, numbers: readonly bigint[]) {
  const client = await getFhe();
  return client.encryptValues({
    contractAddress: market,
    userAddress: account,
    values: numbers.map((value) => ({ type: 'euint64', value })),
  });
}

export async function decrypt(
  wallet: ReturnType<typeof makeWallet>,
  handles: readonly Hex[],
  contractAddress: Address = market,
) {
  const distinct = Array.from(new Set(handles.filter((handle) => handle !== zeroHandle)));
  const clear = new Map<string, bigint>([[zeroHandle, 0n]]);
  if (distinct.length) {
    const client = await getFhe();
    const transportKeyPair = await client.generateTransportKeyPair();
    const { timestamp } = await publicClient.getBlock();
    const signedPermit = await client.signDecryptionPermit({
      contractAddresses: [contractAddress],
      startTimestamp: Math.min(Number(timestamp), Math.floor(Date.now() / 1000)) - 5,
      durationSeconds: 86_400,
      signerAddress: wallet.account.address,
      signer: wallet,
      transportKeyPair,
    });
    const values = await client.decryptValues({
      encryptedValues: distinct,
      contractAddress,
      transportKeyPair,
      signedPermit,
    });
    for (const [index, handle] of distinct.entries()) {
      const value = values[index]?.value;
      if (typeof value !== 'bigint') throw new Error('Zama returned an unexpected amount.');
      clear.set(handle, value);
    }
  }
  return handles.map((handle) => {
    const value = clear.get(handle);
    if (value === undefined) throw new Error('An encrypted amount could not be revealed.');
    return value;
  });
}

export function amountInput(text: string, places = decimals) {
  const value = text.trim();
  if (!/^\d{1,20}(\.\d+)?$/.test(value)) throw new Error('Enter a positive number.');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > places) {
    throw new Error(places ? `Use at most ${places} decimal places.` : 'Enter a whole number of lots.');
  }
  const units = BigInt(whole + fraction.padEnd(places, '0'));
  if (units <= 0n || units > 2n ** 64n - 1n) throw new Error('Amount is outside the supported range.');
  return units;
}

export function displayAmount(units: bigint) {
  return formatUnits(units, decimals);
}

export function readOrder(id: bigint, blockNumber?: bigint) {
  return publicClient.readContract({ address: market, abi: marketAbi, functionName: 'getOrder', args: [id], blockNumber });
}

export async function readRecentOrderSubmissions() {
  const blockNumber = await publicClient.getBlockNumber();
  const orders = new Map<bigint, ReturnType<typeof readOrder>>();
  const read = (id: bigint) => {
    const order = orders.get(id) ?? readOrder(id, blockNumber);
    orders.set(id, order);
    return order;
  };

  // The market assigns consecutive IDs and retains orders after they leave the book.
  let last = 0n;
  let next = 1n;
  while (!isAddressEqual((await read(next)).owner, zeroAddress)) {
    last = next;
    next *= 2n;
  }
  while (last + 1n < next) {
    const middle = (last + next) / 2n;
    if (isAddressEqual((await read(middle)).owner, zeroAddress)) next = middle;
    else last = middle;
  }

  const count = Number(last < 24n ? last : 24n);
  return Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const { side, createdAt } = await read(last - BigInt(count - 1 - index));
      return { side, createdAt };
    }),
  );
}

export async function verifyMarket() {
  const [base, quote, lot, window] = await Promise.all([
    publicClient.readContract({ address: market, abi: marketAbi, functionName: 'baseToken' }),
    publicClient.readContract({ address: market, abi: marketAbi, functionName: 'quoteToken' }),
    publicClient.readContract({ address: market, abi: marketAbi, functionName: 'lotSize' }),
    publicClient.readContract({ address: market, abi: marketAbi, functionName: 'matchWindow' }),
  ]);
  if (!isAddressEqual(base, tokens.cDBK) || !isAddressEqual(quote, tokens.cTUSD) || lot !== lotSize || window !== 4n) {
    throw new Error('The deployed market configuration does not match this app.');
  }
}
