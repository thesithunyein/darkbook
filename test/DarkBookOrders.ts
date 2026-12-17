import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TransactionReceipt } from 'viem';
import { zeroHash } from 'viem';

import { BUY, HOUR, LOT, SELL, UNIT, setup } from './helpers.js';

const MAX_LOTS = 1_000_000_000n;
const MAX_PRICE = 1_000_000_000n;
const MAX_TTL = 7n * 24n * HOUR;

/** What an outside observer sees, minus ciphertext handles and the order id. */
function publicShape(receipt: TransactionReceipt) {
  return {
    status: receipt.status,
    logs: receipt.logs.map((log) => ({ emitter: log.address, topic0: log.topics[0], topicCount: log.topics.length })),
  };
}

/** Alice with 100 cDBK and 1,000 cTUSD in her vault balance. */
async function funded() {
  const t = await setup();
  await t.fund(t.base, t.alice, 100n * UNIT);
  await t.fund(t.quote, t.alice, 1_000n * UNIT);
  await t.deposit(t.alice, t.base.address, 100n * UNIT);
  await t.deposit(t.alice, t.quote.address, 1_000n * UNIT);
  return t;
}

void describe('DarkBook orders', function () {
  void describe('deployment', function () {
    void it('rejects a zero or oversized lot size', async function () {
      const t = await setup();
      await assert.rejects(t.viem.deployContract('DarkBook', [t.base.address, t.quote.address, 0n, 4n]));
      await assert.rejects(t.viem.deployContract('DarkBook', [t.base.address, t.quote.address, 2n ** 63n, 4n]));
    });

    void it('rejects a match window of zero or above the maximum', async function () {
      const t = await setup();
      await assert.rejects(t.viem.deployContract('DarkBook', [t.base.address, t.quote.address, LOT, 0n]));
      await assert.rejects(t.viem.deployContract('DarkBook', [t.base.address, t.quote.address, LOT, 5n]));
    });

    void it('exposes its parameters', async function () {
      const t = await setup();
      assert.equal(await t.vault.read.lotSize(), LOT);
      assert.equal(await t.vault.read.matchWindow(), 4n);
      assert.equal(await t.vault.read.MAX_LOTS(), MAX_LOTS);
      assert.equal(await t.vault.read.MAX_PRICE(), MAX_PRICE);
      assert.equal(await t.vault.read.MAX_TTL(), MAX_TTL);
    });
  });

  void describe('placeOrder', function () {
    void it('a sell order locks size × lot of the base token', async function () {
      const t = await funded();
      const alice = t.alice.account.address;

      // Sell 500 lots (= 5 cDBK) at 2 cTUSD per lot.
      const { id } = await t.placeOrder(t.alice, SELL, 2n * UNIT, 500n);

      const order = await t.readOrder(id, alice);
      assert.equal(order.owner.toLowerCase(), alice.toLowerCase());
      assert.equal(order.side, SELL);
      assert.equal(order.live, true);
      assert.equal(order.clearPrice, 2n * UNIT);
      assert.equal(order.clearRemaining, 500n);
      assert.equal(order.clearLocked, 500n * LOT);
      assert.equal(await t.vaultBalance(alice, t.base.address), 95n * UNIT);
      assert.deepEqual(await t.vault.read.liveOrders([SELL]), [id]);
    });

    void it('a buy order locks size × price of the quote token', async function () {
      const t = await funded();
      const alice = t.alice.account.address;

      // Buy 300 lots at 1.5 cTUSD per lot = 450 cTUSD locked.
      const { id } = await t.placeOrder(t.alice, BUY, 1_500_000n, 300n);

      const order = await t.readOrder(id, alice);
      assert.equal(order.clearRemaining, 300n);
      assert.equal(order.clearLocked, 450n * UNIT);
      assert.equal(await t.vaultBalance(alice, t.quote.address), 550n * UNIT);
      assert.deepEqual(await t.vault.read.liveOrders([BUY]), [id]);
    });

    void it('an unfunded order rests with size zero and locks nothing', async function () {
      const t = await funded();
      const alice = t.alice.account.address;

      // 20,000 lots = 200 cDBK, but Alice only has 100.
      const { id } = await t.placeOrder(t.alice, SELL, UNIT, 20_000n);

      const order = await t.readOrder(id, alice);
      assert.equal(order.live, true);
      assert.equal(order.clearRemaining, 0n);
      assert.equal(order.clearLocked, 0n);
      assert.equal(await t.vaultBalance(alice, t.base.address), 100n * UNIT);
    });

    void it('treats out-of-bounds size or price as size zero', async function () {
      const t = await funded();
      const alice = t.alice.account.address;

      const big = await t.placeOrder(t.alice, BUY, 1n, MAX_LOTS + 1n);
      const pricey = await t.placeOrder(t.alice, BUY, MAX_PRICE + 1n, 1n);

      for (const { id } of [big, pricey]) {
        const order = await t.readOrder(id, alice);
        assert.equal(order.clearRemaining, 0n);
        assert.equal(order.clearLocked, 0n);
      }
      assert.equal(await t.vaultBalance(alice, t.quote.address), 1_000n * UNIT);
    });

    void it('accepts the largest in-bounds order without overflow', async function () {
      const t = await setup();
      const alice = t.alice.account.address;
      // MAX_LOTS × MAX_PRICE = 1e18 quote units; fund just that.
      const need = MAX_LOTS * MAX_PRICE;
      const quote = await t.viem.deployContract('DarkBookTestToken', ['Big', 'cBIG', need]);
      const book = await t.viem.deployContract('DarkBook', [t.base.address, quote.address, LOT, 4n]);
      const q = await t.viem.getContractAt('DarkBookTestToken', quote.address, { client: { wallet: t.alice } });
      await q.write.faucet([need]);
      await q.write.setOperator([book.address, 2 ** 40]);
      const asAlice = await t.viem.getContractAt('DarkBook', book.address, { client: { wallet: t.alice } });
      const { externalEuint64, inputProof } = await t.fhevm.helpers.encryptUint64({
        value: need,
        contractAddress: book.address,
        userAddress: alice,
      });
      await asAlice.write.deposit([quote.address, externalEuint64, inputProof]);

      const { encryptedValues, inputProof: proof } = await t.fhevm.client.encryptValues({
        values: [
          { type: 'euint64', value: MAX_PRICE },
          { type: 'euint64', value: MAX_LOTS },
        ],
        contractAddress: book.address,
        userAddress: alice,
      });
      await asAlice.write.placeOrder([BUY, encryptedValues[0], encryptedValues[1], proof, HOUR]);

      const order = await book.read.getOrder([1n]);
      assert.equal(await t.dec64(order.remaining, book.address, alice), MAX_LOTS);
      assert.equal(await t.dec64(order.locked, book.address, alice), need);
    });

    void it('rejects a zero or too-long lifetime', async function () {
      const t = await funded();
      await assert.rejects(t.placeOrder(t.alice, SELL, UNIT, 1n, 0n));
      await assert.rejects(t.placeOrder(t.alice, SELL, UNIT, 1n, MAX_TTL + 1n));
      await t.placeOrder(t.alice, SELL, UNIT, 1n, MAX_TTL);
    });

    void it('emits OrderPlaced with public fields only', async function () {
      const t = await funded();
      const { id } = await t.placeOrder(t.alice, SELL, UNIT, 10n);
      const [event] = await t.vault.getEvents.OrderPlaced();
      assert.equal(event.args.id, id);
      assert.equal(event.args.side, SELL);
      assert.deepEqual(Object.keys(event.args).sort(), ['expiresAt', 'id', 'owner', 'side']);
    });
  });

  void describe('confidentiality', function () {
    void it('a funded and an unfunded order look identical from outside', async function () {
      const t = await funded();

      const ok = await t.placeOrder(t.alice, SELL, UNIT, 100n);
      const unfunded = await t.placeOrder(t.alice, SELL, UNIT, 1_000_000n);

      assert.deepEqual(publicShape(ok.receipt), publicShape(unfunded.receipt));
      const hcuOk = await t.fhevm.computeTransactionHCU(ok.receipt.transactionHash);
      const hcuUnfunded = await t.fhevm.computeTransactionHCU(unfunded.receipt.transactionHash);
      assert.equal(hcuOk.globalHCU, hcuUnfunded.globalHCU);
      assert.equal(hcuOk.maxHCUDepth, hcuUnfunded.maxHCUDepth);
    });

    void it('only the owner and their auditor can decrypt an order', async function () {
      const t = await funded();
      const carol = t.carol.account.address;
      await (await t.vaultAs(t.alice)).write.setAuditor([carol]);

      const { id } = await t.placeOrder(t.alice, BUY, 3n * UNIT, 7n);

      const asCarol = await t.readOrder(id, carol);
      assert.equal(asCarol.clearPrice, 3n * UNIT);
      assert.equal(asCarol.clearRemaining, 7n);
      await assert.rejects(t.readOrder(id, t.bob.account.address));
      await assert.rejects(t.readOrder(id, t.deployer.account.address));
    });
  });

  void describe('cancelOrder', function () {
    void it('refunds the locked funds and removes the order', async function () {
      const t = await funded();
      const alice = t.alice.account.address;
      const { id } = await t.placeOrder(t.alice, BUY, 2n * UNIT, 100n);
      assert.equal(await t.vaultBalance(alice, t.quote.address), 800n * UNIT);

      await (await t.vaultAs(t.alice)).write.cancelOrder([id]);

      assert.equal(await t.vaultBalance(alice, t.quote.address), 1_000n * UNIT);
      const order = await t.readOrder(id, alice);
      assert.equal(order.live, false);
      assert.equal(order.clearRemaining, 0n);
      assert.equal(order.clearLocked, 0n);
      assert.deepEqual(await t.vault.read.liveOrders([BUY]), []);
      assert.equal((await t.vault.getEvents.OrderCancelled()).length, 1);
    });

    void it('only the owner can cancel, and only once', async function () {
      const t = await funded();
      const { id } = await t.placeOrder(t.alice, SELL, UNIT, 10n);

      await assert.rejects((await t.vaultAs(t.bob)).write.cancelOrder([id]));
      await (await t.vaultAs(t.alice)).write.cancelOrder([id]);
      await assert.rejects((await t.vaultAs(t.alice)).write.cancelOrder([id]));
      await assert.rejects((await t.vaultAs(t.alice)).write.cancelOrder([999n]));
    });

    void it('keeps the book consistent when removing from the middle', async function () {
      const t = await funded();
      const a = await t.placeOrder(t.alice, SELL, UNIT, 1n);
      const b = await t.placeOrder(t.alice, SELL, UNIT, 1n);
      const c = await t.placeOrder(t.alice, SELL, UNIT, 1n);

      await (await t.vaultAs(t.alice)).write.cancelOrder([b.id]);
      assert.deepEqual([...(await t.vault.read.liveOrders([SELL]))].sort(), [a.id, c.id].sort());

      await (await t.vaultAs(t.alice)).write.cancelOrder([a.id]);
      await (await t.vaultAs(t.alice)).write.cancelOrder([c.id]);
      assert.equal(await t.vault.read.liveOrderCount([SELL]), 0n);
    });

    void it('cancelling an unfunded order refunds nothing', async function () {
      const t = await funded();
      const alice = t.alice.account.address;
      const { id } = await t.placeOrder(t.alice, SELL, UNIT, 1_000_000n);

      await (await t.vaultAs(t.alice)).write.cancelOrder([id]);

      assert.equal(await t.vaultBalance(alice, t.base.address), 100n * UNIT);
    });
  });

  void describe('sweep', function () {
    void it('cannot sweep before expiry', async function () {
      const t = await funded();
      const { id } = await t.placeOrder(t.alice, SELL, UNIT, 10n, HOUR);
      await assert.rejects((await t.vaultAs(t.bob)).write.sweep([id]));
    });

    void it('anyone can sweep after expiry; funds return to the owner', async function () {
      const t = await funded();
      const alice = t.alice.account.address;
      const { id } = await t.placeOrder(t.alice, SELL, UNIT, 1_000n, HOUR);
      assert.equal(await t.vaultBalance(alice, t.base.address), 90n * UNIT);

      await t.networkHelpers.time.increase(Number(HOUR));
      await (await t.vaultAs(t.bob)).write.sweep([id]);

      assert.equal(await t.vaultBalance(alice, t.base.address), 100n * UNIT);
      // The sweeper gets nothing: Bob's balance was never even initialized.
      assert.equal(await t.vault.read.balanceOf([t.bob.account.address, t.base.address]), zeroHash);
      assert.equal((await t.vault.read.getOrder([id])).live, false);
      assert.equal((await t.vault.getEvents.OrderExpired()).length, 1);
      await assert.rejects((await t.vaultAs(t.bob)).write.sweep([id]));
    });
  });
});
