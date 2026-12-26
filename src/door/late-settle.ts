import type { Arrival, PaymentId } from '../x402/seller.js';

/** A payment whose settlement failed, or whose answer never came, for a reason that is not the payer's: did it go through? */
export interface LateQuestion {
  payment: PaymentId;
  /** Seconds since the epoch: an `exact` authorization moves nothing after it. 0 for a voucher, which has no window. */
  validBefore: number;
  /** What an `exact` authorization signs, micro-USDC; 0n for a channel. */
  value: bigint;
}

export type Went = 'paid' | 'not_paid' | 'unknown';

export interface LateAnswer {
  went: Went;
  /** The transaction on Base, for an `exact` payment that arrived. */
  tx?: string;
}

/** How long between two reads of Base for one question. */
const ASK_EVERY_MS = 5_000;
/** A payment not there this long after its `validBefore` will not come: the last block it could be in has been read. */
const AFTER_WINDOW_MS = 30_000;
/** Every question ends this long after it began. USDC_LOOKBACK_BLOCKS (seller.ts) covers it. */
const QUESTION_MS = 600_000;

/**
 * Finds out whether a payment went through. An `exact` one is looked for on Base at once and then every 5 seconds:
 * paid when the USDC has reached the door's address, not paid when its nonce went any other way or its window is over,
 * and unknown when neither is seen in 10 minutes. A channel's voucher or deposit is paid when the channel's record has
 * been charged for it, asked once.
 */
export function lateSettle(d: {
  arrived: (from: string, nonce: string, value: bigint) => Promise<Arrival>;
  /** What the channel's record has been charged in all; undefined with no record. */
  charged: (channelId: string) => Promise<bigint | undefined>;
  /** Epoch ms. */
  now: () => number;
  wait: (ms: number) => Promise<void>;
}): (q: LateQuestion) => Promise<LateAnswer> {
  const look = async (from: string, nonce: string, q: LateQuestion): Promise<LateAnswer> => {
    const ends = d.now() + QUESTION_MS;
    while (d.now() < ends) {
      // Judged by when the read began: a slow one may have looked before the window was over.
      const at = d.now();
      try {
        const a = await d.arrived(from, nonce, q.value);
        if (a.state === 'arrived') return { went: 'paid', tx: a.tx };
        if (a.state === 'gone' || at >= q.validBefore * 1000 + AFTER_WINDOW_MS) return { went: 'not_paid' };
      } catch {
        // A read that fails says nothing: asked again.
      }
      await d.wait(ASK_EVERY_MS);
    }
    return { went: 'unknown' };
  };
  return async (q) => {
    const p = q.payment;
    if (p.kind === 'batch') {
      const charged = await d.charged(p.channelId);
      return { went: charged !== undefined && charged >= BigInt(p.maxClaimable) ? 'paid' : 'not_paid' };
    }
    // A read that never comes back must not hold the question open.
    const over = d.wait(QUESTION_MS).then((): LateAnswer => ({ went: 'unknown' }));
    return Promise.race([look(p.from, p.nonce, q), over]);
  };
}
