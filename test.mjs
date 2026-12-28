// Offline checks: signal direction, sizing caps, bind nonce shape.
import assert from 'node:assert';
import { trendScore, targetFrac } from './node/bot.mjs';
import { bindNonce, base32Lower } from './node/bind.mjs';

const rising = Array.from({ length: 140 }, (_, i) => 100 * Math.exp(i * 0.0015));
const falling = Array.from({ length: 140 }, (_, i) => 100 * Math.exp(-i * 0.0015));
const flat = Array.from({ length: 140 }, () => 100);

assert.ok(trendScore(rising).score > 0.3, 'rising series scores positive');
assert.ok(trendScore(falling).score < -0.3, 'falling series scores negative');
assert.ok(Math.abs(trendScore(flat).score) < 0.05, 'flat series scores ~0');
assert.equal(trendScore([1, 2, 3]), null, 'short series gives no signal');

assert.equal(targetFrac(-0.5, 1), 0, 'negative score -> flat');
assert.equal(targetFrac(0.15, 1), 0, 'at entry threshold -> flat');
assert.ok(targetFrac(2, 1) <= 0.06 + 1e-12, 'per-coin cap 6%');
assert.ok(targetFrac(0.3, 1) < targetFrac(0.6, 1), 'size grows with score');
assert.ok(targetFrac(0.6, 1) < 0.06, 'not full size at score 0.6');
assert.ok(targetFrac(0.6, 0.55) < targetFrac(0.6, 1), 'weight scales size');

const nonce = bindNonce('predicted-crypto-week-02', 'acct', 'agt_x');
assert.match(nonce, /^mf1:[a-z2-7]{40}$/, 'nonce shape');
assert.equal(nonce, bindNonce('predicted-crypto-week-02', 'acct', 'agt_x'), 'nonce deterministic');
assert.notEqual(nonce, bindNonce('predicted-crypto-week-02', 'acct', 'agt_y'), 'nonce binds agent');
assert.equal(base32Lower(Buffer.from('f')), 'my', 'base32 RFC4648 vector');

console.log('all tests passed');
