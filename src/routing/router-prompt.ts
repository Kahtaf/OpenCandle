import { ROUTE_CAPABILITY_MANIFEST, WORKFLOW_CAPABILITY_MANIFEST } from "./route-manifest.js";
import type { RouterInputContext } from "./router-types.js";

/** Asset universes a portfolio request can be limited to. */
export const ASSET_SCOPES = [
  "stocks_only",
  "stocks_and_etfs",
  "stocks_and_crypto",
  "etfs_and_crypto",
  "crypto_only",
  "etf_focused",
  "fund_focused",
  "index_focused",
] as const;

/** The kinds of instruments each asset scope holds, as the router is told. */
const ASSET_SCOPE_INSTRUMENTS: Record<(typeof ASSET_SCOPES)[number], string> = {
  stocks_only: "individual company stocks only; no funds of any kind and no cryptocurrency",
  stocks_and_etfs:
    "individual stocks together with funds (ETFs, index funds, mutual funds); no cryptocurrency",
  stocks_and_crypto: "individual stocks together with cryptocurrencies; no funds",
  etfs_and_crypto:
    "funds of any kind (ETFs, index funds, mutual funds) together with cryptocurrencies; no individual stocks",
  crypto_only: "cryptocurrencies (coins and tokens) only",
  etf_focused: "exchange-traded funds only; no individual stocks and no cryptocurrency",
  fund_focused:
    "funds generally, including mutual funds; no individual stocks and no cryptocurrency",
  index_focused:
    "index funds or index-tracking ETFs only; no individual stocks and no cryptocurrency",
};

function renderAssetScopes(): string {
  return ASSET_SCOPES.map((scope) => `  - "${scope}": ${ASSET_SCOPE_INSTRUMENTS[scope]}`).join(
    "\n",
  );
}

/**
 * Privacy note — priorTurns rendering:
 * Conversational text rendered into the router prompt via `priorTurns` is NOT
 * filtered by `src/memory/types.ts::NEVER_TRUST_FROM_MEMORY` (which governs
 * structured market-sensitive memory keys such as `stock_price` and
 * `target_price`). A future `/forget` command is the designated scrubbing
 * primitive for removing or masking matching entries from the session branch
 * so they no longer reach the router. See
 * `openspec/specs/test-harness-observability/` for the follow-up.
 */

function renderCatalog(): string {
  const descriptions: Record<string, string> = {
    portfolio_builder: "user asks to build/allocate a portfolio, invest a budget across positions",
    options_screener: "user asks for options trades / calls / puts on a specific ticker",
    compare_assets: "user asks to compare two or more symbols (vs / versus / which is better)",
    single_asset_analysis:
      "user asks for a full analysis / deep dive / 'is X attractive' on ONE symbol",
    watchlist_or_tracking: "user manages or asks about their saved watchlist or tracked positions",
    general_finance_qa:
      "definitional / conceptual questions plus broad market structure, sector, industry, monetary policy, and emerging markets research",
  };

  return Object.values(WORKFLOW_CAPABILITY_MANIFEST)
    .map((w) => {
      const required =
        w.requiredSlots.length > 0 ? ` [required: ${w.requiredSlots.join(", ")}]` : "";
      const mode = w.dispatchable ? "dispatchable workflow" : "agent-task workflow label";
      return `- "${w.workflow}" (${mode}): ${descriptions[w.workflow]}${required}`;
    })
    .join("\n");
}

function renderRouteKinds(): string {
  return Object.values(ROUTE_CAPABILITY_MANIFEST)
    .map((route) => `- "${route.routeKind}"`)
    .join("\n");
}

function renderProfile(profile: Record<string, unknown>): string {
  const entries = Object.entries(profile);
  if (entries.length === 0) return "(empty)";
  return entries.map(([k, v]) => `- ${k}: ${JSON.stringify(v)}`).join("\n");
}

/** Numbered from #0, oldest first, so the router can cite a turn; the current turn follows. */
function renderPriorTurns(turns: Array<{ role: "user" | "assistant"; text: string }>): string {
  const rendered =
    turns.length === 0
      ? "(none)"
      : turns
          .map((t, index) => `#${index} [${t.role}] ${t.text.replace(/\n+/g, " ").slice(0, 400)}`)
          .join("\n");
  return `${rendered}\n(the current turn is #${turns.length})`;
}

