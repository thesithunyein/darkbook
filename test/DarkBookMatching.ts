import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TransactionReceipt } from 'viem';

import { BUY, HOUR, LOT, SELL, UNIT, setup } from './helpers.js';

type T = Awaited<ReturnType<typeof setup>>;
type Wallet = T['alice'];

const HCU_TX_LIMIT = 20_000_000;
const HCU_DEPTH_LIMIT = 5_000_000;

/** Alice, Bob and Carol each hold 1,000 cDBK and 10,000 cTUSD in their vault balance. */
async function market(matchWindow = 4n) {
  const t = await setup(matchWindow);
  for (const user of [t.alice, t.bob, t.carol]) {
    await t.fund(t.base, user, 1_000n * UNIT);
    await t.fund(t.quote, user, 10_000n * UNIT);
    await t.deposit(user, t.base.address, 1_000n * UNIT);
    await t.deposit(user, t.quote.address, 10_000n * UNIT);
  }
  return t;
}

const balances = async (t: T, user: Wallet) => ({
  base: await t.vaultBalance(user.account.address, t.base.address),
  quote: await t.vaultBalance(user.account.address, t.quote.address),
});

const START = { base: 1_000n * UNIT, quote: 10_000n * UNIT };

function publicShape(receipt: TransactionReceipt) {
  return {
    status: receipt.status,
    logs: receipt.logs.map((log) => ({ emitter: log.address, topic0: log.topics[0], topicCount: log.topics.length })),
  };
}

