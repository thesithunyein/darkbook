import type { NewTaskActionFunction } from 'hardhat/types/tasks';
import { type Address, formatEther, parseAbi } from 'viem';

/** Zama FHEVM executor ("coprocessor") per chain, from @fhevm/solidity/config/ZamaConfig.sol. */
const EXECUTOR: Partial<Record<number, Address>> = {
  97: '0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08', // BNB Smart Chain testnet
  56: '0x2bD8708Aab9DE5D65f52E351893878e4D6a0db25', // BNB Smart Chain mainnet
  31337: '0xe3a9105a3a932253A70F126eb1E3b589C643dD24', // local Hardhat mock
};

const executorAbi = parseAbi(['function getHCULimitAddress() view returns (address)']);
const hcuLimitAbi = parseAbi([
  'function getMaxHCUPerTx() view returns (uint48)',
  'function getMaxHCUDepthPerTx() view returns (uint48)',
  'function getGlobalHCUCapPerBlock() view returns (uint48)',
]);

/**
 * HCU used by one buy order running a full match window, measured in
 * test/DarkBookMatching.ts (see docs/SPEC.md section 9).
 */
const MEASURED = [
  { window: 4, total: 10_741_192, depth: 3_165_000 },
  { window: 3, total: 8_382_160, depth: 2_729_000 },
  { window: 2, total: 6_023_128, depth: 2_293_000 },
  { window: 1, total: 3_664_096, depth: 1_857_000 },
];

/** Keep at least this much headroom under each limit. */
const MAX_SHARE = 0.75;

const pct = (used: number, limit: number) => `${((100 * used) / limit).toFixed(0)}%`;

/**
 * Reads Zama's per-transaction HCU limits on the selected network and recommends the largest
 * DarkBook match window that stays under 75% of both limits. Also prints the deployer's
 * balance so you know whether the faucet top-up worked.
 *
 *   npx hardhat darkbook:limits --network bscTestnet
 */
const limits: NewTaskActionFunction = async (_args, hre) => {
  const connection = await hre.network.create();
  const publicClient = await connection.viem.getPublicClient();
  const chainId = await publicClient.getChainId();

  const executor = EXECUTOR[chainId];
  if (executor === undefined) throw new Error(`No Zama executor address known for chain ${chainId.toString()}.`);

  const hcuLimit = await publicClient.readContract({
    address: executor,
    abi: executorAbi,
    functionName: 'getHCULimitAddress',
  });
  const [maxPerTx, maxDepth, perBlock] = await Promise.all([
    publicClient.readContract({ address: hcuLimit, abi: hcuLimitAbi, functionName: 'getMaxHCUPerTx' }),
    publicClient.readContract({ address: hcuLimit, abi: hcuLimitAbi, functionName: 'getMaxHCUDepthPerTx' }),
    publicClient.readContract({ address: hcuLimit, abi: hcuLimitAbi, functionName: 'getGlobalHCUCapPerBlock' }),
  ]);

  console.log(`Chain ${chainId.toString()}`);
  console.log(`  HCULimit contract     ${hcuLimit}`);
  console.log(`  max HCU per tx        ${maxPerTx.toLocaleString('en-US')}`);
  console.log(`  max HCU depth per tx  ${maxDepth.toLocaleString('en-US')}`);
  console.log(`  HCU cap per block     ${perBlock.toLocaleString('en-US')}`);
  console.log('');

  for (const m of MEASURED) {
    console.log(
      `  matchWindow ${m.window.toString()}: total ${pct(m.total, maxPerTx)}, depth ${pct(m.depth, maxDepth)} of the limit`,
    );
  }
  const pick = MEASURED.find((m) => m.total <= MAX_SHARE * maxPerTx && m.depth <= MAX_SHARE * maxDepth);
  console.log('');
  if (pick === undefined) {
    console.log('  No match window fits under 75% of these limits. Ask the Zama team before deploying.');
  } else {
    console.log(`  Recommended matchWindow: ${pick.window.toString()}`);
  }

  const wallets = await connection.viem.getWalletClients();
  if (wallets.length > 0) {
    const address = wallets[0].account.address;
    const balance = await publicClient.getBalance({ address });
    console.log('');
    console.log(`Deployer ${address}: ${formatEther(balance)} BNB`);
  }
};

export default limits;
