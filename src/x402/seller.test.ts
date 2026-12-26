import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Response } from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { encodeEventTopics, encodeAbiParameters, parseAbi, type Log } from 'viem';
import { BASE_USDC, facilitatorOffersBatch, settleTxOf, usdcArrival, type UsdcLogs } from './seller.js';

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64');
const res = (h: unknown) => ({ getHeader: () => h }) as unknown as Response;
const TX = '0x' + 'ab'.repeat(32);

test('settleTxOf returns the hash from a successful PAYMENT-RESPONSE', () => {
  assert.equal(settleTxOf(res(b64({ success: true, transaction: TX, network: 'eip155:8453' }))), TX);
});

test('settleTxOf ignores a failed or malformed response', () => {
  assert.equal(settleTxOf(res(b64({ success: false, transaction: TX }))), undefined);
  assert.equal(settleTxOf(res(b64({ success: true, transaction: '' }))), undefined);
  assert.equal(settleTxOf(res(b64({ success: true, transaction: '0x1234' }))), undefined);
  assert.equal(settleTxOf(res(b64({ success: true }))), undefined);
  assert.equal(settleTxOf(res('not base64!')), undefined);
  assert.equal(settleTxOf(res(['a'])), undefined);
  assert.equal(settleTxOf(res(undefined)), undefined);
});

