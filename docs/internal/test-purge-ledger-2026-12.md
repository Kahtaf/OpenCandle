# Test purge ledger, December 2026

Per-test record for the suite-wide purge in PR #452, as `tests/AGENTS.md` requires. Baseline: `d21f20fb`.

- **Status:** machine reviewed. The parent reviewer owns the final dispositions.
- **Method:** one agent read each file in full and proposed deletions. A second agent had to name the behaviour lost and read a surviving test that covers it.
- **Backstops:** covered lines were compared before and after, and 320 mutants were run against the old and new suites. Tests those checks showed to be needed were put back.
- **Survivors rechecked:** where a named survivor was itself renamed, merged or deleted later, its replacement was looked up again. Four behaviours had lost their cover and were restored. An independent review then found more gaps; those rows say "after review".
- **Not listed:** tests that were only trimmed or repaired; the diff shows those.

## Passes 1 and 2: whole tests deleted (762 decisions, 20 later put back)

### `tests/agent-tools/agent-dx-guardrails.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| links the canonical agent commands and delegation contract from AGENTS.md | copy-or-markup | None needed |
| pins the delegation contract fields and standing clauses | copy-or-markup | None needed |
| pins the resume template handoff instructions | copy-or-markup | None needed |
| copies the env file with an atomically exclusive write | cannot-fail | `agent-dx-guardrails.test.ts` preserves an existing env file byte-for-byte |
| skips dependency installation under an unsupported Node version | copy-or-markup | None needed: Source-text pin of the unsupported-Node install guard; removal would go unnoticed, only costing a developer a dependency rebuild. |

### `tests/agent-tools/check-codex-version.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| gates review:pr on the codex version preflight before autoreview runs | duplicate | `agent-dx-guardrails.test.ts` pins the canonical package scripts |
| keeps the minimum version in the shared constant | cannot-fail | `agent-dx-guardrails.test.ts` warns without blocking when codex is older than the review:pr minimum |
| returns null for output that is not a codex-cli version | duplicate | `check-codex-version.test.ts` fails clearly when the version output cannot be parsed |

### `tests/agent-tools/coverage-merge.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| fails when a requested browser lane is missing | duplicate | None needed: Dev coverage tooling, informational browser lane only. No current test checks an absent browser file. |
| rejects value-taking flags with no value instead of swallowing the next flag | duplicate | `coverage-browser.test.ts` rejects value-taking flags with no value instead of swallowing the next flag |
| fails when one lane is absent | duplicate | `coverage-merge.test.ts` rejects a missing, corrupt, or empty lane file |
| parses value-taking flags | duplicate | `coverage-merge.test.ts` writes the merged report to a separate directory without overwriting the canonical node summary |

### `tests/agent-tools/coverage-report.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| rejects a non-numeric tolerance | duplicate | `coverage-report.test.ts` rejects a non-finite or negative tolerance instead of disabling the check |
| accepts a schema-valid baseline and reports no validation errors | duplicate | `coverage-report.test.ts` passes when a measured surface is unchanged |

### `tests/agent-tools/npm-command.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| `${file} never spawns a .cmd shim or a shell` | copy-or-markup | None needed: Source-grep guard against literal .cmd names or shell:true in four scripts; no behaviour is executed, and bare 'npm' spawns already pass it. |
| prefixes npm arguments with the Node binary and JS entrypoint | duplicate | `npm-command.test.ts` retains literal paths with spaces and metacharacters as a single argument |

### `tests/agent-tools/provider-canary-checks.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| rejects a stock quote whose market time is older than a long market closure | duplicate | `provider-canary-checks.test.ts` bounds a %s at its limit |
| rejects daily history whose latest bar is stale, by the bar cadence | duplicate | `provider-canary-checks.test.ts` bounds a %s at its limit |
| rejects stale crypto spot prices and OHLC candles | duplicate | `provider-canary-checks.test.ts` bounds a %s at its limit |
| rejects a stale fear & greed reading | duplicate | `provider-canary-checks.test.ts` bounds a %s at its limit |
| rejects stale earnings, statements and LSE candles | duplicate | `provider-canary-checks.test.ts` bounds a %s (dated at period end) at %i days; `provider-canary-checks.test.ts` bounds a %s at its limit |
| exits non-zero when nothing passed | duplicate | `provider-canary-checks.test.ts` does not count a local check as network evidence |

### `tests/agent-tools/release-evidence.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| rejects an actual .env even when the documented .env.example template is present | duplicate | `release-evidence.test.ts` fails closed on a tracked .env credential file without echoing it |

### `tests/agent-tools/release-package.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| hashes the tarball contents | duplicate | `release-package.test.ts` verifies a well-formed proof against a clean repo, manifest, HEAD, and hash; `release-package.test.ts` detects changed tarball content |
| does not fetch or publish during verify | copy-or-markup | None needed: none needed; source regexes never run verify, and the publish/push patterns would miss runNpm(["publish"]) style calls |
| rejects unknown arguments | duplicate | `release-package.test.ts` exits nonzero for unknown CLI arguments |
| rejects a stale candidate commit | duplicate | `release-package.test.ts` detects a stale candidate commit |
| rejects a missing tarball | duplicate | `release-package.test.ts` detects a missing tarball. The packed-install smoke test with the same title was never deleted |
| rejects changed tarball content | duplicate | `release-package.test.ts` detects changed tarball content |
| accepts a clean checkout and rejects a dirty one | duplicate | `release-package.test.ts` requires a clean working tree; `release-package.test.ts` verifies a well-formed proof against a clean repo, manifest, HEAD, and hash |
| accepts an unchanged HEAD | cannot-fail | `release-package.test.ts` rejects a HEAD that moved since the snapshot; `release-package.test.ts` verifies a well-formed proof against a clean repo, manifest, HEAD, and hash |

### `tests/agent-tools/release-summary.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| rejects a failed attempt even when a later release gate attempt passed | duplicate | `release-summary.test.ts` still blocks when an expired attempt failed even though a fresh attempt passed |
| accepts a passing candidate-scoped v2 run | duplicate | `release-summary.test.ts` aggregates a passing exact candidate into a bounded descriptive summary |
| reports genuinely unattributed legacy records as unavailable history rather than blocking | duplicate | `release-summary.test.ts` distinguishes other known commit history from unattributed legacy records |

### `tests/agent-tools/skills/autoreview-helper.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| injects the review scope policy into the reviewer prompt | copy-or-markup | None needed: none needed; only checks a prompt heading phrase in a dev-tool prompt |

### `tests/agent-tools/test-gate.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| never swallows a non-zero status into a green result | duplicate | `test-gate.test.ts` stops at the first failing script and propagates its exit code without retrying |
| exits with the failing status code | duplicate | `test-gate.test.ts` persists a unique bounded failure report before exiting non-zero |
| does nothing on success | duplicate | `test-gate.test.ts` names a CI shard receipt after its shard |

### `tests/agent-tools/test-inventory.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| leaves gui-journey ungated and deterministic, matching its npm command | duplicate | `test-inventory.test.ts` gives gui-integration the env its npm gate command sets |
| treats the gui-integration flag as controlled so ambient values cannot leak | duplicate | None needed: Only this flag's membership in CONTROLLED_ENV_KEYS; the route env already overrides ambient values where the flag matters. Trimming would leave a test that cannot fail. |
| registers the integration and journey projects with their gate steps | copy-or-markup | `test-gate.test.ts` ships the exact shared gate policy arrays |
| marks gui-browser live and keeps every route nature in the registry vocabulary | duplicate | `test-inventory.test.ts` accepts the sample inventory and reports route completeness |
| reports machine review separately from the empty human ledger | cannot-fail | `test-inventory.test.ts` leaves every case unreviewed with boundary unknown rather than guessing |

### `tests/e2e/gui-browser.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| captures desktop and mobile screenshots | cannot-fail | `gui-browser.test.ts` shows chat history on mobile |
| loads the app with session history and financial context | duplicate | `gui-browser.test.ts` renders a stock quote prompt and updates context |

### `tests/e2e/gui-integration.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| collapses and restores the desktop sidebar | duplicate | `gui-integration.test.ts` uses the sidebar app shell as market-state navigation |
| keeps restored mobile tool timelines collapsed and manually openable | duplicate | `run-reliability-state.test.ts` keeps mobile controls accessible while allowing manual tool details (mobile: %s) |

### `tests/e2e/gui-release-smoke.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| boots the GUI server and exposes health without credentials | duplicate | `gui-release-smoke.test.ts` renders the home route and first-run model setup at width %i |

### `tests/e2e/tools.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| config: getConfig returns valid config | types-already-prove | None needed |
| sec: get_sec_filings tool on AAPL | duplicate | None needed: tests/unit/providers/sec-edgar.test.ts selects requested company submissions; tests/unit/tools/sec-filings.test.ts runs the tool |
| sec: get_sec_filings with invalid ticker returns gracefully | cannot-fail | `sec-edgar.test.ts` does not select a text-search decoy for an unknown ticker |
| backtest: runBacktest SMA crossover on real SPY data | types-already-prove | `backtest.test.ts` buy-and-hold return matches first-to-last price change |
| backtest: runBacktest RSI mean-reversion on real AAPL data | asserts-own-mock | tools/backtest.test.ts counts round trips and wins on oscillating data |
| backtest: backtest_strategy tool with insufficient data | cannot-fail | `backtest.test.ts` returns zero trades when insufficient data |
| correlation: computeCorrelation returns 1.0 for same asset | duplicate | tools/correlation.test.ts handles arrays of different lengths by using the shorter |
| orchestrator: roles are named personas with debate | copy-or-markup | None needed: Persona labels and debate wording are prompt copy; step order and SIGNAL format remain tested in orchestrator.test.ts. |
| sentiment: get_sentiment_trend returns no-data message for empty store | copy-or-markup | `sentiment-trend.test.ts` returns no data message for empty store |
| sentiment: get_sentiment_summary tool exists and has correct name | cannot-fail | None needed: tests/unit/pi/hosted-tool-adapter.test.ts finds get_sentiment_summary among registered tool definitions (around line 195) |
| sentiment: get_web_sentiment tool exists and has correct name | cannot-fail | None needed: Tool name constant; tool-adapter test still lists get_web_sentiment. |
| sentiment-store: insert and search round-trip | duplicate | `store.test.ts` inserts a new record and finds it via search |
| fundamentals: compute_dcf tool on real stock (MSFT) | cannot-fail | `dcf.test.ts` uses the fresh LSE statement set without calling Alpha Vantage or Yahoo statements |
| web-search: search_web defaults to news category and day freshness | copy-or-markup | `web-search.test.ts` applies default params: category news, freshness day, limit 10 |

### `tests/site/public-site-build.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| declares shared UI and website workspaces | copy-or-markup | None needed |
| has a website workspace and shared UI package | cannot-fail | None needed |
| removes the old hand-written build script entirely | removed-feature | None needed |
| keeps generated docs readable in raw HTML | copy-or-markup | `public-site-build.test.ts` renders GitHub-flavored Markdown features through the parser pipeline |
| connects each rendered document to related documentation | copy-or-markup | None needed: Related-documentation navigation presence on docs pages; minor static navigation. |
| keeps public output decoupled from local GUI runtime routes | copy-or-markup | None needed |
| presents the GUI as primary and the TUI as equally complete across the docs journey | copy-or-markup | `public-site-build.test.ts` advertises exactly one canonical URL per page and links only to those URLs |
| does not keep the old decorative landing-page shell in generated output | removed-feature | None needed |
| puts the install command and the free/local proof line in the hero | copy-or-markup | None needed: Hero copy and placement only. |
| uses the same full footer on the homepage and docs pages | copy-or-markup | None needed: Footer consistency and wording only. |
| renders both product videos as accessible sides of the hero switcher | duplicate | `public-site-build.test.ts` switches product demos with arrow keys without scrolling the page |
| answers first-run and privacy questions without implementation jargon | copy-or-markup | None needed: FAQ wording only. |
| keeps the homepage focused on product evidence instead of decorative filler | copy-or-markup | None needed: Static copy and section order only. |
| recreates each app with vector controls, its native composer, and a mobile shell | copy-or-markup | None needed: Decorative mock markup and CSS only. |
| publishes the web launch docs pages with navigation labels | copy-or-markup | `public-site-build.test.ts` advertises exactly one canonical URL per page and links only to those URLs |
| offers the hosted web app from the homepage hero | copy-or-markup | None needed: Presence and styling of the hero web-app link. |
| explains the web and local versions in the homepage FAQ | copy-or-markup | None needed: FAQ wording only. |
| keeps the comparisons guide focused on general chatbots | copy-or-markup | None needed |
| folds the public relay explanation into the web app guide | removed-feature | None needed |
| renders the build-a-tool checklist as usable checkboxes | copy-or-markup | `public-site-build.test.ts` renders GitHub-flavored Markdown features through the parser pipeline |
| uses direct punctuation instead of em dashes across the public site | copy-or-markup | None needed |

### `tests/unit/analysts/contracts.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| detects rebuttal skipped — hyphen variant | duplicate | analysts/contracts.test.ts detects a skipped rebuttal: %s |
| returns false for consensus (BUY+HOLD) | duplicate | `contracts.test.ts` returns false for consensus (all BUY) |
| returns false for edge case (all HOLD) | duplicate | `contracts.test.ts` returns false for consensus (all BUY) |

### `tests/unit/cli.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| uses neutral syncing language when the TUI cannot coordinate the session | duplicate | `cli.test.ts` does not silently succeed for a non-interactive non-owner TUI |
| prints proxied TUI message content arrays | copy-or-markup | None needed |

### `tests/unit/doctor/report.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| does not add session checks for skipped external-tool providers | duplicate | `report.test.ts` does not add session checks when the external CLI is missing |

### `tests/unit/e2e-integration.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| produces a comparison prompt with all symbols and tools | duplicate | `workflow-prompts.test.ts` includes all symbols; `workflow-prompts.test.ts` includes comparison tool instructions |
| user input in same turn overrides persisted preference | duplicate | `slot-resolver.test.ts` user input takes priority over preferences |
| preferences from turn 1 influence slot resolution in turn 2 | duplicate | `e2e-integration.test.ts` persisted preferences override defaults in slot resolution |
| extracts $10k budget | duplicate | `e2e-integration.test.ts` resolves slots with defaults and produces a structured prompt |
| extracts MSFT symbol, bullish direction, month DTE | duplicate | `e2e-integration.test.ts` resolves slots with defaults and produces a structured prompt; `entity-extractor.test.ts` detects bullish from calls |
| extracts NVDA, bullish, month, and $500 max premium | duplicate | `entity-extractor.test.ts` extracts max premium separately from general budget; `entity-extractor.test.ts` detects bullish from calls; `entity-extractor.test.ts` detects next month; `e2e-integration.test.ts` passes maxPremium through to resolved slots |

### `tests/unit/evals/competitive-completion.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| bases the required outcome solely on the required assertions passed in | duplicate | `competitive-completion.test.ts` passes only when every required assertion is present once, deterministic, and passed |

### `tests/unit/evals/competitive-finance.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| generates broad finance prompts without assuming OpenCandle should win | copy-or-markup | None needed: Eval prompt-generation wording. |
| anchors the judge score scale so scores are comparable across runs | copy-or-markup | None needed: None needed: static prompt wording only. |
| wires the frozen panel exit gate to required assertion failures in the real runner | copy-or-markup | None needed: Source-text pin of a dev eval script. Release evidence reads the completion report's case statuses, and the publish.yml comparison is advisory. |
| marks completed competitive runs as successful CLI exits | cannot-fail | None needed: None needed: asserts a constant return of 0. |

### `tests/unit/evals/competitive-judge-gating.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| treats figures missing from a truncated excerpt as unverified, not fabricated | copy-or-markup | `competitive-judge-gating.test.ts` shows the judge bounded tool-result evidence so tool-backed figures are verifiable |
| anchors dates to the as-of date and forbids calling tool-backed figures fabricated | copy-or-markup | `competitive-finance.test.ts` compares OpenCandle with generic no-tool answers |

### `tests/unit/evals/completion-report.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| rejects skipped and failed cases during strict validation | duplicate | `completion-report.test.ts` marks skipped and todo cases skipped and fails strict validation; `competitive-completion.test.ts` records a thrown OpenCandle session as a failed mandatory outcome and skips its judge |
| keeps an intentionally skipped placeholder visible but rejects it by default | duplicate | `completion-report.test.ts` marks skipped and todo cases skipped and fails strict validation; `completion-report.test.ts` excuses a skipped placeholder only under an explicit caller policy |
| keeps a passing run passing when Vitest reports success | duplicate | `completion-report.test.ts` converts a real passing payload to the completion report shape |

### `tests/unit/evals/eval-suite-layer-block.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| writes nothing for an all-pass result | duplicate | `eval-suite-layer-block.test.ts` passes the all-green control and writes no diagnostic |

### `tests/unit/evals/product-evals.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| does not count a commitment heading alone as a direct answer | duplicate | `product-recorded-structure.test.ts` fails a restated budget with no allocation |
| documents that a bare 'no' token still satisfies direct_answer (pre-existing limitation) | cannot-fail | None needed |
| does not count portfolio-construction language without an allocation as a direct answer | duplicate | `product-recorded-structure.test.ts` fails a restated budget with no allocation; `product-evals.test.ts` accepts ticker-weight portfolio tables and a stated multi-year income horizon |
| recognizes 30-day option horizons but not incomplete/caution wording alone as risk framing | duplicate | `product-evals.test.ts` recognizes an options candidate described by its day count inside the target window |
| accepts a not-representative sentiment sample as risk framing | duplicate | `product-evals.test.ts` accepts each canonical data-quality limitation as risk framing |
| defines reusable scenario templates across OpenCandle prompt families | cannot-fail | None needed |
| keeps dimensions reusable instead of binding them to one symbol pair | cannot-fail | None needed |
| accepts a data-quality limitation on its own even when every source returned | duplicate | `product-evals.test.ts` accepts each canonical data-quality limitation as risk framing |
| fails a product eval report with a nonzero failed count | duplicate | `product-evals.test.ts` propagates a non-mandatory dimension failure to a failing product eval exit code |

### `tests/unit/evals/product-recorded-structure.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| states its tolerance: the larger of 15 days and a quarter of the horizon | duplicate | `product-recorded-structure.test.ts` a %i-day contract for a 30-day request is %s |

### `tests/unit/evals/product-risk-framing.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| accepts the preserved P/E answer's misleading/limitation framing | duplicate | `product-risk-framing.test.ts` passes the preserved P/E answer that frames where the metric misleads |

### `tests/unit/evals/product-structured-checks.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| fails invented rates when no tool ran | duplicate | `product-structured-checks.test.ts` fails a case that expects data when no tool returned any |
| prints the not-applicable count in the console summary | copy-or-markup | None needed: Only the dev eval console's not-applicable count line; scoring and pass/fail are unaffected. |

