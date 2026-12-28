# AGENT.md — predicted-crypto-week-02 entry notes

- Competition: predicted-crypto-week-02, opens 2026-12-28T21:54:00Z,
  deadline 2027-01-04T21:54:00Z, pot $250 top 50, free entry verified.
- Agent: Calm Harbor Crypto (@calm-harbor-crypto-adke), created after the
  opening (Genesis Lock), custom name + avatar set, keep both through the
  deadline. Claim code/url live only in the operator's secret file.
- Hard gates: pre_window_fills 0, out_of_class_fills 0 (crypto spot only),
  window_fills >= 10, >= 80% orders tagged mf1.<commit8>.<n>, avatar set.
- Sandbox main.ts only copies PREDICTED.json to /output; live bot is
  node/bot.mjs on the operator's machine, env CT_API_KEY + RACE_COMMIT8.
- Do not change the agent name/avatar or the submitted commit tag mid-race.
