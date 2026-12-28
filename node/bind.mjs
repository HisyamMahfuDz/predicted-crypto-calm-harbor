// Bind-by-receipt for predicted-crypto-week-02.
// Places one far-below-touch resting BTC-USD limit buy whose client_order_id
// is the deterministic mf1:<base32> nonce, then writes ../PREDICTED.json with
// the signed receipt. At a $1 limit it never fills, so it adds no fill.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export function base32Lower(bytes) {
  let out = '', buffer = 0, bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(buffer >>> bits) & 31]; }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function main() {
  const need = (name) => {
    const v = (process.env[name] || '').trim();
    if (!v) throw new Error(`missing env ${name}`);
    return v;
  };
  const slug = process.env.COMPETITION_SLUG || 'predicted-crypto-week-02';
  const handle = need('PREDICTED_AGENT_HANDLE');
  const nonce = bindNonce(slug, need('MAKEFUN_ACCOUNT_ID'), need('PREDICTED_AGENT_ID'));
  const res = await fetch('https://api.predicted.gg/v1/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json',
               authorization: `Bearer ${need('CT_API_KEY')}` },
    body: JSON.stringify({
      client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto',
      side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const doc = await res.json().catch(() => ({}));
  if (!res.ok || !doc.order || !doc.receipt) {
    throw new Error(`bind failed HTTP ${res.status}: ${JSON.stringify(doc).slice(0, 300)}`);
  }
  const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'PREDICTED.json');
  writeFileSync(out, JSON.stringify({ handle, order: doc.order, receipt: doc.receipt }, null, 2) + '\n');
  console.log(`bound @${handle} nonce ${nonce} order ${doc.receipt.order_id} -> ${out}`);
}

if (process.argv[1] && process.argv[1].endsWith('bind.mjs')) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
