# OPENCANDLE

Financial data analysis agent. TypeScript + Vitest + Pi shell framework.

## COMMANDS
```bash
npm start                      # run agent (tsx src/cli.ts)
npm run gui                    # run local browser GUI at 127.0.0.1:14567
npm test                       # unit tests — full test menu in tests/AGENTS.md
npm run lint                   # biome check (CI gates on this)
npm run typecheck              # TypeScript typecheck without emitting files
npm run gates                  # agent handoff proof battery
npm run gates:full             # gates plus site, GUI release smoke, hosted, package contents
npm run bootstrap:agent        # prepare a fresh agent worktree
npm run eval -- <suite>        # eval front door — the only supported eval surface
npm run review:pr              # repo autoreview + typecheck/lint/test gate
```

## WHERE TO LOOK
| Task | Location | Notes |
|------|----------|-------|
| New market tool | `src/tools/<domain>/` | → `src/tools/AGENTS.md` |
| New API provider | `src/providers/` | Wrap with `wrapProvider()`; fixture in `tests/fixtures/` |
| New workflow | `src/workflows/` | Wire routing in `src/routing/` |
| Tests, evals, fixtures | `tests/` | → `tests/AGENTS.md` |
| Local GUI | `gui/` | → `gui/AGENTS.md` |
| Type definitions | `src/types/<domain>.ts` | One file per domain |
| Memory / persistence | `src/memory/` | SQLite-backed |
| System prompt | `src/prompts/context-builder.ts` | Core AI persona instructions |
| Pi shell integration | `src/pi/` | Extension, session, tool adapter |
| Add-on tool package | `docs/build-a-tool.md` | Tools as separate npm packages |

Core abstractions (most-connected in the codebase; start here when tracing behavior):
- `SessionCoordinator` (`src/runtime/session-coordinator.ts`) — session/turn orchestration
- `MarketStateService` (`src/market-state/service.ts`) — durable watchlists, portfolios, alerts, reports
- `cache` / `rateLimiter` (`src/infra/`) and `wrapProvider()` (`src/providers/wrap-provider.ts`) — every external call goes through these

## CODE STYLE
- Files kebab-case; tool names snake_case with Typebox params — copy the shape of an existing tool in `src/tools/market/`.
- Imports: `node:` prefix for builtins, `.js` extensions on relative imports, `type` keyword for type-only imports.
- Strictly typed. No `any` except provider raw API responses.

## CONVENTIONS
- **TDD mandatory**: write the failing test first, watch it fail, then implement.
- Tools fetch + format. Analysts/LLM synthesize. Never analyze within a tool.
- Use `cache` and `rateLimiter` from `src/infra/` for all external calls.
- Tests mock `globalThis.fetch` with fixture JSON. No live API calls in unit tests.

## GIT & REVIEW
- Conventional commits (`feat:`, `fix:`, `docs:`, `style:`, `chore:`); atomic commits — one logical change per commit.
- Run `npm run gates:full`, then `npm run review:pr` (autoreview), after every sizable piece of work and before opening or updating a PR.
- Codex review comments on a PR are part of that PR. Fix real bugs in the same PR, test first: wrong output, unsafe or misleading behavior, false passes in a gate or check, crashes, data loss, security. Edge cases in heuristic or text-matching code that fail safe and that users are unlikely to hit are not blockers: reply briefly with why, collect them in one follow-up issue, and resolve the thread. Do not loop on edge cases: after 3 Codex rounds that keep raising new findings, stop and escalate to the maintainer, and prefer a design change (structured data, deterministic checks) over adding more patterns. Re-request `@codex review` after the final push.
- For new atomic features or bug fixes, add `changelog.d/<issue-or-pr>-<slug>.md` (see `changelog.d/README.md`); do not edit CHANGELOG.md, the release script folds fragments in. Entries are one sentence, user-visible behaviour only, no internal hardening lists.

## DELEGATION

Prepend `.agents/delegation/subagent-contract.md` to delegation prompts and fill its per-run variables. Resume interrupted runs with `.agents/delegation/resume-template.md`.

## VERIFY LIKE A USER
Unit tests passing is not done. Exercise the change on the live product before declaring it complete:
- **Agent/TUI behavior**: drive OpenCandle headlessly with the TUI harness — `runOpenCandleSession()` from `tests/harness/opencandle-runner.ts` for scripted runs, or `npx tsx tests/harness/cli.ts run/wait/answer/trace --ipc <dir>` for interactive ask-user driving → `tests/harness/README.md`.
- **GUI behavior**: click through the live GUI in a real browser — use the `@browser` tool (Codex) or `npx agent-browser` when `@browser` isn't available.

When fixing eval or competitive-benchmark regressions, classify the issue into the narrowest durable layer before editing prompts: routing/planning, slot/entity extraction, tool capability, evidence normalization, policy card, workflow prompt, answer contract, structured check, eval assertion, or harness. Do not append benchmark-specific instructions to the fallback playbook or a broad prompt. If production prompt guidance changes, run `npx vitest run tests/unit/prompts/prompt-debt-guard.test.ts` and keep benchmark literals in manifests/tests only.

## BOUNDARIES

**Always (do autonomously):**
- Run `npm run gates` before handing off work (`npm test` alone mid-loop is fine)
- Follow Pi conventions where possible (sessions, TUI) (https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/index.md)
- Add fixture JSON in `tests/fixtures/<provider>/` for new API responses
- Use existing `cache`/`rateLimiter` infra for new providers

**Ask first:**
- Adding a new provider (needs rate-limit config, fixture strategy)
- Changing system prompt or analyst orchestration
- Schema changes in memory SQLite tables
- Larger features or breaking changes → OpenSpec proposal first (`openspec/`, opsx skills)

**Never:**
- Prompt engineering: never overfit prompts to specific tickers, sectors, rates, dollar amounts, share counts, or benchmark phrases
- Guess financial numbers, prices, ratios, or metrics
- Downplay downside scenarios; always flag risks prominently
- Hardcode mock data in tools; use providers
- Make live API calls in unit tests
- Draw conclusions until all relevant data is gathered

## RUNTIME STATE
- Pi config: `.pi/` and `~/.pi/agent/` — do not move into OpenCandle storage.
- OpenCandle user state: `~/.opencandle/` — CLI must not depend on repo-local `.pi/extensions/`.
- GUI writer/follower: one process holds `writer.lock` per Pi session; other processes never watch or poll session files, and a browser re-reads the open stored chat's model when its window returns to the foreground or its model picker opens.

## GRAPHIFY

When the user types `/graphify`, invoke the `skill` tool with `skill: "graphify"` before doing anything else.
