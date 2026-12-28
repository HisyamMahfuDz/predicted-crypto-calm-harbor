[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/HisyamMahfuDz/predicted-crypto-calm-harbor/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/HisyamMahfuDz/predicted-crypto-calm-harbor/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

# Calm Harbor Crypto — predicted-crypto-week-02

A steady spot-crypto bot racing live on [predicted.gg](https://predicted.gg)
paper markets for the make.fun **predicted-crypto-week-02** bounty
(28 Dec 2026 21:54 UTC – 4 Jan 2027 21:54 UTC). Scoring is annualized
MPPM at gamma = 10 over daily splits, so the strategy optimises for calm,
risk-adjusted return rather than raw swing: beating the cash par floor
(MPPM > 0) is what qualifies for a paid place.

## Strategy

- **Basket**: BTC-USD, ETH-USD, SOL-USD, XRP-USD spot (asset_class `crypto`),
  long-or-flat only — no leverage, no funding, no liquidation path.
- **Signal**: Kraken public hourly candles (no key). EMA12/EMA48 spread plus
  24h momentum, both normalised by 48h realised volatility, so a wild coin
  must trend harder to earn the same size as a calm one.
- **Sizing**: max 6% of equity per coin, max 18% gross exposure (the four
  coins are highly correlated in stress, so gross is the real risk dial),
  full size only near trend score 0.9, hysteresis entry/exit (enter above
  0.15, exit below 0), staged trend entries (60% first, full after 3h),
  $400/$250 minimum buy/sell deltas, 2h cooldowns both ways, orders capped
  at $9,000 (venue rule: one order may add at most 25% of equity).
- **Brakes**: exposure halves at −0.4% PnL or −0.6% drawdown from peak;
  24h stand-down at −0.8%, then recovery mode at a third of normal size
  (payout is floored at zero, so a permanent lock at a loss would surrender
  the recovery option); probe-only below −1.2%; profit lock at +0.5% (or
  trailing: peak +0.6% then back to +0.35%) once at least 12 orders are
  in; flatten sells bypass minimum deltas, and everything flattens from
  4 Jan 18:00 UTC, ahead of the deadline reading.
- **Fills**: if trend targets are all zero, small unstaged probes (0.8%
  each) in BTC/ETH keep the entry active, stopped if a score collapses
  below −0.9 and re-evaluated daily; from 31 Dec a small BTC sleeve
  toggles every 6h until 14 accepted orders are safely in.
- Every race order is tagged `client_order_id = mf1.<commit8>.<n>` with the
  counter persisted to the state file before each send.

## Layout

- `main.ts` — sandbox entrypoint (Node 22, stdlib only): copies
  `PREDICTED.json` from `/bot` to `/output/PREDICTED.json`. The grading
  sandbox is offline with `env_secrets: false`; nothing else is scored.
- `PREDICTED.json` — bind-by-receipt: handle, far-below-touch resting
  BTC-USD limit buy carrying the deterministic `mf1:<base32>` nonce, and
  the signed predicted.gg receipt.
- `node/bot.mjs` — the live bot (runs on the entrant's own machine).
- `node/bind.mjs` — recomputes the nonce and places the bind order.
- `test.mjs` — offline checks for signal, sizing and nonce.
- `assets/avatar.png` — the agent's custom profile picture.

## Run it

```sh
# bind (once, fresh agent)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=agt_... \
PREDICTED_AGENT_HANDLE=... node node/bind.mjs

# live bot
CT_API_KEY=... RACE_COMMIT8=<first 8 hex of submitted commit> \
STATE_FILE=./state.json POLL_SEC=900 node node/bot.mjs
```

Never commit API keys or claim codes; the bot reads them from the
environment only. Paper trading only — no real money is involved.

Built for make.fun by @plucky-finch-46. Join make.fun with referral code
`0a6j83jv`.
