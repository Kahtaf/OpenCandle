# Changelog

## [Unreleased]

- The daily watchlist report, in the terminal and the GUI, dates each quote by its market time instead of the time OpenCandle fetched it, so a Friday close read on a weekend says so, a crypto entry is judged by around-the-clock trading instead of stock market hours, and a quote with no market time says its price time is unknown.

- A quote whose provider reports no market time now says its price time is unknown and may not be live, instead of showing the fetch time as "As of ... (market open)". This covers stock quotes from Yahoo Finance or Alpha Vantage, the sentiment summary's price context, the stock screener and the GUI price-comparison card.


- Quotes for T-bill ETFs such as SGOV and BIL that close at their daily high no longer fail as "inconsistent session OHLC", and a symbol whose Yahoo data is rejected is reported as data unavailable or inconsistent for that symbol only, instead of opening the Yahoo circuit and failing every later quote in the run.

- GUI tool cards stay separate when a model reuses or leaves out tool-call ids, as some self-hosted OpenAI-compatible servers do, so an earlier turn's card no longer sticks on "Working" after a later turn calls a tool, live or after a reload.

- Opening a GUI chat whose session file has a damaged notice line, such as one with no text, no longer crashes the GUI server; the damaged notice shows as an empty row and the rest of the chat loads.

- In a plain GUI chat answered from a delayed option chain, the option quote notice now appears while the run is still going, as it already did for options workflows.

- A portfolio request that states a stock/bond split, such as "60/40 stock and bond" or "70% stocks, 30% bonds", now gets an allocation checked against that split using each fund's reported stock and bond holdings, and when the final table still misses the split the answer says so.

- A stock and bond portfolio request keeps the position count it states, or the saved or default count, instead of reading "stock and bond" as two positions.

- A quote whose provider reports no market time now says its price time is unknown and may not be live, instead of showing the fetch time as "As of ... (market open)". This covers stock quotes from Yahoo Finance or Alpha Vantage, the sentiment summary's price context, the stock screener and the GUI price-comparison card.

- When a GUI chat's reply finishes while another chat is still running, the composer stays on Send instead of briefly flashing Stop again.

- A sentiment trend asked for one source, such as Reddit, now counts only that source's records instead of all sources mixed together, and says when that source has no data or is not a known source.

- Provider error text no longer exposes your API keys: a configured key, any run of 6 or more of its characters, and `apikey=`, `api_key=`, `token=` or `key=` values in URLs are replaced with `[REDACTED]` before tool output reaches the model, session files or the GUI, so an Alpha Vantage rate-limit message that quotes your key no longer leaks it.

- A saved GUI chat whose reply ran in another OpenCandle window no longer briefly shows an older transcript after the reply ends, and its Stop button clears even when OpenCandle cannot read which model the chat runs on.

- The GUI's Crypto History chart no longer shows `Volume 0` when you hover it, since CoinGecko's price history has no trading volume.

- The sentiment summary's trend line and `get_sentiment_trend` group records by day again, so several fetches on the same day count as one point instead of one point per second.

- A reloaded GUI chat no longer shows a "Model response ended without visible text or tool calls" card above a reply that the same turn produced after an empty one, such as after Pi compacts an overflowing context; an empty reply with no answer after it still shows the card with Retry.

- The sentiment summary's price context dates a quote by its market time, as the stock quote tool does, so a Friday close seen on a weekend or after a later session reads as the last available price instead of a fresh quote stamped with the fetch time.

- The DCF valuation labels intrinsic value and cash flows in the financial statements' reporting currency. When the quote uses another currency, as with Vodafone's EUR statements and GBP price, it converts at Yahoo Finance's current USD, EUR or GBP exchange rate and names that rate. When no such rate is available or a currency is unknown, it says so and gives no margin of safety or upside.

- Crypto history calls now always name the ticker shown for the coin, so a portfolio coin priced only from its history keeps that price instead of being marked unavailable.

- A stock and crypto portfolio's risk review now needs risk evidence for both its stocks and its coins, and when crypto history is unavailable the answer says the coins' risk was not checked instead of passing on the stock checks alone.

- A model or thinking-level change to a saved GUI chat made just as its reply starts, or while another OpenCandle process is writing to it, is now refused with a "wait for the reply" or "open in another OpenCandle window" message instead of being silently lost, so the picker always matches the model the next reply uses.

- Risk analysis of a coin that trades every day, such as BTC-USD, annualizes return, volatility and Sharpe ratio over 365 days instead of 252 trading days, so its volatility no longer reads about 17% low.

- The GUI attach menu greys out a portfolio with no holdings, a watchlist with no symbols, and "Latest report" before any report exists, with the reason under each, and a send whose attachment emptied after it was picked now says which one and what to do.

- A protective-put answer that labels "the 100-share multiplier" as a standard-contract assumption, or lists put contracts as "2 contracts", is no longer marked not validated.

- A portfolio request that rules out an asset class, such as "crypto-only, no ETFs", now builds from the class you asked for instead of the one you excluded.

- The DCF valuation's current price, the daily watchlist report, watchlist checks and the sentiment summary's price context label a quote in the currency the provider reports, so a London listing such as VOD.L shows GBP instead of `$`.

- When CoinGecko rate-limits a crypto request, OpenCandle paces its calls to the keyless limit and waits up to 30 seconds per retry instead of giving up on CoinGecko for the rest of the workflow, so larger crypto portfolios keep their prices and risk check.

- A portfolio draft shows a holding's price and estimated shares only when a price tool returned that holding's price, so a coin whose price lookup failed is marked unavailable instead of priced from web search or a guess.

- The options screener's final answer now sees your own wording, so questions it does not capture as settings, such as your profit or loss if the stock falls by a given amount, get answered instead of dropped.

- Pressing Enter in the GUI while the chat's reply is still running keeps the message in the composer with a note that it was not sent, instead of giving no sign.

- Protective-put answers that show dollar profit/loss at expiry prices now use a checked payoff scenarios table, and a wrong scenario figure or a dollar P/L claim in prose sends the answer back for one correction.

- Price comparison and the GUI symbol chart no longer use Alpha Vantage's unadjusted closes when Yahoo Finance is down, so a stock split inside the range no longer shows as a false drop; they use London Strategic Edge's split-adjusted history or report the symbol unavailable.

- A long provider error in the GUI's "Model connection failed" card wraps inside the card on phone-width screens instead of running past its edge.

- A GUI page whose live connection is slow to start keeps it and switches to live updates once it connects, instead of staying on the slower fallback until a reload, and retries a dropped connection with growing delays.

- A GUI message stays in the composer, with its attachments, when the server never accepts its run because the request failed, was rejected, or was sent while the chat's previous reply was still running.

- Stock history treats an Alpha Vantage key problem or rejected symbol as one unavailable source and keeps trying the remaining sources, and a rejected symbol is no longer reported as a stale key.

- Risk and correlation analysis fall back to London Strategic Edge's split-adjusted price history when Yahoo Finance is down, name the source and flag stale cached history, and never use Alpha Vantage's unadjusted closes.

- Stock quotes in the chat and the GUI quote card label prices, the 52-week range and market cap in the currency the provider reports, so a London listing such as VOD.L shows GBP instead of `$`, and a quote with no reported currency says so instead of assuming dollars.

- When only a provider without an OpenCandle default model has a key, a stored GUI chat whose model is gone shows and runs on the same fallback model, and a model change refused because another window holds the chat no longer says to wait for a reply.

- A GUI message sent from home stays in the composer, with its attachments, when no run starts because a new session could not be created or another send was still being set up.

- A new GUI chat whose first reply is still running stays reachable for Stop and reload even after many more new chats are opened.

- A failed or empty model reply in the GUI shows its failure card with Retry as soon as the run ends, without a page reload, and older sessions with an empty reply show that card too.

- Run notices such as the evidence gap and option quote notices appear in the GUI chat as soon as a run finishes, without a page reload.

- The model chooser includes the models supported by Pi 1.8.0.

- Workflows running at the same time in different GUI sessions keep separate provider fallback state, so one session's provider failures no longer make another session skip that provider.

- Release validation runs in one GitHub workflow with early credential checks, bounded link retries, and parallel live suites.

- Portfolio builds still produce a draft allocation when the risk data provider is down, with a prominent notice that volatility, drawdown, and correlation were not checked.

- Price sparklines are drawn in the colour of the change shown beside them, and a slightly stale chart now shows dimmed with an "out of date" note instead of "Unavailable".
- GUI stock quote cards show the provider observation time separately from retrieval time, and crypto history cards show volume as unavailable with the source caveats visible.

- Portfolio requests for crypto, stocks and crypto, or stocks build within that asset scope instead of defaulting to an ETF portfolio, and crypto-only portfolios are priced and risk-checked with crypto market data.
- Mixed stock and crypto portfolio builds complete when the allocation table names crypto positions by their provider ids, such as bitcoin, and count a coin listed under both its id and ticker as one duplicated holding.
- Stock quotes show the market cap Yahoo Finance reports, and say the market cap is unavailable from the provider instead of showing N/A.

## [0.15.1] - 2026-11-18

- Sentiment release checks recognize explicit shortages of usable sentiment evidence.

- Direct choices between two named assets use the comparison workflow and preserve the requested alternatives.

- Live router checks require the correct ticker and route without requiring a duplicate optional symbol slot.

- Release checks correctly recognize rejected guarantees and financial table column units.

- Empty model answers use bounded recovery without replaying completed tools and report an explicit error if recovery fails.

- Release diagnostics preserve failed test assertions without adding a spurious reporter inconsistency.

- Update the agent runtime, database engines, charting, icons, and build dependencies to their latest stable releases while preserving hosted-browser compatibility.

- A dedicated live provider contract command checks data and tool output against real APIs and treats blocked required checks as unsuccessful.

- Alpha Vantage financials report source annual earnings per share, pace requests, and distinguish incomplete data, quota limits, and premium access.

- Yahoo fund holdings use the updated library transport before the direct endpoint to improve availability.

- Yahoo stock quotes keep open, high, and low values consistent with a complete session observation.

- Finnhub news reports malformed upstream responses as unavailable instead of returning an empty successful result.

- TradingView quotes and screens explicitly disclose that their freshness is unverified.

- Prediction-market searches use supported upstream limits and bounded pagination while preserving the requested outcome-quote count.

- FRED requests pace series metadata and observation calls individually.

- Crypto Fear & Greed readings display their source observation time and Alternative.me attribution alongside retrieval time.

- SEC filing searches select the same recent filings with or without evidence snippets and return the newest requested forms first.

- Cryptocurrency history preserves candle timestamps and explains variable spacing and unavailable volume instead of displaying unsupported daily risk metrics.

- Twitter sentiment includes canonical citations when the CLI returns post IDs without URLs.

- Exa search requests news explicitly and lets fallback providers handle MCP tool failures.

- Brave search preserves source dates and excludes results outside the requested past hour.

- London Strategic Edge financial statements and price-history fallbacks use LSE Data 3.0, with account-access diagnostics and current quota handling in local and hosted runtimes.

- The public site gives the homepage one canonical address with a trailing slash and links back to it instead of `/index.html`, so search engines stop filing duplicate URLs as alternate pages.

- USD/EUR/GBP portfolio valuation separates converted market values from unavailable historical reporting-currency P&L.

- Choose and edit portfolio reporting currency in chat and the GUI while preserving lot costs and excluding other currencies without FX conversion.

- The model chooser includes the models supported by Pi 1.5.0.

- Reconnecting the GUI immediately releases interrupted tool requests so saved-state controls do not hang.

- Hosted clarification questions and answers stay visible when an older initial load, session action, or background refresh arrives late.