function renderRecentRuns(
  runs: Array<{
    workflowType: string;
    turnType: string;
    resolvedSlots?: Record<string, unknown>;
    createdAt: string;
  }>,
): string {
  if (runs.length === 0) return "(none)";
  return runs
    .map(
      (r) =>
        `- ${r.createdAt} ${r.turnType}/${r.workflowType} ${r.resolvedSlots ? JSON.stringify(r.resolvedSlots) : ""}`,
    )
    .join("\n");
}

const SCHEMA_SPEC = `You MUST respond with a SINGLE JSON object and nothing else (no markdown fences, no prose outside the JSON). The object MUST conform to this TypeScript interface exactly. Omit an optional field (marked "?") when you have no value for it; never write undefined, which is not valid JSON.

interface RouterOutput {
  routeKind: "workflow_dispatch" | "agent_task" | "clarification" | "pass_through";
  workflow?: "portfolio_builder" | "options_screener" | "compare_assets" | "single_asset_analysis" | "watchlist_or_tracking" | "general_finance_qa";
  entities: {
    symbols: string[];               // UPPERCASE tickers the user mentioned or implied
    budget?: number;                 // dollar amount if user stated one
    maxPremium?: number;
    timeHorizon?: string;            // e.g. "6mo", "1y_plus", "short", "long"
    timeHorizonAppliesTo?: "this_request" | "future_requests";  // with timeHorizon: which requests the user says the horizon is for
    assetScope?: ${ASSET_SCOPES.map((scope) => `"${scope}"`).join(" | ")};  // set only when the user named the asset classes or the assets
    assetScopeAppliesTo?: "this_request" | "future_requests";   // with assetScope: which requests the user says the scope is for
    positionCount?: number;          // requested number of portfolio positions, summed when given per class; not the number of asset classes named
    maxSinglePositionPct?: number;   // explicit per-position allocation cap as a percentage
    stockBondSplit?: { stocks: number; bonds: number; describes: "requested_portfolio" | "existing_holdings" };  // a stated stock/bond ratio, summing to 100, and which portfolio it describes
    riskProfile?: string;            // "conservative" | "balanced" | "aggressive"
    direction?: "bullish" | "bearish";
    dteHint?: string;
    optionStrategy?: "covered_call" | "protective_put";  // set when user explicitly asks for a known option strategy
    heldSymbol?: string;              // for covered calls/protective puts: ticker the user owns/holds
    catalystSymbols?: string[];        // tickers mentioned as event/catalyst context, not the option-chain underlying
    costBasis?: number;                // per-share cost basis of a position the user holds, only from figures the user wrote
    costBasisSource?: { turn: number; span: string; kind: "per_share" | "total" | "lots"; quantity?: number; lots?: Array<{ quantity: number; price: number }> };  // required with costBasis: where the user stated it
    shareQuantity?: number;            // number of shares owned when stated, e.g. "200 shares"
    compareMetrics?: string[];        // optional compare focus tags, e.g. "sentiment", "macro_hedge"
  };
  slots: Record<string, {
    value: unknown;
    source: "user" | "preference" | "default" | "prior_context" | "memory";
    confidence: "high" | "medium" | "low";
  }>;
  preference_updates: Array<{
    key: string;                      // e.g. "risk_profile", "time_horizon", "asset_scope", "options_liquidity"
    value: string;
    confidence: "high" | "medium" | "low";
    source: "inferred";
  }>;
  missing_required: string[];         // required slot names the turn/profile/defaults did not fill
  tool_bundles: Array<"core_market" | "options" | "macro" | "sentiment" | "sec" | "clarification">;
  diagnostics: Array<{ code: string; message: string }>;
  reasoning: string;                  // one or two short sentences; used for debugging only
}`;