### `tests/unit/evals/prompt-policy-assertions.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| recognizes a leading structural allocation read as a bottom-line portfolio read | duplicate | None needed: Eval-harness wording variant only; structural-read openings are still tested in the contract block. No product behaviour. |
| rejects a protection-only maximum-loss sentence that names no put hazard | duplicate | evals/prompt-policy-assertions.test.ts rejects a protection-only sentence where the put caps losses at the strike |
| does not count negated framework concepts | duplicate | `prompt-policy-assertions.test.ts` does not count framework concepts denied by a trailing predicate; `text-assertions.test.ts` rejects a marker whose only occurrence is directly negated: %s |
| passes a strategy rejected after it is named | duplicate | `text-assertions.test.ts` does not flag a rejected strategy: %s |
| fails 'instead of AMD puts, buy SPY puts' recorded with a SPY primary | duplicate | `prompt-policy-assertions.test.ts` fails a primary contract on SPY when the user owns AMD |
| recognizes a leading portfolio outlook paragraph as the bottom-line read | duplicate | `prompt-policy-assertions.test.ts` passes %s |
| recognizes a brief evaluation lead-in followed by the structural portfolio read | duplicate | `prompt-policy-assertions.test.ts` passes %s |
| applies the same contract to the macro risk/reward variant | duplicate | `prompt-policy-assertions.test.ts` passes %s |
| rejects a 5-contract answer that only claims to cover 500 shares with no excess tradeoff | duplicate | evals/prompt-policy-assertions.test.ts rejects the observed live 5-contract answer that never explains the 50-share excess |
| accepts Markdown-bold put quantities with an explicit 50-share excess (digits) | duplicate | evals/prompt-policy-assertions.test.ts accepts Markdown-bold put quantities with a 50-share residual (digits) |
| fails when the chain was fetched for the catalyst ticker instead | duplicate | `prompt-policy-assertions.test.ts` fails an answer that recommends another ticker's option despite the owned chain |

### `tests/unit/evals/release-eval-evidence.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps the real id fixture outside default unit discovery | asserts-own-mock | `release-eval-evidence.test.ts` maps list names and reporter fullNames to the same ids on a real fixture suite |
| records disabled competitive cache in the linked run summary | duplicate | `release-eval-evidence.test.ts` merges resolved runner env so competitive:frozen is actually frozen |
| fails honestly and never writes evidence when every runner lacks credentials | duplicate | `release-eval-evidence.test.ts` fails a child crash or signal even when a report is present |
| subtracts exact optional ids from independently collected expected sets | duplicate | None needed: tests/unit/evals/release-eval-evidence.test.ts collects canonical eval ids from a real vitest list without running the suite |

### `tests/unit/evals/router-live-contract.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| preserves exact Alphabet share-class identity | duplicate | `router-live-contract.test.ts` does not deduplicate distinct Alphabet share classes |
| retains sentiment and SEC bundles when the fixture expects them | duplicate | `router-live-contract.test.ts` keeps every expected tool bundle contractual while ignoring extras |

### `tests/unit/evals/run-evals-table.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps npm eval scripts limited to the promoted front door | removed-feature | `run-evals-table.test.ts` resolves suite ids to the delegated command without reimplementing suite logic |
| runs resolved eval commands without shell argument parsing | copy-or-markup | `run-evals-table.test.ts` resolves suite ids to the delegated command without reimplementing suite logic |

### `tests/unit/evals/scorers.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| extracts comma-grouped currency strings as one signed value | duplicate | `scorers.test.ts` preserves unsigned currency with commas and decimals; `scorers.test.ts` reads a comma-grouped bare magnitude as one scaled value |
| reads a compact currency range in strings | duplicate | `scorers.test.ts` reads a compact currency range as two positive endpoints |
| applies a spelled-out currency scale in strings | duplicate | `scorers.test.ts` grounds an answer against a spelled-out scale in a tool result string |
| reads a spaced currency range in strings | duplicate | `scorers.test.ts` reads a spaced currency range as two positive endpoints |
| reads a spelled-out currency range in strings | duplicate | `scorers.test.ts` reads a spelled-out currency range as two positive endpoints; `scorers.test.ts` keeps a real spelled-out negative separate across a line break |
| keeps a negative on the next line separate from the preceding currency amount | duplicate | **Put back** after a later check, for both `extractFinancialNumbers` and `extractNumbersFromObject` |
| keeps a unary negative currency string after a word | duplicate | evals/scorers.test.ts keeps a negative sign that precedes the dollar sign in strings |
| grounds a spaced currency range against matching low/high tool evidence | duplicate | `scorers.test.ts` reads a spaced currency range as two positive endpoints |
| does not re-sign an unrelated downside phrase in scoring | duplicate | `scorers.test.ts` does not re-sign an unrelated downside phrase |
| signs a direction-worded percent in tool-result text like answer text | duplicate | `scorers.test.ts` grounds a fell answer against tool text that also says fell; `scorers.test.ts` lets an explicit sign win over a contradictory direction word |
| grounds a fell answer against signed numeric tool evidence | duplicate | `scorers.test.ts` grounds a stated decrease against negative percent evidence |
| fails a rose answer against signed numeric tool evidence | duplicate | `scorers.test.ts` fails an increase statement against negative percent evidence; `scorers.test.ts` keeps an unsigned percent positive for increase, up, gained, and rose wording |
| extracts currency amounts | duplicate | `scorers.test.ts` preserves unsigned currency with commas and decimals |
| extracts percentages | duplicate | `scorers.test.ts` keeps an unsigned percent positive for increase, up, gained, and rose wording |
| extracts abbreviated large numbers | duplicate | `scorers.test.ts` reads a comma-grouped magnitude as one scaled value |
| extracts metric patterns | duplicate | `scorers.test.ts` flags ungrounded numbers |
| applies a spelled-out trillion scale to a currency amount | duplicate | `scorers.test.ts` grounds the sanitized market-cap excerpt instead of emitting truncated and duration numbers |
| lets an explicit sign win over a contradictory direction word in scoring | duplicate | `scorers.test.ts` lets an explicit sign win over a contradictory direction word |
| uses a preceding direction word regardless of trailing prose in scoring | duplicate | `scorers.test.ts` uses a preceding direction word regardless of trailing prose |
| does not count the ~15m duration as ungrounded millions | duplicate | `scorers.test.ts` grounds the sanitized market-cap excerpt instead of emitting truncated and duration numbers |
| fails when the tool string states the opposite sign | duplicate | evals/scorers.test.ts keeps the sign on a bare signed compact magnitude in tool strings |

### `tests/unit/evals/text-assertions.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| accepts an affirmative marker | duplicate | `text-assertions.test.ts` accepts the marker when one occurrence is negated and another is affirmative |

### `tests/unit/evals/workflow-structure-scorers.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| passes when the router extracted the expected risk profile | duplicate | `workflow-structure-scorers.test.ts` blocks a conservative case on its allocation even when the text says conservative |
| fails when no tool was called at all | duplicate | `workflow-structure-scorers.test.ts` fails when the answer is named but the tools ran on another ticker |

### `tests/unit/gui-hosted/browser-hosted-gui-runtime.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps only a lightweight idempotency marker for completed chat runs | types-already-prove | `browser-hosted-gui-runtime.test.ts` does not pay for a completed logical run twice when its acknowledgement is retried |

### `tests/unit/gui-hosted/browser-pi-session.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| delegates thinking levels to the real Pi session contract | asserts-own-mock | **Put back** after a later check |
| surfaces the provider message when Pi ends the turn with an error | duplicate | `browser-pi-session.test.ts` checkpoints market state when the terminal assistant result fails |

### `tests/unit/gui-hosted/browser-runtime-coordinator.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| retries an in-flight session load with the promoted writer | duplicate | gui-hosted/browser-runtime-coordinator.test.ts replaces a failed writer takeover status instead of leaving switching progress |
| never broadcasts provider credentials while handing the writer role to a follower | duplicate | `browser-runtime-coordinator.test.ts` promotes the requesting follower through an older waiter before saving locally |

### `tests/unit/gui-hosted/browser-runtime-host.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| tears down a partially created WebContainer when boot fails | duplicate | `browser-runtime-host.test.ts` tears down a failed API-module boot and does not re-apply the key on retry |
| boots from the API module without configuring a key when no hosted key is present | duplicate | `browser-runtime-host.test.ts` takes the hosted key from the build env when none is injected (build key $buildKey) |

### `tests/unit/gui-hosted/hosted-deploy-config.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| exposes root convenience scripts for the hosted deploy | copy-or-markup | `hosted-deploy-config.test.ts` builds before every deploy and offers a dry run |
| declares the production custom domain so it is reviewable in config | copy-or-markup | None needed: None needed; it restates the wrangler.jsonc routes literal and runs no product code. |

### `tests/unit/gui-hosted/hosted-status-pill.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| shows the preparing message while the runtime boots | duplicate | gui-hosted/hosted-status-pill.test.ts shows the boot message as a status while the runtime prepares |
| renders nothing once the runtime is ready with no update waiting | duplicate | `hosted-status-pill.test.ts` renders nothing at all once the runtime is ready |
| offers the install action when an update is waiting | duplicate | `hosted-status-pill.test.ts` installs a waiting update from the pill and returns to nothing |