void describe('DarkBook matching', function () {
  void describe('a buy order taking a resting sell', function () {
    void it('fills completely when prices are equal', async function () {
      const t = await market();
      // Alice sells 100 lots (1 cDBK) at 2 cTUSD per lot; Bob buys the same.
      const ask = await t.placeOrder(t.alice, SELL, 2n * UNIT, 100n);
      const bid = await t.placeOrder(t.bob, BUY, 2n * UNIT, 100n);

      assert.deepEqual(await balances(t, t.alice), { base: START.base - 100n * LOT, quote: START.quote + 200n * UNIT });
      assert.deepEqual(await balances(t, t.bob), { base: START.base + 100n * LOT, quote: START.quote - 200n * UNIT });

      const a = await t.readOrder(ask.id, t.alice.account.address);
      const b = await t.readOrder(bid.id, t.bob.account.address);
      assert.equal(a.clearRemaining, 0n);
      assert.equal(a.clearLocked, 0n);
      assert.equal(b.clearRemaining, 0n);
      assert.equal(b.clearLocked, 0n);
    });

    void it('settles at the resting price; the buyer releases the difference', async function () {
      const t = await market();
      await t.placeOrder(t.alice, SELL, 1_500_000n, 100n); // asks 1.5
      const bid = await t.placeOrder(t.bob, BUY, 2n * UNIT, 100n); // willing to pay 2.0

      // Trade happens at 1.5: Alice receives 150, not 200.
      assert.deepEqual(await balances(t, t.alice), { base: START.base - 100n * LOT, quote: START.quote + 150n * UNIT });
      // Bob's order still holds the 50 he saved until he releases it.
      assert.equal((await t.readOrder(bid.id, t.bob.account.address)).clearLocked, 50n * UNIT);

      await (await t.vaultAs(t.bob)).write.releaseExcess([bid.id]);

      assert.deepEqual(await balances(t, t.bob), { base: START.base + 100n * LOT, quote: START.quote - 150n * UNIT });
      assert.equal((await t.readOrder(bid.id, t.bob.account.address)).clearLocked, 0n);
      assert.equal((await t.vault.getEvents.ExcessReleased()).length, 1);
    });

    void it('releaseExcess is owner-only, buy-only, and harmless when there is no excess', async function () {
      const t = await market();
      const ask = await t.placeOrder(t.alice, SELL, 2n * UNIT, 10n);
      const bid = await t.placeOrder(t.bob, BUY, 1n * UNIT, 10n); // does not cross

      await assert.rejects((await t.vaultAs(t.alice)).write.releaseExcess([bid.id]));
      await assert.rejects((await t.vaultAs(t.alice)).write.releaseExcess([ask.id]));

      await (await t.vaultAs(t.bob)).write.releaseExcess([bid.id]);
      assert.equal((await t.readOrder(bid.id, t.bob.account.address)).clearLocked, 10n * UNIT);
      assert.equal((await balances(t, t.bob)).quote, START.quote - 10n * UNIT);

      await (await t.vaultAs(t.bob)).write.cancelOrder([bid.id]);
      await assert.rejects((await t.vaultAs(t.bob)).write.releaseExcess([bid.id]));
    });

    void it('does nothing when the prices do not cross', async function () {
      const t = await market();
      const ask = await t.placeOrder(t.alice, SELL, 3n * UNIT, 100n);
      const bid = await t.placeOrder(t.bob, BUY, 2n * UNIT, 100n);

      assert.equal((await t.readOrder(ask.id, t.alice.account.address)).clearRemaining, 100n);
      assert.equal((await t.readOrder(bid.id, t.bob.account.address)).clearRemaining, 100n);
      assert.deepEqual(await balances(t, t.bob), { base: START.base, quote: START.quote - 200n * UNIT });
    });

    void it('fills partially and leaves the rest of the buy order resting', async function () {
      const t = await market();
      const ask = await t.placeOrder(t.alice, SELL, 2n * UNIT, 50n);
      const bid = await t.placeOrder(t.bob, BUY, 2n * UNIT, 80n);

      const a = await t.readOrder(ask.id, t.alice.account.address);
      const b = await t.readOrder(bid.id, t.bob.account.address);
      assert.equal(a.clearRemaining, 0n);
      assert.equal(b.clearRemaining, 30n);
      assert.equal(b.clearLocked, 30n * 2n * UNIT);
      assert.equal(b.live, true);
      assert.deepEqual(await balances(t, t.bob), { base: START.base + 50n * LOT, quote: START.quote - 160n * UNIT });
    });

    void it('walks several resting orders and only fills the ones that cross', async function () {
      const t = await market();
      await t.placeOrder(t.alice, SELL, 1n * UNIT, 10n); // crosses
      await t.placeOrder(t.carol, SELL, 5n * UNIT, 10n); // too expensive
      await t.placeOrder(t.alice, SELL, 2n * UNIT, 10n); // crosses
      const bid = await t.placeOrder(t.bob, BUY, 3n * UNIT, 25n);

      // Bob gets 20 lots: 10 at 1 + 10 at 2 = 30 cTUSD.
      const b = await t.readOrder(bid.id, t.bob.account.address);
      assert.equal(b.clearRemaining, 5n);
      await (await t.vaultAs(t.bob)).write.releaseExcess([bid.id]);
      // His 5 unfilled lots keep 5 × 3 = 15 locked; everything else not spent is back.
      assert.equal((await t.readOrder(bid.id, t.bob.account.address)).clearLocked, 15n * UNIT);
      assert.deepEqual(await balances(t, t.bob), {
        base: START.base + 20n * LOT,
        quote: START.quote - 30n * UNIT - 15n * UNIT,
      });
      // Carol's ask never crossed: her 10 lots are still locked in it.
      assert.deepEqual(await balances(t, t.carol), { base: START.base - 10n * LOT, quote: START.quote });
    });
  });

  void describe('a sell order taking a resting buy', function () {
    void it('settles at the resting buy price', async function () {
      const t = await market();
      const bid = await t.placeOrder(t.alice, BUY, 2n * UNIT, 100n); // bids 2.0
      const ask = await t.placeOrder(t.bob, SELL, 1_500_000n, 100n); // would accept 1.5

      // Trade at 2.0: Bob (seller) receives 200.
      assert.deepEqual(await balances(t, t.bob), { base: START.base - 100n * LOT, quote: START.quote + 200n * UNIT });
      assert.deepEqual(await balances(t, t.alice), { base: START.base + 100n * LOT, quote: START.quote - 200n * UNIT });
      assert.equal((await t.readOrder(bid.id, t.alice.account.address)).clearLocked, 0n);
      assert.equal((await t.readOrder(ask.id, t.bob.account.address)).clearLocked, 0n);
    });

    void it('fills partially and leaves the rest of the sell order resting', async function () {
      const t = await market();
      await t.placeOrder(t.alice, BUY, 2n * UNIT, 40n);
      const ask = await t.placeOrder(t.bob, SELL, 2n * UNIT, 100n);

      const a = await t.readOrder(ask.id, t.bob.account.address);
      assert.equal(a.clearRemaining, 60n);
      assert.equal(a.clearLocked, 60n * LOT);
    });
  });

  void describe('which resting orders are visited', function () {
    void it('never matches a trader against their own orders', async function () {
      const t = await market();
      const ask = await t.placeOrder(t.alice, SELL, 1n * UNIT, 10n);
      const bid = await t.placeOrder(t.alice, BUY, 2n * UNIT, 10n);

      assert.equal((await t.readOrder(ask.id, t.alice.account.address)).clearRemaining, 10n);
      assert.equal((await t.readOrder(bid.id, t.alice.account.address)).clearRemaining, 10n);
      assert.equal((await t.vault.getEvents.Matched()).length, 0);
    });

    void it('skips expired resting orders', async function () {
      const t = await market();
      const ask = await t.placeOrder(t.alice, SELL, 1n * UNIT, 10n, 60n);
      await t.networkHelpers.time.increase(61);
      await t.placeOrder(t.bob, BUY, 2n * UNIT, 10n);

      assert.equal((await t.readOrder(ask.id, t.alice.account.address)).clearRemaining, 10n);
      assert.equal((await t.vault.getEvents.Matched()).length, 0);
    });

    void it('looks at no more than MAX_SCAN book entries per order', async function () {
      const t = await market();
      assert.equal(await t.vault.read.MAX_SCAN(), 16n);
      for (let i = 0; i < 17; i++) await t.placeOrder(t.alice, SELL, 1n * UNIT, 1n);

      // All 17 asks are Alice's own, so her buy skips them; the scan stops after 16.
      await t.placeOrder(t.alice, BUY, 1n * UNIT, 1n);

      assert.equal(await t.vault.read.cursorOf([SELL]), 16n);
      assert.equal((await t.vault.getEvents.Matched()).length, 0);
    });

    void it('visits at most MATCH_WINDOW orders, then rotates to the next ones', async function () {
      const t = await market();
      assert.equal(await t.vault.read.matchWindow(), 4n);
      const asks = [];
      for (let i = 0; i < 6; i++) asks.push(await t.placeOrder(t.alice, SELL, 1n * UNIT, 1n));

      await t.placeOrder(t.bob, BUY, 1n * UNIT, 6n);
      const first = await t.vault.getEvents.Matched();
      assert.deepEqual(
        first.map((e) => e.args.makerId),
        asks.slice(0, 4).map((a) => a.id),
      );

      await t.placeOrder(t.carol, BUY, 1n * UNIT, 2n);
      const second = await t.vault.getEvents.Matched();
      assert.deepEqual(
        second.map((e) => e.args.makerId),
        [asks[4].id, asks[5].id, asks[0].id, asks[1].id],
      );

      assert.equal(await t.vault.read.cursorOf([SELL]), 8n);

      // Bob got 4 lots, Carol the last 2: every resting order was reached.
      assert.equal((await balances(t, t.bob)).base, START.base + 4n * LOT);
      assert.equal((await balances(t, t.carol)).base, START.base + 2n * LOT);
    });
  });

  void describe('confidentiality', function () {
    void it('a step that fills and a step that does not look identical', async function () {
      const filling = await market();
      await filling.placeOrder(filling.alice, SELL, 1n * UNIT, 10n);
      const fills = await filling.placeOrder(filling.bob, BUY, 2n * UNIT, 10n);

      const missing = await market();
      await missing.placeOrder(missing.alice, SELL, 3n * UNIT, 10n);
      const misses = await missing.placeOrder(missing.bob, BUY, 2n * UNIT, 10n);

      assert.deepEqual(publicShape(fills.receipt), publicShape(misses.receipt));
      const hcuFills = await filling.fhevm.computeTransactionHCU(fills.receipt.transactionHash);
      const hcuMisses = await missing.fhevm.computeTransactionHCU(misses.receipt.transactionHash);
      assert.equal(hcuFills.globalHCU, hcuMisses.globalHCU);
      assert.equal(hcuFills.maxHCUDepth, hcuMisses.maxHCUDepth);
    });

    void it('only the two counterparties can decrypt a fill', async function () {
      const t = await market();
      await t.placeOrder(t.alice, SELL, 2n * UNIT, 7n);
      await t.placeOrder(t.bob, BUY, 2n * UNIT, 7n);

      const [event] = await t.vault.getEvents.Matched();
      const { fillLots, quoteAmount } = event.args;
      assert.ok(fillLots && quoteAmount);
      for (const who of [t.alice, t.bob]) {
        assert.equal(await t.dec64(fillLots, t.vault.address, who.account.address), 7n);
        assert.equal(await t.dec64(quoteAmount, t.vault.address, who.account.address), 14n * UNIT);
      }
      await assert.rejects(t.dec64(fillLots, t.vault.address, t.carol.account.address));
      await assert.rejects(t.dec64(quoteAmount, t.vault.address, t.deployer.account.address));
    });

    void it('a counterparty cannot decrypt the other side’s limit price', async function () {
      const t = await market();
      const ask = await t.placeOrder(t.alice, SELL, 1n * UNIT, 7n);
      await t.placeOrder(t.bob, BUY, 2n * UNIT, 7n);

      const order = await t.vault.read.getOrder([ask.id]);
      await assert.rejects(t.dec64(order.price, t.vault.address, t.bob.account.address));
    });
  });

  void describe('accounting', function () {
    void it('an unfunded order never fills', async function () {
      const t = await market();
      await t.placeOrder(t.alice, SELL, 1n * UNIT, 10n);
      // Dave has no vault balance at all.
      const [, , , , dave] = await t.viem.getWalletClients();
      await t.placeOrder(dave, BUY, 2n * UNIT, 10n);

      assert.deepEqual(await balances(t, t.alice), { base: START.base - 10n * LOT, quote: START.quote });
    });

    void it('cancelling after a partial fill refunds exactly what is left', async function () {
      const t = await market();
      await t.placeOrder(t.alice, SELL, 1n * UNIT, 30n);
      const bid = await t.placeOrder(t.bob, BUY, 2n * UNIT, 100n);

      await (await t.vaultAs(t.bob)).write.cancelOrder([bid.id]);

      // Bob bought 30 lots at 1.0 and got everything else back.
      assert.deepEqual(await balances(t, t.bob), { base: START.base + 30n * LOT, quote: START.quote - 30n * UNIT });
    });

    void it('conserves every token across a busy book', async function () {
      const t = await market();
      const ids: { user: Wallet; id: bigint }[] = [];
      const place = async (user: Wallet, side: number, price: bigint, size: bigint) =>
        ids.push({ user, id: (await t.placeOrder(user, side, price, size)).id });

      await place(t.alice, SELL, 2n * UNIT, 50n);
      await place(t.carol, SELL, 1_800_000n, 30n);
      await place(t.bob, BUY, 2_100_000n, 60n);
      await place(t.carol, BUY, 1_900_000n, 40n);
      await place(t.alice, SELL, 1_850_000n, 70n);
      await place(t.bob, SELL, 2_500_000n, 10n);

      let base = 0n;
      let quote = 0n;
      for (const user of [t.alice, t.bob, t.carol]) {
        const b = await balances(t, user);
        base += b.base;
        quote += b.quote;
      }
      for (const { user, id } of ids) {
        const order = await t.readOrder(id, user.account.address);
        if (order.side === SELL) base += order.clearLocked;
        else quote += order.clearLocked;
      }
      assert.equal(base, 3n * START.base);
      assert.equal(quote, 3n * START.quote);
    });
  });

  void describe('cost', function () {
    /** HCU of one buy order that runs `window` full match steps. */
    async function hcuOfFullWindow(window: bigint) {
      const t = await market(window);
      for (let i = 0n; i < window; i++) await t.placeOrder(t.alice, SELL, 1n * UNIT, 5n, HOUR);
      const bid = await t.placeOrder(t.bob, BUY, 2n * UNIT, 5n * window);
      assert.equal(BigInt((await t.vault.getEvents.Matched()).length), window);
      return t.fhevm.computeTransactionHCU(bid.receipt.transactionHash);
    }

    // Budget per window size, as a share of Zama's default limits (20M total, 5M depth).
    // The deepest path runs through the last step's fill × price multiplication.
    const budgets = [
      { window: 4n, share: 0.65 },
      { window: 3n, share: 0.6 },
    ];
    for (const { window, share } of budgets) {
      const label = `window ${window.toString()} stays under ${(share * 100).toString()}% of Zama’s default HCU limits`;
      void it(label, async function () {
        const hcu = await hcuOfFullWindow(window);
        const total = hcu.globalHCU.toString();
        const depth = hcu.maxHCUDepth.toString();
        console.log(`      window ${window.toString()}: total ${total} HCU, depth ${depth} HCU`);
        assert.ok(hcu.globalHCU < share * HCU_TX_LIMIT, `globalHCU ${total}`);
        assert.ok(hcu.maxHCUDepth < share * HCU_DEPTH_LIMIT, `maxHCUDepth ${depth}`);
      });
    }
  });
});
