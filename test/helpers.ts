import { network } from 'hardhat';
import type { Address, Hex } from 'viem';

/** 1 token with 6 decimals (ERC-7984 default). */
export const UNIT = 1_000_000n;
export const FAUCET_CAP = 1_000_000n * UNIT;
/** Operator approval far in the future (uint48). */
export const FOREVER = 2n ** 48n - 1n;
/** Base units per lot used in tests: 0.01 token. */
export const LOT = 10_000n;
export const BUY = 0;
export const SELL = 1;
export const HOUR = 3600n;

export async function setup(matchWindow = 4n) {
  const connection = await network.create();
  const { viem, fhevm } = connection;
  const [deployer, alice, bob, carol] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  const base = await viem.deployContract('DarkBookTestToken', ['DarkBook Test Token', 'cDBK', FAUCET_CAP]);
  const quote = await viem.deployContract('DarkBookTestToken', ['Test USD', 'cTUSD', FAUCET_CAP]);
  // DarkBook extends DarkBookVault, so one deployment covers both the vault and the order book.
  const vault = await viem.deployContract('DarkBook', [base.address, quote.address, LOT, matchWindow]);

  /** Encrypt a uint64 for `contract`, bound to `user`. */
  const enc64 = async (value: bigint, contract: Address, user: Address) => {
    const { externalEuint64, inputProof } = await fhevm.helpers.encryptUint64({
      value,
      contractAddress: contract,
      userAddress: user,
    });
    return [externalEuint64, inputProof] as const;
  };

  /**
   * User-decrypt a euint64 handle owned by `contract`.
   *
   * A decryption permit must not start in the future according to two clocks: the SDK checks
   * the machine's wall clock, and the (mock) KMS checks the chain's latest block time. On a
   * local test chain these drift apart: block time only moves when a block is mined, and it
   * runs ahead of the wall clock when many transactions land in the same second. Starting the
   * permit at the earlier of the two clocks satisfies both. (Without this, decryption was flaky
   * on slower machines.)
   */
  const dec64 = async (handle: Hex, contract: Address, user: Address) => {
    const { timestamp: chainNow } = await publicClient.getBlock();
    const wallNow = BigInt(Math.floor(Date.now() / 1000));
    const startTimestamp = (chainNow < wallNow ? chainNow : wallNow) - 1n;
    return fhevm.helpers.decryptUint64({
      euint64: handle,
      contractAddress: contract,
      userAddress: user,
      options: { validity: { startTimestamp, durationDays: 1 } },
    });
  };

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

  const vaultAs = (user: typeof alice) => viem.getContractAt('DarkBook', vault.address, { client: { wallet: user } });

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

  /** Encrypt price and size together (one proof), as the frontend will. */
  const encOrder = async (price: bigint, size: bigint, user: Address) => {
    const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
      values: [
        { type: 'euint64', value: price },
        { type: 'euint64', value: size },
      ],
      contractAddress: vault.address,
      userAddress: user,
    });
    return [encryptedValues[0], encryptedValues[1], inputProof] as const;
  };

  const placeOrder = async (user: typeof alice, side: number, price: bigint, size: bigint, ttl = HOUR) => {
    const v = await vaultAs(user);
    const [encPrice, encSize, proof] = await encOrder(price, size, user.account.address);
    const hash = await v.write.placeOrder([side, encPrice, encSize, proof, ttl]);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const id = (await vault.read.nextOrderId()) - 1n;
    return { receipt, id };
  };

  /** Decrypt an order's price, remaining and locked as `as`. */
  const readOrder = async (id: bigint, as: Address) => {
    const order = await vault.read.getOrder([id]);
    return {
      ...order,
      clearPrice: await dec64(order.price, vault.address, as),
      clearRemaining: await dec64(order.remaining, vault.address, as),
      clearLocked: await dec64(order.locked, vault.address, as),
    };
  };

  return {
    connection,
    networkHelpers: connection.networkHelpers,
    encOrder,
    placeOrder,
    readOrder,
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
