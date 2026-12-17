import { network } from 'hardhat';
import type { Address, Hex } from 'viem';

/** 1 token with 6 decimals (ERC-7984 default). */
export const UNIT = 1_000_000n;
export const FAUCET_CAP = 1_000_000n * UNIT;
/** Operator approval far in the future (uint48). */
export const FOREVER = 2n ** 48n - 1n;

export async function setup() {
  const connection = await network.create();
  const { viem, fhevm } = connection;
  const [deployer, alice, bob, carol] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  const base = await viem.deployContract('DarkBookTestToken', ['DarkBook Test Token', 'cDBK', FAUCET_CAP]);
  const quote = await viem.deployContract('DarkBookTestToken', ['Test USD', 'cTUSD', FAUCET_CAP]);
  const vault = await viem.deployContract('DarkBookVault', [base.address, quote.address]);

  /** Encrypt a uint64 for `contract`, bound to `user`. */
  const enc64 = async (value: bigint, contract: Address, user: Address) => {
    const { externalEuint64, inputProof } = await fhevm.helpers.encryptUint64({
      value,
      contractAddress: contract,
      userAddress: user,
    });
    return [externalEuint64, inputProof] as const;
  };

  /** User-decrypt a euint64 handle owned by `contract`. */
  const dec64 = (handle: Hex, contract: Address, user: Address) =>
    fhevm.helpers.decryptUint64({ euint64: handle, contractAddress: contract, userAddress: user });

  const vaultBalance = async (user: Address, token: Address, as: Address = user) =>
    dec64(await vault.read.balanceOf([user, token]), vault.address, as);

  const walletBalance = async (token: typeof base, user: Address) =>
    dec64(await token.read.confidentialBalanceOf([user]), token.address, user);

  /** Faucet `amount` of `token` to `user` and approve the vault as operator. */
  const fund = async (token: typeof base, user: typeof alice, amount: bigint) => {
    const t = await viem.getContractAt('DarkBookTestToken', token.address, { client: { wallet: user } });
    await t.write.faucet([amount]);
    await t.write.setOperator([vault.address, Number(FOREVER)]);
  };

  const vaultAs = (user: typeof alice) =>
    viem.getContractAt('DarkBookVault', vault.address, { client: { wallet: user } });

  const deposit = async (user: typeof alice, token: Address, amount: bigint) => {
    const v = await vaultAs(user);
    const hash = await v.write.deposit([token, ...(await enc64(amount, vault.address, user.account.address))]);
    return publicClient.waitForTransactionReceipt({ hash });
  };

  const withdraw = async (user: typeof alice, token: Address, amount: bigint) => {
    const v = await vaultAs(user);
    const hash = await v.write.withdraw([token, ...(await enc64(amount, vault.address, user.account.address))]);
    return publicClient.waitForTransactionReceipt({ hash });
  };

  return {
    connection,
    viem,
    fhevm,
    publicClient,
    deployer,
    alice,
    bob,
    carol,
    base,
    quote,
    vault,
    enc64,
    dec64,
    vaultBalance,
    walletBalance,
    fund,
    vaultAs,
    deposit,
    withdraw,
  };
}