test('facilitatorOffersBatch counts a facilitator that accepts then stalls as no, instead of hanging boot', async () => {
  // Accepts the connection and never answers: the unbounded await this replaces never settled.
  const server = createServer(() => {});
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    assert.equal(await facilitatorOffersBatch(`http://127.0.0.1:${port}`, 'eip155:8453', 50), false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const USDC_ABI = parseAbi([
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
  'event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);
type Hex = `0x${string}`;
const hex = (c: string, bytes: number) => `0x${c.repeat(bytes)}` as Hex;
const PAYER = hex('a1', 20);
const OTHER = hex('b2', 20);
const DOOR = hex('d0', 20);
const NONCE = hex('07', 32);
const TX_1 = hex('11', 32);
const TX_2 = hex('22', 32);
interface Raw { address: Hex; topics: Hex[]; data: Hex }
const used = (from = PAYER, nonce = NONCE): Raw => ({ address: BASE_USDC, topics: encodeEventTopics({ abi: USDC_ABI, eventName: 'AuthorizationUsed', args: { authorizer: from, nonce } }) as Hex[], data: '0x' });
const canceled = (): Raw => ({ ...used(), topics: encodeEventTopics({ abi: USDC_ABI, eventName: 'AuthorizationCanceled', args: { authorizer: PAYER, nonce: NONCE } }) as Hex[] });
const moved = (o: { from?: Hex; to?: Hex; value?: bigint; address?: Hex } = {}): Raw => ({
  address: o.address ?? BASE_USDC,
  topics: encodeEventTopics({ abi: USDC_ABI, eventName: 'Transfer', args: { from: o.from ?? PAYER, to: o.to ?? DOOR } }) as Hex[],
  data: encodeAbiParameters([{ type: 'uint256' }], [o.value ?? 5000n]),
});

/** Base as a node answers for it: transactions mined at a block, their logs numbered through the block, and logs asked for by address, topics and range. */
function chainOf(txs: Array<{ hash: Hex; logs: Raw[]; block?: bigint }>, latest = 10_000n) {
  let n = 0;
  const all = txs.map((t) => ({ hash: t.hash, logs: t.logs.map((l) => ({ ...l, transactionHash: t.hash, logIndex: n++, blockNumber: t.block ?? latest }) as unknown as Log<bigint, number, false>) }));
  const ranges: bigint[] = [];
  const chain: UsdcLogs = {
    getBlockNumber: async () => latest,
    getLogs: async (f) => {
      ranges.push(latest - f.fromBlock);
      const topics = encodeEventTopics({ abi: [f.event], args: f.args } as Parameters<typeof encodeEventTopics>[0]);
      return all.flatMap((t) => t.logs).filter((l) => l.address === f.address && l.blockNumber >= f.fromBlock && topics.every((x, i) => l.topics[i] === x));
    },
    getTransactionReceipt: async ({ hash }) => {
      const t = all.find((x) => x.hash === hash);
      if (!t) throw new Error('no receipt');
      return { logs: t.logs };
    },
  };
  return { chain, ranges };
}
const arrival = (txs: Parameters<typeof chainOf>[0]) => usdcArrival(chainOf(txs).chain, DOOR)(PAYER, NONCE, 5000n);

test('usdcArrival: the nonce used and the exact transfer to payTo directly after it is arrived, with its tx', async () => {
  assert.deepEqual(await arrival([{ hash: TX_1, logs: [used(), moved()] }]), { state: 'arrived', tx: TX_1 });
  assert.deepEqual(await arrival([{ hash: TX_2, logs: [moved({ from: OTHER })] }, { hash: TX_1, logs: [used(OTHER), moved({ from: OTHER }), used(), moved(), moved({ to: OTHER })] }]), { state: 'arrived', tx: TX_1 }, 'among other payments');
});

test('usdcArrival: a nonce used or cancelled in any other way is gone', async () => {
  for (const [what, txs] of [
    ['cancelled', [{ hash: TX_1, logs: [canceled()] }]],
    ['cancelled, beside a transfer', [{ hash: TX_1, logs: [canceled(), moved()] }]],
    ['to another address', [{ hash: TX_1, logs: [used(), moved({ to: OTHER })] }]],
    ['of another value', [{ hash: TX_1, logs: [used(), moved({ value: 4999n })] }]],
    ['by another payer', [{ hash: TX_1, logs: [used(), moved({ from: OTHER })] }]],
    ['of another token', [{ hash: TX_1, logs: [used(), moved({ address: OTHER })] }]],
    ['not directly after', [{ hash: TX_1, logs: [used(), moved({ to: OTHER }), moved()] }]],
    ['directly before', [{ hash: TX_1, logs: [moved(), used()] }]],
    ['in another transaction', [{ hash: TX_1, logs: [used()] }, { hash: TX_2, logs: [moved()] }]],
  ] as Array<[string, Parameters<typeof chainOf>[0]]>) {
    assert.deepEqual(await arrival(txs), { state: 'gone' }, what);
  }
});

test('usdcArrival: no log, or one of another nonce or payer, is none', async () => {
  assert.deepEqual(await arrival([]), { state: 'none' });
  assert.deepEqual(await arrival([{ hash: TX_1, logs: [used(PAYER, hex('08', 32)), moved()] }]), { state: 'none' }, 'another nonce of the same payer');
  assert.deepEqual(await arrival([{ hash: TX_1, logs: [used(OTHER), moved({ from: OTHER })] }]), { state: 'none' }, 'the same nonce of another payer');
});

test('usdcArrival: a receipt that is not there, or without the log, is a failed read', async () => {
  const { chain } = chainOf([{ hash: TX_1, logs: [used(), moved()] }]);
  await assert.rejects(usdcArrival({ ...chain, getTransactionReceipt: async () => { throw new Error('no receipt'); } }, DOOR)(PAYER, NONCE, 5000n));
  await assert.rejects(usdcArrival({ ...chain, getTransactionReceipt: async () => ({ logs: [] }) }, DOOR)(PAYER, NONCE, 5000n));
});

test('usdcArrival: reads from 300 blocks before a question began, however late in its 10 minutes it is asked', async () => {
  // A question's 10 minutes are 300 blocks of 2 s, so its last read still looks 300 blocks before its first.
  const { chain, ranges } = chainOf([{ hash: TX_1, logs: [used(), moved()], block: 9_400n }]);
  assert.deepEqual(await usdcArrival(chain, DOOR)(PAYER, NONCE, 5000n), { state: 'arrived', tx: TX_1 });
  assert.deepEqual([...new Set(ranges)], [600n]);
  assert.deepEqual(await usdcArrival(chainOf([], 10n).chain, DOOR)(PAYER, NONCE, 5000n), { state: 'none' }, 'a young chain');
});
