import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Arrival } from '../x402/seller.js';
import { lateSettle, type LateAnswer, type LateQuestion } from './late-settle.js';

const FROM = '0x' + 'a1'.repeat(20);
const NONCE = '0x' + '07'.repeat(32);
const CHANNEL = '0x' + 'c1'.repeat(32);
const TX = '0x' + 'ab'.repeat(32);
/** When a question begins, epoch ms. */
const START = 1_000_000_000;
const MINUTE = 60_000;

const exact = (validBefore = START / 1000 + 300): LateQuestion => ({
  payment: { kind: 'exact', from: FROM, nonce: NONCE, validAfter: 0, validBefore, value: 5000n }, validBefore, value: 5000n,
});

/** Asks one question on a clock that jumps to the next wait whenever nothing else is left to do. `read` is told which read it is, from 1. */
async function ask(read: (n: number, wait: (ms: number) => Promise<void>) => Promise<Arrival>, q: LateQuestion): Promise<{ answer: LateAnswer; reads: number[]; took: number; asked: unknown[] }> {
  let t = START;
  const waits: Array<{ at: number; done: () => void }> = [];
  const reads: number[] = [];
  let asked: unknown[] = [];
  const wait = (ms: number) => new Promise<void>((done) => void waits.push({ at: t + ms, done }));
  const settle = lateSettle({
    arrived: (...a) => (reads.push(t - START), (asked = a), read(reads.length, wait)),
    charged: async () => assert.fail('an exact payment has no channel'),
    now: () => t,
    wait,
  });
  let answer: LateAnswer | undefined;
  void settle(q).then((a) => void (answer = a));
  for (;;) {
    await new Promise((r) => setImmediate(r));
    if (answer) break;
    waits.sort((a, b) => a.at - b.at);
    const next = waits.shift();
    assert.ok(next, 'the question waits for something');
    t = next.at;
    next.done();
  }
  return { answer, reads, took: t - START, asked };
}

const none = async (): Promise<Arrival> => ({ state: 'none' });

test('arrived on the first read: paid with its tx, after one read', async () => {
  const r = await ask(async () => ({ state: 'arrived', tx: TX }), exact());
  assert.deepEqual(r.answer, { went: 'paid', tx: TX });
  assert.deepEqual(r.reads, [0]);
  assert.equal(r.took, 0);
  assert.deepEqual(r.asked, [FROM, NONCE, 5000n]);
});

test('arrived on the third read: paid, 10 seconds later', async () => {
  const r = await ask(async (n) => (n < 3 ? { state: 'none' } : { state: 'arrived', tx: TX }), exact());
  assert.deepEqual(r.answer, { went: 'paid', tx: TX });
  assert.deepEqual(r.reads, [0, 5_000, 10_000]);
});

test('gone: not_paid at once', async () => {
  const r = await ask(async () => ({ state: 'gone' }), exact());
  assert.deepEqual(r.answer, { went: 'not_paid' });
  assert.deepEqual(r.reads, [0]);
});

test('none: not_paid, and no earlier than 30 seconds after validBefore', async () => {
  const r = await ask(none, exact(START / 1000 + 300));
  assert.deepEqual(r.answer, { went: 'not_paid' });
  assert.equal(r.took, 330_000);
  assert.equal(r.reads.at(-1), 330_000);
  const off = await ask(none, exact(START / 1000 + 301));
  assert.equal(off.took, 335_000, 'the read at 330 s is 29 s after validBefore, so it does not decide');
});

test('a read that began too early does not decide, however late it answers', async () => {
  const r = await ask(async (n, wait) => {
    if (n === 1) await wait(4_000);
    return { state: 'none' };
  }, exact(START / 1000 - 28));
  assert.deepEqual(r.reads, [0, 9_000]);
  assert.deepEqual(r.answer, { went: 'not_paid' });
});

test('reads that throw are tried again', async () => {
  const r = await ask(async (n) => {
    if (n < 4) throw new Error('rpc down');
    return { state: 'arrived', tx: TX };
  }, exact());
  assert.deepEqual(r.answer, { went: 'paid', tx: TX });
  assert.deepEqual(r.reads, [0, 5_000, 10_000, 15_000]);
});

test('a read that throws after validBefore decides nothing', async () => {
  const r = await ask(async (n) => {
    if (n < 3) throw new Error('rpc down');
    return { state: 'none' };
  }, exact(START / 1000 - 60));
  assert.deepEqual(r.answer, { went: 'not_paid' });
  assert.equal(r.reads.length, 3);
});

test('no read answers for 10 minutes: unknown', async () => {
  const r = await ask(async () => { throw new Error('rpc down'); }, exact());
  assert.deepEqual(r.answer, { went: 'unknown' });
  assert.equal(r.took, 10 * MINUTE);
});

test('a read that never comes back: unknown after 10 minutes', async () => {
  const r = await ask(() => new Promise(() => {}), exact());
  assert.deepEqual(r.answer, { went: 'unknown' });
  assert.equal(r.took, 10 * MINUTE);
  assert.equal(r.reads.length, 1);
});

test('a validBefore years away: unknown after 10 minutes', async () => {
  const r = await ask(none, exact(9_999_999_999));
  assert.deepEqual(r.answer, { went: 'unknown' });
  assert.equal(r.took, 10 * MINUTE);
});

test('a channel charged up to maxClaimable is paid; one below it, or with no record, is not_paid', async () => {
  for (const [charged, went] of [[15_000n, 'paid'], [15_001n, 'paid'], [14_999n, 'not_paid'], [undefined, 'not_paid']] as const) {
    const asked: string[] = [];
    const settle = lateSettle({
      arrived: async () => assert.fail('a channel is not looked for on Base'),
      charged: async (id) => (asked.push(id), charged),
      now: () => START,
      wait: async () => assert.fail('asked once'),
    });
    assert.deepEqual(await settle({ payment: { kind: 'batch', from: FROM, channelId: CHANNEL, maxClaimable: '15000' }, validBefore: 0, value: 0n }), { went });
    assert.deepEqual(asked, [CHANNEL]);
  }
});