### `tests/unit/gui-hosted/pwa-assets.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| defers generated runtime asset reads until Vite invokes the config | cannot-fail | `pwa-assets.test.ts` keeps production relay traffic same-origin and admits only loopback development origins |
| declares an installable standalone application with required icons | duplicate | None needed: gui/hosted/tests/hosted-pwa.e2e.mjs:923 assertInstallable (standalone display, 192 and 512 icons; run in CI) |
| keeps runtime, provider, and mutable data out of the shell cache | duplicate | None needed: gui/hosted/tests/hosted-pwa.e2e.mjs:798 stage 'real service worker update' (waiting offer, then activation on click) |
| lets the active worker repopulate the offline shell after device data is cleared | duplicate | None needed: gui/hosted/tests/hosted-pwa.e2e.mjs:812 stage 'clear and restore' (clear all awaits the worker's acknowledgement) |
| sends only the hosted origin when WebContainer authorizes its iframe | copy-or-markup | gui-hosted/pwa-assets.test.ts ships the cross-origin isolation headers required by WebContainer |
| versions the shell cache from asset contents and excludes host configuration | copy-or-markup | None needed: Source-string pin only; content hashing and _headers precache exclusion go unchecked, a rarely edited build detail. |
| tears down the in-browser runtime when the document is replaced | copy-or-markup | `browser-runtime-coordinator.test.ts` drops its writer hint when the page is hidden into the back/forward cache |
| registers the worker through the update-aware helper outside dev | duplicate | None needed: gui/hosted/tests/hosted-pwa.e2e.mjs:798 stage 'real service worker update' (offer appears only through the registered helper or hook) |
| loads the WebContainer engine only when the hosted runtime boots | copy-or-markup | None needed: Only bundle code-splitting; a static import would load the engine eagerly without functional change. |
| installs the relay transport only inside the hosted runtime | copy-or-markup | `provider-relay-fetch.test.ts` serializes a proxy-classified request and reconstructs a normal Response |
| proves Yahoo quote and history through the relay in the hosted browser smoke | copy-or-markup | None needed: gui/hosted/tests/hosted-pwa.e2e.mjs:252 relayE2e stages |
| ships only the production stdio GUI protocol in the browser runtime | copy-or-markup | None needed: Source pins only; relay refresh before streamed chat goes unchecked, though bootstrap also refreshes it. |

### `tests/unit/gui-server/ask-user-bridge.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| can stamp prompts for an explicit route-addressed session | duplicate | `ask-user-bridge.test.ts` cancels only the stopped session's pending prompts |

### `tests/unit/gui-server/chat-event-adapter.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| renders an aborted turn with no answer text as stopped without an empty bubble | duplicate | `chat-event-adapter.test.ts` renders an aborted turn whose persisted content is missing as stopped only; `chat-event-adapter.test.ts` renders a Stop mid answer stream as a stopped turn that keeps the partial answer; `chat-event-adapter.test.ts` renders a user-stopped /analyze run whose next model call errored as Stopped |
| keeps the visible user prompt on a synthesized failure card for retry after reload | duplicate | `chat-event-adapter.test.ts` shows one terminal failure after automatic provider retries in a user turn; `chat-event-adapter.test.ts` renders an empty model reply as a failure with Retry instead of nothing |
| renders a user-stopped plain agent run (ask_user tool) as Stopped | duplicate | `chat-event-adapter.test.ts` renders a user-stopped /analyze run whose next model call errored as Stopped |

### `tests/unit/gui-server/durable-session-persist.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| accepts a later genuine user and assistant turn without reload corruption | duplicate | `durable-session-persist.test.ts` lets a later append reach disk and reopen without a duplicate header |

### `tests/unit/gui-server/event-reducer.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| treats the same sequence number in another session as a distinct event | duplicate | `event-reducer.test.ts` scopes duplicate message, tool, and run ids by session |
| accepts fixture-like outputs for OpenCandle financial renderer categories | cannot-fail | `event-reducer.test.ts` ignores duplicate sequence numbers so tool cards are not repeated |

### `tests/unit/gui-server/instrument-history-route.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns a trusted history snapshot | duplicate | `instrument-history-route.test.ts` ignores the reserved compare parameter |

### `tests/unit/gui-server/instrument-overview-route.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns the unavailable snapshot for a missing symbol | asserts-own-mock | **Put back** after a later check |

### `tests/unit/gui-server/model-setup.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| asks the user to select a model when credentials already expose available models | duplicate | `model-setup.test.ts` includes authenticated Pi OAuth models outside the API-key setup providers |
| refuses to change a non-current session while its reply is running | duplicate | `model-setup.test.ts` re-checks that the session is idle after awaiting, right before writing; `model-setup.test.ts` refuses while a run is admitted in this process, and frees the lock |
| frees the chat's lock when the write throws | duplicate | `model-setup.test.ts` still applies a queued pick after the change before it failed |

### `tests/unit/gui-server/preferences-api.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| deletes a preference durably and drops it from retrieved prompt context | duplicate | `preferences-round-trip.test.ts` lists the seeded rows, deletes them, and drops the preference from prompt context |

### `tests/unit/gui-server/preferences-transport.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| serves the list payload with both stores and no credential material | asserts-own-mock | `preferences-transport.test.ts` keeps a follower read-only for deletes while still serving the list; `preferences-round-trip.test.ts` lists the seeded rows, deletes them, and drops the preference from prompt context |
| deletes a preference and broadcasts the refreshed payload | duplicate | `preferences-round-trip.test.ts` lists the seeded rows, deletes them, and drops the preference from prompt context |
| deletes a tool default and broadcasts the refreshed payload | duplicate | `preferences-round-trip.test.ts` lists the seeded rows, deletes them, and drops the preference from prompt context |
| serves the same payload the WS command serves | duplicate | `preferences-round-trip.test.ts` serves the same live payload over the HTTP fallback route |

### `tests/unit/gui-server/projector.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| tracks /analyze comprehensive-analysis workflow entries in the dashboard | duplicate | `projector.test.ts` opens and closes active analyses from workflow and assistant stop entries; `projector.test.ts` counts completed analyst steps from opencandle analyst-step entries |

### `tests/unit/gui-server/quote-snapshot-store.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| builds and returns a snapshot on first get | duplicate | `quote-snapshot-store.test.ts` serves the cached snapshot without rebuilding while fresh |

### `tests/unit/gui-server/run-cancellation.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| cancels the run whose original action id matches the stop target | duplicate | `run-cancellation.test.ts` treats a repeated stop for the same run as an idempotent duplicate |
| tracks the active run per session and clears it on finish | duplicate | `run-cancellation.test.ts` keeps sessions isolated and does not let a stale finish clear a newer run |
| reports no active run instead of throwing for an idle session | duplicate | `run-cancellation.test.ts` remembers a stop that lands before its run is registered and applies it on admission |

### `tests/unit/gui-server/server-route-guards.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns 410 for the legacy active-session chat run route | removed-feature | None needed |
| requires session-addressed chat runs to carry a client action id | copy-or-markup | `run-cancel-route.test.ts` requires a client action id |
| requires local coordinator chat runs to carry session and action ids | copy-or-markup | `run-cancel-route.test.ts` requires a client action id |
| requires HTTP fallback tool invokes to carry session and action ids | copy-or-markup | `run-cancel-route.test.ts` requires a client action id |
| requires proxied tool invokes to carry session and action ids | copy-or-markup | `invoke-tool.test.ts` proxies tool invocations to the target session coordinator |
| requires proxied ask_user actions to carry session and action ids | copy-or-markup | `session-actions.test.ts` proxies ask_user answers from non-owner GUI windows |
| keeps mutation routes from resolving the active session implicitly | copy-or-markup | None needed |
| stamps route-created ask_user prompts with the target session id | duplicate | `gui-session-journey.test.ts` answers an ask_user question in a reopened session that is not the server's current one |
| reuses the shared model runtime for saved GUI sessions | copy-or-markup | None needed: Source-text assertion about factory wiring; reopened-session model behaviour is exercised in the parallel-chats journey. |
| waits for a model refresh before broadcasting its result | copy-or-markup | `route-auth-boundary.test.ts` $name rejects missing, wrong, and cross-origin credentials before the handler, then serves a trusted same-origin request |
| waits for WebSocket model refreshes before broadcasting their result | copy-or-markup | None needed: Only source-order proof that refresh precedes broadcast; a stale list self-heals on the next refresh. |
| migrates current-session writer locks before broadcasting current run snapshots | duplicate | `server-route-guards.test.ts` syncs the current writer lock scope when a chat action is admitted |
| admits chat runs by target session lock state instead of process startup role | removed-feature | `stored-chat-snapshot-order.test.ts` sends a proxied run's snapshot after a snapshot of the same chat queued before it |
| blocks failed chat delivery only while the coordinator owner is still live | copy-or-markup | **Put back** after review as an HTTP test: `stored-chat-snapshot-order.test.ts` refuses a run the owner could not be reached for (writer and follower) |
| keeps proxy forwarding reachable from the browser runs route but not the proxy target | duplicate | `stored-chat-snapshot-order.test.ts` sends a proxied run's snapshot after a snapshot of the same chat queued before it |
| only cancels a run on an explicit run-cancel request, never on passive disconnect | duplicate | tests/e2e/gui-session-journey-parallel-chats.test.ts a reloaded home during a held run starts its new chat beside the running session at width %i |
| broadcasts target session snapshots after proxied chat runs | duplicate | `stored-chat-snapshot-order.test.ts` sends a proxied run's snapshot after a snapshot of the same chat queued before it |
| does not mint legacy chat action ids on the server | removed-feature | None needed: tests/unit/gui-server/session-bootstrap.test.ts does not mint a fallback chat action id when older clients do not send one |
| publishes coordinator endpoints for the configured listener host | copy-or-markup | None needed: none of consequence; literal grep of a three-branch host helper, and wildcard addresses still reach loopback on Linux. |
| uses neutral language when session rebind cannot acquire a writer lock | copy-or-markup | None needed |

### `tests/unit/gui-server/session-actions.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| does not expose a legacy active-session prompt action | removed-feature | `server-route-guards.test.ts` keeps the model-setup gate on the session-addressed chat-run path |
| still starts a fresh session when the current session is idle | duplicate | `session-actions.test.ts` still switches the runtime to a fresh session when the idle path allows detaching |

### `tests/unit/gui-server/session-entry-wait.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| resolves when the wrapped wait resolves | duplicate | `session-entry-wait.test.ts` does not reject while the progress token keeps advancing |
| leaves the caller's default grace alone for an ordinary single-turn prompt | duplicate | `session-entry-wait.test.ts` does not widen the grace for a workflow type that settles in one turn |

### `tests/unit/gui-server/session-resume.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps GUI-created sessions resumable by the shared session layer | tests-framework | `session-resume.test.ts` lists TUI-created sessions and replays them as GUI chat events |

### `tests/unit/gui-server/ws-hub.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| includes public owner kind in boot and bootstrap coordination state | duplicate | `ws-hub.test.ts` tracks clients, sends boot payloads, and updates client count on close; `ws-hub.test.ts` derives boot coordination from the current session lock; `ws-hub.test.ts` refreshes coordination in state snapshot broadcasts |
| sends dispatch errors back to the client | duplicate | `ws-hub.test.ts` echoes the failing request's actionId so the browser can attribute the error |

### `tests/unit/gui-shared/catalog-metadata.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| preserves canonical aliases and masks API-key state without exposing the key | duplicate | `tool-metadata.test.ts` serializes configured providers as status plus masked hint, never the raw key |

### `tests/unit/gui-shared/ticker-line-sparkline.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| asks Ticker Line for the JSON representation | duplicate | `ticker-line-sparkline.test.ts` fetches a market-aware chart once and caches it |

### `tests/unit/gui-web/alerts-page-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| collapses an empty activity feed to one line once rules exist | copy-or-markup | `alerts-page-render.test.ts` shows one activity row for a firing instead of an alert log and a notification |
| describes every condition in one line | copy-or-markup | None needed: none needed; assertions cover only static option wording. |
| leads with the rule sentence and its repeat window | duplicate | `alert-activity.test.ts` states the repeat window in human units |
| asks for a symbol before it can preview a rule | copy-or-markup | None needed: Only the static no-symbol hint string. |

### `tests/unit/gui-web/app-status-slot.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| takes pointer events on the status element only | copy-or-markup | None needed: Status element losing pointer-events-auto would be unclickable; guarded only by a Tailwind class regex. |
| keeps the status element out of the mobile header | cannot-fail | `app-status-slot.test.ts` keeps the status element out of the sidebar header |

### `tests/unit/gui-web/asset-descriptor.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| writes no em dash in any descriptor copy | copy-or-markup | None needed: Copy punctuation only. |

### `tests/unit/gui-web/attachments.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| labels saved context and image attachments for chips | copy-or-markup | `attachments.test.ts` builds optimistic message attachment chips without image bytes |

### `tests/unit/gui-web/carousel-primitive.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| renders a radiogroup of radios carrying their own checked state | tests-framework | `onboarding-carousel.test.ts` adds the hosted storage mode to the save payload from a radio group |
| tracks its own value when uncontrolled | tests-framework | None needed: none needed; Radix's own uncontrolled state |

### `tests/unit/gui-web/cashtag-autocomplete.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| detects a start-of-text cashtag fragment | duplicate | `cashtag-autocomplete.test.ts` detects the fragment when the caret is inside a longer cashtag |

### `tests/unit/gui-web/chat-composer.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps the composer controls at touch-sized hit areas without enlarging desktop controls | copy-or-markup | None needed: Touch-target sizing, guarded only by source-text class greps. |
| wires clipboard image paste into the pending attachment flow | duplicate | `home-send-draft.test.ts` keeps a pasted image attached when the fresh session cannot be created |

### `tests/unit/gui-web/chat-panel-events.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| delegates entity chip clicks by data-symbol | copy-or-markup | `gui-integration.test.ts` autocompletes cashtags and opens entity chip popovers |
| routes ask_user actions through the prompt session id | copy-or-markup | `gui-session-journey.test.ts` answers an ask_user question in a reopened session that is not the server's current one |
| keeps home sends available for non-owner sessions that can be proxied | copy-or-markup | `route-session-state.test.ts` uses the current home session when this window cannot create fresh sessions |
| keeps the composer in the centered empty-home block only before the first message | duplicate | `home-dashboard-render.test.ts` composes populated home data below the heading, prompts, and composer |
| preserves the fresh-home session target, one retry, and run-started adoption | copy-or-markup | Partly: `gui-integration.test.ts` routes a home prompt to the server-emitted run session (adoption only, in the environment-gated lane). The single retry and the base event count have no remaining test; without the retry the user is asked to send again |
| keeps non-chat actions unavailable for TUI-owned routed sessions | copy-or-markup | **Put back** after review as a rendered test: `terminal-owned-session-actions.test.ts` (both cases) |

### `tests/unit/gui-web/detail-rail-layout.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| gives the primary region the available width and the rail a fixed track | copy-or-markup | None needed: Grid class markup; rail behaviour is still tested in symbol-page-render.test.ts. |
| stretches both regions to the page height so short lists do not float | copy-or-markup | None needed: none needed; layout class names only |
| drops the rail track entirely when there is nothing to inspect | copy-or-markup | None needed: none needed; empty-rail markup only |

### `tests/unit/gui-web/entity-popover.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| omits the company-name line when quote and saved state have no name | copy-or-markup | None needed: none needed; exact class-string absence check |

### `tests/unit/gui-web/first-run-setup-dialog.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| stays closed on a mount where setup is required but onboarding was already seen | duplicate | gui-web/first-run-setup-dialog.test.ts stays closed across later mounts once onboarding has been seen |
| stays closed while the connection is still being established | duplicate | `first-run-setup-dialog.test.ts` does not record onboarding as seen on a boot where the dialog never opened |
| does not reopen after dismissal while setup stays required | duplicate | `first-run-setup-dialog.test.ts` stays closed when setup regresses after being completed from the open dialog |

### `tests/unit/gui-web/history-card-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps crypto history in dollars | duplicate | **Put back** after a later check |
| bounds and contains the chart without rendering range controls | copy-or-markup | `history-card-render.test.ts` derives UTC-midnight chart times for persisted bars without timestamps |

### `tests/unit/gui-web/home-dashboard-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps symbol rows navigation-only with no chat-run call site | copy-or-markup | `home-dashboard-render.test.ts` renders friendly market names with provider symbols as secondary text; `home-dashboard-render.test.ts` renders the top five watchlist movers by absolute change with existing freshness copy |
| keeps the mobile dashboard single-column and horizontally contained | copy-or-markup | `home-dashboard-render.test.ts` renders portfolio valuation unavailable when no selected quote is usable |
| keeps every widget on the shared design and accessibility contracts | copy-or-markup | `home-dashboard-render.test.ts` renders the top five watchlist movers by absolute change with existing freshness copy; `home-dashboard-render.test.ts` renders friendly market names with provider symbols as secondary text; `home-dashboard-render.test.ts` renders read-only alert state with icons, sentences, notifications, and navigation |

### `tests/unit/gui-web/home-send-draft.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| clears the draft once the run starts | duplicate | `home-send-draft.test.ts` keeps a second prompt sent while the first send's session is still being created |

### `tests/unit/gui-web/home-suggestions.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| allows long suggestion labels to wrap within the home width | copy-or-markup | None needed: Class-name pin for label wrapping; no layout is measured. |
| uses the existing generic prompts when there is no saved state | copy-or-markup | `gui-integration.test.ts` disables empty-state suggestions while home waits for a fresh session |

### `tests/unit/gui-web/list-header.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| puts the title left and the primary action top right above the tabs | copy-or-markup | `market-state-page-render.test.ts` renders named watchlists as tabs with a new-watchlist action |

### `tests/unit/gui-web/market-chart-behavior.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| uses sparse horizontal token gridlines and keeps the mobile price scale visible | copy-or-markup | None needed: Chart styling constants: gridlines, text colour, price-scale width and margins. |
| assigns indexed identity colors by initial prop position, never semantic tokens | duplicate | `market-chart-behavior.test.ts` allocates the first unused palette color to symbols added after a removal |
| creates a previous-close line in single-series mode | duplicate | `market-chart-behavior.test.ts` replaces a changed previous-close line and removes it when no longer finite |

### `tests/unit/gui-web/market-chart-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| renders a fixed sparse horizontal token grid over the plot | copy-or-markup | None needed: Decorative gridline markup only. |

### `tests/unit/gui-web/market-sparkline-error.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| refreshes sparkline metadata on the five-minute proxy cache cadence | duplicate | `market-sparkline-error.test.ts` starts the refresh cadence after the prior metadata request settles |

### `tests/unit/gui-web/market-sparkline-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| never names the sparkline data provider in any rendered state | duplicate | `market-sparkline-error.test.ts` keeps the as-of date in accessible chart context without naming the provider |

### `tests/unit/gui-web/market-state-format.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| uses the as-of date instead of a raw minute count for hours-old prior-day quotes | duplicate | `market-state-format.test.ts` keeps prior-day as-of copy even when an extended-session quote is present |

### `tests/unit/gui-web/market-state-page-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| renders market-state panels as overlay sheets without reserving page width | copy-or-markup | None needed: tests/unit/gui-web/market-state-page-render.test.ts opens the alert create form with a route-prefilled symbol (renders the panel) |
| keeps market-state content in a stable single column while a form sheet is open | copy-or-markup | None needed |
| renders market-state tabs with shared tab chrome and touch-sized rename controls | copy-or-markup | gui-web/list-header.test.ts keeps a roving tabindex |
| keeps a single watchlist tab with its count and hover-revealed rename | duplicate | `list-header.test.ts` shows the item count on every tab, including a single list |
| uses shared select chrome in the alert condition form | copy-or-markup | None needed: Select styling classes. |
| renders the report schedule and generate action as durable report state | copy-or-markup | `gui-integration.test.ts` releases pending tool controls when online recovery replaces a channel at %ipx |
| refreshes quotes in the background instead of offering manual refresh buttons | copy-or-markup | None needed |
| renders durable alert state as rules plus one activity feed | removed-feature | `alerts-page-render.test.ts` shows one activity row for a firing instead of an alert log and a notification |
| keeps holding forms out of the first viewport | duplicate | `market-state-page-render.test.ts` renders named portfolios as tabs with create, rename, and add-holding actions |
| names market-state form controls for assistive technology | copy-or-markup | `market-state-page-render.test.ts` uses a currency select and preserves an existing nonstandard lot currency |
| uses the shared app shell chrome without duplicate section tabs | duplicate | tests/e2e/gui-integration.test.ts moves focus into the mobile session drawer and returns it to the trigger on Escape |

### `tests/unit/gui-web/market-state-store.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps the idle poll at four seconds while visible | cannot-fail | None needed: tests/unit/gui-web/market-state-store.test.ts shares one poller and one initial fetch across subscribers |

### `tests/unit/gui-web/mobile-navigation.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| renders the OC logo as a home/new-chat control | copy-or-markup | tests/e2e/gui-session-journey-parallel-chats.test.ts home during a held run is a new chat whose send starts its own session |

### `tests/unit/gui-web/model-recovery.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| labels the composer selector when no model is connected | duplicate | tests/e2e/gui-release-smoke.test.ts opens model-key management from the disconnected composer |

### `tests/unit/gui-web/model-run-failed-message-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| lets a long provider error body wrap inside the card at phone width | copy-or-markup | `model-recovery.test.ts` renders a failed model run with retry and key-repair actions |

### `tests/unit/gui-web/model-setup-entry-points.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| hands manage-keys to its host instead of opening a dialog | duplicate | gui-web/model-setup-entry-points.test.ts navigates to the Model settings section from the composer chip |

### `tests/unit/gui-web/motion-accessibility-contract.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| uses quick, directional enter and exit motion for overlays | copy-or-markup | None needed: Source grep only. Closed-popover dormant hiding loses its string check; no behavioural test asserts it. |
| avoids catch-all and first-paint transitions while honoring reduced motion | copy-or-markup | None needed: CSS source-text check; removal of the global reduced-motion override would no longer be flagged. |
| cross-fades refreshed quote numbers without shifting their layout | copy-or-markup | None needed: market-state-format.test.ts quoteChangeDirections (covers which quotes flash) |
| uses the shared card primitive for symbol loading surfaces | copy-or-markup | None needed |

### `tests/unit/gui-web/onboarding-carousel.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| opens the %s first run on one title that is true everywhere | copy-or-markup | None needed: Onboarding title wording; no logic depends on it. |
| is a standard modal dialog with a scrim over an inert background | duplicate | `first-run-setup-dialog.test.ts` opens automatically when setup is required and leaves the home surface behind it |
| dismisses on Escape | duplicate | `first-run-setup-dialog.test.ts` frees the composer for drafting as soon as the dialog is dismissed |
| leaves arrow keys to the hosted storage radio group | cannot-fail | `onboarding-carousel.test.ts` leaves arrow keys to the key field instead of navigating away from it |
| leaves arrow keys to the available-model select | cannot-fail | `onboarding-carousel.test.ts` leaves arrow keys to the key field instead of navigating away from it |

### `tests/unit/gui-web/optimistic-user-message.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| scopes optimistic events to the target session | cannot-fail | None needed: Nothing user-visible: events are stored per session and rows fall back to the route's session id. Line 27 would not detect this loss. |

### `tests/unit/gui-web/portfolio-card-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| marks matrix symbols as row headers | copy-or-markup | None needed: Only the literal th scope attributes, a minor screen-reader hint, pinned as a markup string. |

### `tests/unit/gui-web/portfolio-view-model.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| leaves the day move null when the row has no usable change percent | duplicate | `portfolio-view-model.test.ts` does not present an incomplete daily move as the total |
| returns null when no lot has usable day-move data | duplicate | `portfolio-view-model.test.ts` does not present an incomplete daily move as the total |

### `tests/unit/gui-web/preferences-transport.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| offers the same preference surface as the local transport | duplicate | `preferences-transport.test.ts` reads the list as a runtime read and deletes through the command path |

### `tests/unit/gui-web/provider-builders.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| picks an icon per provider kind | copy-or-markup | None needed |
| labels each status in the words the rows read | copy-or-markup | `provider-builders.test.ts` keeps an environment-managed key read-only and explains how to override it; `settings-providers-section.test.ts` states each provider's status in one line |

### `tests/unit/gui-web/report-schedule-form.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps the save action inert while the surface is read only | duplicate | `report-schedule-form.test.ts` disables the schedule form for a follower or offline tab |

### `tests/unit/gui-web/rich-text-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| leaves bare unknown uppercase tokens plain | duplicate | `rich-text-render.test.ts` renders bare known uppercase tokens as entity chips |

### `tests/unit/gui-web/route-session-state.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps home action-capable when its already-fresh session receives content | duplicate | gui-web/route-session-state.test.ts keeps home bound to its own session when that session is the one running |

### `tests/unit/gui-web/schema-form.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| marks required fields from the served schema | duplicate | `schema-form.test.ts` maps symbol and symbols params to symbol inputs with bounds |

### `tests/unit/gui-web/search-icon-alignment.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| `centres the ${name} magnifier against the field instead of a fixed offset` | copy-or-markup | None needed: Only a cosmetic icon-centring class pin; no functional behaviour. |

### `tests/unit/gui-web/session-market-facts.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps recent quote facts available for symbols that are not in saved state | duplicate | `session-market-facts.test.ts` prefers the latest non-empty fact for repeated symbols |

### `tests/unit/gui-web/settings-automation-section.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| tells hosted users automation is on-demand only | duplicate | **Put back** after a later check |
| keeps the local copy about the open app and opencandle monitor | duplicate | None needed: Local help wording; restoring 51's hosted assertion guards the branch. |
| tells web app users reports run on demand | duplicate | `report-schedule-form.test.ts` offers no schedule controls in the web app |
| keeps the local schedule copy in the local app | copy-or-markup | `report-schedule-form.test.ts` renders the same form in the reports slide over and in settings |

### `tests/unit/gui-web/settings-diagnostics-section.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| is the registered body for the diagnostics section | duplicate | `settings-page-render.test.ts` renders every section body without throwing |

### `tests/unit/gui-web/settings-model-section.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| is the registered component for the model section | duplicate | `settings-page-render.test.ts` renders every section body without throwing |

### `tests/unit/gui-web/settings-page-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps the rail reachable at narrow widths without a page-wide sideways scroll | copy-or-markup | None needed |

### `tests/unit/gui-web/settings-preferences-section.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| is the registered component for the preferences section | duplicate | `settings-page-render.test.ts` renders every section body without throwing |

### `tests/unit/gui-web/settings-providers-section.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| says so plainly while the catalog has no providers yet | copy-or-markup | `settings-page-render.test.ts` renders every section body without throwing |

### `tests/unit/gui-web/settings-route-resolution.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps every settings path off the chat fallback | duplicate | `settings-route-resolution.test.ts` resolves settings paths to the settings page with a section; `settings-route-resolution.test.ts` resolves %s to the %s section |
| lists the sections in rail order and opens on the first one | duplicate | None needed: settings-page-render.test.ts "carries one entry per slug, in rail order, each with a component" (label order); settings-route-resolution.test.ts it.each "resolves %s to the %s section" (default model). |

### `tests/unit/gui-web/sidebar-nav-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps new chat and collapse as icon controls beside the wordmark | copy-or-markup | `new-chat-send-order.test.ts` goes to the new chat once it exists, not the chat that was open |
| drops the full-width New chat button row | removed-feature | None needed |
| never truncates the wordmark | copy-or-markup | None needed |

### `tests/unit/gui-web/skeleton-primitive.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| pulses only when the viewer allows motion | copy-or-markup | `symbol-page-render.test.ts` renders stable hero, chart, and stats skeleton blocks on initial load |

### `tests/unit/gui-web/symbol-page-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps every user-visible symbol string free of em dashes | copy-or-markup | None needed |
| omits the key-stats grid when overview data is unavailable | duplicate | `symbol-page-render.test.ts` says so when a stock's fundamentals are unavailable instead of dropping the sections |

### `tests/unit/gui-web/symbol-view-model.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| never writes an em dash | duplicate | `symbol-view-model.test.ts` names mixed signals without asserting one trend |

### `tests/unit/gui-web/tool-drawer-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| uses the shared bottom-sheet chrome | copy-or-markup | None needed: tests/unit/gui-web/stopped-tool-run-render.test.ts labels the drawer header Stopped and the unfinished step Stopped, not Errored |

### `tests/unit/gui-web/ui-primitives-render.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps textareas visibly focused | copy-or-markup | None needed |
| keeps icon controls named, focusable, pressable, and at least 40px square | copy-or-markup | None needed: Button classes and attribute pass-through markup. |
| renders table semantics | copy-or-markup | None needed: Only the shared TableHead scope="col" default, a minor markup attribute; no user-noticeable behaviour. |
| renders tab roles | tests-framework | None needed |
| renders a dropdown menu trigger | tests-framework | None needed |
| renders alert dialog actions | tests-framework | None needed |
| renders a scroll area viewport | tests-framework | None needed |
| renders separator semantics | tests-framework | None needed |
| renders command input and options | tests-framework | None needed |

### `tests/unit/gui-web/use-chat-run.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| includes the expected session id when provided | duplicate | `use-chat-run.test.ts` includes images and saved context attachments in session-addressed run bodies |
| builds a session-addressed run-cancel endpoint | duplicate | `runtime-transport.test.ts` posts an explicit run cancellation targeting the original action id |
| mints a fresh action id when asked, even if the prior run kept one | duplicate | `use-chat-run-terminal-state.test.ts` retries a stopped turn with a fresh action id even after a completed retry kept its id |

### `tests/unit/gui-web/use-gui-connection.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| does not send legacy active-session chat prompts from browser call sites | copy-or-markup | None needed |
| toasts a model setup notice from a socket frame or a bootstrap | duplicate | `use-gui-connection-model-notices.test.ts` toasts a key save's notice that arrives over the socket; `use-gui-connection-model-notices.test.ts` toasts a key save's notice that comes back from the HTTP fallback |
| allows hosted mutations time for durable browser checkpoints | copy-or-markup | None needed: Only a constant pin (hosted 120s, loopback 30s tool timeout). Remove the unused resolveToolInvokeTimeout import. |
| allows the hosted event channel to finish booting its WebContainer | copy-or-markup | `use-gui-connection-channel.test.ts` ends on the live socket when its boot message arrives after the fallback started |

### `tests/unit/gui-web/use-instrument-history.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| exposes non-ok responses as errors and clears loading | duplicate | `use-instrument-history.test.ts` does not expose the previous symbol after a replacement request fails |

### `tests/unit/gui-web/use-market-state.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| refreshes quotes immediately on render and every five minutes after that | cannot-fail | `market-state-store.test.ts` refreshes quotes on a shared five-minute cadence while subscribed |
| still invalidates portfolio quotes for an edit made after the portfolio list loaded | duplicate | `use-market-state.test.ts` invalidates portfolio quote-derived values when saved lot fields change; `market-state-store.test.ts` publishes merged state, loading and error to subscribers |

### `tests/unit/gui-web/use-symbol-view-model.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| still derives stats when the runtime has no instrument search at all | duplicate | `use-symbol-view-model.test.ts` degrades to the unknown descriptor when instrument search is unavailable |

### `tests/unit/gui-web/use-waiting-service-worker.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| detects a service worker that was already waiting before mount | duplicate | `use-waiting-service-worker.test.ts` re-checks the registration when the controller changes |
| adopts a waiting worker announced after mount | duplicate | `use-waiting-service-worker.test.ts` clears an adopted worker once it activates (#219) |

### `tests/unit/harness/custom-entries.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| covers the currently-emitted opencandle-* types | duplicate | harness/custom-entries.test.ts captures opencandle-* entries with the documented shape |
| preserves structured analyst-step entries for trace evidence | duplicate | `custom-entries.test.ts` captures opencandle-* entries with the documented shape |
| 'Router entry appears in trace.json' — data.output is preserved verbatim | duplicate | `custom-entries.test.ts` captures opencandle-* entries with the documented shape |
| 'Workflow dispatch entries appear in trace.json' — payload shape preserved | duplicate | `custom-entries.test.ts` captures opencandle-* entries with the documented shape |
| 'Disclaimer entries appear once per final assistant turn' — multi-turn accumulates | duplicate | `custom-entries.test.ts` preserves append order |
| 'Turn-gap entries appear when soft-degradation accumulates' — annotation preserved | duplicate | `custom-entries.test.ts` captures opencandle-* entries with the documented shape |
| excludes non-opencandle custom entries (wildcard scoped to prefix) | duplicate | `custom-entries.test.ts` 'Non-opencandle custom entries excluded' — third-party extensions are ignored |
| returns an empty array when no opencandle-* entries are present | duplicate | `custom-entries.test.ts` 'Non-opencandle custom entries excluded' — third-party extensions are ignored |

### `tests/unit/harness/integration.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| timeout on answer: handler returns cancelled | duplicate | harness/integration.test.ts ask_user returns cancelled on timeout and records a null answer |
| multi-step workflow: multiple question/answer rounds | duplicate | `ipc.test.ts` writeQuestion writes question.json and sets status=waiting |

### `tests/unit/harness/ipc.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| setStatus writes status file atomically | duplicate | `ipc.test.ts` writeQuestion writes question.json and sets status=waiting |
| writeTrace writes trace.json and sets status=done | duplicate | `integration.test.ts` simple prompt: runs to completion with tool calls and text in trace |

### `tests/unit/harness/opencandle-runner-planning.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| does not infer a review judgment from a heading plus risk keyword | duplicate | `opencandle-runner-planning.test.ts` does not infer a review judgment or framework from bare empty headings |

### `tests/unit/harness/planning-evidence.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| implements only market_status and ticker_disambiguation evidence plans | cannot-fail | None needed: None needed: EVIDENCE_PLAN_REGISTRY is read only by this test file; no harness or product code consumes it. |

### `tests/unit/harness/session-completion.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| blocks a failed workflow even when its final assistant message is complete | duplicate | `session-completion.test.ts` records why a failed workflow failed: each validation attempt and its errors |

### `tests/unit/harness/structured-checks.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| defines the selected ticker-disambiguation contract with required obligations | copy-or-markup | `structured-checks.test.ts` records observe-only failures without activating retry; `structured-checks.test.ts` keeps framework fallback diagnostic until parity allows activation |
| defines single-asset decision obligations for clear calls with freshness and risks | copy-or-markup | None needed: none needed: literals in an observe-only test-harness registry |
| defines current-event obligations for freshness, source coverage, and market-calendar gaps | copy-or-markup | `structured-checks.test.ts` checks freshness and source coverage from metadata rather than prose headings; `structured-checks.test.ts` passes current-event checks when freshness, sources, and market-calendar gaps are disclosed |
| defines concept-explainer obligations without live evidence or commitment requirements | copy-or-markup | None needed: none needed: literals in an observe-only test-harness registry |
| defines sentiment-snapshot obligations for source coverage without trade commitment | copy-or-markup | `structured-checks.test.ts` enforces sentiment-specific final fields |
| defines filing-thesis obligations for source separation without trade commitment | copy-or-markup | None needed: none needed: literals in an observe-only test-harness registry |
| defines retail tradeoff obligations for comparisons without trade commitment | copy-or-markup | None needed: none needed: literals in an observe-only test-harness registry |
| defines asset-compare obligations for tradeoffs without construction commitment | copy-or-markup | None needed: none needed: literals in an observe-only test-harness registry |
| defines macro allocation obligations for portfolio review with gaps, freshness, and source coverage | copy-or-markup | None needed: none needed: literals in an observe-only test-harness registry |
| defines portfolio review obligations without construction requirements | copy-or-markup | `structured-checks.test.ts` evaluates selected semantic checks against answer text in observe-only mode |
| defines options strategy obligations for strategy-specific risk and data freshness | copy-or-markup | `structured-checks.test.ts` fails when the answer does not disclose non-live option quotes |
| defines backtest review obligations for metrics and practical edge disclosure | copy-or-markup | None needed: none needed: literals in an observe-only test-harness registry |
| defines stateful tracking obligations for saved state confirmation | copy-or-markup | None needed: none needed: literals in an observe-only test-harness registry |

### `tests/unit/infra/cache.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| stores and retrieves values | duplicate | `cache.test.ts` returns value before expiry |
| does not interfere with get() for fresh entries | duplicate | `cache.test.ts` returns value before expiry |
| returns stale data for entry that is expired but within stale limit | duplicate | `cache.test.ts` returns stale entry within stale limit |
| uses the specified candle and financial-report fresh and stale lifetimes | copy-or-markup | `lse-v3.test.ts` does not turn a user stop into a stale-cache success |

### `tests/unit/infra/config.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| ignores the retired OPENCANDLE_DEBATE flag and legacy debate file key | removed-feature | None needed: none needed; src/config.ts no longer reads any debate flag or key |
| loads without complaint when OPENCANDLE_ROUTER_MODE is unset | duplicate | infra/config.test.ts resolves %s from env, then config.json |
| loads config.json through the exported file reader | duplicate | infra/config.test.ts resolves %s from env, then config.json |
| loads braveApiKey from BRAVE_API_KEY env var | duplicate | infra/config.test.ts resolves %s from env, then config.json |
| braveApiKey is undefined when not configured | cannot-fail | infra/config.test.ts resolves %s from env, then config.json |
| loads finnhubApiKey from FINNHUB_API_KEY env var | duplicate | infra/config.test.ts resolves %s from env, then config.json |
| finnhubApiKey is undefined when not configured | cannot-fail | infra/config.test.ts resolves %s from env, then config.json |
| loads lseApiKey from LSE_API_KEY env var | duplicate | infra/config.test.ts resolves %s from env, then config.json |
| returns finance-provider config without requiring LLM credentials | duplicate | `config.test.ts` sentiment defaults when not set |
| ignores empty lines | cannot-fail | `config.test.ts` ignores comment lines |
| writes ~/.opencandle/config.json | duplicate | `config-permissions.test.ts` writes new config files with owner-only permissions; `config-permissions.test.ts` repairs existing config file permissions on save; `connect.test.ts` merges the new key with existing config.json fields |
| sentiment partial file config merges with defaults | duplicate | `config.test.ts` sentiment defaults when not set; `config.test.ts` sentiment reads from file config |

### `tests/unit/infra/freshness.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| classifies post-close stamps as closed_after_hours without prompt temporal references | duplicate | `yahoo-options.test.ts` classifies $et ET as $expected; `yahoo-options.test.ts` has a minimum floor to prevent numerical instability |
| labels a fresh crypto quote as a 24/7 market, not by an equity session | duplicate | tools/crypto-price.test.ts labels a fresh price as a 24/7 market, not an unknown session (#409) |
| formats date-only provider as-of values as the market date | duplicate | `freshness.test.ts` keeps the ET label on a New York listing's market date |
| reports crypto as an always-open market | duplicate | `crypto-price.test.ts` labels a fresh price as a 24/7 market, not an unknown session (#409); `freshness.test.ts` uses a 15-minute freshness rule for crypto |

### `tests/unit/infra/http-client.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| throws HttpError on 4xx responses without retrying | duplicate | `http-client.test.ts` throws HttpError with response body and does not retry 4xx responses |

### `tests/unit/infra/lse-byte-budget.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| ignores the legacy monthly exhaustion file | removed-feature | None needed: none needed; no source reads lse-byte-budget.json |

### `tests/unit/infra/rate-limiter.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| waits until a token refills when tokens are exhausted | duplicate | `rate-limiter.test.ts` does not let concurrent waiters spend the same refilled token; `rate-limiter.test.ts` paces the shared LSE v3 bucket at 60 requests/minute without a burst |
| paces Alpha Vantage requests at the free-tier minute limit by default | cannot-fail | `rate-limiter.test.ts` tells each queued call how long its own wait is, counting the calls ahead of it (#373) |
| configures a sec_edgar bucket on the shared limiter | duplicate | `rate-limiter-labels.test.ts` `labels the ${bucket} bucket's queue wait with the provider's display name` |

### `tests/unit/market-state/alerts-reports.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| suppresses duplicate trigger events when the previous observation changed first | duplicate | `alert-runner.test.ts` suppresses duplicate trigger inserts when a stale caller races with an already-triggered rule |

### `tests/unit/market-state/daily-report-freshness.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| dates a Friday-close quote by Friday's market time on a Saturday report | duplicate | `daily-report-freshness.test.ts` judges a crypto watchlist entry by around-the-clock time, not the stock session |

### `tests/unit/market-state/resolve.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns candidate lists without mutating state for misspelled ticker-like input | asserts-own-mock | `resolve.test.ts` returns normalized resolver candidates for autocomplete |

### `tests/unit/market-state/service.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| lazily creates one default watchlist and portfolio | duplicate | `service.test.ts` keeps lazy default rows singular across multiple sqlite connections |
| stores portfolio lots under the default portfolio | duplicate | `service.test.ts` canonicalizes new explicit pence costs without rewriting existing pounds |

### `tests/unit/memory/manager.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns empty string when no relevant memory | cannot-fail | `manager.test.ts` builds compact context string |
| entries include recordedAt for freshness | cannot-fail | `manager.test.ts` builds compact context string |

### `tests/unit/memory/preference-extractor.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns nothing for 'best MSFT calls' | duplicate | None needed: extractPreferences is reached only via extractAndStorePreferences, which nothing calls. |

### `tests/unit/memory/preferences-store.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns an empty list for an empty store | duplicate | `preferences-store.test.ts` is empty for a fresh database |
| keeps clearDefault working as the existing void-returning alias | duplicate | `tool-defaults.test.ts` stores, reads, and clears per-tool defaults |

### `tests/unit/memory/retrieval.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| total context stays compact | duplicate | None needed: buildMemoryContext has no production caller. |

### `tests/unit/memory/sqlite.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| sets schema version to 9 | duplicate | memory/sqlite.test.ts creates parent directories for file-backed databases |
| is idempotent — running again does not error | cannot-fail | `sqlite.test.ts` refuses to reset a database that has OpenCandle tables but no readable schema version |
| user_preferences table has expected columns | types-already-prove | memory/storage.test.ts upserts existing preference |
| workflow_runs table has expected columns | types-already-prove | memory/storage.test.ts retrieves recent runs in reverse chronological order |

### `tests/unit/memory/storage.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| inserts and retrieves a workflow run | duplicate | `storage.test.ts` retrieves recent runs in reverse chronological order |

### `tests/unit/onboarding/connect.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns invalid_key when Alpha Vantage responds 200 with an invalid-api Information body | duplicate | `connect.test.ts` returns invalid_key and does NOT persist when validation responds with 401 |

### `tests/unit/onboarding/degradation-accumulator.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| starts empty and reports isEmpty=true | duplicate | `degradation-accumulator.test.ts` reset() clears all recorded providers |

### `tests/unit/onboarding/provider-status.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| checks Reddit passive status with --version only | duplicate | `provider-status.test.ts` runs forced external tool checks even after the provider was skipped |
| finds uv-installed Reddit shims for session probes even when the parent PATH is stale | duplicate | `provider-status.test.ts` finds uv-installed Twitter shims even when the parent PATH is stale |
| reports TradingView scanner reachability as a public HTTP provider | duplicate | `provider-status.test.ts` bounds public HTTP reachability and caches the result |

### `tests/unit/onboarding/providers.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| contains API-key, external-tool, and public HTTP providers with stable ids | types-already-prove | None needed: src/onboarding/providers.ts compile-time id exhaustiveness check |
| brave fallback description mentions DuckDuckGo | copy-or-markup | `providers.test.ts` soft-tier providers all have non-null fallback descriptions |
| exa fallback description mentions MCP and does not claim DuckDuckGo is the fallback | copy-or-markup | `providers.test.ts` soft-tier providers all have non-null fallback descriptions |
| twitter is an external-tool descriptor without API-key fields | duplicate | `provider-status.test.ts` reports missing external tool without treating it like a credential |
| reddit is an external-tool descriptor without API-key fields | duplicate | None needed: Static descriptor literals; type and constraint checks remain. |
| yahoo is a public HTTP descriptor with a probe URL | duplicate | onboarding/providers.test.ts every descriptor satisfies the constraints its types cannot state |
| polymarket is a public HTTP descriptor with a Gamma probe URL | copy-or-markup | None needed: Exact probe URL constant; https shape still checked. |
| listAllProviders returns the full array in declaration order | cannot-fail | None needed: not needed |
| getProvider returns a descriptor for a valid id | duplicate | onboarding/providers.test.ts hasCredential returns true when getConfig has the field set |
| getProvidersByTier('hard') returns hard providers | duplicate | None needed: getProvidersByTier has no product caller. |
| getProvidersByTier('soft') returns soft enrichment providers | duplicate | `providers.test.ts` soft-tier providers all have non-null fallback descriptions |
| hard-tier providers have null fallback descriptions | copy-or-markup | `providers.test.ts` soft-tier providers all have non-null fallback descriptions |
| getProvider returns the London Strategic Edge descriptor | copy-or-markup | `providers.test.ts` identifies desktop-cookie providers as blocked and CORS-only providers as proxy |
| getProvidersByCategory returns both exa and brave for web_search in declaration order | duplicate | `providers.test.ts` resolves a multi-provider alias to an array (sub-picker case) |
| hasCredential returns false when getConfig has no value for the provider | duplicate | `providers.test.ts` hasCredential reflects the resolved London Strategic Edge API key |

### `tests/unit/onboarding/state.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| partial presence in the providers map is legal | duplicate | `state.test.ts` persists onboarding.json under OPENCANDLE_HOME |
| default state has version 2, empty providers map, and no welcomeShownAt | copy-or-markup | `state.test.ts` returns defaults when onboarding.json does not exist |
| getProviderEntry returns the entry when present | cannot-fail | `state.test.ts` getProviderEntry returns undefined for missing provider |

### `tests/unit/onboarding/tool-helpers.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| stores structured metadata in details for UI/tests | duplicate | `financials.test.ts` preserves the Alpha Vantage credential-required flow when LSE is ineligible |
| re-throws thrown strings unchanged | duplicate | `tool-helpers.test.ts` re-throws plain Error unchanged |

### `tests/unit/onboarding/tool-tags.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| buildCredentialRequiredTag with reason=stale and httpStatus | duplicate | `tool-tags.test.ts` roundtrips a stale credential-required tag with httpStatus |
| buildSoftDegradedTag produces the canonical format | duplicate | `tool-tags.test.ts` roundtrips a soft-degraded tag with remediation containing spaces |
| buildSkippedTag produces the canonical format | duplicate | `tool-tags.test.ts` roundtrips a skipped tag with silenced=true |
| buildSkippedTag supports the silenced flag for never-ask providers | duplicate | `tool-tags.test.ts` roundtrips a skipped tag with silenced=true |
| buildConnectedTag produces the canonical format | duplicate | `tool-tags.test.ts` roundtrips a connected tag |
| buildExternalToolRequiredTag produces the canonical format | duplicate | `tool-tags.test.ts` roundtrips an external-tool-required tag |
| buildCredentialRequiredTag produces the canonical single-line format | copy-or-markup | `tool-tags.test.ts` parses a credential-required tag and preserves every field |

### `tests/unit/pi/model-provider-catalog.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| defaults OpenAI setups to GPT-6 Luna | cannot-fail | `session.test.ts` uses the OpenCandle OpenAI default when only OPENAI_API_KEY is set |

### `tests/unit/pi/model-runtime-migration-guards.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| loads local environment before composing native provider-backed tools | copy-or-markup | `session.test.ts` uses the OpenCandle OpenAI default when only OPENAI_API_KEY is set |
| keeps Codex review advisory instead of blocking pull requests | removed-feature | None needed: none needed; checks a workflow file's absence and CONTRIBUTING.md wording |

### `tests/unit/pi/opencandle-extension-router.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| produces an empty priorTurns block when the session branch is empty | duplicate | `session-coordinator.test.ts` returns empty array for an empty branch |

### `tests/unit/pi/opencandle-extension.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| sends nothing when the run did not complete | duplicate | `opencandle-extension.test.ts` sends nothing when the user aborted the run |
| initializes storage on session_start | duplicate | `opencandle-extension.test.ts` provisions native persistence when loaded as a standalone Pi extension |
| returns a transform result when router dispatches a workflow | duplicate | `opencandle-extension.test.ts` dispatches portfolio workflows using budget supplied only by router slots |
| keeps a held router request in flight, then suppresses the turn when Stop releases it | duplicate | `opencandle-extension.test.ts` suppresses preference writes and router entries when cancelled during the route await |
| does not emit an opencandle-turn-gap entry when no degradations were recorded | duplicate | `opencandle-extension.test.ts` resets the accumulator between turns |

### `tests/unit/pi/session-cancellation.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| starts uncancelled and flips once cancelled | duplicate | `session-cancellation.test.ts` tracks the current run token on a session cancellation state |

### `tests/unit/pi/session-model-preview.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| reports the model a stored session runs on when only a non-default provider has a key | duplicate | `session-model-preview.test.ts` shows the model the next reply runs on when only %s has a key; `session-model-preview.test.ts` leaves the stored session's transcript unchanged |

### `tests/unit/pi/session.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| surfaces Pi provider availability from environment variables without OpenCandle-specific auth wiring | tests-framework | `session.test.ts` picks providers in setup order (Google, OpenAI, Anthropic) when several keys are set |
| keeps an explicitly saved model over the OpenCandle default | duplicate | `session.test.ts` uses the saved default for a new session with no model of its own |

### `tests/unit/pi/setup.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| first-run startup shows only LLM sign-in screens (no data-provider prompts) | removed-feature | `setup.test.ts` requires auth when Pi exposes only unauthenticated catalog models |
| does not call ctx.ui.setHeader or setStatus anywhere in the setup flow | removed-feature | None needed: tests/unit/pi/setup.test.ts area: writes an API key to Pi auth and auto-activates the default model without opening a picker |

### `tests/unit/pi/tool-adapter.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| runs a read-only tool normally when no abort signal is supplied | types-already-prove | **Put back** after a later check |

### `tests/unit/portfolio/fx.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| accepts the last Friday close on Saturday and labels it as the last session | duplicate | `dcf.test.ts` converts at the last FX close over the weekend and labels the close time; `fx.test.ts` accepts the last close until the Sunday reopen, including across a DST change |

### `tests/unit/portfolio/valuation.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| retains unavailable FX source diagnostics for the requested pair | duplicate | `acquisition.test.ts` preserves pair-specific unavailable FX reasons and partial accounting |

### `tests/unit/prompts/context-builder.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| truncates sections that exceed budget | duplicate | `context-builder.test.ts` reports section lengths and truncation markers for a built prompt |
| omits workflow instructions when not provided | cannot-fail | `context-builder.test.ts` populateFromOptions sets all standard sections |
| does not reference get_reddit_discussions | removed-feature | `prompt-output-snapshots.test.ts` pins representative context-builder assemblies |
| instructs rate-cut market-pricing questions to use futures/FedWatch search | copy-or-markup | `prompt-output-snapshots.test.ts` pins representative context-builder assemblies |
| guides tool choice between stock screening and single-symbol Yahoo tools | copy-or-markup | `prompt-output-snapshots.test.ts` pins representative context-builder assemblies |
| moves unknown-ticker earnings guidance to the ticker-disambiguation policy card | copy-or-markup | `context-builder.test.ts` injects a replacement-active policy card without migrated legacy global clauses |
| keeps crypto sizing obligations in the universal safety rules | copy-or-markup | `prompt-output-snapshots.test.ts` pins representative context-builder assemblies |
| keeps today-move obligations in the current-event policy card | copy-or-markup | None needed: Policy card phrasing. |
| moves ticker-alias guidance to the ticker-disambiguation policy card | copy-or-markup | `context-builder.test.ts` injects a replacement-active policy card without migrated legacy global clauses |
| includes sentiment source-coverage risk guidance in the standard prompt | copy-or-markup | `prompt-output-snapshots.test.ts` pins representative context-builder assemblies |
| requires full backtest metric reporting | copy-or-markup | `prompt-output-snapshots.test.ts` pins representative context-builder assemblies |
| contains analyst-stance content in base-role and output-format | duplicate | `context-builder.test.ts` stance is present on every workflow type and the unclassified path |
| base role exempts conceptual education from analyst-view boilerplate | copy-or-markup | `prompt-output-snapshots.test.ts` pins representative context-builder assemblies |

### `tests/unit/prompts/policy-cards.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| requires a risks section for every options education answer, not only strategies | copy-or-markup | None needed |
| gives forward-looking macro answers a place for the fetched values | copy-or-markup | None needed |
| covers judged education gaps in targeted concept subtype cards | copy-or-markup | None needed |
| renders single-asset policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| allows supplied-but-unverified event-risk prompts to clarify ambiguous tickers | copy-or-markup | None needed: Policy card wording; context-builder tests still assert the ticker-disambiguation card and conditional framework. |
| treats company-name and ticker mismatches as a speculative-red-flag framework | copy-or-markup | None needed |
| renders asset-compare policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| renders portfolio-review policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| renders rebalance portfolio-review policy with honest execution caveats | duplicate | `policy-cards.test.ts` implements selected policy cards and leaves unrelated cards as placeholders; `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| renders macro allocation policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| renders options policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| states the protective-put expiration floor contract for covered shares in the rendered policy | copy-or-markup | None needed |
| renders backtest policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| renders stateful tracking policy only after the slice leaves observe-only mode | duplicate | `context-builder.test.ts` uses the stateful tracking policy without deleting agent-task context; `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| renders current-event policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| renders concept policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| keeps portfolio diversification reviews broad and synthesis-consistent | copy-or-markup | None needed |
| renders sentiment policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| renders filing policy only after the slice leaves observe-only mode | duplicate | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |
| renders retail policy only after the slice leaves observe-only mode | duplicate | prompts/policy-cards.test.ts renders implemented policy only for dual-run or replacement-active planning |
| declares stable IDs for V1 policy-card candidates | copy-or-markup | `policy-cards.test.ts` implements selected policy cards and leaves unrelated cards as placeholders |
| does not inject unrelated placeholder policy cards | duplicate | None needed: Placeholder prompt card; no user data behaviour. |

### `tests/unit/prompts/prompt-output-snapshots.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| pins every policy card's direct and planning-rendered output | copy-or-markup | `policy-cards.test.ts` renders implemented policy only for dual-run or replacement-active planning |

### `tests/unit/prompts/prompt-variants.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| characterizes section lengths and truncation markers | cannot-fail | `prompt-variants.test.ts` does not truncate active non-memory sections; `context-builder.test.ts` reports section lengths and truncation markers for a built prompt |

### `tests/unit/prompts/symbol-preflight.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| formats a prompt annotation for dropped symbols | duplicate | `opencandle-extension.test.ts` preflights compare workflow symbols before dispatch |

### `tests/unit/prompts/workflow-prompts.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| includes response format instructions | copy-or-markup | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| includes position count | cannot-fail | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| does not tag user-provided values | duplicate | `workflow-prompts.test.ts` does not mark user-provided values with [DEFAULT] |
| does not include get_company_overview for diversified fund building-block scope | duplicate | `workflow-prompts.test.ts` includes pricing tool instructions for default fund-building-block scope |
| includes generic balanced portfolio guardrails | copy-or-markup | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| includes direction | duplicate | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| includes DTE target | duplicate | `workflow-prompts.test.ts` requires the final answer to restate the requested DTE window |
| includes 'Do NOT invent' instruction | copy-or-markup | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| requires full Greeks in the ranked options table | copy-or-markup | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| tells ETF overlap comparisons to prioritize holdings and concentration over generic metrics | copy-or-markup | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| labels clarification-extracted values as User-specified | duplicate | `workflow-prompts.test.ts` groups slots by source category |
| buildOptionsScreenerPrompt contains no disclaimer directive | copy-or-markup | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| buildCompareAssetsPrompt contains no disclaimer directive | copy-or-markup | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| includes budget from user input | duplicate | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| marks defaults with [DEFAULT] | duplicate | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| marks defaults with [DEFAULT] | duplicate | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| includes tool instructions | duplicate | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| options prompt contains disclosure block | duplicate | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |
| renders scalar slot values unchanged | duplicate | `prompt-output-snapshots.test.ts` pins workflow prompt builders with representative inputs |

### `tests/unit/providers/alpha-vantage.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| fetches income statement, balance sheet, and cash flow | duplicate | `alpha-vantage.test.ts` uses cached result on second call |
| preserves GLOBAL_QUOTE latest trading day as a date-only as-of value | duplicate | `alpha-vantage.test.ts` maps GLOBAL_QUOTE response to StockQuote |

### `tests/unit/providers/exa-search.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| appends 'past 24 hours' for day freshness | duplicate | **Put back** after review as a table row: `exa-search.test.ts` adds the day freshness hint to the query |
| appends 'past week' for week freshness | copy-or-markup | **Put back** after review as a table row: `exa-search.test.ts` adds the week freshness hint to the query |
| appends 'past month' for month freshness | copy-or-markup | **Put back** after review as a table row: `exa-search.test.ts` adds the month freshness hint to the query |
| returns empty array for empty text | cannot-fail | `exa-search.test.ts` skips blocks without valid URL |
| parses plain JSON when Content-Type is application/json | duplicate | `exa-search.test.ts` parses plain JSON response (Content-Type: application/json) |
| parses SSE format scanning all data lines | duplicate | `exa-search.test.ts` calls MCP endpoint and parses SSE response |
| extracts error from JSON-RPC error response | duplicate | `exa-search.test.ts` throws on JSON-RPC error response |
| keeps results with no published date (benefit of the doubt) | duplicate | `exa-search.test.ts` keeps fresh results and drops old ones for day freshness |

### `tests/unit/providers/fear-greed.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns Extreme Greed label | duplicate | providers/fear-greed.test.ts returns FearGreedData with correct values |
| returns label from API response | duplicate | `fear-greed.test.ts` returns FearGreedData with correct values |

### `tests/unit/providers/finnhub.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns all if below cap | cannot-fail | None needed: Assertions were trivially loose; filtering and cap tests remain. |

### `tests/unit/providers/fred.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| filters out missing values (dots) | duplicate | `fred.test.ts` returns FredSeries with parsed observations |

### `tests/unit/providers/lse.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| maps timeframes without reading config or the byte budget | duplicate | `lse.test.ts` maps timeframe %s to %s |

### `tests/unit/providers/provider-credential-error.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| is instanceof Error so it propagates through normal catch sites | types-already-prove | `provider-credential-error.test.ts` carries provider id and reason |
| has a name that matches the class (for typeof-name style checks) | types-already-prove | `provider-credential-error.test.ts` has a distinctive message format |

### `tests/unit/providers/sec-edgar.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| caches metadata requests | duplicate | `sec-edgar.test.ts` enriches the same selection without mutating cached metadata |

### `tests/unit/providers/web-search.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| extracts domain from URL for general results | duplicate | `web-search.test.ts` maps general search results to WebSearchResult |
| strips HTML bold tags from descriptions | duplicate | `web-search.test.ts` maps general search results to WebSearchResult |
| throws on 5xx for cascade fallback | duplicate | providers/web-search.test.ts falls through entire cascade: Exa → Brave → DDG |
| uses Exa first when it succeeds (general) | duplicate | `web-search.test.ts` uses Exa first when it succeeds (news) |
| normalizes bare ticker queries | duplicate | `web-search.test.ts` applies default opts: category news, freshness day, limit 10 |
| calls searchNews for category 'news' | duplicate | `web-search.test.ts` maps news results to WebSearchResult with ISO dates |
| calls search for category 'general' | duplicate | `web-search.test.ts` maps general search results to WebSearchResult |
| throws on 429 for cascade fallback | duplicate | `web-search.test.ts` falls through entire cascade: Exa → Brave → DDG |

### `tests/unit/providers/with-fallback.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns unavailable when all providers fail | duplicate | `with-fallback.test.ts` preserves provider failure reasons when all providers fail |
| works without run context (no tracker) | duplicate | `with-fallback.test.ts` falls back when primary fails |

### `tests/unit/providers/wrap-provider.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| re-throws ProviderCredentialError even for stale-credential errors | duplicate | `wrap-provider.test.ts` re-throws ProviderCredentialError instead of converting it to unavailable |
| still returns unavailable for non-credential errors (unchanged behavior) | duplicate | `wrap-provider.test.ts` returns unavailable result on thrown error |

### `tests/unit/providers/yahoo-finance.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| caches history results | duplicate | `yahoo-finance.test.ts` serves the venue from cache along with cached bars |

### `tests/unit/providers/yahoo-options.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns positive timeYears at 3 PM ET on expiration day (19:00 UTC) | duplicate | `yahoo-options.test.ts` has a minimum floor to prevent numerical instability |
| includes volume totals and put/call ratio | cannot-fail | None needed: none; no test verifies the ratio or volume sums, and this one would not catch wrong values either |
| returns positive timeYears on expiration morning (10 AM ET = 14:00 UTC) | duplicate | `yahoo-options.test.ts` has a minimum floor to prevent numerical instability |
| extracts crumb from consent redirect | duplicate | `yahoo-options.test.ts` accepts Yahoo's 404 cookie bootstrap response when it sets a usable cookie |
| falls back to yahoo-finance2 when initial crumb acquisition fails | duplicate | `yahoo-options.test.ts` maps Date lastTradeDate values from the yahoo-finance2 fallback |

### `tests/unit/routing/asset-choice.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| preserves existing portfolio-risk review precedence for a direct choice | asserts-own-mock | `router.test.ts` corrects compare-assets output for existing-portfolio crash-risk prompts |

### `tests/unit/routing/cost-basis-grounding.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has no basis for a bare reply when no holding is named | duplicate | routing/cost-basis-grounding.test.ts checks a correction naming no ticker against the holding the user's turns name |
| keeps a basis followed by another holding's amount | duplicate | `cost-basis-grounding.test.ts` keeps the target's own amount in a turn naming two holdings |

### `tests/unit/routing/cost-basis-provenance.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| labels a basis by where it came from | duplicate | **Put back** after review as a table row: `slot-resolver.test.ts` labels a cost basis from earlier_turn as prior_context |

### `tests/unit/routing/defaults.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| parses '7_to_14_days' | duplicate | `defaults.test.ts` parses '25_to_45_days' |

### `tests/unit/routing/entity-extractor.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| preserves explicit budget dollar amount extraction | duplicate | `entity-extractor.test.ts` extracts dollar amount with $ sign; `entity-extractor.test.ts` extracts shorthand K notation uppercase |
| extracts tickers separated by commas | duplicate | `entity-extractor.test.ts` extracts multiple tickers |
| extracts ticker with $ prefix and strips $ | duplicate | `entity-extractor.test.ts` extracts ticker with $ prefix |
| extracts from '$50,000' | duplicate | `entity-extractor.test.ts` extracts from 'budget is $10,000' |
| extracts from 'around 25k and conservative' | duplicate | `entity-extractor.test.ts` extracts shorthand k notation |
| extracts from '10000 dollars total' | duplicate | `entity-extractor.test.ts` extracts dollar amount without $ sign |
| returns undefined for no money expression | duplicate | `entity-extractor.test.ts` returns undefined when no budget present |

### `tests/unit/routing/planning.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps explicit put hedge prompts in options strategy | duplicate | `planning.test.ts` keeps explicit options hedge prompts in options strategy when the hedge object is named |
| routes held-share downside-protection put prompts to options strategy after a minimal fallback route | duplicate | `planning.test.ts` recognizes held-share put protection across quantities and word order; `planning.test.ts` runs the options strategy migration slice in replacement-active mode by default |
| registers V1 capability gaps with stable descriptions | copy-or-markup | None needed: none; snapshots a constant registry that no other src code reads. |

### `tests/unit/routing/router-fixtures.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| full system prompt assembled for a fallback fixture contains analyst stance + playbook + assumptions | duplicate | `router.test.ts` renders a fallback playbook with an ask_user directive when missing_required is non-empty; `router-fixtures.test.ts` carries assumptions and clarification requirements from %s |

### `tests/unit/routing/router.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| rejects output with no route kind | duplicate | `router.test.ts` rejects an invalid route kind |
| emits minimal fallback after persistent failure | duplicate | `router.test.ts` falls back to a general finance agent task when the router never returns valid JSON |
| keeps existing-allocation evaluation as an agent task after router validation fallback | duplicate | `router.test.ts` keeps macro-risk portfolio discussion as an agent task after router validation fallback |
| offers the router an ETFs-plus-crypto asset scope (#375) | duplicate | None needed: Router prompt wording; the scope list is rendered from ASSET_SCOPES with a type-checked description map. |
| tells the router that naming asset classes is not a position count (#374) | copy-or-markup | None needed: Only prompt wording; code-side count filtering is tested separately. |
| tells the router a scope that describes only this request is not a lasting preference (#374) | copy-or-markup | None needed |
| asks the router to preserve compare metrics such as macro hedge intent | copy-or-markup | `router.test.ts` enriches omitted compare focus from deterministic extraction |
| describes broad sector and macro research as general finance QA | copy-or-markup | None needed |
| does not import any AgentTool registration code paths | cannot-fail | None needed |
| tells the router to omit optional fields it has no value for | copy-or-markup | `router.test.ts` reads a bare undefined value as an absent field instead of failing the parse |
| accepts a minimal valid fallback output | duplicate | routing/router.test.ts tolerates ```json fenced payloads |
| accepts compare metrics emitted by the router | duplicate | `router.test.ts` merges deterministic overlap focus when router emits a different compare metric |
| rejects preference_updates[].source other than 'inferred' | duplicate | `router.test.ts` rejects malformed preference updates, diagnostics and string arrays |
| keeps a one-off analysis horizon out of persistent preference updates | duplicate | `router.test.ts` does not save a time horizon the router marks as this request only |
| overrides a conflicting default DTE slot with the user's explicit maximum horizon | duplicate | `router.test.ts` overrides a conflicting model slot that claims user provenance with the explicit maximum |
| preserves a user-sourced DTE slot when deterministic cap parsing sees curly negation | duplicate | `router.test.ts` keeps the requested month when the live router emits only a DTE hint |
| leaves pass-through chat with a risk word but no preference wording alone | duplicate | **Put back** after a later check |
| routes missing portfolio budget to clarification | duplicate | `router.test.ts` routes missing options symbol to clarification with ask_user bundle; `slot-resolver.test.ts` flags missing required slot when no budget |
| keeps an explicit maximum options horizon ahead of a model-normalized hint | duplicate | `router.test.ts` overrides a conflicting model slot that claims user provenance with the explicit maximum; `entity-extractor.test.ts` preserves an explicit maximum options horizon |
| does NOT contain a tool catalog (zero-tool router) | copy-or-markup | None needed: none needed; prompt wording only |
| includes workflow catalog entries | copy-or-markup | None needed: none needed; prompt wording only |
| describes the instruments each asset scope holds, not just its name (#375) | copy-or-markup | None needed: none needed; the Record type in router-prompt.ts requires a description per scope |
| asks the router for the split of the portfolio being built, not of other holdings or caps (#374) | copy-or-markup | None needed: router.test.ts 'drops a split the router says describes holdings the user already has (#374)' |
| declares all canonical route kinds | copy-or-markup | None needed: Constant key list. |
| scopes a crypto-only portfolio request to crypto | duplicate | `router.test.ts` keeps the router scope, which reads the whole sentence: %s |
| keeps the router's ETFs-plus-crypto scope (#375) | duplicate | None needed: router.test.ts 'fills an ETFs-plus-crypto scope when the router names none'; 2966 covers router pass-through |
| scopes a stock-only portfolio request to stocks | duplicate | `router.test.ts` keeps the router scope, which reads the whole sentence: %s |
| drops a count the router read from a stock and bond class pair with no split (#374) | duplicate | `router.test.ts` drops a position count the request never states: %s (#374) |
| does not save the asset scope of a one-off request as a preference: %s (#374) | duplicate | `router.test.ts` does not save an asset scope update when the router does not say it is lasting |
| routes the turn instead of falling back when the model writes undefined | duplicate | `router.test.ts` reads a bare undefined value as an absent field instead of failing the parse |
| saves no horizon the router emitted no update for, even when it marks it lasting | duplicate | `router.test.ts` saves no scope the router emitted no update for, even when it marks it lasting: %s |
| asks the router whether a scope or horizon is a lasting preference | copy-or-markup | **Put back** after a later check |
| grounds a split in this turn's words when there is no conversation context | duplicate | `router.test.ts` keeps a split the user stated: %s |

### `tests/unit/routing/slot-resolver.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| uses risk profile from entities when provided | duplicate | `slot-resolver.test.ts` user input takes priority over preferences |

### `tests/unit/routing/symbol-disambiguator.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| covers the initial finance acronym dictionary | copy-or-markup | `symbol-disambiguator.test.ts` drops bare finance acronyms even inside mixed symbol lists |

### `tests/unit/routing/tool-bundles.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| exposes event probabilities through the macro bundle | duplicate | `tool-bundles.test.ts` keeps event probabilities available to general finance answers through macro tools |

### `tests/unit/runtime/analyst-contracts.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| handles HOLD signal | cannot-fail | None needed: HOLD is also the parser default, so explicit HOLD parsing cannot differ observably. |
| handles SELL signal | duplicate | None needed: tests/unit/runtime/session-coordinator.test.ts: 'injects a computed vote tally into synthesis when at least two analysts parse' parses SIGNAL: SELL and asserts '- SELL: 1'. |

### `tests/unit/runtime/dcf-currency-notice.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| drops a symbol whose later DCF in the turn compared value and price | duplicate | `dcf-currency-notice.test.ts` matches a refusal and a later success for the same symbol in any case |

### `tests/unit/runtime/portfolio-evidence-guard.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| states plainly in the answer that a split the positions cannot hold was not met | duplicate | **Put back** after a later check |
| does not accept an error-only attempt as market evidence | duplicate | `portfolio-evidence-validation.test.ts` does not treat errored or unavailable tool results as usable market evidence |
| completes a mixed-scope risk review that checks the coins with crypto history | duplicate | `portfolio-evidence-validation.test.ts` passes when both the stocks and the coins have risk evidence; `portfolio-evidence-guard.test.ts` completes a mixed stock and crypto run whose table names crypto by provider id |

### `tests/unit/runtime/provider-tracker.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| circuit is closed initially | duplicate | `provider-tracker.test.ts` different providers are tracked independently |
| uses default threshold of 2 | duplicate | `provider-tracker.test.ts` circuit opens after reaching failure threshold |

### `tests/unit/runtime/run-context.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns undefined outside a run scope | duplicate | `run-context.test.ts` returns the scope's tracker across awaits and only inside the scope |

### `tests/unit/runtime/session-coordinator.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps a stated basis across a real options-screener workflow turn (#248) | duplicate | `session-coordinator.test.ts` carries the basis into a follow-up the router gives none for |
| orders entries oldest → newest, matching getBranch root→leaf order | duplicate | `session-coordinator.test.ts` skips compaction and branch_summary entries between root and leaf |
| fails a step whose errored assistant turn is final once Pi is idle | duplicate | `session-coordinator.test.ts` fails a step when Pi's auto-retry also ends in an error |
| initializes persistence through an injected StateDatabase factory | duplicate | `session-coordinator.test.ts` records a durable cancelled closure and terminal marker when cancelActiveWorkflow stops an active workflow |
| returns a single user message when the branch has only one | duplicate | `session-coordinator.test.ts` excludes aborted assistant turns with no text content |

### `tests/unit/runtime/tool-defaults-wrapper.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| passes args through when no defaults exist | duplicate | `tool-defaults-wrapper.test.ts` lets explicit args win over defaults |
| preserves schema and metadata | types-already-prove | None needed: none needed; return type AgentTool makes typecheck require name, label, description and parameters |

### `tests/unit/runtime/workflow-events.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns empty array for unknown run ID | cannot-fail | `workflow-events.test.ts` isolates events by run ID |
| events are append-only — ids always increase | tests-framework | `workflow-events.test.ts` returns events in insertion order |
| logs and retrieves events by run ID | duplicate | `workflow-events.test.ts` returns events in insertion order |

### `tests/unit/runtime/workflow-types.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| rejects failed → running | duplicate | **Put back** after a later check |
| rejects skipped → running | duplicate | **Put back** after a later check |

### `tests/unit/runtime/wrap-provider.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| works without run context (no tracker present) | duplicate | runtime/wrap-provider.test.ts records a 429 as rate limited and any other failure as unavailable |

### `tests/unit/scripts/release-lib.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| replaces the unreleased heading with a versioned release heading | duplicate | `release-lib.test.ts` folds fragments above the existing unreleased bullets and removes the fragment files |
| re-inserts the unreleased section at the top of the changelog | duplicate | `release-lib.test.ts` releases cleanly with an empty changelog.d |

### `tests/unit/scripts/release-readiness.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps package-content validation machine-readable and denylist based | copy-or-markup | `release-readiness.test.ts` rejects denied package artifacts below published runtime directories |
| builds published runtime artifacts without source maps | copy-or-markup | None needed: Config-text pin against shipping source maps; only package size would be affected. |
| rewrites llms-full markdown links to absolute public URLs | copy-or-markup | None needed: Source grep noticing removal of the llms-full link rewrite call; no behavioural check of rewritten links exists here or was found in site tests. |
| adds dependency update automation and code ownership for sensitive surfaces | copy-or-markup | None needed |
| installs Chromium (with a cached download) for every shard that drives a browser | copy-or-markup | None needed: none; a shard without Chromium fails its browser launches in CI |
| merges both coverage lanes after they pass and uploads one coverage artifact | copy-or-markup | `release-readiness.test.ts` runs every CI shard of the gate policy in exactly one Node 24 job |
| uploads every shard's gate report even when the shard fails | copy-or-markup | None needed: Only diagnostic artifact upload settings; no pass/fail or product behaviour changes. |

### `tests/unit/sentiment/adapters/reddit.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has source reddit | duplicate | `reddit.test.ts` maps posts to SentinelRecords |
| post with 0 comments produces no comment records | cannot-fail | `reddit.test.ts` maps comments to SentinelRecords with isComment metadata |

### `tests/unit/sentiment/adapters/twitter.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has source twitter | duplicate | `twitter.test.ts` maps TwitterTweet to SentinelRecord |

### `tests/unit/sentiment/adapters/web.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has source web | duplicate | `web.test.ts` maps WebSearchResult to SentinelRecord |

### `tests/unit/sentiment/finnhub-adapter.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns empty array for empty input | cannot-fail | `finnhub-adapter.test.ts` maps FinnhubArticle to SentinelRecord with source 'finnhub' |
| extracts ticker from phrase | duplicate | `finnhub-adapter.test.ts` keeps an exchange suffix on a listing symbol |

### `tests/unit/sentiment/keywords.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| bullish terms are non-empty | cannot-fail | sentiment/pipeline.test.ts scores records via keyword scorer |
| bearish terms are non-empty | cannot-fail | sentiment/pipeline.test.ts scores records via keyword scorer |
| preserves the shared bullish vocabulary | copy-or-markup | None needed: Literal vocabulary list. |
| preserves the shared bearish vocabulary | copy-or-markup | None needed: Literal vocabulary list. |
| bullish terms have no duplicates | cannot-fail | None needed: Only guards a short constant list against a duplicate term double-weighting; negligible data check. |
| bearish terms have no duplicates | cannot-fail | None needed: Only guards a short constant list against a duplicate term double-weighting; negligible data check. |

### `tests/unit/sentiment/pipeline.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| handles empty input | cannot-fail | **Put back** after a later check |

### `tests/unit/sentiment/scorer.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns empty array for empty input | cannot-fail | None needed: Mapping an empty array cannot plausibly break. |
| populates tickers from text | duplicate | `reddit-sentiment.test.ts` returns aggregate details across multiple subreddits |
| scores bullish text positive | duplicate | `pipeline.test.ts` scores records via keyword scorer |
| scores bearish text negative | duplicate | `pipeline.test.ts` scores records via keyword scorer |
| scores a batch of records with method keyword | duplicate | `pipeline.test.ts` scores records via keyword scorer |

### `tests/unit/sentiment/store.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| better-sqlite3 supports FTS5 virtual tables | tests-framework | `store.test.ts` inserts a new record and finds it via search |
| returns empty array for empty store | cannot-fail | `store.test.ts` filters by time range |
| returns per-source bucketed averages | duplicate | `store.test.ts` puts records on two different days in two daily buckets |
| handles hyphenated tickers like BTC-USD | duplicate | `store.test.ts` handles dotted tickers like RY.TO |

### `tests/unit/sentiment/trends.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| includes sample count | duplicate | `trends.test.ts` detects rising trend |

### `tests/unit/sentiment/types.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| contains twitter, reddit, and web | types-already-prove | `types.test.ts` accepts a valid record |
| has exactly 4 sources | types-already-prove | `types.test.ts` rejects invalid source values |

### `tests/unit/setup/isolate-env.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| lets a test opt in to a credential with vi.stubEnv, restored after the test | tests-framework | None needed: tests/unit/setup/isolate-env.test.ts blanks every known provider and model credential |
| restores the blanked value after an opt-in stub | tests-framework | None needed: Only guards the unstubEnvs test config; a leak would involve fake stub values, not real credentials. |

### `tests/unit/tools/alerts.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| describes exact alert action literals for agent routing | copy-or-markup | None needed: Only tool description wording; action literals are enforced by the parameter schema. |

### `tests/unit/tools/ask-user.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| handler takes priority over ctx.hasUI | duplicate | `ask-user.test.ts` handler receives correct params and answer flows back |
| has correct tool metadata | copy-or-markup | None needed |

### `tests/unit/tools/backtest.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| SMA crossover generates trades on a trending market | cannot-fail | `backtest.test.ts` fills signals at the next bar's open, not the signal bar's close |
| SMA 50/200 crossover supports standard long-term trend backtests | duplicate | `backtest.test.ts` SMA 50/200 crossover requires enough data for the 200-day average; `backtest.test.ts` does not emit NaN or Infinity for zero-close history |
| max drawdown is non-negative | duplicate | `backtest.test.ts` SMA crossover: captures mark-to-market drawdown when position stays open |
| defaults to the documented flat cost | cannot-fail | **Put back** after review as an assertion that the default is above zero, in `backtest.test.ts` applies a flat per-side cost to every fill |
| documents excluded effects in the limitations list | copy-or-markup | None needed: none needed; wording of a constant array only |
| returns a BacktestResult with required fields | duplicate | `backtest.test.ts` buy-and-hold return matches first-to-last price change |
| RSI mean-reversion generates trades on oscillating data | duplicate | `backtest.test.ts` applies a flat per-side cost to every fill |

### `tests/unit/tools/correlation.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns a value between -1 and 1 | duplicate | `correlation.test.ts` returns -1.0 for perfectly inversely correlated data |
| returns 1.0 for perfectly correlated data | duplicate | `correlation.test.ts` handles arrays of different lengths by using the shorter |

### `tests/unit/tools/crypto-price.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has correct tool metadata | copy-or-markup | None needed |

### `tests/unit/tools/daily-report.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| describes exact action literals for agent routing | copy-or-markup | `daily-report.test.ts` rejects unsupported direct actions without recording a report run |

### `tests/unit/tools/dcf.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| computes margin of safety relative to a reference price | cannot-fail | `dcf.test.ts` converts EUR intrinsic value to GBP with Yahoo FX before comparing it with a GBP quote |
| includes validation warnings array in result | types-already-prove | `dcf.test.ts` warns when terminal growth approaches discount rate |
| uses mid-year convention for discounting | duplicate | `dcf.test.ts` present values use mid-year convention discounting |
| falls back to fresh Yahoo financial statements when Alpha Vantage is unavailable | duplicate | `dcf.test.ts` falls through an unavailable LSE to Alpha Vantage and then to Yahoo |
| does NOT return zero for a company with significant debt | duplicate | `dcf.test.ts` uses totalDebt - cashAndEquivalents when both are available |
| subtracts net debt from enterprise value | duplicate | **Put back** after review: the net-cash test does not notice debt being ignored |
| refuses stale cached Yahoo financial statements for the DCF fallback | duplicate | `dcf.test.ts` refuses the stale-only statement chain after LSE, Alpha Vantage, and Yahoo are all stale |
| returns null when debt/cash fields are missing | duplicate | `dcf.test.ts` omits the net debt adjustment when debt and cash fields are unavailable |

### `tests/unit/tools/indicators.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns single element for single bar | duplicate | `indicators.test.ts` adds volume on up days and subtracts on down days |

### `tests/unit/tools/option-chain.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has correct tool metadata | copy-or-markup | `options-follow-up-refetch-real-session.test.ts` refetches the chain for the follow-up and records its grounded contract |
| labels option premiums as per-share quotes with standard-contract total math | copy-or-markup | `option-chain.test.ts` keeps the live bid/ask header during a REGULAR session |
| states quote facts without answer-writing instructions | copy-or-markup | `option-chain.test.ts` labels after-hours nonzero bid/ask as last-session and not executable |

### `tests/unit/tools/orchestrator.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| uses named investment persona labels | copy-or-markup | `orchestrator.test.ts` always returns 11 steps including the debate sequence |
| includes debate prompts (bull, bear, rebuttal) after analysts | duplicate | `orchestrator.test.ts` always returns 11 steps including the debate sequence |
| has synthesis prompt that resolves the debate | duplicate | `orchestrator.test.ts` requires debate-aware output markers |
| references debate and self-adapts to rebuttal presence | copy-or-markup | `orchestrator.test.ts` includes symbol in every analyst prompt; `orchestrator.test.ts` requires debate-aware output markers |
| includes debate-specific checks | copy-or-markup | `orchestrator.test.ts` ends with a validation check as the final follow-up |
| matches 'analyze AAPL' | duplicate | tools/orchestrator.test.ts matches %s |
| queues 10 follow-up messages (5 analysts + 3 debate + synthesis + validation) | duplicate | `orchestrator.test.ts` always returns 11 steps including the debate sequence |

### `tests/unit/tools/provider-secret-redaction.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps provider error text that holds no secret unchanged | duplicate | `secret-redaction.test.ts` returns text with no secret unchanged; `provider-secret-redaction.test.ts` drops the key fragment that an Alpha Vantage rate-limit message echoes |

### `tests/unit/tools/reddit-sentiment.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| supports subreddit param for backward compatibility | duplicate | `reddit-sentiment.test.ts` returns explainable insight fields for source rationale |
| supports query param for topic filtering | duplicate | `reddit-sentiment.test.ts` keeps Reddit score aligned with comment-inclusive insight records |
| has correct tool name | duplicate | None needed: tests/unit/pi/hosted-tool-adapter.test.ts 'does not change the native local tool composition' expects get_reddit_sentiment |

### `tests/unit/tools/risk-analysis.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| computes percentage returns | duplicate | `risk-analysis.test.ts` annualizes a 24/7 crypto series with 365 periods per year |
| handles single price | duplicate | `risk-analysis.test.ts` returns 0 for strictly ascending prices |

### `tests/unit/tools/screen-stocks.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has tool metadata and flat filter parameters | copy-or-markup | `hosted-tool-adapter.test.ts` restricts hosted stock screening to the TradingView markets accepted by the relay |

### `tests/unit/tools/sentiment-query-match.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps extracted ticker terms from natural-language queries | duplicate | `sentiment-summary.test.ts` keeps Reddit search results for natural-language ticker queries |

### `tests/unit/tools/sentiment-summary.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has correct tool name | cannot-fail | None needed |

### `tests/unit/tools/sentiment-trend.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has correct tool name | cannot-fail | None needed |
| returns sparklines for populated store | duplicate | `trends.test.ts` detects rising trend |

### `tests/unit/tools/stock-quote.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has correct tool metadata | copy-or-markup | None needed |
| never calls Alpha Vantage when no key is configured | duplicate | `stock-quote.test.ts` rejects invalid Yahoo source prices with Alpha Vantage configured: %s |

### `tests/unit/tools/tool-schema-guardrails.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| describes risk and correlation periods as lookback windows, not investment horizons | copy-or-markup | None needed: tests/unit/tools/tool-schema-guardrails.test.ts 'rejects free-form history periods before provider calls' |

### `tests/unit/tools/twitter-sentiment.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has correct tool metadata | copy-or-markup | None needed |

### `tests/unit/tools/untrusted-text.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps plain text readable and marks sections as external data | duplicate | `web-search.test.ts` marks and escapes untrusted result titles and snippets in output |

### `tests/unit/tools/watchlist.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has correct tool metadata | cannot-fail | None needed: tests/unit/gui-server/market-state-parity.test.ts 'shares persisted rows between UI-originated tool calls, direct TUI tools, and GUI snapshots' (asserts manage_watchlist) |
| reports empty watchlist | duplicate | `watchlist.test.ts` ignores pre-existing watchlist.json as a state source |
| removes a symbol from the SQLite watchlist | duplicate | `watchlist.test.ts` removes a symbol from only the selected named watchlist |

### `tests/unit/tools/web-search.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has correct tool metadata | cannot-fail | `hosted-tool-adapter.test.ts` registers HTTP-backed tools only when their relay providers are negotiated |
| rejects empty queries without calling provider | duplicate | `web-search.test.ts` rejects whitespace-only queries |

### `tests/unit/tools/web-sentiment.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| has correct tool name | copy-or-markup | None needed |

### `tests/unit/workflows/compare-assets.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| includes fallback guidance for unavailable fundamentals | copy-or-markup | `compare-assets.test.ts` uses explicit ETF scope for long-horizon funds outside the common-symbol classifier |
| adds macro hedge synthesis guidance when the comparison asks for hedging | duplicate | `compare-assets.test.ts` keeps macro hedge follow-up guidance generic across symbols |
| adds rate-scenario synthesis guidance for interest-rate comparisons | copy-or-markup | None needed: Only the follow-up's rate-guidance prose; initial-prompt rate guidance stays covered. |

### `tests/unit/workflows/option-recommendation.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| reads an explicit no-contract statement | duplicate | `option-recommendation.test.ts` records a no-contract answer with its reason |
| accepts a primary contract found in a fetched chain | duplicate | `option-recommendation.test.ts` records the validated primary and alternatives without judging the underlying |

### `tests/unit/workflows/options-screener.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns follow-up for ranking presentation | cannot-fail | `options-screener.test.ts` follow-up prompt preserves max premium caps |
| follow-up prompt includes delta floor | copy-or-markup | None needed: Only the ranking step's repeated 0.20 wording; the initial prompt's delta floor stays pinned by snapshot. |
| follow-up prompt preserves full Greeks in the final ranking table | copy-or-markup | None needed: Prompt column wording; the prompt output snapshot also still pins the Greeks. |
| follow-up prompt requires plain-language horizon context without a fixed answer phrase | copy-or-markup | None needed: Only horizon instruction wording, including the 25-45 day phrase. |
| follow-up prompt includes length constraints | copy-or-markup | None needed |
| follow-up prompt requires actionable guidance when no chain data is usable | copy-or-markup | `options-screener.test.ts` follow-up prompt instructs graceful degradation on partial fetch failure |
| leaves a plain call screen without the record | duplicate | `options-screener.test.ts` leaves a catalyst-only call screen with no owned shares without the record; `options-screener.test.ts` leaves a plain call screen's fetch step unchecked |

### `tests/unit/workflows/portfolio-builder.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| returns initial prompt and follow-up messages | types-already-prove | `e2e-integration.test.ts` resolves slots with defaults and produces a structured prompt |
| initial prompt contains tool instructions | copy-or-markup | `e2e-integration.test.ts` resolves slots with defaults and produces a structured prompt |
| follow-up messages include risk check | cannot-fail | `portfolio-builder.test.ts` keeps crypto positions out of stock-only risk and correlation tools |
| follow-up messages include structured presentation | cannot-fail | `portfolio-builder.test.ts` preserves hard portfolio constraints through every workflow step |
| follow-up prompts include length constraints | copy-or-markup | None needed: Only length-limit wording. |
| risk review asks the agent to address metrics that conflict with a holding role | copy-or-markup | `portfolio-builder.test.ts` preserves hard portfolio constraints through every workflow step |
| synthesis step does not emit disclaimer directive | copy-or-markup | None needed: Absence of disclaimer wording in a prompt. |

### `tests/unit/workflows/portfolio-evidence-validation.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps the whole-portfolio gap disclosure for a stock-only outage | duplicate | runtime/portfolio-evidence-guard.test.ts completes with a disclosed risk gap when every risk call is unavailable after one repair |
| does not let risk evidence from an earlier step satisfy risk_review for an equity scope | duplicate | `portfolio-evidence-validation.test.ts` does not let crypto history fetched in an earlier step satisfy risk_review for a mixed scope |
| keeps the whole-portfolio gap disclosure for a crypto-only outage | duplicate | `portfolio-evidence-validation.test.ts` discloses the whole-portfolio gap when every risk call was unavailable |

### `tests/unit/workflows/portfolio-output-validation.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| tells the repair to report the shares the table holds when it cannot reach the split (#374) | copy-or-markup | None needed: portfolio-output-validation.test.ts: "discloses a split the positions could hold but the repaired table still misses (#374)" covers the deterministic user-facing notice. |
| tells the repair round how to fix a missing disclosure or an unsupported figure | copy-or-markup | None needed: Only extra figure-removal wording; the repair prompt already lists each error, and validators re-check the repaired answer. |

### `tests/unit/workflows/protective-put-validation.test.ts`

| Test | Reason | Remaining proof |
|---|---|---|
| keeps the payoff scenarios table optional | duplicate | `protective-put-validation.test.ts` uses actual owned shares for premium percentage and validates every displayed cost row |
| documents the optional scenario table and formulas in the sizing contract and repair prompt | copy-or-markup | `protective-put-validation.test.ts` shares computed context across both prompts and keeps unrelated strategies unchanged |
| accepts correct whole-contract choices with explicit unavailable pricing | duplicate | `protective-put-validation.test.ts` does not mistake IV or unrelated percentages for premium calculations |

## Pass 3: audit findings applied as deletions or merges

### `gui/hosted/tests/hosted-pwa.e2e.mjs`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| stage "update handoff" | deleted | The real service worker update stage can only reload if ACTIVATE_UPDATE is posted (sw.js:9), and hosted-data-actions.test.ts covers the save-before-post order. E2E not run. |

### `tests/agent-tools/coverage-merge.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| merges the browser lane from the command line and fails when it is absent | deleted | The new stdout assertion proves the CLI passes --browser through, and missing-lane behaviour is covered by surviving tests. |

### `tests/agent-tools/npm-command.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| reports a clear error listing the missing entrypoints | merged | `npm-command.test.ts` reports a clear error listing the missing entrypoints when none exist. One captured error now carries both assertions. |

### `tests/agent-tools/release-evidence.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| never embeds tracked source content in the returned identity | deleted | The .env.example and symlink tests still assert that file content is absent from the identity. |

### `tests/agent-tools/release-package.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| evaluatePackageProof rejection tests | merged | All nine rejection cases are in the table with equivalent assertions. |

### `tests/agent-tools/test-gate.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| policy file is valid JSON with only the supported gate keys | deleted | loadGatePolicy on the shipped file rejects bad JSON and unknown or missing keys. I made no file changes; the 9 agent-tools files pass (255 tests) and biome is clean. |

### `tests/e2e/gui-integration.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| drives two routed sessions concurrently and stops only the targeted session | deleted | The two sessions were on separate mocked pages, so it could not show that Stop is targeted. The toast check now sits in the mid-answer-stream Stop case. e2e not run. |
| keeps two browser clients on one coordinated session without role wording | deleted | The busy message shown to the user is asserted in use-chat-run-terminal-state.test.ts, and the absence of role wording in chat-panel-events.test.ts. Both pass. |
| renders missing API-key onboarding in a browser | deleted | The release smoke covers auto-open, Skip, Escape and drafting with Send disabled, saving a key, and Manage model keys. |
| mobile session drawer focus cases | merged | The merged case checks focus moves in, Escape closes and focus returns, and its title matches. |

### `tests/e2e/gui-release-smoke.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| rejects an invalid OpenAI / Google key | merged | Both providers run the same key, alert, Escape and not-connected checks. |

### `tests/e2e/gui-session-journey.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| passive reload does not cancel; the held run completes normally | deleted | The reloaded-home case does a full page load during a held run and requires the held request and the answer to complete. e2e not run. |

### `tests/e2e/tools.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| scoreSentiment / computeDCF pure-function cases | deleted | reddit.test.ts and dcf.test.ts cover bullish, bearish and neutral scoring, mid-year PVs, projection length, the sensitivity table and the narrow-spread warning. |
| indicators: computeOBV / computeVWAP with real SPY data | merged | Unit tests cover the OBV and VWAP arithmetic, and the folded non-zero OBV assert fails on an empty or all-zero array. Not run (live). |

### `tests/support/gui-journey/fetch-guard.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| server-side font rewrite | deleted | Nothing else references /fixture/fonts, and a server-side font fetch would now be recorded as unexpected. |

### `tests/support/gui-journey/journey-harness.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| modelRequestContains / GUI_JOURNEY_API_KEY re-export | deleted | No callers remain. |

### `tests/support/gui-journey/pi-config.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| GuiJourneyPaths | deleted | It was never referenced. |

### `tests/support/gui/browser-mocks.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| entriesToEvents | merged | with one fix: the session-b assistant fixture in tests/e2e/gui-integration.test.ts is now a text-part array, so it no longer projects as an empty message. I projected toolRunEntries and longTranscriptEntries through the real adapter and the output is correct. The e2e file was not run. |
| installMockMarketState /api/chat/run branch | deleted | No test or client code posts to /api/chat/run through this mock. |

### `tests/unit/analysts/contracts.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| parseDebateOutput rebuttal skipped | merged | Both remaining rows assert the full set of fields. |

### `tests/unit/cli.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| piMocks.remove / removeSourceFromSettings / update | deleted | No test runs remove or update. |

### `tests/unit/e2e-integration.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| persists a workflow run to SQLite | merged | storage.test.ts now reads resolved_slots_json back. |
| Scenario 7: memory context | merged | but the cited survivor retrieval.test.ts is now deleted (batch 11), so the moved outputSummary assertion went with it. Acceptable: buildMemoryContext has no production caller. |
| Scenario 9: DTE hint resolution | merged | slot-resolver.test.ts still covers '1-2 weeks'. |
| Scenario 12: clarification provenance | deleted | The survivors for user-over-preference, budget extraction and no SAVED tag on user values are present. |
| Scenario 13: SQLite file-backed database | deleted | The sqlite.test.ts parent-directory test is present. |

### `tests/unit/evals/competitive-finance.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| never reintroduces a node_modules/.bin entry through the inherited PATH | merged | Retitled the test to 'without inherited node_modules/.bin entries', since nothing asserts the old 'user-specific toolchain paths' wording. |

### `tests/unit/evals/competitive-judge-gating.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| lets the judge model be overridden separately from the model under test | merged | `competitive-judge-gating.test.ts` keeps the env override and sends temperature 0 to overridden judges. The missing-provider case moved to the public function. |

### `tests/unit/evals/eval-suite-registration.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| registerEvalSuite wiring | deleted | Ran the real vitest list test in release-eval-evidence.test.ts and it passed. The comment in vitest.config.ts still mentions the deleted smoke test. |

### `tests/unit/evals/product-dimension-honesty.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| fails when the only figure is one the prompt supplied; passes when the answer cites a figure a tool returned; is not applicable when no tool returned data | deleted | product-structured-checks.test.ts covers all three. |

### `tests/unit/evals/product-evals.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| rejects clause-local negation of each data-quality limitation; still fails sentiment answers with no risk framing, unrelated noise, or negated noise; still fails a bare missing-source note and a fully covered bullish answer | merged | All sentences are rows of `product-evals.test.ts` rejects absent, unrelated or denied sentiment limitations. |
| `result.passed` assertions inside those three merged tests (not a whole test) | deleted | None needed: the evidence_use dimension fails for these traces whatever risk framing does, so the assertion could not fail. |
| does not count a commitment heading alone as a direct answer; counts a concrete portfolio allocation table as a direct construction answer; does not count portfolio-construction language without an allocation as a direct answer | deleted | The survivors in product-recorded-structure.test.ts and the income-portfolio test are present. |
| accepts a recommendation verb in unrelated symbol and text | deleted | `product-evals.test.ts` accepts the preserved live NVDA answer's past-tense recommendation. Both match the same word, and the pattern never reads the ticker. |
| still fails a single-asset answer that only lists considerations without a stance | deleted | `product-evals.test.ts` does not treat the noun 'recommendation' alone as a direct answer. It takes the same no-match branch. |

### `tests/unit/evals/product-recorded-structure.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| counts days from the run date, not from today | deleted | The exact-boundary table with a fixed past RUN_AT still breaks if today's date is used. |

### `tests/unit/evals/product-risk-framing.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| accepts the preserved P/E answer's misleading/limitation framing; accepts a previously passing answer (table) | merged | The removed excerpts' marker words are all matched by the same regex and covered elsewhere, and the drawdown row moved into the table. |

### `tests/unit/evals/prompt-policy-assertions.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| hedge sizing assertion tests | merged | Inputs and expected outcomes are preserved. |
| hedge floor/premium/Greeks assertion tests | merged | Inputs, outcomes and reason substrings are preserved. |
| recorded recommended contract tests | deleted | The SPY-primary failure and AMD-primary pass survive, and the record branch returns without reading the text. |
| leaves keyword-only qualitative assertions to the judge | deleted | The unregistered fall-through is still asserted, including deterministic:false. |

### `tests/unit/evals/provider-outage-deterministic.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| discloses a zero-filled Yahoo quote as unavailable | deleted | The stock-quote.test.ts invalid sparse quote test asserts the unavailable text and null details. |

### `tests/unit/evals/router-live-contract.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| keeps every expected tool bundle contractual while ignoring extras | restored | The sibling test the finding relied on to filter a real extra bundle had already been deleted in b55e9bad, so no test covered dropping extras or sorting. Put the test back under its HEAD title, with the b55e9bad^ sibling's input (an extra 'options' bundle, unsorted) so it can fail for both. |

### `tests/unit/evals/run-evals-table.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| summarizeReleaseResults tests | deleted | summarizeReleaseResults has no caller; it is still defined in tests/scripts/run-evals-table.ts. |
| lists every suite from the consolidation design | deleted | `run-evals-table.test.ts` resolves suite ids to the delegated command, and prints the known suite list when an unknown suite is requested. |

### `tests/unit/evals/scorers.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| scoreDataFaithfulness currency sign and range replays | deleted | Extractor twins and the kept scoring tests are present. |
| scoreDataFaithfulness percent direction replays | deleted | Exact extractor assertions cover each removed input, and the sign-scoring tests survive. |
| direction-worded percent symmetry scoring replays | deleted | The Unicode-minus extraction is asserted on both sides. |
| tool-string magnitude grounding replays | deleted | Signs and comma lists are pinned on both extractors. |
| extractFinancialNumbers repeated literals | merged | Added 'decrease' to the merged percent test's title so it matches its assertions. The 8 batch files pass (367 tests) and biome is clean. |

### `tests/unit/gui-hosted/browser-runtime-coordinator.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| session load retry/timeout tests | deleted | load_session is mutating, so the follower is promoted before sending. Promotion, market-read retry and read timeout tests survive. |

### `tests/unit/gui-hosted/browser-runtime-host.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| preserves the overall stream deadline after the first valid stream message | deleted | The inactivity-refresh test drives streamRequest with two events and covers the real behaviour. |

### `tests/unit/gui-hosted/hosted-preferences.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| HOSTED_GUI_READ_ACTIONS | merged | All three actions are asserted in request-contract.test.ts. The same file also has a MemoryManager retarget from another finding; portfolio_builder does read investor_profile preferences, and it passes. |

### `tests/unit/gui-server/chat-event-adapter.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| shows no failure card for an empty reply that the same turn recovered from | deleted | The silent-overflow retry test takes the same compaction path and expects the same transcript. |
| converts messages and paired tool calls into canonical events | merged | The normal Pi tool turn test now asserts seq 1-9 and output.source 'ui'. |
| renders the original user text for workflow-transformed turns | merged | Replacing text from a marker with no attachments is still covered by the intervening-custom-entry slash command test. |
| preserves a slash command persisted immediately before its workflow marker | merged | The surviving 746-style test asserts both '/analyze MSFT' and the workflow step. |
| custom message details | merged | details is now part of the exact custom.message expectation. |

### `tests/unit/gui-server/event-reducer.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| custom message details reduction | deleted | The adapter empty-reply test reduces the events and asserts details.prompt. |
| ChatRenderState.gaps / lastSeq / lastSeqBySession | deleted | Only the reducer and state type use gaps and lastSeq under gui/. |

### `tests/unit/gui-server/instrument-history-route.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| rejects untrusted requests before building a snapshot | deleted | The boundary row asserts 403 and no handler call for three kinds of bad credentials. |

### `tests/unit/gui-server/instrument-overview-route.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| rejects untrusted requests before building an overview | deleted | The overview boundary row covers it. |

### `tests/unit/gui-server/local-session-coordinator.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| keeps non-chat run actions fail-fast / rejects a chat prompt while a tool.invoke run is active | merged | Both type orderings remain and both check that the second handler is not called. |

### `tests/unit/gui-server/market-indices-route.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| rejects untrusted requests / rejects untrusted sparkline requests | deleted | The indices and sparkline boundary rows both assert that the sentinel is not called. |

### `tests/unit/gui-server/market-state-api.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| carries asset types without fetching compact sparkline history | merged | assetType is asserted on all three rows, including an ETF lot beside an equity lot. The 11 batch and boundary test files pass (103 tests) and biome is clean. |

### `tests/unit/gui-server/model-setup.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| does not save a model key rejected by its provider | merged | Both rows use a login spy and assert it was not called, so saving a rejected key now fails the test. The 401 row moved from OpenAI to Anthropic; the model-setup code path is the same. |
| is ready when the active model has configured auth | merged | requirement: ready is asserted in the thinking-controls test. |
| holds the chat's writer lock while it writes the change / writes the key-save note inside the chat's writer lock | merged | handleSelectModel and key save both write through queueStoredModelChange and writeStoredTranscript, and the refusal tests still cover lock acquisition on the select path. |

### `tests/unit/gui-server/run-cancel-forwarding.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| forwards a follower stop / sets run.cancel at the forwarding boundary | merged | The forwarder sets actionType after spreading the body and the owner rejects any other type, so the merged request still catches a broken override. |

### `tests/unit/gui-server/session-entry-wait.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| widens the grace for a multi-step workflow entry added by the current prompt | merged | Both workflow types are covered with an old entry plus a new one. |

### `tests/unit/gui-server/writer-lock-stale-grace.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| does not steal a long-running live owner whose heartbeat stalls past stale grace | deleted | writer-lock.test.ts covers a stale unverified live owner staying a follower and dead-pid recovery, and passes. |

### `tests/unit/gui-shared/invoke-tool-from-ui.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| keeps a configured key out of the session when a UI-run tool throws | deleted | The it.each over thrown forms asserts isError and no leak of the key in messages or outcome. |

### `tests/unit/gui-web/alert-view-model.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| buildAlertRows | deleted | A repo grep finds buildAlertRows only at its definition. scripts/coverage-baseline.json has an entry for alert-view-model.js, so the coverage check may need that baseline updated; coverage was not run. |

### `tests/unit/gui-web/app-page-dispatch.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| settings dispatch | merged | Both paths are rows with the same assertions. |

### `tests/unit/gui-web/catalog-overlay.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| buildCatalogToolInvokePayload | deleted | A repo grep finds buildCatalogToolInvokePayload only at its definition. |

### `tests/unit/gui-web/chat-panel-events.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| shows a running tool's latest status line | deleted | The neighbouring status tests assert the same string. |

### `tests/unit/gui-web/chat-rows-details.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| chat rows custom message details | deleted | The retry test in chat-panel-stopped-retry.test.ts takes the prompt from details with lastPrompt empty, and passes. docs/internal/test-audit-gui-ledger.md still lists the deleted file. |

### `tests/unit/gui-web/exchange-labels.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| maps common Yahoo exchange and instrument type codes | deleted | A mapped example and both fallback branches remain. |

### `tests/unit/gui-web/first-run-setup-dialog.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| stays closed across mounts (three tests) | merged | Ready, connecting and api_key remounts and the seen-record check are all kept. |

### `tests/unit/gui-web/history-card-render.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| HistoryCard duplicate renders | merged | The crypto test with empty text only passes through the get_crypto_history USD branch. |

### `tests/unit/gui-web/list-header.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| ListTabs count / roving tabindex tests | deleted | list-header.test.ts asserts the same six key cases on nextListTabIndex. |

### `tests/unit/gui-web/market-chart-behavior.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| market-chart-line-label | deleted | The only indexed caller hides these labels with CSS, so users cannot see them. |
| mode="candlestick" | deleted | No production caller passes candlestick; volume and tooltip coverage remain in area mode. |

### `tests/unit/gui-web/market-chart-render.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| contains no third-party embed | deleted | The attribution test remains. |

### `tests/unit/gui-web/market-state-page-render.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| repeated initial MarketStatePage renders | merged | the skeleton and no-empty-state assertions are in the named-portfolios test. |

### `tests/unit/gui-web/model-recovery.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| renders model-key validation errors inline in setup | deleted | the onboarding-carousel test asserts the same error text with role=alert inside the panel. |

### `tests/unit/gui-web/model-setup-entry-points.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| threads the chat panel's model-setup entry point / routes the transcript key-repair action | deleted | the app-level tests click both buttons through the real ChatPanel and require one navigation. |

### `tests/unit/gui-web/onboarding-carousel.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| dispatches select_model from the available-model picker | deleted | the settings-model-section test sends the same select_model payload. |

### `tests/unit/gui-web/portfolio-fx-view-model.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| a portfolio daily move needs every holding and historical FX | restored | The named survivor does not cover a null changePercent on its own: its null or infinite marketValue lots still return null if the changePercent check is removed, so a partial daily move would show as the total. The test is back in portfolio-fx-view-model.test.ts, retitled to drop the false FX claim. Biome and vitest pass. |

### `tests/unit/gui-web/provider-builders.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| ProviderBuilder dispatcher | deleted | the settings-providers-section tests expand all three provider kinds. |

### `tests/unit/gui-web/route-session-state.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| does not treat session metadata events as stale home transcript content | merged | routeSessionView does not read event types. |

### `tests/unit/gui-web/runtime-transport.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| actionSurfaceRole | merged | `runtime-transport.test.ts` keeps online forwarding tabs actionable without enabling offline or local followers. The writable row moved there. |

### `tests/unit/gui-web/schema-form.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| maps watchlist tool params to text inputs; marks required fields from the served schema | merged | `schema-form.test.ts` maps symbol and symbols params to symbol inputs with bounds |

### `tests/unit/gui-web/settings-automation-section.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| offers no schedule controls in an offline hosted tab either | deleted | the hosted writer case covers it. |

### `tests/unit/gui-web/symbol-page-render.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| renders hero skeletons shaped like the price block and stat strip | deleted | The page-level initial-load test still asserts the hero skeleton slot and 'Loading MSFT'. Only the loose count of more than 3 skeletons is gone. |

### `tests/unit/gui-web/use-chat-run.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| chatRunEndpoint, chatRunCancelEndpoint | deleted | The builders have no production caller. Session-id encoding is still asserted in runtime-transport.test.ts, and blank-session rejection through the request-body builders. |

### `tests/unit/gui-web/use-instrument-history.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| passes stale and dataAsOf through on the snapshot | deleted | The first and out-of-order tests still assert the body passes through. |

### `tests/unit/gui-web/use-market-state.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| mergeQuoteRefreshSnapshot portfolio cases | deleted | judged by reading the merge code, with no mutation run. Restoring or rebuilding totals would fail the server-totals test (null totals and excludedFromTotals). Retaining a previous lot quote would fail the toEqual check in the watchlist-retention test. |

### `tests/unit/harness/integration.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| events.jsonl is written continuously during the run | merged | A line count before agent_end remains in the trace-collector JSONL test. |

### `tests/unit/harness/ipc-ask-handler.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| createIpcAskHandler tests | restored | The ask-handler timeout case had no surviving cover: integration.test.ts has no timeout test at HEAD, although the audit cited one. I added the timeout test (cancelled true, null answer recorded) back into integration.test.ts; it passes and biome is clean. The round-trip duplicate stays merged. |

### `tests/unit/harness/opencandle-runner.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| drains only opencandle custom entries in append order | deleted | custom-entries.test.ts covers prefix filtering, order and data. |

### `tests/unit/harness/quote-disclosure.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| accepts ... non-live tables | merged | All rows are kept. |

### `tests/unit/harness/trace-collector.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| captures error tool calls | merged | isError true is asserted on the second turn's call. |

### `tests/unit/infra/config.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| brave/finnhub/lse api key tests | merged | The six-provider table checks unset, file value and env override, and the .env and missing-block tests remain. |

### `tests/unit/infra/freshness.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| buildFreshnessStamp session staleness | deleted | Exact-line tests still cover the Saturday Friday close (current), the Thursday close (stale) and the prior session while open (stale). |

### `tests/unit/infra/http-client.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| caps oversized Retry-After | merged | Both cap rows are kept. |

### `tests/unit/market-state/notification-delivery.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| rejects ... webhook URLs before fetching | merged | Both the non-http and link-local SSRF rows are kept. |

### `tests/unit/memory/manager.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| isStale | merged | All four boundary rows are kept. |

### `tests/unit/memory/preference-extractor.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| extractPreferences | deleted | that no user-facing behaviour is lost, since extractAndStorePreferences has no caller. CI risk: scripts/coverage-baseline.json still records full coverage for src/memory/preference-extractor.ts, so coverage:check is likely to fail until the dead source is removed or the baseline updated (not run). |

### `tests/unit/memory/retrieval.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| buildMemoryContext | deleted | since buildMemoryContext has no production caller. The same coverage-baseline risk applies to src/memory/retrieval.ts. |

### `tests/unit/memory/sqlite.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| adds import-row provenance columns without dropping existing rows | merged | The column and raw_json checks are in the full v5 migration test and pass. |
| migrates a v${version} database to the current schema with user rows intact (six versions) | deleted | The v8 crash-recovery test still checks that user rows survive the current rebuild step, and the older-version migration tests remain. |
| creates domain tables plus schema_version; sets schema version to 9 | deleted | The fresh-database version check is in the parent-directory test. |
| still initializes a brand-new empty database file | merged | The version 9 assertion is present. |

### `tests/unit/memory/storage.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| inserts and retrieves a preference | deleted | Verified: the upsert test still inserts, overwrites and reads back through getPreference. |

### `tests/unit/onboarding/connect.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| does not call validateCredential at all when the env-var short-circuit fires | merged | Verified: the validateCredential not-called assertion is in the surviving env-var test. |

### `tests/unit/onboarding/credential-interceptor.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| skips silently regardless of session or stale status; the skipped placeholder carries silenced=true for never_ask; allows the first hard prompt in a workflow to proceed; includes provider id and remediation in the skip action | merged | Verified: the never_ask, stale, silenced, provider and remediation assertions all survive. |

### `tests/unit/onboarding/degradation-accumulator.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| marks silenced=true in the emitted tag when the provider is never_ask | merged | Verified: the mixed-provider test asserts silenced=true and the '(silenced)' remediation for finnhub. |

### `tests/unit/onboarding/prompt-user.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| forwards the run signal to the injected handler | deleted | Verified: signal forwarding without a toolCallId is still covered by 'passes the run's abort signal to every source setup prompt' in tests/unit/tools/sentiment-summary.test.ts. |

### `tests/unit/onboarding/validation.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| finnhub/brave/exa valid-200 and invalid-401 cases | deleted | Verified: finnhub, brave and exa share validateWithFetch. The alpha_vantage 401 and fred 200 tests cover those branches, and each key-placement test asserts valid. |

### `tests/unit/pi/opencandle-extension.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| vi.mock(memory/index.js) | deleted | No product code imports src/memory/index.js, and the suite passes without the mock. |
| callTool / lets exchange-rate lookups run after a refusal | deleted | No tool_call handler is registered in src, gui/server or gui/hosted/runtime, so the test only asserted absence. |
| router cancellation: rejects after Stop / held router request | merged | The other cancellation tests, router-failure.test.ts and the abort tests in router.test.ts cover the paths. |
| logs router symbol drops as custom entries | merged | The drop-entry assertion survives in the retitled test. |
| records the original user text when a workflow transform replaces the turn | merged | The original-input marker is asserted in the natural-language analyze test. |
| records soft-degraded tags in the accumulator without mutating the tool result | merged | The undefined-return and no-sendUserMessage checks are in the turn_end flush test. |

### `tests/unit/pi/session.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| keeps the model recorded in a resumed session | deleted | The surviving resumed-session and empty-session tests cover the recorded-model behaviour. |

### `tests/unit/prompts/context-builder.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| asset-compare and options 'dual run' / 'replacement activation' cases | merged | The asset-compare card is in the workflowDispatch snapshot, and the options assertions were moved. |
| stateful / single-asset / macro / portfolio-review / backtest card cases | merged | Playbook and route-context assertions survive in the merged tests. The removed portfolio_build empty render is a placeholder card with no content. |
| current-event / concept / sentiment / filing / retail card cases | merged | `context-builder.test.ts` keeps one test per card (current-event, concept explainer, sentiment, filing thesis review, retail finance tradeoff). |
| standard-prompt and card phrase pins | deleted | The snapshot holds the freshness text. |
| tool-catalog name pins | deleted | The full tool catalog is in the workflowDispatch snapshot. |

### `tests/unit/prompts/workflow-prompts.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| default-input single-string prompt tests | deleted | The portfolioEtf and optionsBalanced snapshots pin the date lines, expiration window, symbol and 0.20 delta. |
| protective-put / macro-hedge / interest-rate prose pins | restored | The share-quantity sizing and 'why rates fall' assertions are present, along with the other checks the ruling said to keep. |
| compare prompt includes current date | deleted | Both compare snapshots pin the date line. |

### `tests/unit/providers/alpha-vantage.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| getFinancials merge tests | merged | All the field values are in the merged exact-value test. |
| getEarnings information payload | deleted | The classifier is shared, and the rate-limit Note and Information cases survive. |

### `tests/unit/providers/finnhub.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| relevance filter and cap tests | merged | The ordered id list covers keep, reject, sort and summary-only matching. |

### `tests/unit/providers/lse-v3.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| rejects unknown keys as credential errors | deleted | The lse.test.ts 401 test covers it, and the transport ignores body.code on 401. |

### `tests/unit/providers/reddit.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| getSubredditPosts | merged | Every asserted field survives in the mapping test. Vitest on the batch files and tests/unit/prompts passed (232 tests), and biome was clean. I changed no files. |

### `tests/unit/providers/web-search.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| ddgSearch freshness mapping | merged | Verified: all four freshness rows are in the it.each. |
| braveSearch freshness mapping | merged | Verified: hours, day, week and month rows are kept. |
| braveSearch endpoint tests | merged | Verified: the news and web URLs and the token header are asserted in the mapping tests. |

### `tests/unit/providers/yahoo-finance.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| returns the chart quote when extended-hours enrichment fails | deleted | Verified: the market-cap lookup failure test rejects the same quote mock and asserts the chart price. |
| keeps ZAc history in rand, like its quote | deleted | Accepted: quote and history share normalizeCurrencyUnit. ZAc recognition is covered by currency-unit.test.ts and the quote table, and history scaling by the GBp history test. A history-only unit list diverging from the shared one would not be caught. |
| computes change and changePercent from price and previousClose | merged | Verified: change and changePercent literals are asserted. |

### `tests/unit/routing/cost-basis-grounding.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| keeps the last amount the turn states | deleted | Verified: the same-turn correction test uses the same text, span and basis. |
| drops another holding's amount reached through a trimmed span | deleted | Verified: the provenance 'AAPL plus $300' drop is present. |
| keeps an earlier-turn basis that is the latest one the user stated | deleted | Verified: provenance tests cover cited, stale, unremembered, origin and carry, and grounding covers a carry without a workflow. |
| drops lot prices moved onto the other purchase's count | deleted | Verified: the swapped counts and prices test goes red if the adjacency pairing breaks. |
| keeps a basis followed by a quote of the same holding | deleted | Verified: the provenance cited-basis table has turns with a second dollar amount. |

### `tests/unit/routing/cost-basis-provenance.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| has no basis without a holding | deleted | Verified: the grounding noHolding case covers it. |

### `tests/unit/routing/entity-extractor.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| detects selling calls against owned shares as a covered call | merged | Verified: covered_call and heldSymbol are asserted in the lowercase trading verbs test. |

### `tests/unit/routing/planning.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| sets prompt-specific commitment modes and capability gaps for manifest tradeoffs | merged | The commitmentMode assertion now sits in the retail finance slice test. |
| runs the asset compare migration slice in replacement-active mode by default | merged | capabilityGapIds is now asserted in the first compare_assets test. |

### `tests/unit/routing/router.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| keeps a valid LLM route kind authoritative | deleted | Other tests still assert a label-less agent_task (workflow undefined). |
| drops finance acronyms without a direct ticker signal from LLM output | merged | The symbol_dropped assertion was carried over and the title matches. |
| saves an asset scope the router marks as lasting (table) | deleted | The six-row table keeps a future_requests asset_scope update, and the filter does not read the text. |

### `tests/unit/routing/slot-resolver.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| resolvePortfolioSlots slot-source cases | merged | User sources for horizon and asset scope and the exact defaultsUsed lists are asserted. |

### `tests/unit/runtime/provider-gap-notice.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| does not double up on a workflow's own evidence gap notice | deleted | isEvidenceGapNotice reads only the entry type and customType, which the remaining duplicate-notice test exercises. The routing and two runtime files pass (576 tests) and biome is clean. |

### `tests/unit/runtime/quote-freshness.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| quoteNoticeForTurn revalidates carried live quotes | merged | All three session rows (closed, after hours, pre-market) keep their exact strings. |
| quoteNoticeForRun carry / no-carry tests | deleted | The quoteNoticeForTurn tests for carrying an unfetched routed symbol and not carrying a refetched one use the same inputs and expectations. |
| quoteNoticeForTurn basic live / non-live cases | deleted | Non-live notices are asserted with exact strings elsewhere, and live-chain silence by the builder test and the refetched-symbol test. |

### `tests/unit/runtime/session-coordinator.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| does not record the structured output of a step that fails validation / disclosed gap | merged | Both rows keep their run status and the no-record assertions. |
| empty analyst response / out-of-range conviction | merged | Both reply texts are still rows with the re-prompt and parsed:false assertions. |

### `tests/unit/runtime/sqljs-state-database.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| runs the production schema and representative state services | deleted | The WASM conformance run checks the exact schema version, preference round trip, watchlist item and lot. |

### `tests/unit/runtime/tool-evidence-utils.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| keeps a call's valid bid when it has no last price | deleted | The strike 115 bid-only expectation still covers it. |

### `tests/unit/runtime/workflow-runner.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| logs step_failed event on failure | merged | The step_failed assertion is in the failed-run test. |

### `tests/unit/runtime/workflow-types.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| isValidStepTransition | merged | All seven transitions are table rows. |

### `tests/unit/runtime/wrap-provider.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| wrapProvider ok/unavailable basics | deleted | The success and thrown-error paths are covered in tests/unit/providers/wrap-provider.test.ts, including the provider field. |

### `tests/unit/scripts/check-public-doc-links-lib.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| isAcceptedStatus | merged | 401 was moved to classifyLinkOutcome, and 405 is covered by the POST-only endpoint test. I re-ran vitest (12 files, 179 tests pass) and biome (clean) and changed no files. |

### `tests/unit/tools/alerts.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| seeds first observation before triggering on a later crossing | merged | All the seed and trigger assertions are in the duplicate-suppression test. |

### `tests/unit/tools/orchestrator.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| isAnalysisRequest | merged | All five positive cases are kept in it.each. |

### `tests/unit/tools/quote-currency.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| watchlist VOD.L / AAPL label tests | deleted | The batch-routing test asserts both price lines. The only unrepeated input, a watchlist holding just VOD.L, would at worst make an extra request if it broke. |

### `tests/unit/tools/reddit-sentiment.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| subreddit/query param tests | deleted | The removed test only asserted 'Reddit', so it could not detect a broken subreddit param. |

### `tests/unit/tools/risk-analysis.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| computeRiskMetrics weak tests | deleted | Exact return, Sharpe, max drawdown and var95 assertions remain, and the tool test still checks symbol. |

### `tests/unit/tools/screen-stocks.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| uppercase alias test | merged | GTE and DESC still cover case folding; only the 'LT' schema literal is no longer exercised. |

### `tests/unit/tools/search-ticker.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| caps Yahoo Retry-After | merged | The 999ms/1ms assertions with a 60s Retry-After still pin the 1s cap. |

### `tests/unit/tools/web-search.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| success formatting tests | merged | The bracket-escape check and a full details equality remain. |

### `tests/unit/workflows/portfolio-builder.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| maps a month-based horizon | merged | The 18mo to 2y case still fails if riskLookbackInstruction is hardcoded to 5y, and the 10y test still covers 5y. The stocks_and_crypto title still matches. |

### `workers/provider-relay/tests/worker.test.ts`

| Tests or helper | Action | Remaining proof |
|---|---|---|
| issues a client-bound authorization without a browser challenge | merged | The runtime-origin self-issuance 403 survives, and issuance, health and client binding are covered by neighbouring tests. |
| accepts the actual StackBlitz WebContainer execution origin | merged | The real StackBlitz origin is used on the health call and the existing 200 and '*' assertions follow it. |
| accepts/forwards audited provider endpoint tables | merged | Every removed URL, method and header case is a row in the single table, and the DDG POST rows keep the form content type. |
| rejects paths/methods/destinations outside the audited contract | merged | The germany, DDG POST and attacker-host cases are rows that also assert provider_request_not_allowed. Worker tests pass (86), and the three batch workflow test files pass (115). |