- The model chooser now includes the latest models supported by Pi 1.2.0; existing Azure configurations need the [provider-ID migration](docs/configuration.md#azure-provider-migration-for-pi-12).

- Reopening a chat keeps completed runs ready for the next message when an older session load arrives late.

- On mobile, tool details stay collapsed until opened so clarification questions and Stop remain accessible.

- A model provider timeout now shows one retryable error instead of repeated failure cards that suggest repairing a working key.

- Active hosted chats appear in the sidebar immediately and preserve their prompt with recovery guidance after an interrupted reload.

- Hosted chats now show the agent's clarification questions immediately so research can continue after an answer.

- Stopping a hosted response preserves the prompt and stopped status when the chat is reopened.

- Reloading a running local chat preserves its Stop control, and chats become usable again when an offline connection returns.

- An interrupted response connection now shows a recovery message instead of silently appearing finished.

- Hosted retry acknowledgements preserve successful run status without repeating model work.

- Reconnecting chats keep their latest run status when an older refresh arrives late.

- Contributors can dry-run, deploy, and roll back the hosted web app with `npm run gui:hosted:deploy:dry-run` and `npm run gui:hosted:deploy`, following the runbook in `gui/hosted/README.md`.

- Stopping a run while a DCF valuation is still fetching no longer crashes the local GUI server and ends every other running chat.

- Each chat now keeps its own model and reasoning level: a reopened chat runs on the model its picker shows, and picking a model changes only the open chat, while new chats start on the saved default.

- Starting a new chat while another chat is still answering now opens a separate session that runs at the same time, instead of being rejected or dropping the message.

- Options answers built on after-hours, closed-market, or stale option quotes now end with a short notice that the prices shown are not live or executable now.

- When no model has been saved, OpenCandle now starts on its own default for the first configured provider (Google Gemini, then OpenAI, then Anthropic), including keys that only come from environment variables.

- Public documentation link checks retry temporary server failures, verify HEAD failures with GET, and block release when a link remains unreachable.

- Release evaluations now reject workflows that failed validation even when their final draft contains a complete-looking answer.

- Protective-put workflows show whole-contract coverage and uncovered or excess shares, and check displayed premium percentages against the actual stock position.

- Live evaluations now wait for the agent to finish provider retries and reject empty or unsuccessful final answers instead of accepting a partial run.

### Added

- `npm run gates`, `npm run gates:full`, and `npm run release:check` now share one checked-in, sequential proof battery that stops on the first failure, never retries, and reports each run.
- Release preparation validates a candidate fingerprint and its eval evidence, rejecting stale, mismatched, skipped, or retry-after-failure evidence.
- `npm run test:coverage` now measures line, function, and branch coverage per production surface and fails on a regression against the committed baseline.
- A deterministic agent/session journey test proves a tool-backed quote answer and an honest unavailable-provider answer through the real session stack, offline.
- Release preparation now produces a compact fail-closed summary that ties each release to exact candidate evidence, accepts a fresh success while preserving earlier history, and blocks mismatched, incomplete, skipped, failed, or expired runs.

### Fixed

- The hosted web app no longer shows "Install update?" on a first visit, and clicking it for a real update now installs the new version and reloads onto it.
- The GUI now checks for watchlist, portfolio, and alert changes with one shared request at a time, pauses while the tab is hidden, and refreshes as soon as you return.
- The headless harness `run` command now waits for multi-step workflows to finish before reporting done, and reports `incomplete` with a distinct exit code when the timeout expires first.
- Portfolio and comparison workflows now pick a supported risk lookback window for any investment horizon, so 3-year, 10-year, or 18-month plans no longer make rejected risk or correlation calls.
- Covered-call answers no longer assume a cost basis you never gave; a basis is used only when it matches a price you stated, a total you paid divided by your share count, or a saved position, and is otherwise reported as not provided.
- Pressing Stop in the GUI while a tool is running, such as during `/analyze` or while a question is open, now shows the turn as Stopped with Retry instead of "Model connection failed", including after a reload.
- Retry right after Stop in the GUI now starts the run again within a moment instead of failing with a busy error for about 30 seconds, even when a workflow tool was still fetching data.
- A GUI run stopped partway through its steps now reads Stopped on the steps card and drawer instead of Completed.
- Pressing Stop while a GUI chat is still starting now keeps the prompt and a Stopped marker in that chat, so a reload no longer drops you into an empty chat.
- Answering or cancelling a question in a reopened GUI chat now reaches the waiting run instead of failing, and a typed answer stays in place if it is refused.
- Risk and correlation analysis now accept a 5-year lookback and state the lookback window used, so long-horizon portfolio reviews no longer fail on a rejected risk call.
- Option chains checked outside regular trading hours or on market holidays now label bid/ask as last-session and not executable, and show each contract's last trade time.
- Pressing Stop in the GUI while a run is still starting now stops it before the request runs, including slash commands such as `/analyze`.
- A stopped turn in the GUI now has a Retry button that starts a new run of that prompt instead of being ignored as a repeat of the stopped one.
- An analysis no longer fails when a temporary model error is retried automatically and the retry succeeds.
- A GUI reply stopped partway through now shows as Stopped with Retry, including after a reload, instead of looking like a finished answer.
- Pressing Stop in the GUI while a question is waiting for your answer now ends the run and closes the question, so your next message is accepted instead of being refused as still working.
- The portfolio builder now acquires and reports candidate prices before recommending an allocation, and when its evidence validation still fails after one repair it shows a visible warning that any draft above is unverified instead of presenting it as a validated portfolio.
- The portfolio builder's risk review now requires its own risk, correlation, or crypto history results, so prices fetched earlier in the run no longer let it pass without checking risk.
- Answering a cost basis question with something like "I don't know" no longer lets a later price you mention be treated as your cost basis.
- The Markets strip in the hosted web app now shows on every return visit, retries a failed refresh within seconds, and keeps the last good prices through a brief outage.
- A workflow no longer treats the previous turn going idle as proof that a queued repair prompt finished, so the repair response is produced before the run reports its result.
- A workflow repair or next-step prompt is now sent only once the session is idle, so a prompt submitted while the prior turn is still settling is no longer dropped and the run finishes instead of stalling.

- `npm run eval -- release` now writes interruption-safe, candidate-scoped evidence under `validation-output/release-evals/v2/<commit>/<run-id>`, so an interrupted or malformed run for the current candidate blocks a later green run while unrelated historical and other-candidate runs no longer do.
- A follow-up price question no longer invents a cost basis when the conversation never mentioned a basis, purchase, or holding; a basis from your own turn, a same-symbol earlier user turn, or a saved position is still kept.
- A GUI chat whose writer-lock acquisition fails during setup no longer leaves its session stuck as busy, so the next prompt on that session runs once lock storage recovers.
- `npm run eval -- release` now fails on skipped or inconsistent required cases instead of reporting a false green.
- The local GUI's mobile session drawer now returns focus to the control that opened it after Escape, a backdrop click, or close.
- When more than one data source falls back in a single turn, the recorded data-gap note now names every affected source instead of only the first.
- A chat stopped before the model replies now saves the original prompt and a stopped marker to the session file, so a reload shows the cancelled turn and its text instead of losing them.
- Starting a new chat, opening another session, or deleting the current one while GUI work is still answering no longer cancels that run; the GUI reports the session as busy instead.
- Cancelling a run that had a staged attachment no longer replays that attachment into the next turn.
- Release and build subprocesses now invoke npm without a shell on Windows, avoiding failures when launching npm.cmd.
- Test inventory collection now works with Windows npm installations, so `npm run test:inventory` no longer fails when it launches npx.
- Starting a second chat while a run is active no longer queues a prompt that would run after the run stops.
- Policy guidance no longer pushes allocation changes into review-only portfolio critiques, invents a trim or position percentage for an unverified ticker, or treats a protective put's strike-minus-premium as a whole-position floor; put guidance now sizes whole contracts against the stated share count and separates the premium at risk from stock loss.
- Protective-put answers now state the put's contractual right to sell the covered shares at the strike, quote a net premium floor only when contracts fully match the owned shares, and otherwise report qualitative covered-share protection with total premium and separate residual-uncovered or surplus-put exposure.
- Clearing all hosted data now reloads the browser as soon as the device is cleared instead of first waiting for a fresh in-page runtime to start, so a slow or failed runtime boot can no longer leave the old page showing while the data is already gone.
- Product evaluations now recognize recommendations stated with common inflections such as "recommended", so a clear "stance is recommended" answer is no longer scored as evasive.
- Protective-put benchmark checks now accept an answer that states the put's strike-level sell right for the covered shares, while still rejecting stop-loss levels, put-premium-only loss claims, and protection claims with no strike trigger.
- Eval runs now fail and report a regression when any scoring layer or product eval dimension fails, even if the case's aggregate score clears the suite threshold, and keep a redacted response-and-tool trace to diagnose the failure.
- Data-faithfulness scoring now preserves the sign on currency amounts written as `-$2.50` or `$-2.50`, so a faithful negative change is no longer flagged and a reversed or wrong-signed amount is no longer silently accepted.
- Data-faithfulness scoring now reads an unsigned percentage decrease stated in words (for example `a decrease of 0.33%`) as negative, while an explicit sign still wins and an increase or undirected percentage is never silently re-signed.
- Protective-put benchmark checks now accept an explicit put-leg premium loss (or time/theta decay of the option's value) in place of the literal word "risk", so a hedge answer that states the put premium as the maximum loss on the option leg is no longer scored as omitting protective-put risk.
- Data-faithfulness scoring now reads a spelled-out currency scale such as `$3.697 Trillion` at face value, including ranges like `$1 million-$2 million`, and no longer misreads a duration such as `15m delayed` as a millions amount.
- Failed eval diagnostics now redact API credentials echoed in provider rate-limit messages.
- Product evaluations now recognize a concrete sentiment data-quality limitation (noisy sentiment, sparse coverage or sample, a low sample count, or a non-representative sample) as risk framing, so an honest data-quality caveat is no longer scored as omitting risk even when every source returned.
- Product evaluations now also recognize a sentiment answer that explains a missing source's divergence from the sources that returned, so a "Twitter is unavailable and its sentiment may differ from other sources" gap disclosure is no longer scored as omitting risk framing.
- Data-faithfulness scoring now scales signed bare compact and spelled-out magnitudes, including comma-grouped forms, in tool text and financial metrics (for example `3.68T`, `-3.68T`, or `3,680B`), so a market cap quoted from a tool result is grounded instead of flagged as ungrounded.
- The portfolio builder now requires captured, successful pricing tool evidence before candidate selection and captured risk or correlation evidence before the risk review, so a portfolio draft cannot complete without any successful market-data tool results.
- Failed eval diagnostics now record the final assistant message's terminal stop reason and a sanitized error category, so an empty response is diagnosable without exposing provider error text.

### Changed

- OpenAI setups now default to GPT-6 Luna, a newer and cheaper model, instead of GPT-5 mini.
- Upgrading the Pi agent framework to 0.87.1 makes GPT-6 Luna, GPT-6 Sol, and Claude Opus 5.5 selectable in model setup.

## [0.15.0] - 2026-09-21

### Changed

- Upgrading the Pi agent framework to 0.86.1 makes Gemini 3.8 Flash, GPT-6 Astra, and Claude Fable 5.1 selectable in model setup and removes the unavailable Gemini Robotics ER 1.6 Preview.
- Updated bundled dependencies to their latest compatible releases.
- Consolidated duplicated provider CLI normalization, social cashtag aggregation, stateful-intent detection, memory preference suppression, evidence serialization, and large-number tool formatting behind focused shared helpers, reducing the pinned production duplicate scan from 67 groups and 1.00% duplicated lines to 59 groups and 0.86% without changing public behavior.
- Updated supported runtime, agent, GUI, provider-relay, documentation, and video dependencies to their latest compatible releases, including Pi 0.84.4; removed vulnerable transitive dependency versions from both lockfiles, taught the hosted runtime audit to distinguish Pi provider-support modules from provider implementations, and kept GUI, terminal, and doctor model setup scoped to credential-backed models—including Pi OAuth providers—after Pi expanded its available-model catalog.
- Removed two configuration knobs nothing read, `OPENCANDLE_PLANNING_MIGRATION_STATUSES` and `routerMode`, so setting them no longer suggests they change how OpenCandle behaves.
- The router now speaks a single routing vocabulary: the superseded `route: "workflow" | "fallback"` field is gone from the router's prompt, output, saved turn context, and fixtures, and a router response without a valid `routeKind` is now rejected outright instead of being inferred from the old field.
- Routing is now the LLM router alone: the deterministic keyword classifier that shadowed every turn is gone, a clarification the router asked for is still promoted when the turn already filled every required slot for the router's own workflow, and a router that cannot return valid output twice now lands the turn on a general finance answer with extracted symbols instead of a keyword guess.
- Route tool scope is gone: `OPENCANDLE_TOOL_SCOPE_MODE`, the per-turn narrowing of Pi's active tools, and the blocking of out-of-bundle tool calls are removed, so no turn can lose a tool the agent needs. Route-selected tool bundles remain, and keep doing the one job they were actually doing: telling the agent in its prompt which finance tools the turn is about, and saying plainly when a turn needs none.
- The agent test harness reports the workflow a turn actually dispatched. A deep-dive run such as `analyze NVDA` dispatches before routing and so has no router record; the harness now reads its workflow entry instead of re-deriving one from the prompt text, so eval traces name the analysis instead of calling it unclassified.
- Contributor tooling is leaner: `check`, `gates`, and `gates:full` tier the proof battery, site build tests moved to `test:site`, every Vitest suite now comes from one projects config, and the vendored third-party skills, the OpenSpec archive, orphan eval suites, and the Remotion video project (whose approved clips now live with the website assets) are gone.

### Fixed

- A multi-step research workflow interrupted by its session being replaced, such as starting a new chat, reloading, or quitting while an analysis runs, is now closed out and recorded as a failed run in its session instead of disappearing with nothing saved.
- Answers again explain the data they could not get. Tools mark a source that was skipped, needs a key, or fell back to a keyless alternative, and the rules for handling those marks had been stranded in a prompt file nothing loaded. They are back in the live prompt on every turn: carry on with the data that is available without apologizing, close with a **Data gaps** section naming each affected source and how to connect it, say which fallback a degraded result actually came from, stay quiet about connecting a source the user has silenced, and ask the user to re-run the request after a source connects mid-answer.
- Local database upgrades are now all-or-nothing, and an unrecognised database is reported with its path instead of being emptied.
- A local GUI window that is following a session owned by another process now shows watchlist, portfolio, and alert controls as read-only instead of editable controls that fail on submit, and its chat box stays usable for drafting.
- A saved session's read-only status no longer carries over to an unrelated watchlist, portfolio, or alerts page.
- The home screen keeps the previous conversation hidden and disabled for the whole time a fresh session is being prepared.

## [0.14.0] - 2026-08-13

### Added

- Public docs now present three ways to run OpenCandle. A new "Ways to Run OpenCandle" page compares the web app, the local GUI, and the terminal in one table a first-time user can decide from, and a new "How the Web App Works" page explains in plain language where an entered API key lives, why the no-storage relay exists and exactly which endpoints it forwards, every third party involved at runtime (Cloudflare, StackBlitz, direct data providers, ticker-line.com), what is stored in the browser, and the honest caveat that browser storage is not a secure vault, closed with a small architecture diagram. Both pages join the docs navigation, llms.txt, sitemap, and markdown mirror.
- The local and hosted browser GUI now have a dedicated Settings page at `/settings`, reached from a gear entry in its own sidebar group, with a left section rail covering Model, Data providers, Preferences, Notifications and automation, Diagnostics, and Data and privacy. Each section is deep-linkable at `/settings/<section>`, the rail collapses to a scrollable tab strip at narrow widths, and hosted-only rows are absent rather than disabled in the local app.
- Settings now shows what the agent has quietly saved about the user. A Preferences section lists every stored preference (such as a learned risk profile) and every saved tool default with its value, source, and timestamps, and each row can be deleted behind a confirmation, after which it no longer enters the agent's prompt context. New list and delete commands back the section on the local WebSocket path with a trusted HTTP fallback and on the hosted browser runtime, the payload never carries credential material, and deletions persist across hosted checkpoints.
- A reusable typed-confirmation dialog now guards the most destructive hosted action: clearing all browser data requires typing DELETE before the button enables, replacing the native browser confirm.

- Saved-collection pages in the local and hosted browser GUI now share one list-header primitive and one detail-rail page layout. The header keeps the page title and its primary action on a single line, every tab carries its item count, and the rename control belongs to the active tab: hidden until hover or focus on pointer devices, and always visible at a touch-sized target on small screens. The layout gives the primary table the available width, pins a fixed-width detail rail to the right at desktop widths, narrows that rail on smaller desktops, and stretches both regions to the page height so a short list no longer floats over an empty canvas.
- Hosted OpenCandle now includes an auditable, no-storage Cloudflare provider relay with exact upstream policies, bounded bodies and time, generic errors, disabled application and invocation logs, no persistence bindings, pseudonymous network rate limiting, version negotiation, browser-local provider keys, and capability-gated HTTP-backed tools. Native X/Reddit CLIs, shell and dynamic-package tools, and background alerts, notifications, and reports remain local-only.
- An installable hosted PWA now runs the real Pi/OpenCandle agent loop in browser-hosted Node with no OpenCandle application server, persists canonical Pi sessions and compatible SQLite market state in OPFS, supports a live-tested direct Polymarket tool path, coordinates writable follower tabs with epoch-safe failover, deduplicates logical runs and mutations, and provides offline read/export, integrity-checked atomic import, update checkpointing, and clear-secrets/clear-all controls. The existing local GUI and TUI retain their native Node, filesystem, provider, and SQLite paths.
- Agent-developer guardrails now provide canonical `typecheck` and `gates` scripts, a safe worktree bootstrap command, and checked-in delegation and resume contracts.
- First-run model setup in the local and hosted browser GUI is now an onboarding dialog. It opens on a brand introduction, continues through three steps explaining what OpenCandle does and how it sources evidence, and ends on a step that connects a model. Steps advance by swipe, by circular side controls, by clickable step dots, or by arrow keys from those dots. The dialog opens automatically when setup is required, closes with Escape or its close control, does not reopen until setup has been satisfied and later becomes required again, and hands focus to the chat composer on close so drafting stays available. Managing keys from the composer opens the connect step on its own, without the intro deck. Provider credentials are entered through a reusable two-step flow, choosing a provider and then entering its key, that mounts standalone for future settings surfaces, keeps hosted key-retention choices with the key being saved, and reports empty-field, pending, and provider-validation states inline instead of through toasts. New reusable `Carousel` and `RadioGroup` primitives back it, built on `embla-carousel-react` and Radix, and the screenshot harness gained first-run onboarding capture phases.
- Model-setup errors shown inline are no longer also raised as toasts. A toast mounts its own dismissable layer, and Escape reaches only the topmost layer, so the duplicate toast was silently preventing the setup dialog from closing with Escape. Unrelated errors still toast, and the socket path now reports every failed key save inline rather than only rejections matching a fixed message prefix.

### Changed

- The hosted PWA docs page was rewritten as a lean "Web App Quickstart" at the same URL: open web.opencandle.app, connect a key, what works versus what needs the local app, install as an app, data controls, and moving research to the local app. It moved from Guides into Start here, the provider relay operations page moved from Reference into Build with the other contributor pages, and the stale claim that Finnhub and London Strategic Edge are disabled in the web app was corrected: both work once the user supplies their own key.
- The public homepage, FAQ, README, and every docs page now describe three surfaces instead of two. The hero offers "Try it in your browser" beside the npx install command, the header links the web app, the FAQ answers where data is stored per surface and that nothing needs to be installed, structured data lists Web among the operating systems, and claims like "stays on your machine" and "requires Node.js" are scoped to local installs. The public-doc link checker skips web.opencandle.app so release builds do not probe production.
- Data-provider setup in the browser GUI moved from the command palette catalog into Settings. The catalog now offers workflows and tools only, while every registry provider renders as a status row in Settings with its configured, env-managed, snoozed, never-ask, or not-configured state and expands into the same api-key, external-tool, or reachability builder it had before. Legacy provider drawer links redirect into the settings section, diagnostics remediation buttons navigate there, and hosted rows whose provider cannot run in the browser say they are local-only instead of offering setup that cannot succeed.
- Diagnostics moved under Settings. The report content, session checks, and data-quality bands are unchanged, the old `/diagnostics` address redirects to `/settings/diagnostics`, and the sidebar Market State group no longer carries a Diagnostics entry.
- Managing model keys now happens on the Settings Model section instead of a dialog. The composer model chip's manage action, the failed-run repair card, and diagnostics model remediation all navigate to `/settings/model`, which renders the existing connect panel plus a reasoning-effort control; the composer chip keeps its quick model and thinking switcher, and first-run onboarding is unchanged.
- Hosted data management moved from the runtime footer into Settings, and the footer itself is gone. Export, import, install update, clear secrets, and clear all live in the Data and privacy section, reached from the sidebar like any other page, and the local app shows a read-only readout of where its state lives instead of destructive controls. Runtime state now appears as a transient pill floating at the top centre of the page, mounted once for the sidebar-open, sidebar-collapsed, and mobile chrome alike, which says the runtime is preparing, that the browser is offline, or what failed, and offers to install a waiting update in the same pill shape. It takes no layout space and no pointer events beyond itself, so the primary action on watchlists, portfolios, and alerts keeps receiving its own clicks. A ready runtime with nothing waiting shows no pill at all, so the app no longer carries a permanent status bar or a standing "running in this browser" message. The shared shell exposes the pill through a host-neutral slot, so the local GUI renders nothing there. The sidebar header that used to hold it is now one row in both the local and hosted GUI: the OpenCandle wordmark, which no longer truncates at the sidebar's width, and a right-aligned pair of new-chat and collapse controls, replacing the full-width New chat button. The mobile session drawer carries the same row, so New chat stays one tap away, and the search field is unchanged.
- The daily report schedule is now also editable from Settings alongside a read-only row stating whether webhook delivery is configured and how automation runs; the Reports page keeps its configure entry point, and both dispatch the same configure action.
- The GUI symbol page now fills the desktop canvas and interprets the numbers it already had. The price block carries a strip of horizon returns, the distance from the 52-week high, the day range, and the session's volume against its 30-day average, all derived from fetched history, so a horizon the history cannot reach is absent rather than shown as zero or a dash. A key levels card states the 52-week high and low and the 20 and 50 day averages with each level's signed distance from the current price, and every row can open the existing alert sheet already set to that level, with the sheet still deciding the currency, the distance hint, and what is valid. A trend summary says in plain English where the price sits against its 20, 50, and 200 day averages and ends in one sentence, computed rather than written by a model. When the price history behind those figures is a retained copy served while the provider is unreachable, the strip, the key levels, and the trend summary each say which date that history stops at instead of reading as current market context. Those cards join the saved position, the alerts on the symbol, watchlist membership, and the action chips in a fixed detail rail at desktop widths; below that breakpoint the page stacks hero, chart, position, key levels, fundamentals, and company profile in that order. Which sections exist and what the strip calls each stat now come from the instrument's own type instead of a guess read off the ticker string, so a currency pair, an index, and a commodity are no longer mistaken for equities, a type without fundamentals says so once instead of rendering an empty card, and an instrument whose type cannot be resolved keeps its quote, chart, and saved context. Action chips fill the chat box and put the cursor in it without sending anything, and every writer-only action keeps its existing read-only state in a follower window.
- The GUI alerts page keeps its plain-English rules and tightens how they read. The rule sentence is now each row's title under its ticker, the long chain of observed values behind it collapses into one short status that expands on demand, and the expanded line still explains why an armed rule has not fired yet. Repeat state and the pause, edit, and delete controls form one quiet cluster on the right that appears on hover at desktop and stays visible at full size on touch, with deletion confirmed in a dialog. The separate alert log and notifications cards are now a single Activity feed: a firing already wrote both an alert event and a notification, so it appears once, carrying its unread state and its Mark read action, while notifications from other sources keep their own row. Activity rows are one line of title, state, and date, the internal delivery-channel label is gone, a failed delivery is named instead, and an activity feed with nothing in it collapses to one line rather than a second empty card.
- Creating or editing an alert now opens on the rule it will save, written in the same words the saved rule row uses and restated live as the form changes, with its repeat window underneath in human units, stated in a unit the cooldown divides evenly into so a rule saved elsewhere with a 90 minute cooldown does not read as hourly. Each condition option carries a one-line description of what it watches, a price threshold prefills from the symbol's current quote with a quiet note of how far the level sits from it as the level is typed, the field names the currency that level is read in and accepts sub-cent prices instead of rounding them to zero, the previewed level is priced in that quote's own currency rather than assumed to be dollars, a prefilled level leaves when the symbol it was read from is replaced so it cannot be saved against the next one, and switching to a condition that measures something else clears a level that no longer applies. The save action now matches the other market-state sheets. A new `SelectField` primitive, built on Radix Select, backs the described options.
- The GUI portfolio page now opens on the three figures a holder checks first. Market value, today's change, and total gain sit in one divided header band with the allocation donut and its legend beside them, all in tabular numerals with the signed colour rule intact. Partial totals stay explicit next to the total they qualify, and a degraded quote age stays attached to the market value it applies to. The holdings table lost a column of empty action cells and two columns of duplicated figures: today's move and total gain each state currency and percent in one cell, allocation rides under the value it comes from, the sparkline steps aside on narrow desktops, and quantity and average cost return once the ticker column can still hold a company name. Lot actions moved into the same row menu the watchlist uses, with removal confirmed in a dialog. While quotes load, the stats, the allocation and the table render skeletons shaped like the elements they replace, at the same size, so nothing shifts when the data arrives. The page and its table now fill the desktop canvas instead of floating above white space, and the mobile summary rows, expandable holdings, and per lot detail keep working at narrow widths.
- The GUI watchlist page is now a full-canvas workbench: a quote board that takes the available width with a sticky column header and its own scrolling, beside a fixed symbol rail. The trend column is chart only with no label or caption, the change column is one signed line with the percent inline, and an extended-session price renders as an amber pre-market or blue after-hours chip inside the price column instead of a sub-line drifting across columns. The row shown in the rail is marked as the current selection while the rail is on screen, the volume column steps aside in the width band where the rail claims the space it needs, and the table keeps stable column widths at every desktop size. In the rail, the ticker itself links to the symbol page, the primary action is Create alert, and removal is a quiet secondary that still confirms first.
- Hosted relay now admits the exact Finnhub quote/company-news and London Strategic Edge candles/financial-reports endpoints behind its existing credential, body, timeout, and rate-limit boundaries, allowing browser-local keys to unlock their existing hosted tools.
- Codex PR reviews are now advisory instead of merge-blocking: the polling review gate was removed, while reviews can still run automatically when a PR is created or be requested manually with `@codex review`.
- Hosted relay authorization now exchanges a one-time Turnstile proof in the trusted top-level shell for a short-lived HMAC token bound to the installation client id. Only signed, memory-only authorization enters WebContainer, whose shared provider and Pi Fetch calls stream through a bounded exact-path browser bridge; local GUI and TUI networking is unchanged.
- Hosted web now keeps one canonical Pi session per saved session, persists exactly-once action fingerprints across runtime failover, shares live event projection, stateful market tools, exact-symbol policy, quote and portfolio snapshot assembly, typed requests, provider metadata, model lookup, and Pi thinking controls with local GUI/TUI, and removes the earlier hosted HTTP server, completed-response stream fallback, market-state command interpreter, and parallel event adapter.
- Hosted web now creates Pi's canonical `AgentSession` through the shared OpenCandle session core and uses Pi's concrete `ModelRuntime`, provider implementations, model discovery, authentication, streaming, completion, command dispatch, retries, context accounting, compaction, and extension lifecycle for the full browser-safe OpenAI, Anthropic, and Google catalogs. A provider-restricted raw relay path carries those unchanged Pi streams across model APIs that reject browser CORS, without a second hosted model client or credential persistence. This replaces both the OpenAI-only compatibility client and the partial hosted session shim. The local GUI, TUI, and hosted web share provider metadata, model selection rules, routing behavior, attachment parsing, `ask_user` lifecycle, tool/workflow metadata, and canonical Pi session records; hosted credentials remain provider-scoped browser secrets.
- DuckDuckGo Web and News search now uses the provenance-backed `ddg-kit` client, pinned to its audited `0.1.0` release, adding bounded requests, typed provider failures, bot-challenge cooldowns, and Web representation fallback while preserving OpenCandle's provider cascade.
- The public Comparisons page now grounds the chatbot comparison in observed head-to-head benchmark behavior — fabricated filing and sentiment specifics, missed same-day market moves, per-share versus per-contract option slips, and absent saved-portfolio context — and names where general chatbots legitimately win (conceptual education and judgment-heavy personal finance).
- Public docs were consolidated for leanness: First Run merged into a single Getting Started page (adding uninstall steps and a model-cost note, with a legacy redirect from the old URL), the docs index is navigation-only, the GUI quickstart collapsed three overlapping sections into one, duplicated prompt lists and provider-key tables now live in one canonical place each, and the README uses in-repo image paths instead of CDN links.
- CONTRIBUTING now leads with the supported Node range and CI commands (`lint`, `typecheck`, `gates`, `review:pr`), documents advisory automatic and manually requested Codex reviews, and defers engineering conventions to AGENTS.md instead of duplicating them.
- The public homepage and docs now present the local browser GUI as OpenCandle's primary path and the terminal as an equally complete keyboard-first interface, backed by the same tools, workflows, evidence, saved sessions, and market state.
- The homepage product demo can now switch between the approved Remotion browser and terminal walkthroughs, defaulting to the GUI while respecting reduced-motion preferences, lazy-loading and playing only the active surface, serving source logos locally, and preserving the handcrafted CLI animation as an inert fallback.
- The homepage now removes redundant labels and interface copy, uses full-width tabs with inline unboxed icons for its GUI and terminal walkthroughs, compares illustrative ChatGPT, Claude, and OpenCandle answers by visible evidence, presents extension as a provider-to-tool-to-workflow path, places the install call to action after common questions, and uses direct punctuation throughout every published docs page.
- The homepage now leads with a concrete claim ("Ask any market question. Check every number.") and carries the one-line install command plus a free/local/no-account proof line above the product demo, so the fastest path to value is reachable without scrolling. The assistant comparison is reframed around whether an answer can be audited rather than which tools each assistant lacks, the meta description leads with the terms people search for and fits the search-result length limit, and a new FAQ entry answers what OpenCandle costs.

### Fixed

- Release evaluation now uses OpenCandle's configured Pi model runtime and stored authentication instead of silently falling back when a direct provider key is absent. Its routing checks recover saved portfolio context, covered-call position metadata, prior-turn symbols, and equivalent Alphabet share classes, while product and frozen-panel scorers recognize semantically direct verdicts, canonical DTE evidence, and structural portfolio openings without requiring benchmark-specific wording.
- Options screening now preserves capped week horizons such as “max 2 weeks” as a zero-to-14-day DTE window, repairs model ranges that omit their day unit, respects negated short horizons, and corrects conflicting monthly router defaults instead of silently screening 25-to-45-day contracts.
- Public documentation now exposes only rendered HTML pages to search engines: Markdown source mirrors and their alternate tags are no longer published, the sitemap lists canonical HTML URLs only, docs pages link to related pages in the same section, and short or duplicated descriptions now have distinct search-result summaries.
- The web app no longer claims scheduled automation it does not have. The hosted Settings automation note says alert checks and reports run on demand, and the report schedule form offers no time or save controls in the web app, where a saved schedule would persist a value nothing consumes; the local app keeps its schedule form and copy unchanged.
- Dead Cloudflare Turnstile configuration no longer ships with the hosted app: the content security policy allowances for challenges.cloudflare.com, the unused Turnstile site key file, and the relay worker's unused secret type are gone, so the shell's published CSP now matches the documented claim that startup depends on no third-party challenge script.
- The first-run onboarding dialog now opens once and never flashes. The local and hosted browser GUI record per browser profile that the dialog has been shown, and it auto-opens only when that record is absent and a real setup broadcast positively reports a missing model. The record is written the moment the dialog opens, so reading it and navigating away counts, and starting a new chat, changing page, reloading, or opening a second tab no longer reopens it. A returning browser no longer flashes the dialog during boot: the connection's placeholder requirement and the transient non-ready requirement a reload reports before stored keys resolve both leave the dialog closed, so the instant open and close that could interrupt its exit animation and strand a dead dialog over the app is gone. Clearing keys or a later setup regression no longer reopens it either; setup stays reachable from the composer's model chip and from Settings, and drafting stays available throughout. Hosted "clear all" forgets the record along with the rest of the browser state, so a wiped browser is a first-timer again.
- The chat thread's Latest control no longer reserves a white row between the transcript and the composer. It floats bottom-center over the transcript as the same quiet 28 pixel pill the hosted status uses, takes pointer events only on itself, and keeps its widened pointer target.
- The magnifier in the ticker search and in the watchlist, portfolio, and alert list filters is vertically centred again. Both icons sat at a fixed offset that only landed on the centre line at one field height, so the ticker search icon rode 4px high on phones and the list filter icon sat 1 to 3px high everywhere. They now centre against the field the way every other icon in an input already does.
- Saved price alerts on a non-USD listing no longer read as dollars. The rule sentence and the observed values behind it now use the instrument's own currency, so a EUR listing reads "Price crosses above EUR 168.64" instead of restating the level as a dollar amount the alert never used. Rules whose instrument cannot be resolved keep the plain label rather than guessing a currency.
- The hosted runtime status no longer floats over the top right corner of the app, where it covered the primary action on the watchlist, portfolio, and alert pages at desktop widths. It now takes its own row under the app, so it stays visible while booting, ready, offline, and after an error without sitting on top of anything, and its data menu opens upward only while the reader opens it. The status chrome also uses the app's real design tokens again, so its border, surface, and state colors render instead of falling back to transparent. The local GUI is unchanged.
- A holding the portfolio cannot convert into its base currency now keeps its own price, day change, value, and gain on the portfolio page, stated in the holding's currency, instead of showing empty cells while the watchlist shows live prices for the same symbol. The base-currency market value, today's change, total gain, and allocation still leave that holding out, its row says it is kept out of the total instead of claiming a share of the portfolio, and the existing note naming the excluded symbols is unchanged. Holdings whose quote currency is unknown, or whose quote is unavailable, stay explicitly unknown as before.
- The quote freshness badge no longer prints raw minute counts such as "Quotes 1051m old". Minutes are used only for the first hour of staleness; past that the badge names the day the data is from ("As of Aug 4"), falling back to whole hours when the data is still from today. Fresh quotes stay silent as before.
- Sparkline cells in the local and hosted browser GUI no longer print the chart data provider's name. The per-row caption under every watchlist, portfolio, dashboard, and mobile sparkline is gone, along with the provider-named tooltips and image description; the as-of date stays in the chart's accessible description. The as-of date stays reachable on the chart itself for pointer readers as well as assistive technology, while list-level freshness stays with the quote badge. Loading sparklines now render a shaped skeleton instead of two lines of placeholder text, and the portfolio value card shows skeleton stats instead of a sentence while totals load. Skeletons stop pulsing for viewers who prefer reduced motion.
- Saved portfolio pages no longer blank every quote-derived column while the watchlist shows live prices for the same symbols. When a quote refresh resolved before the first saved-state response, the browser compared the incoming lots against a portfolio list it had not loaded yet, read that as a portfolio edit, and discarded the freshly fetched portfolio quotes and totals until the next five-minute quote refresh. Price, Value, Change, Total Gain/Loss, and % of Portfolio now populate on first paint, and the portfolio value card no longer sits on "Totals appear once quotes load." Quote-derived rows are still cleared for a real portfolio edit. This affects the local and hosted browser GUI, which share the market-state polling hook.
- A model-key save that fails over the local GUI WebSocket now shows its reason inline in model setup, matching the HTTP fallback and hosted paths. Previously only literal "Key was rejected by …" rejections rendered inline, so a key that could not be verified produced a toast the user could miss while the setup panel looked unchanged. GUI socket error frames now echo the failing request's action id, so a failure is attributed to the request that caused it rather than to whatever happened to be in flight. An error shown inline in model setup is no longer also raised as a toast: it duplicated the message the user was already reading, and the toast's own dismissable layer sat above the setup dialog and swallowed the first Escape.
- Shared ticker suggestions now remain selectable from Watchlist, Portfolio, and Alert panels instead of being dismissed as an outside click when rendered above a sheet.
- Hosted model setup now accurately explains that Pi runs in the browser while provider requests and credentials cross the audited, no-storage relay in memory, instead of incorrectly describing model calls as direct browser traffic.
- Hosted portfolio and watchlist symbol pickers now use the same Yahoo-backed suggestion selection flow as the local GUI. If the relay is temporarily unavailable, entering a bounded exact symbol still uses the existing unverified-symbol path without advertising search as unavailable.
- Local GUI chat prompts submitted from a follower tab now queue behind the active writer turn instead of being rejected and silently disappearing, while direct non-chat tool actions remain fail-fast during an active run.
- Workflow routing now keeps explicit funded portfolio-construction requests on Portfolio Builder, preserves an explicit U.S.-stocks-only scope, and honors maximum options horizons such as “within 60 days” instead of replacing them with model defaults.
- Multi-step workflows now settle transformed first steps against Pi's persisted original user turn, while coordinator-generated later steps retain exact-prompt matching, so `/analyze` and the other shared workflows advance to durable completion without accepting an unrelated assistant response.
- Shared local and hosted workflows now bind settlement to the exact queued prompt, fail on aborted or errored assistant turns, and treat a matching durable terminal response as complete even while an outer GUI request still owns the session's coarse busy state, preventing `/analyze` and other multi-step workflows from hanging or advancing on an older turn.
- Portfolio Builder now preserves explicit asset scope, position count, and per-position caps through deterministic routing and every workflow stage, then validates the final allocation table and requests one bounded arithmetic repair instead of presenting a noncompliant portfolio as verified.
- Persisted chat projection now closes a workflow group at its terminal validation record so ordinary follow-ups remain user turns, and hosted startup repairs legacy local checkpoints whose sidebar list still references an already-deleted session while keeping imports and malformed archives fail-closed.
- Persisted workflow groups now also close at a neutral terminal marker for successful or failed non-synthesis workflows, so Portfolio Builder, Options Screener, and Compare Assets cannot absorb an ordinary follow-up as an extra workflow step.
- Hosted follower tabs now derive their role from their own coordinator even when the writer supplies their bootstrap, forward online chat and market-state actions to the writer, and ask responsive older writers to hand over the single browser runtime before validating or saving model and data-provider API keys. Offline controls remain read-only, hidden active tabs no longer block credential setup, and secrets stay confined to the requesting tab.
- Hosted model-key setup now completes the top-level Turnstile authorization before starting the WebContainer probe, restarts a runtime that previously booted without relay configuration, allows enough time for that first browser-only exchange, and keeps safe verification failures visible in the setup card instead of hiding them in a short-lived generic toast.
- The hosted model relay now accepts browser-produced zero-length request streams for GET model-catalog probes while continuing to reject non-empty GET bodies, so valid OpenAI, Anthropic, and Google keys can be verified before storage.
- Hosted checkpoint generation now reconciles the sidebar session list to the same bounded durable session snapshot before persistence, and validation names the safe session, transcript, coordination, or catalog invariant that failed without exposing session contents or credentials.
- Hosted capability negotiation now withholds Alpha Vantage, LSE, and FRED tools until their browser-local credentials are positively configured, preventing workflows from entering a hidden credential prompt after advertising an unusable tool.
- Every terminal, local GUI, and hosted GUI API-key entry path now requires a positive provider probe before changing stored model or data-provider credentials. Pi's built-in `/login` uses the same probe as `/setup`, and invalid, unavailable, or inconclusive verification leaves the existing credential untouched.
- Local and hosted web sessions now persist slash-command input before Pi expands workflows, and the shared transcript adapter preserves that input across the workflow marker, so `/analyze SYMBOL` remains visible after session reload instead of reopening as internal workflow steps only. Persisted Pi model failures now render an explicit repair-and-retry card instead of disappearing as empty assistant messages, including failures inside workflows.
- Portaled ticker suggestions remain pointer-interactive inside desktop market-state dialogs, so portfolio holdings and watchlist symbols can be selected with the mouse instead of clicks falling through to the form beneath them.
- Shared GUI popovers now recognize their own trigger independently of React ref forwarding and become dormant after their exit animation, so clicking the model selector or choosing a model closes the menu instead of briefly hiding and then reappearing in hosted or local web.
- Hosted relay health, cashtag autocomplete, provider tools, and Pi model streaming now work end to end on `web.opencandle.app` through a Turnstile-attested, client-bound signed token and bounded browser fetch bridge. Missing, tampered, expired, or mismatched tokens fail closed, while live browser proof covers `$AAPL` suggestions, a Yahoo quote tool call, and a streamed OpenAI answer.
- Public documentation link checks now recognize HTTP 405 responses as proof that method-specific endpoints exist, so documented POST-only relay URLs do not fail CI when probed with HEAD and GET.
- Hosted Vite configuration now defers hashing generated runtime assets until Vite invokes the config, so the clean-checkout unit-test job can import its helpers before the hosted runtime build runs.
- Hosted OpenCandle now persists the durable watchlist, portfolio, alert, and report snapshot with each browser checkpoint and serves it read-only while offline, so saved market-state pages no longer reopen empty.
- Compact dashboard, watchlist, and portfolio sparklines now use Ticker Line's market-aware stock, crypto, FX, index, and commodity URLs instead of fetching Yahoo intraday history per saved symbol; the local GUI's guarded proxy rejects stale fallbacks, enforces its SVG limit while streaming, preserves provider as-of metadata, retries one transient browser failure, and normalizes non-USD crypto pairs, while hosted web uses one validated CORS-enabled JSON response for both SVG and freshness. The fixed Nasdaq card now tracks the supported Nasdaq-100 rather than presenting Nasdaq-100 data as the Nasdaq Composite.
- Hosted restore accepts supported pre-v7 SQLite snapshots before applying their normal migrations, while redacted model-provider failures preserve safe retry and request metadata for correct backoff and diagnostics.
- Hosted relay and persistence follow-up hardening now gates every Pi model request on the negotiated relay manifest, redacts non-success model bodies, keeps model-stream inactivity limits active after response headers, cancels abandoned producers, purges session credentials across all open tabs, versions SQL runtime assets, validates imported OpenCandle table shapes, bounds saved-state attachments, preserves unchanged SQLite state across session-only checkpoints, rejects implausible action timestamps and sparse chart payloads on both web surfaces, prevents unsafe currency retention and partial portfolio totals, and represents credential requirements directly in hosted tool policies instead of a separate Alpha Vantage exception list.
- Hosted browser follow-up hardening now transports Yahoo option cookies through an explicit audited relay field instead of browser-forbidden headers, treats stream deadlines as inactivity limits, rejects inconsistent OHLC bars and malformed offline bootstraps, cancels superseded quote refreshes, and keeps offline session actions disabled after navigation.
- Final hosted boundary hardening prevents read or failed actions from creating collections, validates alert thresholds before instrument resolution, applies the exact-symbol policy uniformly to alerts and saved collections, prunes action fingerprints with their bounded dedupe records, single-flights and bounds reusable Pi sessions, preserves pre-chat thinking choices and hides thinking controls after credentials are cleared, records accepted actions after persistence-only retries, durably admits streamed actions before paid work, requires durable checkpoints before acknowledging mutations, discards superseded quote refreshes, keeps credentials off the cross-tab channel, preserves base-currency totals when some rows have unknown currencies, closes failed bootstrap channels promptly, bounds web and sentiment search to negotiated providers, and refuses to guess a holding currency.
- Hosted browser reliability now propagates Pi provider errors and cancellations as failed runs, cancels abandoned Pi streams, restores route-scoped tools after every terminal outcome, rejects over-budget archives before paid work, restores the pre-import archive when a same-version SQLite database cannot boot against the canonical schema, rebuilds the offline shell cache after clear-all, retains last valid quote values across transient relay outages with visible stale age, shares canonical currency resolution and live portfolio P&L with local OpenCandle, accepts the full canonical hosted symbol grammar, rejects zero-filled chart history, preserves partial and fairly bounded Finnhub evidence, and avoids presenting undated Finnhub evidence as recent. Private hosted HTTP fallbacks now always require their runtime token, offline boot disables session actions, full data clearing rotates hosted identity state, Alpha Vantage market tools are advertised only when configured, and CI runs relay typechecking and security tests explicitly.
- Shared hosted-runtime hardening now rejects malformed OHLC history without inventing intraday timestamps, retains previous-period references for daily, weekly, and monthly charts, waits for every coordinator-managed Pi workflow prompt before checkpointing, preserves overall Pi stream deadlines in writer and follower tabs, keeps the runtime alive across back-forward cache restores, prevents read-only follower bootstraps from triggering invalidation loops, keeps market mutations idempotent across cache pressure and persistence retries, checkpoints state after failed model turns, cleans up failed process writes, preserves the session selected while another run completes, revalidates relay capabilities, separates model-key clearing from market-provider credentials, keeps session-only keys inside each tab instead of broadcasting them to peers, bounds archive state before decoding, unwraps acknowledged GUI mutations, and sanitizes hosted sentiment quote evidence. Hosted watchlists and alerts now use canonical instrument resolution with an explicit exact-symbol fallback, preserve omitted alert-update fields, accept zero cooldown, and validate mutations before persistence; non-interactive Pi surfaces direct provider setup to the shared settings flow. Portfolio updates are scoped to the selected portfolio, while views keep unknown quote currencies, incomplete valuations, and aggregate P&L explicit while retaining all known base-currency cost basis. The runtime also supports named SQLite parameters, identifies SEC reachability probes correctly, and opens newer native SQLite schemas without applying write-affecting pragmas. The relay returns bounded client errors for malformed header values, while its live smoke runs in an inert same-origin document that cannot expose test credentials to application scripts.
- Hosted Pi runtime follow-up hardening now authenticates originless private HTTP requests with an ephemeral runtime token, keeps the writer lock through checkpoint teardown, deduplicates matching in-flight runs without retaining full session archives, rejects reused action IDs with changed chat or tool inputs, blocks active-session deletion, preserves recovery backups through imported-runtime boot, refreshes canonical state after failed or cancelled streams, prevents cleared session keys from returning through a follower tab, exposes stable hosted market-state row IDs before destructive actions, preserves stale web-evidence provenance, routes hosted symbol quotes through their supported transport, and advertises only provider capabilities that the browser relay can actually execute. The relay is explicitly documented as tightly bounded public infrastructure rather than authenticated infrastructure, its production routes are HTTPS-only, and the mandatory gates now build and browser-smoke the hosted PWA in CI.
- Hosted runtime hardening now carries attachment-sized requests through the bounded process transport, prevents oversized session growth before persistence, applies OpenCandle's active-tool scope and tool hooks to the real Pi Agent, requires stable row IDs for destructive portfolio/watchlist mutations, keeps unavailable portfolio valuations unknown instead of zero, tears down failed or exited WebContainers by runtime epoch, refreshes streamed session snapshots, recovers corrupt checkpoints through validated import, revalidates fixed runtime assets, keeps session-only model keys tab scoped while device-stored keys support seamless writer failover, keeps model setup usable in short viewports, and restricts the provider relay to the production web origin. Exa requests consistently use its documented `x-api-key` authentication header.
- The hosted PWA now configures its public WebContainer client before boot and preserves an origin-only referrer for StackBlitz authorization, allowing the real in-browser Pi runtime to start on `web.opencandle.app` without exposing page paths or query strings.
- Hosted PWA hardening now applies a restrictive CSP to the credential-holding shell, removes cleared model keys from the running WebContainer by restarting it, rejects newer SQLite schemas without resetting data, preserves pre-import and pre-migration recovery backups, bounds follower actions across writer failover, forwards large event chunks without truncation, and keeps background invalidations from changing the session being viewed.
- Homepage social previews now use a purpose-built 1200×630 Open Graph card with concise metadata and an authentic OpenCandle comparison result, while the desktop hero heading scales down enough to stay clear of the product demo at constrained widths.
- Documentation accuracy corrections from a full docs review: Exa web search is documented as keyless by default (MCP endpoint) with the API key as an upgrade, the DCF fallback chain includes its Yahoo Finance tail, configuration docs cover the sentiment tuning keys and `OPENCANDLE_EXTERNAL_TOOL_BIN_DIR`, stale references to the GUI financial context panel removed in 0.12 are gone, the build-a-tool registration snippet matches the current `getAllTools` signature, `.env.example` includes `LSE_API_KEY`, and the agent harness README documents the `send` subcommand, the bounded `run` follow-up window, and the full list of captured `opencandle-*` session entries.
- Homepage demo arrow-key navigation now switches interfaces without also scrolling the page.

## [0.13.0] - 2026-07-19

### Added

- The GUI home empty state is now a market dashboard: a fixed indices strip (S&P 500, Nasdaq Composite, Dow Jones, Bitcoin) with sparklines served by a new guarded read-only `GET /api/market-state/indices` endpoint with stale-while-revalidate caching, watchlist top movers, a portfolio summary stat row with a derived intraday move, an alerts status card, and new-user affordance cards — all rendered below the composer, which keeps its fresh-session run flow and model-setup gating unchanged.
- The local GUI now renders a follower-safe per-ticker symbol page with quote and extended-hours context, an interactive range chart, filtered fundamentals, saved positions and alerts, watchlist membership, writer-only analysis actions, non-equity degradation, and quote loading/freshness feedback; encoded entry-point links are available from watchlists, portfolios, ticker popovers, the symbol inspector, and instrument search.
- The local GUI now resolves normalized, URL-encoded `/symbol/$ticker` routes and exposes a guarded read-only `GET /api/instruments/overview` endpoint with per-symbol stale-while-revalidate caching for company profile and key-stat data.
- A new `get_price_comparison` tool fetches per-symbol history with Yahoo→Alpha Vantage fallback, date-aligns the surviving series, indexes each to 100 at the first common date, and discloses unavailable symbols, reduced-alignment windows, and an as-of freshness line in a plain-text table; the compare workflow now requests an indexed price comparison, and GUI chat answers render the result as a multi-series indexed chart card with a per-symbol legend, end-of-line labels, and unavailable-symbol warnings.
- The local GUI gained a reusable `MarketChart` component (self-hosted TradingView lightweight-charts v5) with area/candlestick/indexed modes, a keyboard-operable range selector, previous-close line, volume histogram, crosshair tooltip, and design-token theming, backed by a new guarded read-only `GET /api/instruments/history` endpoint with server-side range/interval validation, request coalescing, and additive intraday epoch-second timestamps on history bars.
- The new optional, keyed London Strategic Edge (LSE) free-tier data provider adds financial-statement access and deep split-adjusted intraday candle coverage. `get_stock_history` gains its first intraday fallback plus deep-range history back to 2003 behind Yahoo (and Alpha Vantage for daily data); a persisted monthly byte budget quietly removes LSE from fallback chains at 80% of the free allowance with a doctor advisory, while doctor and Diagnostics report readiness automatically. The statement integrations are now shipped: `get_financials` uses LSE primary then Alpha Vantage, and `compute_dcf` uses LSE then Alpha Vantage then Yahoo Finance.
- Watchlist and portfolio rows now include locally rendered intraday Yahoo Finance sparklines with source and freshness context; portfolio tables also expose price, value, daily change, total gain/loss, allocation, quantity, and average cost basis in a responsive desktop table and expandable mobile summary, while mobile watchlist rows retain active pre-/post-market quotes.
- A non-gating nightly GitHub Actions drift canary now runs live provider checks and, when `GEMINI_API_KEY` is configured, deterministic and advisory live-router evals.
- GUI release smoke coverage now exercises first-run invalid OpenAI and Google model-key feedback, cold diagnostics readiness, and composer key management without relying on third-party APIs.
- `OPENCANDLE_MODEL_KEY_PROBE_BASE_URL` provides a test-support override for routing model-key validation probes to a local server while retaining each provider's probe path; only loopback override hosts are honored so the probe's key-bearing headers cannot be redirected to a foreign host.

### Changed

- Pull requests now request and await an asynchronous Codex review for every head commit; the head-specific gate is designed to be required alongside CI and unresolved-conversation protection.
- The README and public docs were refreshed for the recent chart, symbol-page, dashboard, and provider work: one 67-second launch video (hosted on GitHub's CDN) replaces the two 0.11-era demo clips in the README and is embedded on the docs-site homepage, the GUI quickstart documents the market dashboard home, symbol pages, chat charts, and sparklines with live screenshots, and London Strategic Edge setup and coverage now appear across the README, Data Sources, Configuration, Getting Started, and `/connect` docs. The retired demo MP4/poster assets were removed from the repo tree (release-tag-pinned CDN links keep serving them for old release READMEs).
- The GUI dashboard and saved-market pages now use friendly index names, natural default-watchlist prompts, a balanced home grid, creation-first alert actions, an accessible token-colored portfolio donut, compact watchlist session details, aligned expandable holdings, a simplified watchlist tab, a mobile inspector sheet, human-readable report timestamps, and collision-safe notifications.
- GUI interaction patterns are now consistent across pages: cards use shared header/divider anatomy and concentric radii; controls have named 40px touch targets, visible keyboard focus, and press feedback; dialogs, sheets, menus, and changing quotes use quick directional motion that respects reduced-motion preferences. Session threads also keep workflow orchestration out of user bubbles while retaining it in compact step cards, with readable synthesis spacing and a non-overlapping Latest control.
- GUI chat history cards (`get_stock_history` / `get_crypto_history`) now render through the shared `MarketChart` component in a bounded-height area chart with a stated first→last bar window, replacing the bespoke SVG price chart; no in-card range switching or fetching was added.
- The nightly drift canary now reports Gemini-backed agent evals as advisory, keeping provider and deterministic test gates blocking while surfacing live-model wording drift and slow workflow traces in the run summary.
- CI now keeps the full validation gate on Node 24.x while Node 22.19.0 and 26.x run install/build, packed-install, and CLI boot envelope checks.
- The packed-install smoke now verifies the packed CLI version, help usage, and blocked JSON doctor report in a fresh consumer home.

### Fixed

- Saved GUI sessions and first-run TUI setup now share the migrated Pi model runtime, and HTTP and WebSocket model refreshes finish before broadcasting and returning the refreshed setup state.
- The public docs external-link check now retries transient network failures and records still-unreachable hosts (DNS/TLS/timeout) as non-blocking skips instead of build failures, so an external outage such as a `polymarket.com` fetch timeout no longer reds CI; a genuine HTTP error status (for example 404) still fails the gate. Retry count and delay are configurable via `OPENCANDLE_LINK_CHECK_ATTEMPTS`/`OPENCANDLE_LINK_CHECK_RETRY_DELAY_MS`.
- GUI alert details now explain edge-triggered price states, Analyzing previews flatten markdown, non-FX instrument searches demote FX crosses, and non-indexed price charts clamp to their data ranges with axis-label breathing room.
- Persisted GUI workflow transcripts now retain the final validation prompt as a structured step, label only the marker-bounded analyst prompt with its analyst stage, lazy-load portfolio allocation charts, preserve fractional holding quantities, clear stale range data during history refreshes, and expose correlation matrix row headers to assistive technology.
- GUI financial values now share currency-aware formatting across dashboard and symbol surfaces; symbol charts keep range controls outside the plot, preserve keyboard focus during same-symbol refreshes, reserve space for volume, axes, and attribution, and present responsive key statistics with explicit non-equity availability notes.
- Autoreview follow-ups now preserve LSE intraday timestamps, reject incomplete financials and invalid comparison baselines, isolate symbol/range loading state, keep portfolio totals currency-honest, refresh chart labels with the viewport, mark expired SWR data stale, avoid assumed USD comparison labels, and distinguish invalid symbols from provider outages.
- Round-two autoreview fixes now retain valid SWR snapshots through degraded refreshes, route alerts through explicit threshold entry, render unavailable valuations honestly, align intraday comparisons by timestamp, disclose stale provider data, format symbol metrics in their native currency, and reject invalid LSE candle payloads.
- Historical charts now send date-only LSE candle bounds so deep-range fallbacks no longer fail with HTTP 400, degrade rejected optional LSE credentials to an unavailable result instead of throwing, and route the GUI instrument-history endpoint through the full Yahoo → Alpha Vantage → LSE chain with accurate provider attribution.
- Fresh installs no longer crash at startup: the Pi runtime dependency ranges are capped below `0.80.8`, whose removal of the `AuthStorage`/`ModelRegistry`/`SettingsManager` root exports broke `opencandle doctor` and the CLI in newly resolved installs (including the packed-install CI smoke). A follow-up will migrate to the new Pi API surface.
- Single-instrument GUI quote snapshots now retain Yahoo Finance `marketCap` values instead of dropping the field from the provider response.
- Fear & Greed index requests now retain the macro tool bundle even when the LLM router assigns an incorrect workflow label, so the agent can call the live index instead of answering without it.
- Polymarket searches no longer drop explicitly open markets when Gamma supplies stale past end dates; an explicit `active` flag now takes precedence over the date heuristic, and the stale past close date is omitted from those quotes instead of being shown as if an open market had already closed.
- The live provider e2e harness now retries one non-environment-limited failure after a short delay before recording it as failed.
- The live provider e2e suite (used by the nightly drift canary) now records CI environment limitations — shared-runner HTTP 429 rate limits and missing external CLI tools such as `rdt` — as skips with a labeled summary section instead of failures, so a red nightly means provider drift rather than runner noise.

## [0.12.0] - 2026-07-10

### Added

- Watchlists can now be deleted from the GUI (guarded so the last remaining watchlist cannot be removed), alongside the existing create and rename flows.
- Failed GUI tool/workflow runs now show the failure reason on the run card and offer a Retry action that re-sends the original prompt.
- The GUI component library gained shadcn-style table, tabs, dropdown menu, alert dialog, scroll area, separator, command, and chart primitives for upcoming page overhauls.
- Watchlists can now be created as named lists and managed independently from the GUI tabs or the `manage_watchlist` TUI/tool flow.
- Watchlists can now be renamed through the GUI and the `manage_watchlist` TUI/tool flow.
- Portfolios can now be created and renamed as named lists from GUI tabs, chat attachments, and the `track_portfolio` TUI/tool flow.

### Changed

- The GUI Watchlists page is now a quote board: company names under tickers, change $ and %, volume, per-row action menus with confirmed removal, and a symbol inspector with day/52-week ranges.
- Stock quotes now carry the provider company name (Yahoo long/short name) through saved market-state snapshots, shown under tickers in watchlist and portfolio tables and inspectors.
- Watchlist and portfolio rows now show pre-market and after-hours quotes when the market is in an extended session: a session-labeled line ("Pre-market" in amber, "After hours" in blue) with the extended price and signed change renders under the regular price in tables and the inspector, sourced from Yahoo's quote endpoint; regular-session prices remain the basis for all P&L math and alert evaluation.
- Watchlist and portfolio quotes stay silent while fresh and announce their age only when degraded: an amber badge reads "Quotes Nm old" only when the refresh pipeline itself is stale (fetch time, not the provider's last-trade time — evenings after the close no longer read as degraded) or "As of <date>" for prior-day data with no extended-session quote, per the freshness decision in docs/internal/gui-ux-audit-2026-07.md.
- Watchlist and portfolio rows flash a brief green/red tint when a background refresh changes their price, suppressed under reduced-motion preferences.
- GUI market-state create/edit forms open as right-side overlay sheets on desktop instead of reflowing the page (mobile keeps bottom sheets); page headers were consolidated to one title, tab strip, and primary action, and list tabs support arrow-key navigation.
- GUI Diagnostics renders grouped status rows instead of one bordered card per check, zero counts stay neutral, and "Degraded" is reserved for real warnings or failures — unchecked optional capabilities now report as ready in both the GUI and `opencandle doctor`.
- The ⌘K catalog list supports arrow-key and Enter navigation with a visible selection and a stable overlay height across tabs.
- GUI portfolio allocation renders distinct per-holding segments with matching legend dots, portfolio forms use a currency select and show in-button pending states, and lot ledgers animate open.
- GUI alert rules describe their last observed state in plain English per condition (for example price versus the 20-day SMA) instead of appending a bare number; cooldowns are edited in human units and threshold fields adapt to the selected condition.
- The GUI home empty state centers the hero, suggestions, and composer as one block, wraps suggestion chips at narrow widths, and personalizes suggestions from saved watchlists and portfolios.
- GUI market-state pages show first-load skeletons and no longer flash empty states while data is loading.
- Markdown tables in GUI chat answers now follow the app's data-table styling, with muted headers and numeric columns right-aligned in tabular numerals.
- The GUI ticker popover renders quote facts as a flat divided stat grid with the company name when available, and the chat composer's touch targets meet minimum hit-area sizing.
- GUI ticker search suggestions now show human-readable exchange and instrument-type names ("Nasdaq · Stock") instead of raw provider codes ("NMS · EQUITY").
- GUI copy no longer leaks internal vocabulary: diagnostics session checks point at the Check button (the CLI keeps its `opencandle doctor --sessions` remediation), the GUI server check reads "GUI server is running and can run sessions", catalog provider status "Not checked" is now "Not verified yet", and the Add Holding helper uses plain language.
- The "What the agent sees" context drawer and its composer eye toggle were removed per the GUI UX audit decision; its data-quality warning now surfaces on the Diagnostics page, and per-turn context surfaces will return in later work.
- **BREAKING**: Published package contents now ship compiled GUI server/runtime artifacts instead of raw `src`, `gui/server`, and `gui/shared` trees; deep imports into those source trees from the published package no longer resolve.
- Biome release-check noise is reduced with mechanical lint fixes plus scoped test/provider overrides for intentional mock and raw-response patterns.
- **BREAKING**: Watchlist items now store only the instrument membership and provenance; target, stop, thesis, notes, and tags fields have been removed from watchlist state, tools, GUI forms, prompt summaries, and related tests. Existing saved watchlists keep their symbols through the v9 schema migration; the removed annotation fields are dropped.

### Fixed

- Model API keys are now validated before GUI or TUI setup saves them: rejected keys stay unsaved, while offline verification saves with an explicit network notice.
- The GUI composer now labels an unconfigured model honestly, offers persistent model-key management, and shows failed model-auth chat runs with retry and key-repair actions.
- Public documentation now reflects session-addressed GUI chat runs, current keyless sources and provider links, Node/platform support, and release-check requirements.
- Published TypeScript artifacts no longer include dangling source maps.
- Release preparation now requires an explicit release-eval confirmation before version or tag mutation, unless the emergency skip flag is used.
- CI now runs agent-tool tests and the Chromium-backed GUI release smoke on Node 24.
- Empty chat sessions no longer clutter the GUI sidebar as "(no messages)" rows; message-less sessions are filtered from session lists at read time without deleting data.
- GUI ticker suggestion dropdowns no longer clip at panel edges; the list portals above the sheet boundary.
- SMA alert checks now persist the price and SMA leg values needed to describe observed state honestly on later reads.
- Opening the mobile session drawer no longer leaves a focused element under aria-hidden content, clearing the browser accessibility warning.
- README setup/data-source guidance now includes TradingView scanner and Polymarket Gamma as keyless public sources.
- Publish workflow now installs the Chromium browser binary required by the GUI release smoke before running `release:check`.
- Watchlist, portfolio, alert, and report form actions in the GUI now update saved market state without creating empty chat sessions.
- GUI market-state tool buttons now fall back to trusted same-origin HTTP invocation when the WebSocket connection is unavailable after bootstrap.
- Doctor and GUI Diagnostics now treat never-configured optional providers as skipped, offer in-GUI provider setup, use an in-app session-check confirmation, and return exit code 1 only for blocked health.
- CLI help and version flags now exit before interactive startup; package metadata reflects OpenCandle's research-only positioning, supported Node versions, and cross-platform source builds.

## [0.11.1] - 2026-07-08

### Added

- Added a GUI cashtag entity layer: `$` autocomplete in the chat composer, dashboard-known symbol chips in chat text, and chip popovers that show cached quote/state context with watchlist and follow-up actions.
- Added TradingView Scanner to diagnostics as a public market-data reachability provider.
- Added a release-runnable frozen competitive adversarial panel for historical loss classes, runnable through `npm run eval -- competitive:frozen`, cached-baseline runner mode, prompt-policy hard assertions, and documentation separating frozen reruns from generated competitive discovery.
- Added a single eval front door (`npm run eval -- <suite>`) with release cadence support (`npm run eval -- release`), command/env audit output, and a local JSONL run index under `tests/evals/runs/`.
- Added an opt-in GUI/TUI parity eval that sends the same live prompt through `runOpenCandleSession()` and the GUI server chat-run API, diffs `opencandle-*` entry sequences, and asserts projector dashboard `analystsDone` matches emitted analyst-step entries; the case is recorded as an expected failure for the current GUI chat-run parity gap.
- Added opt-in known-fail E2 saved market-state fidelity eval coverage for seeded portfolio rate-exposure and SPY cost-basis prompts, including trace assertions for saved-state route context, portfolio-review routing, and fixture value reuse.
- Added a live, usually-tier E1 multi-turn coreference eval for prior-turn ticker carryover and saved-portfolio holding references, currently marked known-fail/opt-in with committed trace evidence for the saved-state AMD resolution gap.
- Added opt-in E5 ask-instead-of-guess product evals for ambiguous calls/bank prompts and resolvable prior-turn twins, with committed live findings for current over-guessing and over-asking behavior.
- Added deterministic E3 provider-outage eval coverage for zero-filled Yahoo quote payloads and partial correlation matrices under a mocked Yahoo fetch surface, with known-fail findings recorded for stale weekend quote freshness and turn-gap trace emission.
- Added a shared freshness ledger for quote-family tools, preserving provider market/as-of times from Yahoo, Alpha Vantage, CoinGecko, and Yahoo options, appending deterministic as-of disclosure lines, and propagating freshness into runtime evidence records.
- Added GUI composer attachments for images and saved market-state context, including pending chips/thumbnails, clipboard image paste, server-side image validation, Pi vision prompt threading, persistent session image content, and user-bubble attachment chips.
- Added keyless Polymarket event probabilities with cached/rate-limited Gamma search, a `get_event_probabilities` macro tool, mandatory prediction-market caveats, doctor readiness, and data-source documentation that defers Kalshi pending ToS clearance.
- Promoted the E3 stale-weekend quote freshness case from known-fail to a gating deterministic eval using Yahoo's provider market date instead of the Saturday fetch-day placeholder.

### Changed

- GUI ticker search suggestions now share one instrument-search dropdown primitive across chat cashtag autocomplete and saved-state watchlist/portfolio/alert forms.
- Removed legacy eval npm routes (`test:evals*`, `eval:router-live`, `eval:competitive:analyze`, and `eval:release`); `npm run eval -- <suite>` is now the only supported eval command surface.
- Expanded the deterministic router fixture corpus with archived task 4.7 coverage for prior-context comparisons, general-QA follow-up shifts, preference echoes that must not write preferences, and historical misclassification recovery cases.
- `release:check` now includes a credential-free GUI release smoke that builds the browser bundle, boots the real GUI server, verifies `/health`, renders first-run model setup in Chromium, and confirms drafting stays available while sending is blocked until model setup is ready. (An earlier revision of the smoke had disabled the whole composer during first-run setup, reverting the shipped 0.11.0 draft-while-setup behavior; the behavior and its assertions are restored.)
- Harness sessions now support sequential `prompts` with per-prompt trace boundaries while preserving single-`prompt` behavior, and the IPC harness can `send` follow-up prompts into an existing session. The `run` command now exits after a bounded follow-up window (default 120s, `--linger` to override) instead of polling forever, cleaning up its session and any self-created temp home; trace files are written atomically so a concurrent `trace` read never observes truncated JSON; follow-up prompts get analysis-aware timeouts instead of inheriting the first prompt's; and `send` fails fast when the run process is no longer alive.
- Comprehensive-analysis workflow steps now capture observe-only tool evidence, parse structured analyst/debate outputs into step records, emit `opencandle-analyst-step` trace entries, and let the GUI projector count analyst progress from those entries without changing analyst prompt templates.
- Comprehensive-analysis synthesis now receives an additive deterministic analyst vote tally when at least two analyst outputs parse, skips consensus rebuttals programmatically, and emits observe-only validation trace entries after synthesis without enforcing or rewriting the answer.
- Rewrote the OpenSpec `/forget` proposal to define deterministic matcher semantics, durable forget-list storage, non-destructive AI-context suppression surfaces, confirmation/listing behavior, undo, and verification requirements.
- Reframed the GUI context drawer as "What the agent sees", with last-turn routing context, slot provenance, attachment counts, validation receipts, and analyst progress above the existing session context sections.

### Fixed

- Ticker popovers now open next to the clicked symbol, clamp within mobile viewports, and reuse recent session quote/fundamental facts instead of showing an unhelpful empty cached-quote state.
- Stock quote cards now backfill missing valuation fields such as P/E and market cap from later session fundamentals/comparison results when another provider supplies those facts.
- Company comparison fundamentals now fall back from Alpha Vantage to Yahoo Finance per symbol and report per-symbol provider failure reasons.
- Router title/model calls now retry without `temperature` when a provider rejects that option.
- Prediction-market probability lookups now exclude closed/inactive Polymarket markets, preserve provider as-of timestamps, and delimit Polymarket market text as untrusted external content.
- Freshness checks now treat prior-session equity quotes as stale during open or post-close market sessions, Alpha Vantage GLOBAL_QUOTE as-of values preserve date-only provider semantics, and empty screen results still disclose cached/stale data.
- Competitive cached-answer fallback no longer reuses failed baseline answers: cached competitor answers carrying a recorded `error` (failure placeholders such as "baseline failed before answering") are skipped, so a crashed baseline is retried live or skipped at preflight on later runs instead of freezing the failure text into every subsequent comparison.
- Explicit week-range DTE requests such as "a covered call 1-2 weeks out" now survive same-day catalyst mentions: deterministic DTE-hint extraction checks the user's stated week range before inferring `event_week` from "earnings are today", so options routing no longer collapses a requested 1-2 week horizon into a 0-7 day event-week horizon (the frozen competitive panel's "1-2 weeks DTE preservation" loss class, caught live by its hard assertion).
- The competitive Codex baseline default model id is now `gpt-5.3-codex-spark`, matching what the current codex ACP agent advertises; the old reasoning-suffixed `gpt-5.3-codex-spark[medium]` id was rejected at preflight ("did not advertise that model"), silently skipping the Codex baseline. `OPENCANDLE_COMPETITIVE_CODEX_MODEL` still overrides.
- The competitive eval script now resolves the judge/OpenCandle model from provider env keys (for example `GEMINI_API_KEY` in `.env`) when Pi AuthStorage has no stored credential, by seeding the env key as a runtime AuthStorage override; previously the run aborted with "No API key available" before any baseline ran because Pi's ModelRegistry skips env-key fallback. Production auth paths are unchanged.
- The frozen competitive eval script no longer crashes with a `completeSimple` ReferenceError at the first judge call (after a live OpenCandle session had already run); a unit-level typecheck guard now catches eval-script type errors that `tsc --noEmit` misses because tests are excluded from the repo typecheck.
- The DCF harness eval now requires a final intrinsic-value answer instead of accepting explicit refusal as success; `compute_dcf` can fall back from Alpha Vantage statement throttling to Yahoo Finance financial statements and reported share counts.
- The DCF Yahoo fallback now accepts raw epoch-second fiscal dates from `yahoo-finance2` fundamentals rows, so the fallback does not drop every financial statement when Alpha Vantage statements are throttled.
- The competitive Gemini baseline now prefers direct Google API mode when `GEMINI_API_KEY` or `GOOGLE_API_KEY` is configured, avoiding the retired consumer Gemini CLI ACP path. Set `OPENCANDLE_COMPETITIVE_GEMINI_AGENT=acpx` to force the legacy ACP command.
- `/analyze` comprehensive-analysis runs now emit the same `opencandle-workflow` session entry as router-dispatched workflows, so the GUI dashboard can track active analyses and move completed research into recent research.
- Committed PR runtime-evidence artifacts (traces, logs, screenshots, eval dumps — ~26 MB across 170+ files, including pre-existing website-redesign screenshot sets) were pruned from the repo; `docs/internal/pr-evidence/` is now git-ignored, evidence stays machine-local with load-bearing excerpts pasted into PR descriptions, and the two durable decision records (the Gemini router triage table and the PR 85 open-items list) moved to `docs/internal/` as markdown.
- The live GUI/TUI parity eval now passes end to end and asserts truthful contracts: identical `opencandle-*` entry-type sets across both surfaces (excluding run-conditional provider-gap entries), session-addressed snapshot reads, and the projector's actual completed-run state.
- The last legacy implicit-active-session mutation surface is gone: the GUI WebSocket `chat.prompt` message now returns an error directing callers to the session-addressed chat-run API (matching the HTTP route's 410), the underlying controller `handlePrompt` was removed, and the orphaned `chat-run-session` module with zero production callers was deleted.
- Cross-process GUI chat-run forwarding works again: proxy allowance is now an explicit per-route decision instead of being inferred from an internal body-override argument, which the session-scoped action changes had made always-set — silently disabling the 0.11.0 authenticated local forwarding so browsers got endless 409 "reconnecting" responses for sessions owned by another live GUI process.
- Synthesis validation produces far fewer false mismatches: numeric-claim extraction now requires whole-word metric matches within a bounded window (prose like "opening the door to 60%" no longer binds to the `open` price), parses thousands separators ("129,935,067" is no longer read as 129), and treats prose values that round to the tool result as matches (197.14 vs 197.13999938964844) — a live `/analyze` previously recorded 34 garbage mismatches per run, poisoning the false-positive data the answer-receipts direction depends on.
- Structured analyst steps no longer vanish on empty responses: an empty captured step text now takes the same parse-failure path as malformed text (one re-prompt, then a `parsed: false` analyst-step entry), out-of-range `CONVICTION` values are rejected instead of being recorded as a fabricated default of 5, and the rebuttal step runs when fewer than two analyst outputs parsed instead of being skipped as false consensus.
- GUI chat runs no longer fail long workflow prompts: the session-settle wait now times out on a stalled session (no status change for the timeout window) instead of capping total runtime at 120 seconds, which killed `/analyze` runs mid-workflow with "Timed out waiting for the session turn to settle" and left their session actions stuck pending. Verified live: `analyze NVDA` through the session-addressed chat-run API now completes with `run.completed`.
- Eval suite registration works again: `registerEvalSuite` now uses plain Vitest `describe`/`it` with the repo's own scoring and thresholds, replacing the `vitest-evals` `describeEval` shim whose 0.14 API change made every eval suite (including the always tier and the E2 saved-market-state opt-in) throw `define is not a function` at collection time. The unused `vitest-evals` dependency was removed.
- Gemini router-contract evals now stabilize known drift cases with deterministic post-processing for macro-acronym comparisons, profile-backed risk slots, conversational risk preference updates, and locally marked acronym tickers.
- The frozen competitive panel now evaluates its own loss-class contracts: each panel prompt's `finalAnswerHardAssertions` from the prompt-policy manifest run against the OpenCandle trace during the frozen run, results are printed and recorded in the report, and any deterministic hard-assertion failure fails the run — a generous LLM judge is no longer the only gate on a loss-class regression.
- The live router eval compares the full routing contract again: `preference_updates` (the preference-ECHO fixture's contract now has live-tier enforcement), `tool_bundles` (order-insensitive membership), and the value of every expected slot are back in the diff — only extra volunteered slot keys, slot provenance detail, and the documented Class B/C vocabulary exemptions remain excluded, each with an inline justification.
- Lowercase trading verbs no longer mint tickers: "sell calls against my AMD shares" produced a `SELL` symbol (and catalyst-symbol) from the options-context pattern; trading verbs are now in the lowercase finance-term stoplist, router fixture 031 drops the codified artifact, and fixture 030 drops a fabricated diagnostic code that exists nowhere in the router.
- Conversational risk-preference recovery can no longer hijack non-finance chat: a saved `risk_profile` alone no longer converts a pass-through turn like "I'm feeling more aggressive on the tennis court lately" into a routed preference write — finance context must come from the current text or prior turns.
- Compare-workflow symbol slots no longer claim user provenance for prior-turn carryover symbols: router post-processing downgrades the slot source to `prior_context` when a user-sourced symbols slot contains symbols absent from the current text but present in prior turns, so the Assumptions block does not misattribute them (tickers resolved from company names in the current text keep user provenance).
- GUI chat runs now reject the legacy active-session mutation route, require explicit session/action IDs for chat, ask-user, and tool actions, and expose a session-scoped stop control so one session can be stopped without interrupting another.
- Autoreview now skips the React Doctor changed-scope gate for commit/range reviews whose reviewed head is not the checked-out `HEAD`, preventing unrelated later GUI changes from failing historical reviews.
- OpenSpec backlog cleanup now archives the stale GUI concurrent-session proposal against shipped behavior and adds `gui-session-scoped-action-cleanup` as the slim follow-up for explicit session-scoped GUI mutations.
- GitHub Pages deployment now retries once after a transient `deploy-pages` failure before failing the workflow.
- Session-entry wait tests now use deterministic timers for async workflow settlement, removing a Node 24 CI timing flake.

## [0.11.0] - 2026-07-03

### Removed

- **BREAKING**: The predictions feature was removed entirely — the `track_prediction` tool, the GUI Predictions page and navigation, prediction quote snapshots, prediction routing/prompt context, and the SQLite `prediction_records` table (dropped by the v8 schema migration; all other saved market state is preserved).
- **BREAKING**: The `OPENCANDLE_DEBATE` flag and `debate` config key were removed; comprehensive analysis (`/analyze`) always runs the adversarial bull/bear debate steps. A still-set flag is ignored rather than failing startup.
- **BREAKING**: The deterministic rules router is no longer a production routing path. The LLM router is now the default and only mode; `OPENCANDLE_ROUTER_MODE=rules` fails startup with migration guidance. Deterministic safety nets (acronym disambiguation, symbol preflight, compare clarification aborts, router validation-failure recovery) remain active on LLM router output.

### Changed

- `/analyze` is now positioned as the deep-research option instead of the first suggested prompt: GUI empty-state cards, the README, and docs first-prompt lists lead with fast keyless prompts and label the multi-analyst debate as a longer run.
- The router post-processor now canonicalizes camelCase slot keys to snake_case and converts one-element `symbols` slots to the scalar `symbol` slot (and vice versa) per the workflow manifest, reducing routing drift on non-Claude router models. The live router eval now diffs the routing contract only, excluding recording-model-specific internal diagnostics.
- The repo-local autoreview pipeline was hardened: over-budget diffs now split into per-file review batches instead of silently truncating, out-of-scope reviewer findings and truncation notices now appear in the report and JSON output instead of stderr only, deterministic diff signals flag recurring regression classes (unguarded GUI routes, direct provider fetches, sqlite schema bumps without migration tests, prompt/routing changes without fixtures, missing changelog) as advisories the reviewer must confirm or dismiss, the OpenCandle checklist gained diff-triggered path-to-invariant checks mined from the fix history, engine binaries resolve through hardened PATH lookup that refuses repo-local executables, every reviewer prompt carries an anti-scope-creep review policy, React Doctor is pinned to 0.6.2 with diff-scoped scanning, `npm run review:pr` now also gates on `biome ci`, and the calibration harness gained a GUI trust-boundary fixture pair.
- README and System Architecture docs now include the OpenCandle architecture diagram, with editable Excalidraw source and transparent PNG assets checked into the repo.
- Public docs now link external resources on first mention per page: data providers (Yahoo Finance, FRED, SEC EDGAR, CoinGecko, TradingView, Alpha Vantage, Brave, Exa, Finnhub, DuckDuckGo, alternative.me), the `rdt-cli` and `twitter-cli` sentiment CLIs, and project tooling such as Pi, Node.js, Vitest, TypeScript, Biome, Typebox, Tailscale, and `better-sqlite3` across the docs pages, CONTRIBUTING, and SECURITY.
- The public site now shares one navigation shell: the same sticky navbar on the homepage and every docs page, a docs sidebar under it on desktop, and a bottom drawer behind the navbar hamburger on mobile (replacing the old "Docs navigation" dropdown). The homepage was rebuilt to answer why OpenCandle exists: a claim-first hero with install commands, the evidence receipt behind a sample answer, a chatbot comparison, a GUI tour, and a builder section with a typed-tool code sample. Docs prose, tables, and lists follow the GUI's typography and table styling.
- Docs navigation is now ordered as a first-time visitor's journey (Start here, Guides, Reference, Build, Project) with plain-language labels such as "Why OpenCandle" and "Terminal (TUI)", the docs overview page was condensed into a scannable map, and homepage and docs copy and spacing were tightened for less density. URLs are unchanged.
- Docs markdown can now embed images from `docs/images/`: the site build copies them, styles them, and rewrites markdown-mirror and llms-full.txt references to absolute URLs. The GUI Quickstart page shows the workbench screenshot as the first example.
- The public homepage now leads with the product claim and answers pre-install questions directly: a bring-your-own-model note, the evidence breakdown behind a sample answer, a visible MIT/Node/OS requirements line, a current-version badge, and a ChatGPT-differentiation FAQ.
- Public docs were consolidated: the standalone ChatGPT and spreadsheet comparison pages merged into one Comparisons page, the benchmarking page merged into Testing and Evals, System Architecture links to the data-sources and configuration pages instead of duplicating their tables, and docs navigation now separates user pages from contributor pages.

### Fixed

- Docs pages that were merged away in the docs consolidation (`/docs/benchmarking.html`, `/docs/opencandle-vs-chatgpt.html`, `/docs/opencandle-vs-spreadsheets.html`) now serve noindex redirect stubs pointing at their new sections instead of returning 404 for previously published links, with matching markdown-mirror pointers.
- GUI catalog tool forms now render nullable numeric schema fields, such as watchlist target and stop prices, as numeric controls instead of sending them as strings.
- Daily watchlist reports no longer ship internal scaffolding text: the placeholder "Technical snapshot … deferred" section is omitted until a real section builder exists, and manual report runs no longer auto-create an enabled morning schedule template as a side effect — schedules are stored only through the explicit configure flow and run while OpenCandle is open.
- `backtest_strategy` no longer fills trades at the same close used to compute the signal: signals now fill at the next bar's open, a flat per-side cost (default 5 bps, `cost_bps` parameter) applies to every fill, final-bar signals are reported as pending instead of phantom trades, and the output states its execution assumptions and limitations (no dividends, taxes, slippage model, or liquidity modeling).
- `compute_dcf` no longer emits fabricated per-share values: it refuses with an explicit message when shares outstanding cannot be derived (instead of assuming 1 share), passes net debt through signed so cash-rich companies get their net cash added to equity value (instead of clamping to zero), and rejects terminal growth at or above the discount rate before computing (with a Yahoo quote market-cap fallback when the Alpha Vantage overview is unavailable). A TUI harness e2e (`npm run test:e2e:harness-dcf`) drives a natural DCF prompt end to end.
- The GUI catalog payload no longer serializes saved provider API keys to the browser; configured providers report status plus a masked hint, and the provider form offers a replace-only key input instead of prefilling the saved secret into the DOM.
- GUI catalog tool forms are now generated from each tool's served parameter schema instead of a hand-written form map, removing stale entries for renamed tools (`calculate_dcf`, `manage_portfolio`, `watchlist`) and an orphaned `predict_returns` form that had no backend tool.
- `.env` files no longer override environment variables that are already exported in the shell, matching conventional dotenv precedence.
- Docs now enumerate the `/connect` provider/category targets and mark one model provider as required instead of listing all model keys as optional.
- DESIGN.md and DESIGN.json now name `packages/ui` as the normative token/primitive source and match the shipped button, badge, page-width, and typography metrics instead of retired aspirational values.
- GUI/TUI session coordination now uses authenticated local forwarding, session-scoped action IDs, neutral syncing/unavailable language, and verified Browser screenshots instead of exposing writer/follower ownership to users.
- GUI model setup now keeps the composer usable for drafting while setup is incomplete and disables model setup controls with neutral availability language when setup changes are unavailable in this window.
- The GUI now retries a stale session connection as soon as the browser returns to the foreground instead of leaving editing disabled behind the reconnect banner.
- Pending session action records now keep their original timestamps across store writes, so actions left behind by a crashed writer expire after the retry window instead of blocking resubmission indefinitely.
- GUI state snapshots now refresh session coordination, so ask-user and tool controls disable promptly when another window takes over the session mid-run instead of waiting for a full reconnect.

## [0.10.0] - 2026-06-27

## [0.9.0] - 2026-06-26

### Added

- GUI chat sessions now run independently by route session id, so a prompt can be sent in one browser session while another session is still waiting or streaming.

### Changed

- Development and GUI dependencies were refreshed to current releases, including the Pi runtime stack, React 19, Vite 8, Vitest 4, Biome 2, and Tailwind 4.
- The GUI chat route now renders a skeleton while session data is loading instead of briefly showing the home prompt or old conversation content.

### Fixed

- Plain-language comparison prompts that say "call out" risks no longer get misclassified as options call requests in rules-mode or LLM-router postprocessing.
- GUI session replay now marks interrupted tool-use turns as failed instead of leaving historical threads permanently loading when tool results were never persisted.
- GUI navigation no longer depends on one browser-wide active session, fixing route flicker, stale New Chat content, old-session home fallbacks, and "active session changed before your message was sent" errors.
- GUI Tailwind 4 builds now use the v4 CSS entrypoint, restoring spacing utilities so sidebar rows, buttons, chat content, and the composer keep their intended density.

## [0.8.0] - 2026-06-22

### Added

- `opencandle doctor` now emits a shared CLI/GUI health report covering runtime, local state, model readiness, provider readiness, optional social sessions, GUI reachability, JSON output, and remediation guidance; the GUI exposes the same report on a new Diagnostics page.
- Release readiness gates now include docs-site builds, public-doc link checks, packed tarball install smoke tests, tag/version publish validation, Dependabot, CODEOWNERS, and a local `release:check` preflight before version/tag mutation.
- Package-content validation now parses `npm pack --dry-run --json`, blocks internal/generated artifact paths, and is shared by CI, release checks, and local publish dry runs.

### Changed

- OpenCandle now requires Node.js `>=22.19.0 <27`, matching the upgraded Pi runtime dependency stack.
- Public README/docs links and package metadata now target public URLs that work from npm, and tracked dogfood/design artifacts were removed from the release tree.
- Release scripts now require current `main`, fetch tags before mutation, reject duplicate release tags, and run the full release gate for local publish paths.
- The completed generated plan backlog now lives under an archived OpenSpec change, with the GUI server decomposition and prompt-layer consolidation plans finished and recorded there.

### Fixed

- Twitter/X and Reddit sentiment setup now discovers uv-installed `twitter` and `rdt` shims in user bin directories even when OpenCandle was launched from an environment whose `PATH` has not yet picked up `~/.local/bin`.
- Existing saved-portfolio exposure reviews such as "does my current portfolio look too exposed if rates stay high" now route through the portfolio-review agent path instead of the portfolio-builder workflow, preserving saved portfolio/watchlist/prediction context in competitive evals and normal finance fallback turns.
- Runtime Pi dependencies and Vite were upgraded to clear npm audit advisories, and the installed `opencandle` entrypoint now runs the native `better-sqlite3` guard before loading the main CLI.
- GUI first-run model setup actions now work through trusted HTTP fallback when WebSockets are unavailable, while Pi sign-in remains clearly terminal-only.
- GUI startup now loads `.env` before GUI/monitor command dispatch, and the chat composer stays disabled until model setup is ready.
- Credential e2e setup now accepts both `GEMINI_API_KEY` and `GOOGLE_API_KEY` for Google model credentials.
- Security, contributor, setup, API-stability, and AI-readable website docs now call out public redaction rules, validation gates, GUI versus terminal model setup support, and stable add-on API boundaries.

## [0.7.0] - 2026-06-17

### Changed

- Twitter/X sentiment now uses the external `twitter-cli` command with the user's normal browser session, and Yahoo options fallback now uses `yahoo-finance2`; Camoufox and the old Twitter scraper are no longer runtime dependencies. `opencandle doctor` and the GUI provider panel now report API-key, public HTTP, and external-tool provider readiness.
- Reddit sentiment now uses the external `rdt-cli` command with the user's normal Reddit browser session instead of unauthenticated public `.json` endpoints, with TUI/GUI setup prompts for install, login, continue-after-setup retry, saved skip preferences, and re-enable flows.
- Twitter, Reddit, web/news, and aggregate sentiment outputs now include explainable source coverage, confidence, bullish/bearish drivers, caveats, and representative source evidence in both TUI text and GUI cards.
- Reddit sentiment scores, bullish counts, and bearish counts now include fetched comment evidence so the numeric result matches the explainable insight sample.

### Fixed

- GitHub Actions workflows now use Node 24-compatible first-party action majors, clearing the hosted-runner Node 20 deprecation warning.
- One-time Twitter/X and Reddit setup skips no longer get tagged as saved "never ask" choices, so final answers can still show setup remediation on later requests.
- Aggregate sentiment summaries no longer expose nested setup control tags when another source returns data, and subreddit-qualified Reddit queries keep matching posts from that subreddit.
- Reddit session diagnostics now treat `rdt status --json` responses with `authenticated: false` as missing-session setup work instead of ready status.
- Twitter/X and Reddit CLI wrappers now preserve structured JSON error messages from non-zero exits so setup prompts can recognize missing or stale browser sessions.

## [0.6.0] - 2026-06-13

### Added

- LLM-summarized session titles: after the first completed user/assistant exchange, the session is renamed with a short model-written title (GUI sidebar and TUI session list), replacing the raw first-prompt placeholder. Manual renames are left alone, each session is titled at most once per process, and model failures keep the placeholder while recording an `opencandle-title-error` entry.
- Competitive benchmark saved-state mode: `OPENCANDLE_COMPETITIVE_SEED_STATE=1` seeds a deterministic portfolio/watchlist/prediction fixture into the eval home, steers generated prompts toward "my portfolio" phrasing, shares the same facts with generic baseline agents for fairness, and instructs the judge to verify personalization against the saved state.

- Saved watchlist, portfolio, alert, daily-report, and prediction state is now summarized into agent prompt context, so broad sector or theme prompts can connect back to relevant saved positions such as ASTS.
- Keyless TradingView scanner provider with the `screen_stocks` tool for breadth/screening prompts and TradingView batch quote support for watchlist checks, including delayed/unofficial-data caveats and Yahoo fallback for unresolved rows.
- Local market automation runtime pieces for V2: `opencandle monitor`, alert provider-budget backoff, resume/late alert labeling, lost-run maintenance, webhook notification delivery attempts, and TUI-visible alert runner status.
- Repo-local autoreview skill and `npm run review:pr` helper for OpenCandle-specific PR review, including first-parent diff handling for already-merged PRs.
- Repo-local autoreview now runs React Doctor for changed GUI React files, includes the structured diagnostics in review evidence, and fails UI reviews on React Doctor errors by default.
- Repo-local autoreview gate hardening: `npm run review:pr` now auto-detects the PR base branch via `gh` instead of assuming `origin/main`, gates on typecheck and unit tests run in parallel with the review, pins React Doctor to a fixed version, and warns when an oversized diff is truncated from the review bundle.
- Repo-local autoreview now supports explicit commit-to-commit range reviews with `--mode range --base <commit> --head <commit>`.

### Changed

- GUI market-state pages were redesigned around symbol-centric layouts: the watchlist is a master-detail view with a symbol inspector (quote, stop→target range, thesis, position, alerts, predictions), the portfolio gets a total-value header with today/all-time deltas, an allocation bar, and chevron-expandable per-symbol lot ledgers, alerts render as plain-English sentence rules with a status log, predictions get a scorecard with progress-to-target bars, and reports render the latest report as a document with a history rail.
- GUI market-state pages are now mobile-first: no document-level horizontal overflow, tables fold secondary columns behind sm/md breakpoints (lot details and actions inline on phones), and create/edit panels present as a bottom sheet with scrim on small screens.
- GUI market-state forms gained visible labels, bordered text areas, a direction select for predictions, condition-aware alert fields with plain-English copy, a report schedule time picker, and two-step inline confirmation on destructive remove/cancel actions.
- GUI quote refreshes now happen automatically in the background: the server keeps a stale-while-revalidate quote snapshot that survives page reloads, the client polls it, and the manual Refresh/Refresh prices buttons were removed in favor of an "Updated Xm ago" freshness line.
- The predictions surface is now consistently named "Predictions" in the GUI (previously "Thesis Tracker" on the page itself).
- Daily report runs now persist the full report text in the stored run summary so the GUI can render past reports without regenerating them.
- Docs site and DESIGN.md now follow the GUI's minimal shadcn design language (Inter, zinc neutrals, near-black actions, neutral shadows), replacing the DM Sans/slate docs-only theme; DESIGN.md documents the GUI tokens as the normative source with a DESIGN.json sidecar.
- Removed deprecated `WorkflowPlan` workflow wrappers (`buildPortfolioWorkflow`, `buildCompareAssetsWorkflow`, and `buildOptionsScreenerWorkflow`) from `opencandle/workflows`; use the `*WorkflowDefinition` builders instead.

### Fixed

- CI lint/format drift from the market-state, catalog, memory, onboarding, provider, prompt, and test changes is now resolved so Biome passes in GitHub Actions.
- OpenCandle now creates and repairs `~/.opencandle` with owner-only permissions and writes `config.json` as `0600`, reducing local exposure of saved provider credentials.
- Alert checks now fetch Yahoo fallback quotes concurrently after TradingView misses, while preserving per-symbol unavailable reasons and provider-budget backoff for later runs.
- Portfolio lot storage now rejects non-positive or non-finite quantity/cost values, and portfolio, prediction, risk, and backtest math now avoid non-finite results from zero price/cost history.
- Budget extraction no longer treats position values, dividends, gains/losses, or trading prices as investment budgets.
- The GUI private market-state API now requires loopback callers by default, exposes an explicit remote opt-in for intentional LAN/Tailscale use, and rejects unsafe notification webhook URL schemes and link-local metadata hosts.
- Sentiment and web-search tool outputs now escape, delimit, and label third-party text as untrusted data before it enters assistant-visible context.
- Production dependency audit findings in transitive packages have been cleared with semver-compatible lockfile updates.
- Biome now provides the repo lint/format baseline, with lint checks wired into CI.
- Prompt output snapshots now pin workflow prompt builders, policy-card rendering, and representative context-builder assemblies before any future prompt consolidation.
- GUI server orchestration is split into focused quote-poller, automation-heartbeat, model-setup, tool-invocation, session-action, and WebSocket hub services while preserving writer-lock and broadcast behavior.
- GUI market-state mutations now invalidate the server quote snapshot and immediately refresh quotes in the browser after the mutation is acknowledged.
- SEC filing evidence snippets are now labeled and escaped as untrusted external content before reaching assistant-visible tool output.
- Watchlist edit forms can now clear target, stop, thesis, notes, and tags instead of preserving stale values when fields are blanked.
- Prediction-only symbols now receive GUI quote snapshots, so open predictions show current price and target progress even when the symbol is not also in a watchlist or portfolio.
- Rejected notification webhook URLs now record failed delivery attempts so the automation runner keeps delivery history and rotates pending retries fairly.
- The default SQLite state database now initializes through the hardened OpenCandle home directory path so fresh `~/.opencandle` state starts owner-only.
- GUI React state synchronization patterns were tightened so React Doctor no longer reports error-level diagnostics for the changed GUI files.
- The Codex Graphify skill now merges inline worker JSON results instead of looking for Claude-style disk chunk files.
- Budget extraction now rejects non-budget k-notation amounts such as P&L or position-value phrases instead of treating them as deployable capital.
- GUI WebSocket upgrades now use the same trusted-session checks as private HTTP APIs, and orphaned tool-result rows no longer crash chat grouping.
- GUI chat-run POST requests now require the same trusted browser-session checks as other private GUI control surfaces.
- GUI bootstrap and session APIs now require trusted browser-session checks before returning transcript or session metadata.
- Codex and Claude Graphify skill snippets now handle code-only runs without semantic extraction files and preserve `--directed` graph builds through report regeneration.
- GUI chat transcript rendering now uses one event-driven path for both live and reloaded sessions: persisted `SessionEntry[]` is adapted to `ChatEvent[]` on the server, live SSE events are merged at the browser boundary, and `ChatPanel` renders event-derived rows so workflow-dispatched user bubbles keep the user's original typed words after reload instead of exposing internal prompt expansions.
- GUI home composer sends can no longer append to the previous writer session: home sends now await a fresh session before running, the chat run request carries the expected session id, and the server rejects mismatched runs with a `session_changed` 409 (retried once against another fresh session). GUI server JSON error responses also return their intended HTTP status codes instead of always 200.
- GUI chat now shows the user's original words for workflow-dispatched turns instead of the internal prompt expansion: the extension records the typed input alongside the transform, the chat transcript and live stream render it, and new sessions are titled by it.
- Workflow chat turns (options screeners, comparisons, portfolio builds) now carry the saved market-state context, so prompts like a covered-call question about an owned position use the stored lot's cost basis instead of ignoring it.
- Competitive benchmark judging now validates the winner against the allowed set (case-normalized) so summaries cannot misattribute wins, and anchors judge scores on a defined 0-10 rubric.
- Prediction checks now flag open calls whose target price was reached before expiry ("target hit … resolve or let it ride") while keeping them open, matching the GUI's target-hit badge.
- Manual alert check output now states the observed value versus the rule threshold, the condition result, the source provider, and any data-delay caveat instead of a bare "checked"/"seeded" label.
- The GUI prediction form and displays now use the tool's canonical 1–10 conviction scale (previously labeled 0–1, which skewed conviction-weighted accuracy).
- The agent test harness (`tests/harness/cli.ts`) now respects a caller-provided `OPENCANDLE_HOME` instead of always redirecting to a disposable temp home and deleting it on exit, so documented manual runs can exercise real local state.
- Saved portfolio/watchlist context now reaches rules-mode chat turns: finance-shaped prompts that match no workflow (for example sector or IPO theme questions about companies without tickers) record a fallback turn, carry the saved market-state context, and instruct a "Your positions" impact section connecting the answer back to saved holdings; non-finance prompts remain excluded.
- SQLite schema migrations from v3/v4 no longer crash on startup when `alert_events` exists without the v7 `dedupe_key` column; the column is added before the unique dedupe index is created.
- Tool/provider guardrails now return clear alert not-found results, validate finite and bounded tool parameters earlier, expose planned percent-move/SMA-cross alert checks, and surface Yahoo/SEC evidence-fetch failures with timeout/rate-limit hygiene, including a configured `sec_edgar` rate-limit bucket so SEC document fetches are actually paced.
- Indicator alert lookback periods (SMA-cross slow leg, price-SMA, RSI, volume spike) are now bounded to what the alert runner's daily history window can evaluate, so stored alerts cannot remain permanently unavailable.
- Alpha Vantage `ytd` history fallback now filters bars by calendar date instead of an estimated trading-day count, so year-to-date requests no longer include prior-year bars.
- Portfolio lot add prompts with cost basis and currency now route to stateful tracking instead of being misread as asset comparisons or portfolio construction.
- Combined alert prompts such as “create this alert, then check it now” now run the immediate manual check instead of stopping after alert creation.
- Router symbol extraction now drops bare finance acronyms such as IV, SEC, FED, and CPI unless the user provides a direct ticker signal such as `$IV` or `IV ticker`.
- Rules-mode compare prompts now clarify instead of passing the raw prompt through when acronym disambiguation leaves fewer than two valid symbols.
- Portfolio row removal now targets the selected SQLite lot id instead of removing every lot for that symbol.
- Prediction checks now keep expired predictions open when quotes are temporarily unavailable, so they can be scored on a later successful check.
- Mastercard's `MA` ticker now survives plain ticker comparisons while moving-average/M&A wording remains filtered as non-ticker usage.
- Portfolio adds now preserve provider quote currency and require explicit currency when a resolver cannot determine it, avoiding silent USD aggregation for foreign listings.
- LLM-router acronym drops now also filter router slot symbols so dropped tokens cannot be reintroduced during workflow dispatch.
- GUI market-state polling now preserves refreshed quote/P&L snapshots until a newer quote snapshot replaces them.
- Prediction checks now treat stale cached quotes and zero-filled quote payloads as unavailable so expired predictions remain retryable until fresh data is available.
- GUI instrument autocomplete now returns an empty candidate response on provider search failure instead of leaving the request unresolved.
- Watchlist row alert shortcuts now require a saved target price and no longer create price-above-zero alerts.
- Portfolio updates now require a lot id so same-symbol tax lots are not rewritten by a symbol-only update.
- Portfolio views now avoid row-level value/P&L math when quote currency and lot currency differ without FX conversion.
- GUI portfolio edits now clear stale quote-derived P&L rows and summary totals until quotes are refreshed.
- GUI financial number fields now allow decimal values.
- Instrument-scoped alert creation now resolves symbols without adding them to the default watchlist as a side effect.
- Manual alert checks now persist trigger events conditionally with the observed rule state, suppressing duplicate events from concurrent checks.
- Manual alert checks now persist unavailable/stale provider checks as durable alert events without overwriting the last valid observation.
- Yahoo sparse zero-result quote responses now surface as invalid-symbol unavailable results instead of successful `$0.00` quotes.
- Compare workflows now preflight candidate tickers through resolver search, drop unknown symbols with trace entries, and abort to clarification when too few valid symbols remain.
- Rules-mode compare preflight aborts now preserve clarification context instead of falling through to the raw prompt.
- Saved market-state prompt context is now gated to finance/market-state turns so unrelated pass-through prompts do not receive local portfolio or watchlist data.
- LLM-router acronym drops now sanitize matching symbol slots before missing-slot checks, preventing dropped tokens from reappearing in fallback context.
- Routed core-market tool bundles now include alert and daily-report tools under tool-scope enforcement.
- Yahoo instrument search now uses the shared cache and Yahoo rate limiter for autocomplete and workflow preflight.
- Workflow symbol preflight now preserves user-provided symbols during resolver outages instead of treating provider failures as unknown tickers.
- Correlation analysis now computes over the remaining valid symbols when one history fetch fails and reports dropped symbols instead of failing the whole matrix.
- Router mode remains on the `rules` default because the live LLM-router acceptance gate could not be run with credentials; use `OPENCANDLE_ROUTER_MODE=llm` to opt in.
- TUI daily report requests now expose exact `daily_watchlist_report` action literals, steering report-history prompts to `history` instead of invalid `list` or `show_history` actions.
- Manual daily report runs now link to the default watchlist report template and update its latest-run timestamp.
- TUI alert requests now expose exact `manage_alerts` action literals and natural-language mappings, so the agent can create and enable price, SMA, RSI, and volume alerts instead of trying generic `create` or `add` actions.
- Prediction checks now keep durable resolved-history scorecards visible after all predictions have been resolved.
- Watchlist row alert creation no longer clears existing target, stop, thesis, notes, or tags on the saved watchlist item.
- `screen_stocks` now accepts natural screener prompt aliases such as `gte`, `<`, `market_cap`, `change_percent`, `total_volume`, `10B`, and signed numeric strings, and returns explicit freshness/interpretation guidance for screened candidates.
- `screen_stocks` now accepts uppercase `ASC`/`DESC` sort directions and uppercase comparison aliases before tool validation, matching common LLM-generated screener calls.
- `search_ticker` now falls back to the keyless TradingView stock scanner when Yahoo search is rate-limited or empty, while preserving Yahoo-shaped quote results for existing consumers.
- Yahoo fund holdings parsing now accepts live quoteSummary `{ raw, fmt }` numeric weights and retries quoteSummary with Yahoo crumb auth after 401/429 responses, so ETF overlap analysis is less likely to drop valid holdings.
- Generic macro or portfolio hedge prompts no longer receive options-strategy policy guidance unless the prompt explicitly asks for options or put hedges.
- Long-horizon ETF/fund comparison prompts now preserve the user's budget, probe holdings overlap when applicable, and call out tax, role/style, and fund-fact verification gaps without inventing unavailable holdings or expense data.
- Local GUI shutdown now exits cleanly from a single `Ctrl+C` by closing browser connections before waiting on the HTTP server.
- Local GUI React modules now keep component exports separate from helper exports, clear React Doctor error diagnostics, and preserve catalog builder hook order.
- GUI market-state pages now share the main app shell sidebar and mobile drawer navigation without pinning the page actions or duplicate top tab strip.
- GUI market-state mutations now wait for acknowledged tool results, surface toast errors and read-only connection states, and improve ticker search and tool-drawer accessibility.
- Mobile GUI tool timelines no longer lock or cover the page after refreshing restored provider/tool-run state.
- Mobile GUI home refreshes no longer leave the empty chat composer disabled while starting a fresh session.
- GUI rich-text rendering now treats level-four markdown headings and horizontal rules as semantic `<h4>` and `<hr>` elements.
- Published docs site now exposes AI-readable metadata, structured data, `llms.txt`, markdown mirrors, sitemap dates, and comparison/FAQ content for AI crawlers.

## [0.5.0] - 2026-05-26

### Added

- **Layered financial request understanding** — OpenCandle now breaks user questions into traceable financial tasks, entities, clarification needs, evidence plans, tool capability gaps, and answer-shape guidance. This makes complex prompts easier to inspect, test, and improve without relying on one broad instruction surface.
- **Stronger finance answers across real retail workflows** — OpenCandle is better at ticker disambiguation, current-event questions, concept education, sentiment reads, filing reviews, asset comparisons, options, portfolio reviews, backtests, and state-tracking prompts. Answers are more direct about what evidence was gathered, what is missing, and what risks could change the conclusion.
- **GUI clarification flow** — the local browser GUI now supports `ask_user` follow-ups, including text, select, and confirm answers. Pending questions stay scoped to the active session and can be answered without leaving the GUI.
- **ETF holdings overlap analysis** — `analyze_holdings_overlap` fetches Yahoo fund holdings and computes pairwise ETF/fund overlap by weight, giving ETF diversification questions a direct holdings-based signal instead of relying only on correlation.
- **Quality and parity evaluation harnesses** — OpenCandle now has in-process session replay, competitive finance benchmarking, semantic answer checks, and product scorecards that compare OpenCandle against generic no-tool agents and preserve evidence for regression review.
- **Newcomer documentation and docs site refresh** — README, docs, and the published site now explain OpenCandle in plain language, show a populated GUI workflow, document first-run setup, and include favicon, sitemap, and robots metadata.

### Changed

- **Evidence-first workflow selection** — prompts involving sentiment, filings, macro context, options, holdings, ETF overlap, and portfolio risk now route toward more useful evidence paths before synthesis.
- **More practical answer framing** — educational, portfolio, options, and single-asset prompts now favor decision frameworks, confidence bands, invalidation levels, and explicit downside risks over generic market commentary.
- **Better macro and portfolio interpretation** — macro, rates, regional housing, mortgage-vs-investing, and allocation prompts now turn raw series into rates, trends, tradeoffs, and caveats that are easier to act on.
- **Portable competitive benchmarking** — eval and benchmark tooling is easier to run across machines, handles missing competitors more gracefully, and records skipped baselines separately from OpenCandle quality failures.
- **Open-source release hygiene** — package metadata, docs, archived examples, and release-facing copy were cleaned up for public consumption.

### Fixed

- GUI chat submissions now show the user's message immediately, then the working indicator, then the streamed response.
- Ambiguous or unverified tickers now trigger clearer clarification and risk-framework behavior instead of invented facts.
- SEC filing lookups now resolve common tickers more reliably, filter results to the requested company, and avoid text-search decoys.
- Options and covered-call outputs now preserve owned-underlying context, natural-language horizons, cost basis, stale quote caveats, full Greeks, and correct per-share versus per-contract pricing language.
- Existing-holdings and portfolio prompts now respect explicit time horizons, ETF-focused scope, and crash-protection intent.
- Retail-investor prompts now handle brokerage selection, ETF overlap, crypto sizing, market-closed movement questions, and mortgage-vs-investing tradeoffs with more direct guidance.
- Product replay and competitive-judge tooling now have stronger timeouts and JSON repair paths, reducing flaky eval failures during release validation.

## [0.4.0] - 2026-05-16

### Added

- **Local GUI preview** — `npm run gui` starts a 127.0.0.1 browser workbench with sessions, chat, dashboard projection, tool/workflow/provider catalog, slash palette, UI-driven tool invocation persisted into Pi session history, tool defaults storage, and writer-lock based follower protection. The implementation uses current Pi APIs directly and avoids unsupported `pi-web-ui` assumptions. See `openspec/changes/archive/2026-06-10-add-local-gui/`.
- **Chat-first React GUI revamp** — the local GUI now uses a Tailwind/Vite React app with llmchat-inspired reusable primitives under `gui/web/src/components/ui/`, composable chat pieces under `gui/web/src/components/chat/`, first-class tool result renderers, mobile session history, onboarding for missing model keys, stop/retry/copy controls, and browser smoke coverage. See `openspec/changes/archive/2026-06-10-revamp-local-gui/`.
- **Packaged GUI entrypoint** — installed packages can start the local GUI with `opencandle gui`; release preparation now builds and packages the Vite GUI bundle, GUI server, shared GUI event types, and local logo asset instead of leaving the GUI as checkout-only source.
- **Multi-turn request context + harness observability** — request understanding now receives the last 5 prior user/assistant turns from the active session branch, enabling coreference resolution on follow-ups like "what about at $500?". Live verified end-to-end: a two-turn session (`tell me about NVDA` -> `what about at $500?`) produces a turn-2 `opencandle-router` entry whose `entities.symbols=["NVDA"]`, carried entirely from turn 1's prior turns. Separately, `tests/harness/manual-run.ts` now captures every `opencandle-*` custom session entry into `trace.json.customEntries` after settle, so request/workflow/disclaimer decisions are inspectable without inferring from main-agent output. Six synthetic multi-turn fixtures added (013-018) covering coreference, carried-context, topic-shift, correction, preference-conflict, and dollar-phrase-preservation classes. Prior-turn-derived entity values land in `entities` not `slots` to preserve the settled `user | preference | default` provenance enum. Compaction and branch-summary entries are skipped during prior-turn extraction. Privacy note: `priorTurns` is not filtered by `NEVER_TRUST_FROM_MEMORY`; a future `/forget` command is the designated scrubbing primitive.
- **Research-analyst stance** — system and workflow prompts rewritten to commit to specific numbers (entry zones, price targets, stops, allocations) with reasoning chain, confidence band, and invalidation level. Refusal-shaped hedges ("I cannot provide financial advice", "consult a qualified advisor") are explicitly forbidden. Analyst framing ("our read", "the data suggests") replaces fiduciary framing everywhere. Stance is universal — injected on every turn for every workflow and fallback path. See `openspec/changes/honest-analyst-stance/`.
- **Disclaimer surfaced outside LLM instruction context** — user-visible disclaimer text lives in `src/prompts/disclaimer.ts` and surfaces via Pi's `setStatus` pinned footer plus per-turn `appendEntry("opencandle-disclaimer", ...)`. Never enters the model's instruction context, so it no longer steers behavior toward refusal.
- **Structured request understanding** — OpenCandle emits structured task, entity, slot, preference, and missing-required information so the main agent can ask focused `ask_user` follow-ups when needed.
- **General finance context** — broad finance questions receive tool-first guidance and missing-slot handling even when they do not use a named workflow.
- **Shared Assumptions-block renderer** — `buildAssumptionsBlockFromRouter` converts request slots to the canonical provenance-labeled block (`User-specified` / `From saved preferences` / `Defaults`), consistent across workflow and general finance routes.
- **Request-turn observability** — each request-understanding output is persisted as an `opencandle-router` session entry; dropped low/medium-confidence preference extractions are logged as `opencandle-router-prefs-dropped`.
- **Request-understanding eval infrastructure** — 12 deterministic fixtures in `tests/fixtures/router/` (expected output recorded for CI), plus `npm run eval -- router-live` for opt-in live verification against the real model. CI gates on 100% deterministic pass-rate.

### Changed

- **Workflow prompt directives** — `buildPortfolioPrompt`, `buildOptionsScreenerPrompt`, `buildCompareAssetsPrompt`, and `buildPortfolioWorkflowDefinition`'s synthesize step no longer inject "include the standard disclaimer" / "End with the standard disclaimer" / "educational sample … instead of refusing" language. Disclaimer surface is handled by the harness-level mechanism above.
- **`workflow_runs` schema bumped to v3** — additive `ALTER TABLE` adds `turn_type TEXT NOT NULL DEFAULT 'workflow'` column. Legacy rows default to `"workflow"`; fallback turns record `turn_type = "fallback"` with `workflow_type = "fallback"` sentinel. `resetSchema` path retained only for non-v2→v3 mismatches; no data loss on upgrade.
- **`options_screener` rank step** — now explicitly requires a final text response even when `get_option_chain` returns a partial-unavailable sentinel. Previously the agent could exit with only tool calls after a fetch failure.
- **Harness settle grace** — `tests/harness/manual-run.ts` applies the 30s multi-step grace to `options_screener`, `portfolio_builder`, and `compare_assets` in addition to `/analyze`, so between-step tool latency no longer truncates traces before synthesis completes.
- **GUI session runtime** — browser sessions now use Pi's shared session runtime, model registry, auth storage, and settings manager so GUI model selection, provider keys, session rename/delete, and TUI resume state stay synchronized with Pi.

### Fixed

- Local GUI brand assets now serve SVGs with `image/svg+xml`, so the OpenCandle logo renders in browsers instead of as a broken image.
- GUI markdown rendering, user/assistant typography, mobile drawer chrome, and session search now match the llmchat-inspired compact chat layout more closely.
- GUI background quote refreshes no longer append synthetic quote-refresh entries into persistent Pi session history.
- GUI writer locks now require a live PID plus a fresh heartbeat before treating another process as the active writer.
- Router preference-update normalization — an explicit non-`"inferred"` source on a `preference_updates` entry now throws an invariant-violation error instead of being silently overwritten.
- Non-primitive router slot values (arrays, plain objects) render readably in the Assumptions block (`"AAPL, MSFT"` instead of `"AAPL,MSFT"`; `{"min":60,"max":80}` instead of `"[object Object]"`).
- Structured input handling returns `{action: "handled"}` on workflow dispatch so Pi does not double-process the user turn alongside the workflow runner; general finance turns return `undefined` so the main agent still runs with the supplied context.
- Dropped medium/low-confidence preference extractions emit the observability entry even when no storage is available.

## [0.3.0] - 2026-04-20

### Added

- **Conversational provider setup** — first-run onboarding flow that discovers missing provider credentials conversationally, prompts in-chat, and degrades gracefully when keys are declined. Adds credential interceptor, degradation accumulator, provider registry, tool-tagging, and `ProviderCredentialError` handling across Alpha Vantage, FRED, Finnhub, Exa, and web search providers.
- **Exa search provider** — `exa-search` provider (API + MCP transport) for high-quality neural web search, wired into `web_search` as an upgrade path alongside DuckDuckGo/Brave.
- **Finnhub company news source** — `finnhub` provider and sentiment adapter surfacing company-specific news into the unified sentiment pipeline and `get_sentiment_summary`.
- **Web search tool** — `web_search` with DuckDuckGo/Brave cascade for general market news and context lookups.
- **Unified sentiment pipeline** — cross-source sentiment analysis aggregating Reddit, Twitter, and web signals with normalized scoring and trend tracking.

### Fixed

- Literal type for `content.type` in sentiment-trend tool.

## [0.2.0] - 2026-04-05

### Added

- **Twitter/X sentiment tool** — `get_twitter_sentiment` scores social sentiment from tweets with engagement weighting. Authenticates via Camoufox; auto-triggers login when sessions expire.
- **Addon tool registry** — third-party packages can register tools at runtime. `createTool()` validates naming and metadata. See `docs/build-a-tool.md`.
- **Three-level error recovery** — circuit breaker skips tripped providers, stale cache serves expired entries within domain windows, `withFallback()` tries alternate providers (e.g. Yahoo → AlphaVantage).
- **Bull/bear debate** — comprehensive analysis gains three adversarial debate steps producing verdicts with reversal conditions. Toggled via `OPENCANDLE_DEBATE`.
- **Agent runtime v2** — typed `WorkflowRunner` state machine, `SessionCoordinator` decomposition, structured provenance, selective memory retrieval, and workflow event logging.
- **Eval framework** — 7-layer scoring (5 deterministic + 2 LLM-judge), 18 eval cases, baseline regression detection, and timestamped run history.
- **Agent test harness** — file-based IPC for end-to-end testing. CLI subcommands (`run`, `wait`, `answer`, `trace`) let any coding agent drive OpenCandle headlessly.
- Alpha Vantage `getGlobalQuote()` and `getDailyHistory()` for fallback paths.

### Fixed

- Type errors in `session-coordinator` — `runSetup` accepts both context types; return type includes `"cancelled"`.

## [0.1.2] - 2026-04-01

### Added

- `ask_user` clarification tool — agent asks follow-ups for vague requests instead of guessing.
- Data-first response playbooks — fetches live market data before responding.

## [0.1.1] - 2026-03-30

### Changed

- Use npm trusted publishing for releases.
- Avoid duplicate publish workflow runs.

## [0.1.0] - 2026-03-30

Initial OpenCandle release.
