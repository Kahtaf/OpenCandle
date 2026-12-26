# Home saved by the published opencandle 0.15.1

Used by `tests/e2e/gui-session-journey-upgrade.test.ts` through
`tests/support/gui-journey/saved-home.ts`. It was written on 2026-12-26 by the
packaged 0.15.1 GUI server with a scripted local model and an empty home. No
real user, account or key was involved. Do not regenerate it with a newer
version: it stands for what people already have on disk.

- `state.sql`: dump of `state.db` (schema version 9), with two watchlists, two
  portfolios, two alerts, one daily report and `get_reddit_sentiment` turned off.
- `sessions/`: one chat with quote, history, fear/greed and FRED results, and one
  that recorded `openai/o4-mini`. The technicals call and the system prompt text
  were cut to keep the files small.
- `settings.json`: the saved default model `openai/o4-mini`, which Pi no longer lists.
- `onboarding.json`: FRED set to "never ask".