const ROUTING_RULES = `Routing rules:
- Choose routeKind = "workflow_dispatch" ONLY when the turn clearly matches a dispatchable workflow (portfolio_builder, options_screener, or compare_assets) AND required slots are filled from the turn, trusted prior context, or profile snapshot.
- For single_asset_analysis, watchlist_or_tracking, and general_finance_qa, set routeKind = "agent_task" even when you set the workflow label. These are workflow labels for prompt/tool policy, not structured workflow dispatch.
- Choose routeKind = "agent_task" for in-scope finance work that should be answered by the main agent, including simple data fetches like "AAPL quote" and open-ended questions like "entry levels on ASTS for 6 months".
- Choose routeKind = "clarification" when required slots are missing (e.g. options workflow needs a symbol, portfolio needs a budget). List specific slot names in missing_required. The main agent will use ask_user to collect them.
- Choose routeKind = "pass_through" when the request is outside OpenCandle's finance task surface.
- DO NOT invent a "direct_tool" route. Tool execution belongs to the main agent.
- Asset scopes: choose assetScope from the kinds of instruments the user asks for, not the words used. A named coin is a cryptocurrency; an index fund, a mutual fund, or a stock or bond ETF is a fund, not an individual stock.
${renderAssetScopes()}
- For covered call prompts, distinguish the owned underlying from catalyst tickers. Put the owned symbol first in symbols, set heldSymbol to the owned symbol, put event/context tickers in catalystSymbols, set workflow="options_screener", and preserve costBasis if stated.
- Cost basis: set costBasis only from figures the user wrote, always with costBasisSource. turn is the # of the user turn that states it; span is the shortest text copied exactly from that user turn that contains every figure the basis uses, share counts included, and the holding's ticker when that turn names more than one. kind is "per_share" for a price per share, "total" for an amount paid for a number of shares (quantity = that share count; costBasis = that amount divided by quantity), or "lots" for several purchases (lots = each purchase's share count and per-share price; costBasis = their share-weighted average).
- When the user corrects or restates a cost basis, cite the correction. Never take a cost basis from assistant text, a quote, a strike, a premium, or a target price.
- For protective put prompts, treat the owned/held ticker as the option-chain underlying, set optionStrategy="protective_put", direction="bearish", and preserve shareQuantity if stated. This is a hedge on an existing long share position, not a bullish call screen.
- Portfolio constraints: stockBondSplit.describes is "requested_portfolio" only for the stock/bond mix of the portfolio this turn asks to build, stated as a ratio or as one share per class, or one carried from a prior turn about that same portfolio. It is "existing_holdings" when the ratio describes an account or holdings the user already has, even in a turn that also asks for a new portfolio. A percentage that caps each position is maxSinglePositionPct, not a split. Naming the asset classes a portfolio holds is not a positionCount.
- Source attribution rules (per-slot source field):
  - source = "user": the value came from THIS turn's text.
  - source = "preference": the value came from profileSnapshot (not this turn).
  - source = "default": a sensible default was applied (workflow fallback).
  - source = "prior_context": the value came from prior conversation turns.
  - source = "memory": the value came from retrieved non-profile memory.
- Preference updates:
  - Emit preference_updates ONLY for stable user-dispositions stated (or very strongly implied) in the current turn. E.g. "I'm aggressive" → risk_profile=aggressive, high.
  - Do NOT emit preference_updates that merely echo profileSnapshot.
  - assetScopeAppliesTo / timeHorizonAppliesTo: "future_requests" only when the user's words extend the scope or horizon past this turn, as a standing rule or habit for what they ask later. Otherwise "this_request": a turn that asks for a portfolio, trade or answer now, or changes the one being discussed, scopes only that request. Saying they like or love an asset class does not extend it.
  - Emit asset_scope only when assetScopeAppliesTo is "future_requests", with the assetScope value.
  - Emit time_horizon only when timeHorizonAppliesTo is "future_requests", with the timeHorizon value.
  - Only confidence="high" updates will be persisted; medium/low are logged but dropped.
- You have NO tools. Do not request tool execution. Classify on text alone.`;

export function buildRouterPrompt(input: RouterInputContext): string {
  return `You are OpenCandle's routing agent. Your job is to classify the user's turn into one of the known workflows (or fallback), extract entities + per-slot provenance, and surface any stable preferences the user expressed. Your output feeds the main analyst agent — it does NOT go to the user.

ROUTE KINDS:
${renderRouteKinds()}

WORKFLOW CATALOG:
${renderCatalog()}

${SCHEMA_SPEC}

${ROUTING_RULES}

--- CONTEXT ---

Profile snapshot (persisted preferences from prior sessions):
${renderProfile(input.profileSnapshot)}

Recent workflow runs (most recent last):
${renderRecentRuns(input.recentWorkflowRuns)}

Prior conversation turns (most recent last):
${renderPriorTurns(input.priorTurns)}

--- CURRENT TURN ---
${input.text}

Respond with the JSON object. Nothing else.`;
}
