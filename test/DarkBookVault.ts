import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TransactionReceipt } from 'viem';
import { getAddress, zeroAddress, zeroHash } from 'viem';

import { FAUCET_CAP, UNIT, setup } from './helpers.js';

/**
 * The public "shape" of a transaction: what an outside observer can see, minus the
 * ciphertext handles (which are always fresh random-looking values).
 *
 * Gas is deliberately not compared here: in local mock mode the FHE executor writes every
 * plaintext into an on-chain CleartextDB so tests can decrypt, which makes gas depend on the
 * values. On BSC testnet the coprocessor computes off-chain and gas is value-independent;
 * that is measured on chain 97 in Step 7 (docs/SPEC.md, section 6). The symbolic FHE cost (HCU)
 * is compared instead, and it must match exactly.
 */
function publicShape(receipt: TransactionReceipt) {
  return {
    status: receipt.status,
    logs: receipt.logs.map((log) => ({ emitter: log.address, topic0: log.topics[0], topicCount: log.topics.length })),
  };
}

void describe('DarkBookVault', function () {
  void describe('deployment', async function () {
    const { viem, base, vault, quote } = await setup();

    void it('stores the trading pair', async function () {
      assert.equal(getAddress(await vault.read.baseToken()), getAddress(base.address));
      assert.equal(getAddress(await vault.read.quoteToken()), getAddress(quote.address));
    });

    void it('rejects an invalid pair', async function () {
      await assert.rejects(viem.deployContract('DarkBookVault', [base.address, base.address]));
      await assert.rejects(viem.deployContract('DarkBookVault', [zeroAddress, base.address]));
    });

    void it('caps faucet mints', async function () {
      await assert.rejects(base.write.faucet([FAUCET_CAP + 1n]));
    });

    void it('starts with an uninitialized balance', async function () {
      const [, alice] = await viem.getWalletClients();
      assert.equal(await vault.read.balanceOf([alice.account.address, base.address]), zeroHash);
    });
  });

  void describe('deposit', function () {
    void it('moves encrypted tokens from the wallet into the vault balance', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      await t.fund(t.base, t.alice, 1_000n * UNIT);

      await t.deposit(t.alice, t.base.address, 400n * UNIT);

      assert.equal(await t.vaultBalance(alice, t.base.address), 400n * UNIT);
      assert.equal(await t.walletBalance(t.base, alice), 600n * UNIT);
    });

    void it('accumulates across deposits and keeps tokens separate', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      await t.fund(t.base, t.alice, 1_000n * UNIT);
      await t.fund(t.quote, t.alice, 500n * UNIT);

      await t.deposit(t.alice, t.base.address, 100n * UNIT);
      await t.deposit(t.alice, t.base.address, 250n * UNIT);
      await t.deposit(t.alice, t.quote.address, 500n * UNIT);

      assert.equal(await t.vaultBalance(alice, t.base.address), 350n * UNIT);
      assert.equal(await t.vaultBalance(alice, t.quote.address), 500n * UNIT);
    });

    void it('credits zero without reverting when the wallet balance is too small', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      await t.fund(t.base, t.alice, 100n * UNIT);

      const receipt = await t.deposit(t.alice, t.base.address, 101n * UNIT);

      assert.equal(receipt.status, 'success');
      assert.equal(await t.vaultBalance(alice, t.base.address), 0n);
      assert.equal(await t.walletBalance(t.base, alice), 100n * UNIT);
    });

    void it('emits an event with no amount', async function () {
      const t = await setup();
      await t.fund(t.base, t.alice, 10n * UNIT);
      await t.deposit(t.alice, t.base.address, 10n * UNIT);

      const events = await t.vault.getEvents.Deposited();
      assert.equal(events.length, 1);
      assert.deepEqual(Object.keys(events[0].args).sort(), ['token', 'user']);
    });

    void it('reverts for a token outside the pair', async function () {
      const t = await setup();
      const other = await t.viem.deployContract('DarkBookTestToken', ['Other', 'cOTH', FAUCET_CAP]);
      const v = await t.vaultAs(t.alice);
      const input = await t.enc64(1n, t.vault.address, t.alice.account.address);
      await assert.rejects(v.write.deposit([other.address, ...input]));
    });

    void it('reverts when the vault is not an approved operator', async function () {
      const t = await setup();
      const token = await t.viem.getContractAt('DarkBookTestToken', t.base.address, {
        client: { wallet: t.alice },
      });
      await token.write.faucet([10n * UNIT]);
      const v = await t.vaultAs(t.alice);
      const input = await t.enc64(1n, t.vault.address, t.alice.account.address);
      await assert.rejects(v.write.deposit([t.base.address, ...input]));
    });
  });

  void describe('withdraw', function () {
    void it('moves encrypted tokens from the vault back to the wallet', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      await t.fund(t.base, t.alice, 1_000n * UNIT);
      await t.deposit(t.alice, t.base.address, 400n * UNIT);

      await t.withdraw(t.alice, t.base.address, 150n * UNIT);

      assert.equal(await t.vaultBalance(alice, t.base.address), 250n * UNIT);
      assert.equal(await t.walletBalance(t.base, alice), 750n * UNIT);
    });

    void it('withdraws the full balance', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      await t.fund(t.base, t.alice, 50n * UNIT);
      await t.deposit(t.alice, t.base.address, 50n * UNIT);

      await t.withdraw(t.alice, t.base.address, 50n * UNIT);

      assert.equal(await t.vaultBalance(alice, t.base.address), 0n);
      assert.equal(await t.walletBalance(t.base, alice), 50n * UNIT);
    });

    void it('moves zero without reverting when asking for more than the balance', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      await t.fund(t.base, t.alice, 100n * UNIT);
      await t.deposit(t.alice, t.base.address, 100n * UNIT);

      const receipt = await t.withdraw(t.alice, t.base.address, 101n * UNIT);

      assert.equal(receipt.status, 'success');
      assert.equal(await t.vaultBalance(alice, t.base.address), 100n * UNIT);
      assert.equal(await t.walletBalance(t.base, alice), 0n);
    });

    void it('cannot withdraw another user’s deposit', async function () {
      const t = await setup();
      await t.fund(t.base, t.alice, 100n * UNIT);
      await t.deposit(t.alice, t.base.address, 100n * UNIT);

      // Bob has no vault balance, so his request moves zero.
      await t.withdraw(t.bob, t.base.address, 100n * UNIT);

      assert.equal(await t.vaultBalance(t.alice.account.address, t.base.address), 100n * UNIT);
      assert.equal(await t.walletBalance(t.base, t.bob.account.address), 0n);
    });
  });

  void describe('confidentiality', function () {
    void it('a successful and a failed withdrawal look identical from outside', async function () {
      const t = await setup();
      await t.fund(t.base, t.alice, 1_000n * UNIT);
      await t.deposit(t.alice, t.base.address, 500n * UNIT);
      // Warm the wallet balance slot so both withdrawals write to non-empty storage.
      await t.withdraw(t.alice, t.base.address, 1n * UNIT);

      const ok = await t.withdraw(t.alice, t.base.address, 100n * UNIT);
      const tooMuch = await t.withdraw(t.alice, t.base.address, 10_000n * UNIT);

      assert.deepEqual(publicShape(ok), publicShape(tooMuch));

      const hcuOk = await t.fhevm.computeTransactionHCU(ok.transactionHash);
      const hcuTooMuch = await t.fhevm.computeTransactionHCU(tooMuch.transactionHash);
      assert.equal(hcuOk.globalHCU, hcuTooMuch.globalHCU);
      assert.equal(hcuOk.maxHCUDepth, hcuTooMuch.maxHCUDepth);
    });

    void it('a funded and an unfunded deposit look identical from outside', async function () {
      const t = await setup();
      await t.fund(t.base, t.alice, 1_000n * UNIT);
      await t.deposit(t.alice, t.base.address, 1n * UNIT);

      const ok = await t.deposit(t.alice, t.base.address, 100n * UNIT);
      const tooMuch = await t.deposit(t.alice, t.base.address, 100_000n * UNIT);

      assert.deepEqual(publicShape(ok), publicShape(tooMuch));

      const hcuOk = await t.fhevm.computeTransactionHCU(ok.transactionHash);
      const hcuTooMuch = await t.fhevm.computeTransactionHCU(tooMuch.transactionHash);
      assert.equal(hcuOk.globalHCU, hcuTooMuch.globalHCU);
      assert.equal(hcuOk.maxHCUDepth, hcuTooMuch.maxHCUDepth);
    });

    void it('nobody else can decrypt a user’s vault balance', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      await t.fund(t.base, t.alice, 100n * UNIT);
      await t.deposit(t.alice, t.base.address, 100n * UNIT);

      await assert.rejects(t.vaultBalance(alice, t.base.address, t.bob.account.address));
      await assert.rejects(t.vaultBalance(alice, t.base.address, t.deployer.account.address));
    });
  });

  void describe('auditor', function () {
    void it('lets the chosen auditor decrypt current and future balances', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      const carol = t.carol.account.address;
      await t.fund(t.base, t.alice, 1_000n * UNIT);
      await t.deposit(t.alice, t.base.address, 300n * UNIT);

      await (await t.vaultAs(t.alice)).write.setAuditor([carol]);
      assert.equal(await t.vaultBalance(alice, t.base.address, carol), 300n * UNIT);

      await t.deposit(t.alice, t.base.address, 200n * UNIT);
      assert.equal(await t.vaultBalance(alice, t.base.address, carol), 500n * UNIT);

      // Bob was never chosen.
      await assert.rejects(t.vaultBalance(alice, t.base.address, t.bob.account.address));
    });

    void it('stops access to new balances after the auditor is cleared', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      const carol = t.carol.account.address;
      await t.fund(t.base, t.alice, 1_000n * UNIT);
      await (await t.vaultAs(t.alice)).write.setAuditor([carol]);
      await t.deposit(t.alice, t.base.address, 100n * UNIT);
      const oldHandle = await t.vault.read.balanceOf([alice, t.base.address]);

      await (await t.vaultAs(t.alice)).write.setAuditor([zeroAddress]);
      await t.deposit(t.alice, t.base.address, 100n * UNIT);

      await assert.rejects(t.vaultBalance(alice, t.base.address, carol));
      // Documented limitation: access to values that already existed cannot be revoked.
      assert.equal(await t.dec64(oldHandle, t.vault.address, carol), 100n * UNIT);
    });

    void it('rejects setting yourself as auditor', async function () {
      const t = await setup();
      await assert.rejects((await t.vaultAs(t.alice)).write.setAuditor([t.alice.account.address]));
    });

    void it('works before any deposit exists', async function () {
      const t = await setup();
      await (await t.vaultAs(t.alice)).write.setAuditor([t.carol.account.address]);
      assert.equal(
        getAddress(await t.vault.read.auditorOf([t.alice.account.address])),
        getAddress(t.carol.account.address),
      );
    });
  });
});
