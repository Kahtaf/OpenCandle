import {
  CURRENCY_CODES,
  extractEntities,
  isAmbiguousConceptUsage,
  isCurrencyCodeUsage,
  namesStockBondClasses,
} from "./entity-extractor.js";
import {
  computeMissingRequiredSlots,
  isDispatchableWorkflow,
  isRouteKind,
  isToolBundleName,
  selectToolBundles,
  workflowRequiredSlots,
} from "./route-manifest.js";
import { ASSET_SCOPES, buildRouterPrompt } from "./router-prompt.js";
import type {
  RouterDiagnostic,
  RouterInputContext,
  RouterLlmClient,
  RouterOutput,
  RouterPreferenceUpdate,
  RouterRouteKind,
  RouterSlot,
  ToolBundleName,
} from "./router-types.js";
import { mapDteHintToTarget } from "./slot-resolver.js";
import { isSplitStatedInText } from "./split-grounding.js";
import { isStatefulTrackingRequest } from "./stateful-intent.js";
import { disambiguateSymbols } from "./symbol-disambiguator.js";
import type {
  ExtractedEntities,
  PreferenceAppliesTo,
  SlotSource,
  StockBondSplit,
  WorkflowType,
} from "./types.js";

const VALID_WORKFLOWS: ReadonlyArray<Exclude<WorkflowType, "unclassified">> = [
  "portfolio_builder",
  "options_screener",
  "compare_assets",
  "single_asset_analysis",
  "watchlist_or_tracking",
  "general_finance_qa",
];
const VALID_SOURCES = new Set(["user", "preference", "default", "prior_context", "memory"]);
const VALID_CONFIDENCE = new Set(["high", "medium", "low"]);

/**
 * Run the LLM router against the given input context. Retries once on
 * validation failure with a corrective message. Falls back to a minimal
 * `agent_task` output on persistent failure.
 *
 * `signal` carries the run's cancellation through to the client transport. An
 * aborted signal must not open a new request, including the validation retry.
 *
 * The LLM client is injected so unit tests can supply deterministic responses.
 */
export async function route(
  input: RouterInputContext,
  client: RouterLlmClient,
  signal?: AbortSignal,
): Promise<RouterOutput> {
  const prompt = buildRouterPrompt(input);
  if (signal?.aborted) throw abortErrorFor(signal);

  let firstError: string | undefined;
  try {
    const raw = await client.complete(prompt, signal);
    return postProcessRouterOutput(input.text, validateRouterOutput(raw), input);
  } catch (err) {
    // Never turn an abort into the validation retry: that would open a second
    // request for a run the user already stopped.
    if (isAbortLikeError(err, signal)) throw err;
    firstError = err instanceof Error ? err.message : String(err);
  }

  if (signal?.aborted) throw abortErrorFor(signal);

  // Retry once with error feedback.
  try {
    const retryPrompt = `${prompt}\n\n(Your previous response failed validation: ${firstError}. Return a valid JSON object conforming to RouterOutput. Nothing else.)`;
    const raw = await client.complete(retryPrompt, signal);
    return postProcessRouterOutput(input.text, validateRouterOutput(raw), input);
  } catch (err) {
    if (isAbortLikeError(err, signal)) throw err;
    // Persistent failure — return a minimal fallback with regex-extracted symbols.
    return postProcessRouterOutput(input.text, minimalFallback(input.text), input);
  }
}

function isAbortLikeError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === "AbortError";
}

function abortErrorFor(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error("router LLM call aborted");
  error.name = "AbortError";
  return error;
}

export function validateRouterOutput(raw: string): RouterOutput {
  const parsed = parseJsonPayload(raw);

  if (!parsed || typeof parsed !== "object") {
    throw new Error("router output was not a JSON object");
  }
  const obj = parsed as Record<string, unknown>;

  const rawMissingRequired = validateStringArray(obj.missing_required, "missing_required");

  const rawRouteKind = obj.routeKind;
  if (typeof rawRouteKind !== "string" || !isRouteKind(rawRouteKind)) {
    throw new Error(`invalid routeKind: ${JSON.stringify(rawRouteKind)}`);
  }
  const routeKind: RouterRouteKind = rawRouteKind;

  let workflow: RouterOutput["workflow"];
  if (routeKind === "workflow_dispatch") {
    if (
      typeof obj.workflow !== "string" ||
      !VALID_WORKFLOWS.includes(obj.workflow as Exclude<WorkflowType, "unclassified">)
    ) {
      throw new Error(
        `workflow_dispatch requires a valid workflow; got ${JSON.stringify(obj.workflow)}`,
      );
    }
    workflow = obj.workflow as Exclude<WorkflowType, "unclassified">;
  } else if (
    typeof obj.workflow === "string" &&
    VALID_WORKFLOWS.includes(obj.workflow as Exclude<WorkflowType, "unclassified">)
  ) {
    workflow = obj.workflow as Exclude<WorkflowType, "unclassified">;
  }

  const entities = validateEntities(obj.entities);
  const slots = canonicalizeSymbolSlots(workflow, validateSlots(obj.slots));
  const preference_updates = validatePreferenceUpdates(obj.preference_updates);
  const missing_required = rawMissingRequired;
  const tool_bundles = validateToolBundles(obj.tool_bundles);
  const diagnostics = validateDiagnostics(obj.diagnostics);
  const reasoning = typeof obj.reasoning === "string" ? obj.reasoning : "";

  return {
    routeKind,
    workflow,
    entities,
    slots,
    preference_updates,
    missing_required,
    tool_bundles,
    diagnostics,
    reasoning,
  };
}

function parseJsonPayload(raw: string): unknown {
  const trimmed = raw.trim();
  // Tolerate ```json ... ``` fences even though the prompt forbids them.
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(stripped);
  } catch (err) {
    // The schema is written as a TypeScript interface, and some models fill
    // its optional fields with a bare `undefined`, which JSON lacks. Read
    // those as null (absent) rather than losing the whole classification.
    const repaired = bareUndefinedAsNull(stripped);
    if (repaired !== stripped) {
      try {
        return JSON.parse(repaired);
      } catch {
        // Fall through to the original error.
      }
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`router output was not valid JSON: ${msg}`);
  }
}

/** `undefined` written as a value outside any string, replaced with `null`. */
function bareUndefinedAsNull(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      out += char;
      if (char === "\\") {
        out += text[i + 1] ?? "";
        i += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (
      text.startsWith("undefined", i) &&
      !/[\w$]/.test(text[i + 9] ?? "") &&
      /[:,[]\s*$/.test(out)
    ) {
      out += "null";
      i += 8;
      continue;
    }
    out += char;
  }
  return out;
}

/**
 * The router's position count. The router can read the two asset classes of
 * "a stock and bond portfolio" as 2 positions, so on a request about a
 * stock/bond mix a count of 2 stands only when the request names two tickers
 * or states the count, or the router carried it from earlier context. Every
 * other count is the router's reading of the request, including counts in
 * words ("three stock ETFs and two bond ETFs", "a dozen funds").
 */
function routerPositionCount(
  text: string,
  count: number | undefined,
  symbols: string[],
  namesStockBondMix: boolean,
  countSource: SlotSource | undefined,
): number | undefined {
  if (count !== 2 || !namesStockBondMix || symbols.length === count) return count;
  if (countSource !== undefined && countSource !== "user" && countSource !== "default") {
    return count;
  }
  return /\b(?:2|two|pair|couple)\b/i.test(text) ? count : undefined;
}

/**
 * A router split the router says describes the portfolio being built: stock
 * and bond shares in percent, summing to 100. A ratio about holdings the user
 * already has, or any malformed split, is dropped rather than guessed at.
 */
function validStockBondSplit(raw: unknown): StockBondSplit | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { stocks, bonds, describes } = raw as Record<string, unknown>;
  if (describes !== "requested_portfolio") return undefined;
  if (typeof stocks !== "number" || typeof bonds !== "number") return undefined;
  if (!Number.isFinite(stocks) || !Number.isFinite(bonds)) return undefined;
  if (stocks < 0 || bonds < 0 || Math.abs(stocks + bonds - 100) > 0.5) return undefined;
  return { stocks, bonds };
}

function validateEntities(raw: unknown): ExtractedEntities {
  if (!raw || typeof raw !== "object") {
    throw new Error("entities must be an object");
  }
  const e = raw as Record<string, unknown>;
  const symbols = validateStringArray(e.symbols, "entities.symbols").map((s) => s.toUpperCase());

  const out: ExtractedEntities = { symbols };
  if (typeof e.budget === "number") out.budget = e.budget;
  if (typeof e.maxPremium === "number") out.maxPremium = e.maxPremium;
  if (typeof e.costBasis === "number") out.costBasis = e.costBasis;
  if (typeof e.shareQuantity === "number") out.shareQuantity = e.shareQuantity;
  if (typeof e.timeHorizon === "string") out.timeHorizon = e.timeHorizon;
  const timeHorizonAppliesTo = knownAppliesTo(e.timeHorizonAppliesTo);
  if (timeHorizonAppliesTo) out.timeHorizonAppliesTo = timeHorizonAppliesTo;
  if (
    typeof e.positionCount === "number" &&
    Number.isInteger(e.positionCount) &&
    e.positionCount >= 1 &&
    e.positionCount <= 50
  ) {
    out.positionCount = e.positionCount;
  }
  if (
    typeof e.maxSinglePositionPct === "number" &&
    Number.isFinite(e.maxSinglePositionPct) &&
    e.maxSinglePositionPct > 0 &&
    e.maxSinglePositionPct <= 100
  ) {
    out.maxSinglePositionPct = e.maxSinglePositionPct;
  }
  const assetScope = knownAssetScope(e.assetScope);
  if (assetScope) out.assetScope = assetScope;
  const assetScopeAppliesTo = knownAppliesTo(e.assetScopeAppliesTo);
  if (assetScopeAppliesTo) out.assetScopeAppliesTo = assetScopeAppliesTo;
  const stockBondSplit = validStockBondSplit(e.stockBondSplit);
  if (stockBondSplit) out.stockBondSplit = stockBondSplit;
  if (typeof e.riskProfile === "string") out.riskProfile = e.riskProfile;
  if (e.direction === "bullish" || e.direction === "bearish") out.direction = e.direction;
  if (typeof e.dteHint === "string") out.dteHint = e.dteHint;
  if (e.optionStrategy === "covered_call" || e.optionStrategy === "protective_put")
    out.optionStrategy = e.optionStrategy;
  if (typeof e.heldSymbol === "string") out.heldSymbol = e.heldSymbol.toUpperCase();
  const catalystSymbols = validateStringArray(e.catalystSymbols, "entities.catalystSymbols").map(
    (s) => s.toUpperCase(),
  );
  if (catalystSymbols.length > 0) out.catalystSymbols = catalystSymbols;
  const compareMetrics = validateStringArray(e.compareMetrics, "entities.compareMetrics");
  if (compareMetrics.length > 0) out.compareMetrics = compareMetrics;
  return out;
}

export function postProcessRouterOutput(
  text: string,
  output: RouterOutput,
  inputContext?: Pick<RouterInputContext, "priorTurns" | "profileSnapshot" | "portfolioPositions">,
): RouterOutput {
  const extracted = extractEntities(text);
  const diagnostics: RouterDiagnostic[] = [...output.diagnostics];
  const symbolsAfterAmbiguousFilter = output.entities.symbols.filter(
    (symbol) => !isAmbiguousConceptUsage(text, symbol),
  );
  const droppedAmbiguousSymbols = output.entities.symbols.filter(
    (symbol) => !symbolsAfterAmbiguousFilter.includes(symbol),
  );
  const userDteTarget =
    output.workflow === "options_screener" &&
    output.slots.dte_target?.source === "user" &&
    typeof output.slots.dte_target.value === "string"
      ? output.slots.dte_target.value
      : undefined;
  const extractedDteShouldWin =
    extracted.dteHint !== undefined &&
    (extracted.dteHint.startsWith("0-") ||
      (userDteTarget === undefined && mapDteHintToTarget(output.entities.dteHint) === undefined));
  const authoritativeTimeHorizon = extracted.timeHorizon?.replace(/^(\d+)_years$/, "$1y");
  const normalizedSlots = { ...output.slots };
  if (extracted.budget !== undefined && output.workflow === "portfolio_builder") {
    normalizedSlots.budget = {
      value: extracted.budget,
      source: "user",
      confidence: "high",
    };
  }
  if (authoritativeTimeHorizon) {
    normalizedSlots.time_horizon = {
      value: authoritativeTimeHorizon,
      source: "user",
      confidence: "high",
    };
  }
  const emittedRiskSource = output.slots.risk_profile?.source;
  const hasContextBackedRiskSlot =
    (emittedRiskSource === "preference" ||
      emittedRiskSource === "memory" ||
      emittedRiskSource === "prior_context") &&
    typeof output.slots.risk_profile?.value === "string";
  const contextBackedRiskProfile = hasContextBackedRiskSlot
    ? output.entities.riskProfile
    : undefined;
  const resolvedRiskProfile = extracted.riskProfile ?? contextBackedRiskProfile;
  if (extracted.riskProfile) {
    normalizedSlots.risk_profile = {
      value: extracted.riskProfile,
      source: "user",
      confidence: "high",
    };
  } else if (!hasContextBackedRiskSlot) {
    delete normalizedSlots.risk_profile;
  }
  const groundedSplit = splitStatedByUser(output.entities.stockBondSplit, text, inputContext);
  if (output.entities.stockBondSplit && !groundedSplit) {
    diagnostics.push({
      code: "stock_bond_split_not_stated",
      message: `dropped router split ${output.entities.stockBondSplit.stocks}/${output.entities.stockBondSplit.bonds}: the user's words do not state it`,
    });
  }
  let next: RouterOutput = {
    ...output,
    slots: normalizedSlots,
    preference_updates: output.preference_updates.filter(
      (update) =>
        (update.key !== "risk_profile" || extracted.riskProfile !== undefined) &&
        (update.key !== "time_horizon" ||
          output.entities.timeHorizonAppliesTo === "future_requests") &&
        (update.key !== "asset_scope" || output.entities.assetScopeAppliesTo === "future_requests"),
    ),
    entities: {
      ...output.entities,
      symbols: symbolsAfterAmbiguousFilter,
      budget:
        extracted.budget ??
        (output.workflow === "portfolio_builder" ? output.entities.budget : undefined),
      maxPremium: output.entities.maxPremium ?? extracted.maxPremium,
      timeHorizon: authoritativeTimeHorizon ?? output.entities.timeHorizon,
      riskProfile: resolvedRiskProfile,
      assetScope: output.entities.assetScope ?? extracted.assetScope,
      positionCount:
        routerPositionCount(
          text,
          output.entities.positionCount,
          symbolsAfterAmbiguousFilter,
          output.entities.stockBondSplit !== undefined || namesStockBondClasses(text),
          output.slots.position_count?.source,
        ) ?? extracted.positionCount,
      maxSinglePositionPct: output.entities.maxSinglePositionPct ?? extracted.maxSinglePositionPct,
      // Only the router can tell which portfolio a ratio describes ("my 401k
      // is 70/30, build me…") or whether a percentage is a per-position cap,
      // and its split stands only when the user wrote those numbers.
      stockBondSplit: groundedSplit,
      compareMetrics: mergeStringArrays(output.entities.compareMetrics, extracted.compareMetrics),
      direction: output.entities.direction ?? extracted.direction,
      optionStrategy: output.entities.optionStrategy ?? extracted.optionStrategy,
      costBasis: output.entities.costBasis ?? extracted.costBasis,
      shareQuantity: output.entities.shareQuantity ?? extracted.shareQuantity,
      heldSymbol:
        extracted.heldSymbol ??
        (output.workflow === "options_screener" ? output.entities.heldSymbol : undefined),
      catalystSymbols: output.entities.catalystSymbols ?? extracted.catalystSymbols,
      dteHint:
        output.workflow === "options_screener"
          ? extractedDteShouldWin
            ? extracted.dteHint
            : (output.entities.dteHint ?? extracted.dteHint)
          : output.entities.dteHint,
    },
    diagnostics,
  };

  if (/\b(?:same question|same (?:analysis|comparison)|what about)\b/i.test(text)) {
    const priorText =
      [...(inputContext?.priorTurns ?? [])]
        .reverse()
        .find((turn) => turn.role === "user" && extractEntities(turn.text).symbols.length > 0)
        ?.text ?? "";
    const priorSymbols = extractEntities(priorText).symbols.filter(
      (symbol) =>
        symbolPosition(priorText, symbol) !== Number.MAX_SAFE_INTEGER &&
        disambiguateSymbols([symbol], priorText).kept.length > 0,
    );
    const carriedSymbols = mergeSymbols(next.entities.symbols, priorSymbols);
    if (!sameStringArray(carriedSymbols, next.entities.symbols)) {
      diagnostics.push({
        code: "prior_context_symbols_recovered",
        message: "explicit follow-up retained symbols from prior conversation context",
      });
      next = {
        ...next,
        entities: { ...next.entities, symbols: carriedSymbols },
        diagnostics,
      };
    }
  }

  // The entity block above runs before follow-up symbol recovery, so the model's
  // cost basis is validated here against the final resolved symbols. This keeps
  // the extracted fallback and the model's original candidate untouched.
  next = {
    ...next,
    entities: {
      ...next.entities,
      costBasis: resolveCostBasis(
        text,
        output.entities.costBasis,
        extracted.costBasis,
        extracted.heldSymbol,
        inputContext,
        next.entities.symbols,
        // An existing-position option request is later rewritten onto the
        // extracted holding, so its basis is validated against that holding.
        next.workflow === "options_screener" && isExistingPositionOptionRequest(text, extracted)
          ? extracted.heldSymbol
          : undefined,
      ),
    },
  };

  if (isPortfolioEvaluationRequest(text)) {
    const savedSymbols = inputContext?.portfolioPositions?.map((position) => position.symbol) ?? [];
    const savedRiskProfile = readProfileString(inputContext?.profileSnapshot, "risk_profile");
    if (savedSymbols.length > 0 || savedRiskProfile) {
      if (!diagnostics.some(({ code }) => code === "saved_portfolio_context_recovered")) {
        diagnostics.push({
          code: "saved_portfolio_context_recovered",
          message: "existing-portfolio review retained saved holdings and risk profile context",
        });
      }
      next = {
        ...next,
        entities: {
          ...next.entities,
          symbols: mergeSymbols(next.entities.symbols, savedSymbols),
          riskProfile: next.entities.riskProfile ?? savedRiskProfile,
        },
        slots:
          savedRiskProfile && !next.slots.risk_profile
            ? {
                ...next.slots,
                risk_profile: {
                  value: savedRiskProfile,
                  source: "preference",
                  confidence: "high",
                },
              }
            : next.slots,
        diagnostics,
      };
    }
  }

  if (next.workflow === "compare_assets") {
    const comparisonContext = [
      text,
      ...(inputContext?.priorTurns.map((turn) => turn.text) ?? []),
    ].join("\n");
    const restorableExtractedSymbols = extracted.symbols.filter(
      (symbol) => disambiguateSymbols([symbol], text).kept.length > 0,
    );
    const contextPresentOutputSymbols = next.entities.symbols.filter(
      (symbol) => symbolPosition(comparisonContext, symbol) !== Number.MAX_SAFE_INTEGER,
    );
    const comparisonSymbols =
      restorableExtractedSymbols.length >= 2
        ? mergeSymbols(restorableExtractedSymbols, contextPresentOutputSymbols)
        : mergeSymbols(next.entities.symbols, restorableExtractedSymbols);
    const orderedSymbols = orderSymbolsByText(text, comparisonSymbols);
    if (!sameStringArray(orderedSymbols, next.entities.symbols)) {
      diagnostics.push({
        code: "compare_symbols_canonicalized",
        message: "compare symbols restored from deterministic extraction and ordered by user text",
      });
      next = {
        ...next,
        entities: {
          ...next.entities,
          symbols: orderedSymbols,
        },
        slots: syncSymbolListSlot(next.slots, orderedSymbols),
        diagnostics,
      };
    }

    // Prior-turn symbols merged into the slot (by the model or by the sync
    // above) must not claim user provenance: the user typed only what is in
    // this turn's text, and the Assumptions block renders slot sources.
    // preference/memory/default sources legitimately reference out-of-text
    // symbols and are left alone.
    if (symbolsSlotClaimsPriorTurnUserProvenance(next.slots, text, inputContext?.priorTurns)) {
      diagnostics.push({
        code: "symbols_slot_provenance_prior_context",
        message:
          "compare symbols slot includes symbols absent from the user text; source downgraded from user to prior_context",
      });
      next = {
        ...next,
        slots: {
          ...next.slots,
          symbols: {
            ...next.slots.symbols,
            source: "prior_context",
          },
        },
        diagnostics,
      };
    }
  }

  // The DTE horizon is a named historical loss class; when the model drops
  // the slot on an options dispatch, the deterministic extraction preserves
  // the user's stated range (mirrors the profile risk-slot fill below).
  const dteHint = next.entities.dteHint ?? extracted.dteHint;
  const extractedMaximumDteTarget = extracted.dteHint?.startsWith("0-")
    ? mapDteHintToTarget(extracted.dteHint)
    : undefined;
  const shouldCorrectMaximumDte =
    extractedMaximumDteTarget !== undefined &&
    next.slots.dte_target?.value !== extractedMaximumDteTarget;
  if (
    next.workflow === "options_screener" &&
    (!next.slots.dte_target || shouldCorrectMaximumDte) &&
    dteHint
  ) {
    const dteTarget = mapDteHintToTarget(dteHint);
    if (dteTarget) {
      diagnostics.push({
        code: shouldCorrectMaximumDte
          ? "dte_slot_corrected_from_extraction"
          : "dte_slot_filled_from_extraction",
        message: shouldCorrectMaximumDte
          ? "dte_target slot corrected from explicit maximum horizon extraction"
          : "dte_target slot filled from deterministic horizon extraction",
      });
      next = {
        ...next,
        slots: {
          ...next.slots,
          dte_target: {
            value: dteTarget,
            source: "user",
            confidence: "high",
          },
        },
        diagnostics,
      };
    }
  }

  // Model-vocabulary synonyms for the canonical asset_scope value
  // ("etf_only" for "etf_focused") drift saved preferences and slot
  // consumers onto private vocabularies; canonicalize before the echo
  // suppression below so restatements still match the profile.
  next = canonicalizeAssetScopeVocabulary(withLastingPreferenceUpdates(next, output.entities));

  // A preference update that restates the saved profile value is an echo,
  // not a change; writing it pollutes preference provenance (the
  // preference-ECHO contract, fixture 029).
  const echoedUpdates = next.preference_updates.filter(
    (update) => readProfileString(inputContext?.profileSnapshot, update.key) === update.value,
  );
  if (echoedUpdates.length > 0) {
    diagnostics.push({
      code: "preference_echo_suppressed",
      message: `dropped preference update(s) restating the saved profile: ${echoedUpdates
        .map((update) => update.key)
        .join(", ")}`,
    });
    next = {
      ...next,
      preference_updates: next.preference_updates.filter(
        (update) => !echoedUpdates.includes(update),
      ),
      diagnostics,
    };
  }

  const assetChoice = readAssetChoice(text, disambiguateSymbols(extracted.symbols, text).kept);

  if (
    next.workflow !== "compare_assets" &&
    next.workflow !== "options_screener" &&
    extracted.symbols.length >= 2 &&
    (isPlainMultiAssetComparisonRequest(text) || assetChoice !== undefined)
  ) {
    diagnostics.push({
      code: "explicit_comparison_recovered",
      message: "explicit multi-asset comparison recovered from deterministic symbol extraction",
    });
    next = {
      ...next,
      routeKind: "workflow_dispatch",
      workflow: "compare_assets",
      entities: {
        ...next.entities,
        symbols: assetChoice ?? orderSymbolsByText(text, extracted.symbols),
      },
      slots: removeSymbolSlots(next.slots),
      missing_required: [],
      diagnostics,
    };
  }

  const profileRiskProfile = readProfileString(inputContext?.profileSnapshot, "risk_profile");
  if (
    next.workflow === "portfolio_builder" &&
    profileRiskProfile &&
    !next.slots.risk_profile &&
    !next.entities.riskProfile
  ) {
    diagnostics.push({
      code: "profile_risk_slot_filled",
      message: "risk_profile slot filled from investor profile snapshot",
    });
    next = {
      ...next,
      slots: {
        ...next.slots,
        risk_profile: {
          value: profileRiskProfile,
          source: "preference",
          confidence: "high",
        },
      },
      diagnostics,
    };
  }

  if (
    next.routeKind === "pass_through" &&
    extracted.riskProfile &&
    isConversationalRiskPreferenceUpdate(text, inputContext)
  ) {
    diagnostics.push({
      code: "conversational_risk_preference_recovered",
      message: "risk preference update recovered from profile/prior-turn context",
    });
    next = {
      ...next,
      routeKind: "agent_task",
      entities: {
        ...next.entities,
        riskProfile: extracted.riskProfile,
      },
      slots: {
        ...next.slots,
        risk_profile: {
          value: extracted.riskProfile,
          source: "user",
          confidence: "high",
        },
      },
      preference_updates: ensurePreferenceUpdate(next.preference_updates, {
        key: "risk_profile",
        value: extracted.riskProfile,
        confidence: "high",
        source: "inferred",
      }),
      diagnostics,
    };
  }

  if (
    next.workflow === "options_screener" &&
    isExistingPositionOptionRequest(text, extracted) &&
    extracted.heldSymbol
  ) {
    const trustedSymbols = mergeSymbols([extracted.heldSymbol], extracted.symbols);
    const reorderedSymbols = [
      extracted.heldSymbol,
      ...trustedSymbols.filter((symbol) => symbol !== extracted.heldSymbol),
    ];
    if (next.entities.symbols[0] !== extracted.heldSymbol) {
      diagnostics.push({
        code:
          extracted.optionStrategy === "protective_put"
            ? "existing_position_underlying_corrected"
            : "covered_call_underlying_corrected",
        message: `using owned position ${extracted.heldSymbol} as the option-chain underlying`,
      });
    }
    const savedPosition = readPortfolioPosition(
      inputContext?.portfolioPositions,
      extracted.heldSymbol,
    );
    const optionStrategy = extracted.optionStrategy ?? next.entities.optionStrategy;
    next = {
      ...next,
      entities: {
        ...next.entities,
        symbols: reorderedSymbols,
        optionStrategy,
        direction: extracted.direction ?? next.entities.direction,
        heldSymbol: extracted.heldSymbol,
        catalystSymbols:
          reorderedSymbols.length > 1
            ? reorderedSymbols.filter((symbol) => symbol !== extracted.heldSymbol)
            : undefined,
        // The basis was already validated against this holding (falling back to
        // the extractor), so keep it and use the saved position only when absent.
        costBasis: next.entities.costBasis ?? savedPosition?.costBasis,
        shareQuantity:
          extracted.shareQuantity ?? savedPosition?.quantity ?? next.entities.shareQuantity,
        dteHint: extracted.dteHint ?? next.entities.dteHint,
      },
      slots:
        optionStrategy && !next.slots.strategy
          ? {
              ...next.slots,
              strategy: { value: optionStrategy, source: "user", confidence: "high" },
            }
          : next.slots,
      diagnostics,
    };
  }

  if (
    next.workflow === "options_screener" &&
    isOptionsEducationOrSuitabilityRequest(text) &&
    !isSpecificOptionContractSelectionRequest(text)
  ) {
    diagnostics.push({
      code: "options_workflow_corrected_to_policy_task",
      message:
        "options education or suitability prompt should use policy-card synthesis, not contract-screen workflow dispatch",
    });
    next = {
      ...next,
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      missing_required: [],
      slots: removeSymbolSlots(next.slots),
      diagnostics,
    };
  }

  if (
    next.workflow === "options_screener" &&
    mergeSymbols(next.entities.symbols, extracted.symbols).length >= 2 &&
    (isPlainMultiAssetComparisonRequest(text) || assetChoice !== undefined)
  ) {
    diagnostics.push({
      code: "options_comparison_corrected_to_compare_assets",
      message:
        "explicit multi-asset comparison without option contract language should use compare_assets",
    });
    next = {
      ...next,
      routeKind: "workflow_dispatch",
      workflow: "compare_assets",
      missing_required: [],
      entities: {
        ...next.entities,
        symbols:
          assetChoice ??
          orderSymbolsByText(text, mergeSymbols(extracted.symbols, next.entities.symbols)),
        direction: undefined,
        dteHint: undefined,
        optionStrategy: undefined,
      },
      slots: assetChoice ? removeSymbolSlots(next.slots) : next.slots,
      diagnostics,
    };
  }

  if (next.routeKind === "workflow_dispatch" && !isDispatchableWorkflow(next.workflow)) {
    diagnostics.push({
      code: "route_kind_corrected_to_agent_task",
      message: next.workflow
        ? `${next.workflow} is not a dispatchable workflow`
        : "workflow_dispatch requires a dispatchable workflow",
    });
    next = {
      ...next,
      routeKind: "agent_task",
      diagnostics,
    };
  }

  // The router sometimes asks for clarification on a turn whose own chosen
  // workflow already has every required slot filled. Promote it rather than
  // asking the user for something the turn already supplied.
  if (
    next.routeKind === "clarification" &&
    isDispatchableWorkflow(next.workflow) &&
    computeMissingRequiredSlots(next.workflow, next.entities, next.slots, []).length === 0
  ) {
    diagnostics.push({
      code: "unnecessary_clarification_corrected",
      message: `${next.workflow} already has every required slot`,
    });
    next = {
      ...next,
      routeKind: "workflow_dispatch",
      missing_required: [],
      diagnostics,
    };
  }

  if (
    (next.workflow === "compare_assets" || next.workflow === "portfolio_builder") &&
    isStatefulTrackingRequest(text)
  ) {
    diagnostics.push({
      code: "stateful_tracking_corrected_to_agent_task",
      message:
        "portfolio/watchlist tracking mutation should use stateful tracking tools, not compare or construction workflow dispatch",
    });
    next = {
      ...next,
      routeKind: "agent_task",
      workflow: "watchlist_or_tracking",
      missing_required: [],
      entities: {
        ...next.entities,
        symbols: filterCurrencyUnitSymbols(text, next.entities.symbols),
      },
      slots: removeCurrencyUnitSymbolSlots(text, next.slots),
      diagnostics,
    };
  }

  if (next.routeKind === "agent_task" && isDispatchableWorkflow(next.workflow)) {
    diagnostics.push({
      code: "dispatchable_workflow_corrected_to_workflow_dispatch",
      message: `${next.workflow} is a dispatchable workflow`,
    });
    next = {
      ...next,
      routeKind: "workflow_dispatch",
      diagnostics,
    };
  }

  if (
    next.workflow === "compare_assets" &&
    next.entities.symbols.length < 2 &&
    isExplicitMacroDataRequest(text)
  ) {
    diagnostics.push({
      code: "compare_route_corrected_to_macro_task",
      message: "macro/source acronyms were not explicit tickers",
    });
    next = {
      ...next,
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      missing_required: [],
      slots: removeSymbolSlots(next.slots),
      diagnostics,
    };
  }

  if (next.workflow === "compare_assets" && isPortfolioEvaluationRequest(text)) {
    diagnostics.push({
      code: "portfolio_evaluation_corrected_to_agent_task",
      message:
        "existing portfolio/allocation risk review should not be reduced to asset comparison",
    });
    next = {
      ...next,
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      missing_required: [],
      diagnostics,
    };
  }

  if (
    next.routeKind === "agent_task" &&
    !next.workflow &&
    next.entities.symbols.length === 0 &&
    isExplicitMacroDataRequest(text)
  ) {
    diagnostics.push({
      code: "macro_task_inferred_from_prompt",
      message: "macro data terms were present without explicit tickers",
    });
    next = {
      ...next,
      workflow: "general_finance_qa",
      diagnostics,
    };
  }

  if (next.workflow === "portfolio_builder" && isCryptoSizingRequest(text)) {
    diagnostics.push({
      code: "crypto_sizing_corrected_to_agent_task",
      message:
        "crypto allocation-range and drawdown questions are advisory tradeoffs, not portfolio construction",
    });
    next = {
      ...next,
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      missing_required: [],
      diagnostics,
    };
  }

  if (next.workflow === "portfolio_builder" && isPortfolioEvaluationRequest(text)) {
    diagnostics.push({
      code: "portfolio_evaluation_corrected_to_agent_task",
      message:
        "existing portfolio/allocation evaluation does not require portfolio-construction budget",
    });
    next = {
      ...next,
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      missing_required: [],
      diagnostics,
    };
  }

  if (
    next.workflow === "portfolio_builder" &&
    next.entities.symbols.length >= 2 &&
    isPortfolioTradeoffComparisonRequest(text)
  ) {
    diagnostics.push({
      code: "portfolio_tradeoff_corrected_to_compare_assets",
      message:
        "explicit multi-asset tradeoff question should compare the requested assets before constructing a portfolio",
    });
    next = {
      ...next,
      routeKind: "workflow_dispatch",
      workflow: "compare_assets",
      missing_required: [],
      diagnostics,
    };
  }

  if (next.workflow === "single_asset_analysis" && isSpecializedSingleAssetPolicyRequest(text)) {
    diagnostics.push({
      code: "single_asset_workflow_corrected_to_general_policy_task",
      message: "prompt asks for policy-card planning outside a single-asset buy/sell analysis",
    });
    next = {
      ...next,
      workflow: "general_finance_qa",
      diagnostics,
    };
  }

  const disambiguated = disambiguateSymbols(next.entities.symbols, text);
  if (disambiguated.dropped.length > 0) {
    for (const drop of disambiguated.dropped) {
      diagnostics.push({
        code: "symbol_dropped",
        message: `${drop.token} dropped: ${drop.reason}`,
        details: {
          token: drop.token,
          reason: drop.reason,
          signalsChecked: drop.signalsChecked,
          source: "llm",
        },
      });
    }
    next = {
      ...next,
      entities: {
        ...next.entities,
        symbols: disambiguated.kept,
      },
      slots: removeDroppedSymbolSlots(
        next.slots,
        disambiguated.dropped.map((drop) => drop.token),
      ),
      diagnostics,
    };
  }

  if (
    next.workflow === "compare_assets" &&
    (disambiguated.dropped.length > 0 || droppedAmbiguousSymbols.length > 0) &&
    next.entities.symbols.length < 2 &&
    isExplicitMacroDataRequest(text)
  ) {
    diagnostics.push({
      code: "compare_route_corrected_to_macro_task",
      message: "macro/source acronyms were not explicit tickers",
    });
    next = {
      ...next,
      routeKind: "agent_task",
      workflow: "general_finance_qa",
      missing_required: [],
      slots: removeSymbolSlots(next.slots),
      diagnostics,
    };
  }

  if (
    next.routeKind !== "clarification" &&
    next.entities.symbols.length === 0 &&
    (inputContext?.priorTurns.length ?? 0) === 0 &&
    isUnresolvedInstrumentReference(text)
  ) {
    diagnostics.push({
      code: "unresolved_instrument_reference",
      message: "market request uses an unresolved instrument reference",
    });
    next = {
      ...next,
      routeKind: "clarification",
      missing_required: ["symbol"],
      diagnostics,
    };
  }

  const missingRequired = computeMissingRequiredSlots(
    next.workflow,
    next.entities,
    next.slots,
    next.missing_required,
  );
  if (missingRequired.length > 0 && next.routeKind !== "pass_through") {
    if (next.routeKind !== "clarification") {
      diagnostics.push({
        code: "route_kind_corrected_to_clarification",
        message: `missing required slots: ${missingRequired.join(", ")}`,
      });
    }
    next = {
      ...next,
      routeKind: "clarification",
      missing_required: missingRequired,
      diagnostics,
    };
  }

  const selectedToolBundles = isConceptualEducationRequest(text, next)
    ? []
    : selectToolBundles(next);
  if (isExplicitMacroDataRequest(text) && !selectedToolBundles.includes("macro")) {
    selectedToolBundles.push("macro");
    diagnostics.push({
      code: "macro_tool_bundle_recovered",
      message: "explicit macro data request retained the macro tool bundle",
    });
  }
  if (selectedToolBundles.length === 0 && isConceptualEducationRequest(text, next)) {
    diagnostics.push({
      code: "conceptual_education_no_tools",
      message: "conceptual education prompt does not need live finance tools",
    });
  }
  const emittedUnsupported = next.tool_bundles.filter(
    (bundle) => !selectedToolBundles.includes(bundle),
  );
  if (emittedUnsupported.length > 0) {
    diagnostics.push({
      code: "tool_bundles_corrected",
      message: `unsupported emitted bundles dropped: ${emittedUnsupported.join(", ")}`,
    });
  }

  return omitUndefined({
    ...next,
    tool_bundles: selectedToolBundles,
    diagnostics,
  });
}

function isExplicitMacroDataRequest(text: string): boolean {
  return /\b(?:get_economic_data|fred|cpi|inflation|fed\s+funds?|unemployment|gdp|macro|fear\s*(?:&|and)\s*greed)\b/i.test(
    text,
  );
}

function isConceptualEducationRequest(text: string, output: RouterOutput): boolean {
  if (output.routeKind !== "agent_task") return false;
  if (output.entities.symbols.length > 0) return false;
  if (isForwardLookingMacroContextRequest(text)) return false;
  if (
    /\b(?:current|recent|today|right now|latest|news|sentiment|build|portfolio|buy|sell|allocate|compare)\b/i.test(
      text,
    )
  ) {
    return false;
  }
  return /\b(?:explain|what is|define|how (?:do|should|to)|teach me|help me understand)\b/i.test(
    text,
  );
}

function isForwardLookingMacroContextRequest(text: string): boolean {
  return (
    /\b(?:rates?|rate\s*cuts?|fed|inflation|macro)\b/i.test(text) &&
    /\b(?:next\s+(?:year|12\s*months?)|over\s+the\s+next|outlook|affect|impact|falling|rising)\b/i.test(
      text,
    )
  );
}

function isCoveredCallRequest(text: string): boolean {
  return /\bcovered\s+calls?\b/i.test(text);
}

function isUnresolvedInstrumentReference(text: string): boolean {
  return (
    /\b(?:news|price|quote|earnings|analysis|analy[sz]e|outlook)\b/i.test(text) &&
    /\b(?:that|this)\s+(?:one\s+)?(?:[a-z-]+\s+){0,2}(?:stock|ticker|company|etf|fund|crypto)\b/i.test(
      text,
    )
  );
}

function isPortfolioEvaluationRequest(text: string): boolean {
  const lower = text.toLowerCase();
  const hasEvaluationIntent =
    /\b(?:evaluat(?:e|ion)|review|assess|analy[sz]e|prospects?|risks?|risky|opportunities?|mitigat(?:e|ion)|adjust(?:ment)?|change|rebalance|diversify|concentration|overweight|underweight|expos(?:ed|ure)|target\s+bands?|drift|worried|crash|protect|protection|missing\s+out\s+on\s+growth)\b/.test(
      lower,
    );
  const hasExplicitPortfolioSubject =
    /\b(?:portfolio|allocation|asset\s+allocation|60\/40|holdings?|positions?)\b/.test(lower);
  const hasOwnedAssetMix =
    /\b(?:my|current|have|holding|hold|own|invested|positions?|\d+(?:\.\d+)?%)\b/.test(lower) &&
    /\b(?:equity|fixed\s+income|bonds?|cash|stocks?|etfs?|funds?)\b/.test(lower);
  const hasExplicitConstructionIntent =
    /\b(?:build|construct|put\s+together)\b/.test(lower) && hasExplicitPortfolioSubject;
  const hasFundedConstructionIntent =
    /\b(?:create|invest|allocate)\b/.test(lower) &&
    /\$\s*\d|\b\d[\d,]*(?:\.\d+)?\s*(?:k|usd|cad|eur|gbp|jpy|aud|chf)\b|\bbudget\b|\bcapital\b/.test(
      lower,
    );
  return (
    hasEvaluationIntent &&
    (hasExplicitPortfolioSubject || hasOwnedAssetMix) &&
    !hasExplicitConstructionIntent &&
    !hasFundedConstructionIntent
  );
}

function filterCurrencyUnitSymbols(text: string, symbols: string[]): string[] {
  return symbols.filter((symbol) => !isCurrencyCodeUsage(text, symbol));
}

function removeCurrencyUnitSymbolSlots(
  text: string,
  slots: Record<string, RouterSlot>,
): Record<string, RouterSlot> {
  const next = { ...slots };
  for (const key of ["symbol", "symbols"]) {
    const slot = next[key];
    if (!slot) continue;
    if (Array.isArray(slot.value)) {
      const value = slot.value.filter(
        (item) => typeof item !== "string" || !isCurrencyCodeUsage(text, item.toUpperCase()),
      );
      if (value.length === 0) delete next[key];
      else next[key] = { ...slot, value };
      continue;
    }
    if (typeof slot.value === "string" && isCurrencyCodeUsage(text, slot.value.toUpperCase())) {
      delete next[key];
    }
  }
  return next;
}

function isPortfolioTradeoffComparisonRequest(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /\b(?:prioritize|tradeoffs?|growth[-\s]?oriented|dividend|income|which\s+(?:one|is)\s+better|should\s+i)\b/.test(
      lower,
    ) && /\b(?:or|vs\.?|versus|compare)\b/.test(lower)
  );
}

function isCryptoSizingRequest(text: string): boolean {
  const lower = text.toLowerCase();
  const hasPortfolioConstructionIntent =
    /\b(?:build|create|construct|put\s+together)\b/.test(lower) &&
    /\b(?:portfolio|allocation)\b/.test(lower);
  if (hasPortfolioConstructionIntent) return false;
  return (
    /\b(?:btc|bitcoin|crypto)\b/.test(lower) &&
    /\b(?:allocation|range|position\s+size|sizing|exposure|drawdown)\b/.test(lower)
  );
}

function isSpecializedSingleAssetPolicyRequest(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /\b(?:ticker|symbol|formerly|old ticker|earnings are|earnings tonight)\b/.test(lower) ||
    /\b(?:today|right now|this morning|after close|moved|catalyst)\b/.test(lower) ||
    /\b(?:sentiment|mood|reddit|twitter|x\/twitter)\b/.test(lower) ||
    /\b(?:filing|10-k|10-q|8-k|sec)\b/.test(lower)
  );
}

function isExistingPositionOptionRequest(text: string, extracted: ExtractedEntities): boolean {
  return isCoveredCallRequest(text) || extracted.optionStrategy !== undefined;
}

function isOptionsEducationOrSuitabilityRequest(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /\b(?:how\s+does|how\s+do|explain|what\s+is|good\s+idea|make\s+sense|suitable|suitability|is\s+it\s+(?:good|worth|smart))\b/.test(
      lower,
    ) &&
    /\b(?:covered\s+calls?|protective\s+puts?|options?|selling\s+calls?|option\s+income)\b/.test(
      lower,
    )
  );
}

function readAssetChoice(
  text: string,
  trustedSymbols: readonly string[],
): [string, string] | undefined {
  if (
    hasExplicitOptionContractLanguage(text.toLowerCase()) ||
    isStatefulTrackingRequest(text) ||
    (/\b(?:build|create|construct|put\s+together)\b/i.test(text) &&
      /\b(?:portfolio|allocation)\b/i.test(text))
  ) {
    return undefined;
  }

  const choices = text.matchAll(
    /(?:^|[.!?;]\s*|,\s*)(?:should\s+I\s+(?:use|buy|hold|choose|prioritize)|would\s+you\s+choose|which\s+should\s+I\s+hold,?)\s+\$?([A-Z][A-Z0-9]*(?:[.-][A-Z0-9]+)*)\s+or\s+\$?([A-Z][A-Z0-9]*(?:[.-][A-Z0-9]+)*)(?=\s*(?:[?!;]|\.(?:\s|$)|$|(?:for|as|over|in|with)\b))/gi,
  );
  for (const match of choices) {
    const first = match[1]?.toUpperCase();
    const second = match[2]?.toUpperCase();
    if (
      first &&
      second &&
      first !== second &&
      trustedSymbols.includes(first) &&
      trustedSymbols.includes(second)
    ) {
      return [first, second];
    }
  }
  return undefined;
}

function isPlainMultiAssetComparisonRequest(text: string): boolean {
  const lower = text.toLowerCase();
  const hasCompareIntent =
    /\bcompare\b/.test(lower) ||
    /\bvs\.?\b/.test(lower) ||
    /\bversus\b/.test(lower) ||
    /\bwhich\s+is\s+better\b/.test(lower);
  return hasCompareIntent && !hasExplicitOptionContractLanguage(lower);
}

function hasExplicitOptionContractLanguage(lower: string): boolean {
  return (
    /\bcalls?\b(?!\s+out\b)/.test(lower) ||
    /\bputs?\b/.test(lower) ||
    /\boption(?:s)?\s*chain\b/.test(lower) ||
    /\boptions?\b/.test(lower) ||
    /\b(?:strike|expiration|dte|premium|delta|theta|greeks?|contract)\b/.test(lower)
  );
}

function isSpecificOptionContractSelectionRequest(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /\b(?:best|which|what\s+(?:strike|contract|option)|rank|screen|specific|right\s+now|today|around\s+earnings|expiration|dte|premium\s+under)\b/.test(
      lower,
    ) && /\b(?:sell|buy|trade|contract|strike|expiration|premium|call|put)\b/.test(lower)
  );
}

function mergeSymbols(primary: string[], secondary: string[]): string[] {
  const merged: string[] = [];
  for (const symbol of [...primary, ...secondary]) {
    if (!merged.includes(symbol)) merged.push(symbol);
  }
  return merged;
}

function mergeStringArrays(primary?: string[], secondary?: string[]): string[] | undefined {
  const merged: string[] = [];
  for (const value of [...(primary ?? []), ...(secondary ?? [])]) {
    if (!merged.includes(value)) merged.push(value);
  }
  return merged.length > 0 ? merged : undefined;
}

function omitUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map(omitUndefined) as T;
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) out[key] = omitUndefined(entry);
  }
  return out as T;
}

function validateSlots(raw: unknown): Record<string, RouterSlot> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object") {
    throw new Error("slots must be an object");
  }
  const out: Record<string, RouterSlot> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== "object") {
      throw new Error(`slot ${key} must be an object`);
    }
    const s = val as Record<string, unknown>;
    if (!VALID_SOURCES.has(s.source as string)) {
      throw new Error(`slot ${key} has invalid source: ${JSON.stringify(s.source)}`);
    }
    if (!VALID_CONFIDENCE.has(s.confidence as string)) {
      throw new Error(`slot ${key} has invalid confidence: ${JSON.stringify(s.confidence)}`);
    }
    const canonicalKey = canonicalSlotKey(key);
    out[canonicalKey] = {
      value: s.value,
      source: s.source as RouterSlot["source"],
      confidence: s.confidence as RouterSlot["confidence"],
    };
  }
  return out;
}

// The slot contract uses snake_case keys; non-Claude router models sometimes
// emit camelCase (timeHorizon, riskProfile). Canonicalize deterministically so
// downstream slot resolution and missing-required checks match.
function canonicalSlotKey(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

// Models also drift between scalar `symbol` and one-element `symbols` slot
// shapes. Canonicalize toward the workflow's manifest-declared required slot
// name when the conversion is unambiguous.
function canonicalizeSymbolSlots(
  workflow: RouterOutput["workflow"],
  slots: Record<string, RouterSlot>,
): Record<string, RouterSlot> {
  if (!workflow) return slots;
  const required = workflowRequiredSlots(workflow);
  const next = { ...slots };
  if (required.includes("symbol") && next.symbol == null && next.symbols != null) {
    const value = next.symbols.value;
    if (Array.isArray(value) && value.length === 1) {
      next.symbol = { ...next.symbols, value: value[0] };
      delete next.symbols;
    }
  }
  if (required.includes("symbols") && next.symbols == null && next.symbol != null) {
    const value = next.symbol.value;
    if (typeof value === "string" && value.length > 0) {
      next.symbols = { ...next.symbol, value: [value] };
      delete next.symbol;
    }
  }
  return next;
}

function syncSymbolListSlot(
  slots: Record<string, RouterSlot>,
  symbols: string[],
): Record<string, RouterSlot> {
  if (!slots.symbols || symbols.length === 0) return slots;
  return {
    ...slots,
    symbols: {
      ...slots.symbols,
      value: symbols,
    },
  };
}

const ASSET_SCOPE_SYNONYMS: Record<string, string> = {
  etf_only: "etf_focused",
  etfs_only: "etf_focused",
  only_etfs: "etf_focused",
  etf: "etf_focused",
  etfs: "etf_focused",
};

function canonicalAssetScope(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return ASSET_SCOPE_SYNONYMS[value.toLowerCase()];
}

function knownAssetScope(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const scope = canonicalAssetScope(value) ?? value.toLowerCase();
  return (ASSET_SCOPES as readonly string[]).includes(scope) ? scope : undefined;
}

function canonicalizeAssetScopeVocabulary(output: RouterOutput): RouterOutput {
  let next = output;
  const slotCanonical = canonicalAssetScope(next.slots.asset_scope?.value);
  if (slotCanonical) {
    next = {
      ...next,
      slots: {
        ...next.slots,
        asset_scope: { ...next.slots.asset_scope, value: slotCanonical },
      },
    };
  }
  const entityCanonical = canonicalAssetScope(next.entities.assetScope);
  if (entityCanonical) {
    next = {
      ...next,
      entities: { ...next.entities, assetScope: entityCanonical },
    };
  }
  if (
    next.preference_updates.some(
      (update) => update.key === "asset_scope" && canonicalAssetScope(update.value),
    )
  ) {
    next = {
      ...next,
      preference_updates: next.preference_updates.map((update) =>
        update.key === "asset_scope"
          ? { ...update, value: canonicalAssetScope(update.value) ?? update.value }
          : update,
      ),
    };
  }
  return next;
}

function symbolsSlotClaimsPriorTurnUserProvenance(
  slots: Record<string, RouterSlot>,
  text: string,
  priorTurns: RouterInputContext["priorTurns"] | undefined,
): boolean {
  const slot = slots.symbols;
  if (slot?.source !== "user" || !Array.isArray(slot.value)) return false;
  if (!priorTurns || priorTurns.length === 0) return false;
  const priorText = priorTurns.map((turn) => turn.text).join("\n");
  // A symbol absent from this turn's text but present in prior turns is a
  // carryover, not a user-typed value. Symbols absent from both (e.g. tickers
  // resolved from company names in the current text) are left alone.
  return slot.value.some(
    (symbol) =>
      typeof symbol === "string" &&
      symbolPosition(text, symbol) === Number.MAX_SAFE_INTEGER &&
      symbolPosition(priorText, symbol) !== Number.MAX_SAFE_INTEGER,
  );
}

function removeSymbolSlots(slots: Record<string, RouterSlot>): Record<string, RouterSlot> {
  const next = { ...slots };
  delete next.symbol;
  delete next.symbols;
  return next;
}

function orderSymbolsByText(text: string, symbols: string[]): string[] {
  return [...symbols].sort((a, b) => symbolPosition(text, a) - symbolPosition(text, b));
}

function symbolPosition(text: string, symbol: string): number {
  const escaped = escapeRegExp(symbol);
  const match = new RegExp(`\\$?${escaped}\\b`, "i").exec(text);
  return match?.index ?? Number.MAX_SAFE_INTEGER;
}

function sameStringArray(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function readProfileString(
  profileSnapshot: RouterInputContext["profileSnapshot"] | undefined,
  key: string,
): string | undefined {
  const value = profileSnapshot?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readPortfolioPosition(
  positions: RouterInputContext["portfolioPositions"] | undefined,
  symbol: string,
): { quantity: number; costBasis?: number } | undefined {
  if (!Array.isArray(positions)) return undefined;
  const matching = positions.filter(
    (item) => item.symbol.toUpperCase() === symbol && item.quantity > 0,
  );
  if (matching.length === 0) return undefined;
  const quantity = matching.reduce((sum, item) => sum + item.quantity, 0);
  const basisLots = matching.filter(
    (item): item is typeof item & { costBasis: number } =>
      typeof item.costBasis === "number" && Number.isFinite(item.costBasis),
  );
  const basisQuantity = basisLots.reduce((sum, item) => sum + item.quantity, 0);
  const basisCurrencies = new Set(basisLots.map((item) => item.currency));
  return {
    quantity,
    ...(basisQuantity > 0 && basisCurrencies.size === 1
      ? {
          costBasis:
            basisLots.reduce((sum, item) => sum + item.costBasis * item.quantity, 0) /
            basisQuantity,
        }
      : {}),
  };
}

// Cost-basis grounding guard. A model-emitted cost basis is kept only when it
// traces to user-stated numbers: a basis role must be established (the current
// turn, a same-symbol prior user turn, a reply to a preceding assistant basis
// question, or a saved position), and the value must equal a money amount stated
// in a turn that carries that role and linked to acquisition or basis wording
// (or given as a reply to a basis question), equal such a stated total divided
// by a stated quantity (within 0.5%), or match a saved-position basis. Quotes,
// market values, premiums, strikes, and share counts never ground a basis, and
// spelled-out amounts are not parsed. Otherwise the
// deterministic extractor is the fallback, and an undefined basis leads to the
// missing-basis disclosure. An assistant quote alone is never a source.
function resolveCostBasis(
  text: string,
  modelCostBasis: number | undefined,
  extractedCostBasis: number | undefined,
  heldSymbol: string | undefined,
  inputContext: Pick<RouterInputContext, "priorTurns" | "portfolioPositions"> | undefined,
  symbols: string[],
  underlyingSymbol?: string,
): number | undefined {
  if (modelCostBasis === undefined) return extractedCostBasis;
  const grounding = basisGrounding(text, heldSymbol, symbols, inputContext, underlyingSymbol);
  if (!grounding) return extractedCostBasis;
  // A basis stated in the current turn supersedes earlier turns and saved
  // positions, so the model value must then trace to the current turn.
  const current = grounding.texts.filter((turn) => turn.isCurrent);
  const scope = current.some((turn) => basisAmounts(turn, grounding).length > 0)
    ? { ...grounding, texts: current, savedBases: [] }
    : grounding;
  if (isGroundedBasis(modelCostBasis, scope)) return modelCostBasis;
  // The extractor fallback is held to the same scope, so it cannot restore a
  // superseded amount either.
  return extractedCostBasis !== undefined && isGroundedBasis(extractedCostBasis, scope)
    ? extractedCostBasis
    : undefined;
}

const COST_BASIS_CONTEXT =
  /\b(?:cost\s*basis|basis|(?:average|avg)\s+(?:cost|price)|entry(?:\s*price)?|purchase\s+price|buy(?:-in|\s+price)|bought|purchased|acquired|paid|spent|invested|got\s+in|cost\s+me|own|owns|owned|hold|holds|holding|(?:my|the)\s+(?:position|shares?|holding|stock)|i(?:'m| am)\s+(?:in|long))\b/i;

interface BasisGroundingTurn {
  text: string;
  isBasisReply: boolean;
  isCurrent: boolean;
}

interface BasisGrounding {
  texts: BasisGroundingTurn[];
  savedBases: number[];
  symbols: string[];
  targetSymbol: string | undefined;
}

// Collects the user turns that carry a basis role, plus saved-position bases.
// Returns undefined when nothing establishes a basis role.
function basisGrounding(
  text: string,
  heldSymbol: string | undefined,
  symbols: string[],
  inputContext: Pick<RouterInputContext, "priorTurns" | "portfolioPositions"> | undefined,
  underlyingSymbol?: string,
): BasisGrounding | undefined {
  // The later existing-position rewrite may restore an underlying the model
  // omitted, so prior turns about it count too.
  const scopeSymbols =
    underlyingSymbol !== undefined && !symbols.includes(underlyingSymbol)
      ? [underlyingSymbol, ...symbols]
      : symbols;
  const texts: BasisGroundingTurn[] = [];
  const turns = inputContext?.priorTurns ?? [];
  const currentIsBasisReply = answersBasisQuestion(scopeSymbols, turns);
  if (heldSymbol !== undefined || COST_BASIS_CONTEXT.test(text) || currentIsBasisReply) {
    texts.push({ text, isBasisReply: currentIsBasisReply, isCurrent: true });
  }
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn.role !== "user") continue;
    const turnEntities = extractEntities(turn.text);
    const sameSymbolHolding =
      turnEntities.symbols.some((symbol) => scopeSymbols.includes(symbol)) &&
      (turnEntities.heldSymbol !== undefined || COST_BASIS_CONTEXT.test(turn.text));
    const isBasisReply =
      answersBasisQuestion(scopeSymbols, turns.slice(0, index)) &&
      suppliesBasisReply(turn.text, turnEntities);
    if (sameSymbolHolding || isBasisReply) {
      texts.push({ text: turn.text, isBasisReply, isCurrent: false });
    }
  }
  // Cost-basis validation runs before the existing-position reorder, so prefer
  // the held symbol over textual symbol order when the model resolved it.
  const targetSymbol =
    underlyingSymbol ??
    (heldSymbol !== undefined && symbols.includes(heldSymbol) ? heldSymbol : symbols[0]);
  const hasSavedBasis = scopeSymbols.some(
    (symbol) =>
      readPortfolioPosition(inputContext?.portfolioPositions, symbol)?.costBasis !== undefined,
  );
  if (texts.length === 0 && !hasSavedBasis) return undefined;
  // Only the target holding's saved basis can ground the target's basis.
  const targetSavedBasis =
    targetSymbol === undefined
      ? undefined
      : readPortfolioPosition(inputContext?.portfolioPositions, targetSymbol)?.costBasis;
  const savedBases = targetSavedBasis === undefined ? [] : [targetSavedBasis];
  return { texts, savedBases, symbols: scopeSymbols, targetSymbol };
}

const DERIVED_BASIS_TOLERANCE = 0.005;

// The amounts in a turn that can state a basis: linked to acquisition or basis
// wording, or a bare amount replying to a basis question ("$150", "about $150
// per share").
function basisAmounts(turn: BasisGroundingTurn, grounding: BasisGrounding) {
  const scopedText = maskOtherHoldingClauses(turn.text, grounding);
  const parsed = parseStatedNumbers(
    scopedText,
    grounding.symbols,
    turn.text,
    grounding.targetSymbol,
  );
  // Amounts stated before a correction are superseded by it.
  let lastCorrection = -1;
  parsed.amounts.forEach((amount, index) => {
    if (amount.isCorrection) lastCorrection = index;
  });
  return parsed.amounts
    .slice(Math.max(lastCorrection, 0))
    .filter((amount) => amount.isBasisLinked || (turn.isBasisReply && amount.isBareAnswer));
}

function isGroundedBasis(basis: number, grounding: BasisGrounding): boolean {
  if (!Number.isFinite(basis) || basis <= 0) return false;
  const near = (value: number, tolerance: number) => Math.abs(value - basis) <= tolerance;
  if (grounding.savedBases.some((saved) => near(saved, basis * DERIVED_BASIS_TOLERANCE))) {
    return true;
  }
  return grounding.texts.some((turn) => {
    const amounts = basisAmounts(turn, grounding);
    if (amounts.some((amount) => !amount.isTotal && near(amount.value, 0.005))) return true;
    // A total divides only by a share count in its own clause.
    return amounts.some(
      (amount) =>
        amount.isTotal &&
        amount.clauseQuantities.some(
          (quantity) =>
            quantity > 0 && near(amount.value / quantity, basis * DERIVED_BASIS_TOLERANCE),
        ),
    );
  });
}

// A clause that names another holding but not the target symbol ("I own MSFT at
// $300 and also own AAPL") cannot ground the target's basis, so it is blanked
// (length-preserving) before numbers are parsed.
// Punctuation inside a number ("1,000", "150.25") is not a boundary.
const CLAUSE_BOUNDARY = /[;!?]|[.,](?!\d)|\b(?:and|but|while|whereas|then)\b/gi;
const SENTENCE_BOUNDARY = /[.;!?](?!\d)/g;
// Clause boundaries without the comma, for comma appositives.
const PHRASE_BOUNDARY = /[;!?]|[.](?!\d)|\b(?:and|but|while|whereas|then)\b/gi;

function segmentAround(text: string, index: number, boundary: RegExp): string {
  let start = 0;
  let end = text.length;
  for (const match of text.matchAll(boundary)) {
    const at = match.index ?? 0;
    if (at < index) start = at + match[0].length;
    else {
      end = at;
      break;
    }
  }
  return text.slice(start, end);
}

function maskOtherHoldingClauses(text: string, grounding: BasisGrounding): string {
  const target = grounding.targetSymbol;
  if (target === undefined) return text;
  const mentioned = new Set(
    [...grounding.symbols, ...extractEntities(text).symbols].filter(
      (symbol) => symbol === target || !isCurrencyUsage(text, symbol),
    ),
  );
  const mentionPattern = (symbol: string, flags = "i") =>
    new RegExp(`(?<![A-Za-z])\\$?${symbol}(?![A-Za-z])`, flags);
  const mentions = (clause: string, symbol: string) => mentionPattern(symbol).test(clause);
  // In a clause naming both holdings, an amount belongs to the nearest
  // preceding symbol ("AAPL alongside MSFT at $300" is MSFT's amount).
  const maskForeignAmounts = (clause: string): string => {
    const positions = [...mentioned].flatMap((symbol) =>
      [...clause.matchAll(mentionPattern(symbol, "gi"))].map((match) => ({
        symbol,
        index: match.index ?? 0,
      })),
    );
    let result = clause;
    for (const number of clause.matchAll(STATED_NUMBER)) {
      const at = number.index ?? 0;
      // The amount belongs to the nearest symbol by gap, preceding on a tie
      // ("AAPL at $150", "paid $150 for AAPL", "plus $300 for MSFT").
      const end = at + number[0].length;
      const gap = (position: { symbol: string; index: number }) =>
        position.index < at ? at - (position.index + position.symbol.length) : position.index - end;
      const owner = [...positions].sort(
        (a, b) => gap(a) - gap(b) || (a.index < at ? -1 : 1) - (b.index < at ? -1 : 1),
      )[0];
      if (owner !== undefined && owner.symbol !== target) {
        result =
          result.slice(0, at) + " ".repeat(number[0].length) + result.slice(at + number[0].length);
      }
    }
    return result;
  };
  let masked = "";
  let start = 0;
  const boundaries = [...text.matchAll(CLAUSE_BOUNDARY), { index: text.length, 0: "" }];
  for (const boundary of boundaries) {
    const end = boundary.index ?? text.length;
    const clause = text.slice(start, end);
    const namesOther = [...mentioned].some(
      (symbol) => symbol !== target && mentions(clause, symbol),
    );
    masked += !namesOther
      ? clause
      : mentions(clause, target)
        ? maskForeignAmounts(clause)
        : " ".repeat(clause.length);
    masked += text.slice(end, end + boundary[0].length);
    start = end + boundary[0].length;
  }
  return masked;
}

// A number is a quantity when it counts shares/contracts ("100 shares",
// "100-share") or directly precedes a ticker ("300 AAPL"). A token counts as a
// ticker when it is a resolved symbol, or when the extractor sees a symbol that
// is not an ISO currency code ("150 USD", "150 INR" stay amounts). A
// dollar-prefixed number is always an amount. Durations, percentages, and
// amounts stated as a premium, strike, target, limit, or bound are not basis
// amounts. k/m suffixes scale amounts.
// When a quantity is stated, an amount phrased as the purchase total ("paid
// $15,000 for 100 shares") grounds a basis only through division, never
// directly, unless it carries a per-share marker ("at $150", "$150 per share").
const STATED_NUMBER =
  /(?<![\w.$])(\$\s*)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s*([kKmM])(?![A-Za-z]))?/g;
// Only share counts are quantities; option contracts or lots are not shares.
const QUANTITY_SUFFIX = /^(?:\s*|-)shares?\b/;
const TICKER_SUFFIX = /^\s*([A-Za-z]{1,5})\b/;
const PER_SHARE_PREFIX = /(?:\bat|@)\s*$/i;
const PER_SHARE_SUFFIX = /^\s*(?:(?:per|a|\/)\s*share\b|(?:for\s+)?each\b|apiece\b)/i;
// A currency word or ISO code may sit between the number and a following
// marker ("150 dollars per share", "150 EUR per share"); it is skipped before
// suffix checks.
const LEADING_CURRENCY = /^\s*(?:dollars?|bucks|euros?|pounds?|yen|([A-Za-z]{3}))\b/i;

function skipLeadingCurrency(rest: string): string {
  const match = rest.match(LEADING_CURRENCY);
  if (!match) return rest;
  const code = match[1];
  if (code !== undefined && !ISO_CURRENCY_CODES.has(code.toUpperCase())) return rest;
  return rest.slice(match[0].length);
}
// What may surround a bare basis answer: approximation, per-share, currency.
const BARE_ANSWER_FILLER =
  /\b(?:it\s+was|it's|was|is|i\s+think|maybe|about|around|roughly|approximately|approx|like|at|per\s+share|a\s+share|each|apiece|dollars?|bucks|euros?|pounds?|yen|[A-Z]{3})\b|[~$\s]/gi;
const TOTAL_PREFIX =
  /\b(?:paid|spent|invested|total(?:\s+of)?|totall?ing|(?<!\b(?:average|avg|unit|share)\s)costs?(?:\s+(?:me|of))?|for)\s*$/i;
const TOTAL_SUFFIX = /^\s*(?:(?:total\s+|in\s+total\s+)?for|worth)\b/i;
const NON_BASIS_PREFIX =
  /\b(?:(?:premium|credit|strike(?:\s+price)?|target(?:\s+price)?|stop|limit|budget|commissions?|fees?|tax(?:es)?|dividends?)(?:\s+(?:of|was|is|were|are))?|max(?:imum)?|min(?:imum)?|at\s+least|at\s+most|up\s+to|above|below|under|over)\s*$/i;
const NON_BASIS_SUFFIX =
  /^(?:\s*(?:per|a|\/)\s*share(?:\s+(?:in|of))?)?\s*(?:premium|credit|strike|target|stop|limit|budget|commissions?|fees?|tax(?:es)?|dividends?|distributions?|income|puts?|calls?|options?|contracts?|leaps|spreads?|straddles?|strangles?|collars?)\b/i;
// A direct amount is basis-linked when its clause carries acquisition or basis
// wording ("bought at $150", "cost basis is $51"), or when its sentence states a
// holding and the amount is per-share ("I own 100 AAPL at $150"), and its
// lead-in has no quote or prospective wording ("it is trading at $200").
const ACQUISITION_CONTEXT =
  /\b(?:cost\s*basis|basis|(?:average|avg)\s+(?:cost|price)|entry(?:\s*price)?|purchase\s+price|buy(?:-in|\s+price)|bought|purchased|acquired|paid|spent|invested|cost\s+me|got\s+in)\b/gi;
const HOLDING_CONTEXT = /\b(?:own|owns|owned|hold|holds|holding|have|has|position|shares?)\b/i;
// Quote or prospective wording between an amount and the nearest preceding
// acquisition word (or clause start, or previous number) marks that amount as
// a quote or planned order, not a basis ("trading at $200", "plan to buy more
// at $150", "would sell at $350").
const NON_BASIS_CONTEXT =
  /\b(?:it(?:'s|\s+is)\s+(?:at|around|near)|(?:its\s+price|price|stock|shares?)\s+(?:is|are)\s+(?:at|around|near)|trad(?:ing|es|ed)|quot(?:e|es|ed)|clos(?:ed|es|ing)|open(?:ed|s|ing)|hit|reach(?:ed|es)?|rose|fell|dropped|jumped|climbed|sank|went\s+(?:up|down)|(?:am|are|is|i'm|we're|it's|i\s+am)\s+(?:up|down)|gain(?:ed|s)?|loss(?:es)?|lost|profit(?:s)?|underwater|current\s+(?:price|quote|value|market)|(?:currently|now)(?!\s+(?:own|hold|have|holding))|market\s+(?:price|value)|worth|valued?|spot|last\s+(?:price|trade|traded|close|closed|sale|quote)|receiv(?:e|ed|ing)|earn(?:ed|ing)?|collect(?:ed|ing)?|plan(?:s|ning)?|want(?:s|ing)?|will|would|could|should|going\s+to|intend(?:s|ing)?|hop(?:e|ing)|consider(?:ing)?|thinking|looking|buy|add(?:ing)?|sell(?:ing)?|sold|trimm?(?:ed|ing)?|exit(?:ed|ing)?|order|limit|puts?|calls?|options?|contracts?|leaps|spreads?|straddles?|strangles?|collars?)\b/i;
// An ISO code reads as a currency, not a holding, when every mention follows a
// number ("150 INR"); a ticker that is also a code ("own AMD at $120") stays a
// holding.
function isCurrencyUsage(text: string, symbol: string): boolean {
  if (!ISO_CURRENCY_CODES.has(symbol)) return false;
  const mentions = [...text.matchAll(new RegExp(`(?<![A-Za-z])${symbol}(?![A-Za-z])`, "gi"))];
  return (
    mentions.length > 0 && mentions.every((match) => /\d\s*$/.test(text.slice(0, match.index ?? 0)))
  );
}

const CORRECTION_CONTEXT = /\b(?:actually|rather|i\s+meant?|make\s+that|correction|sorry)\b/i;

// Negation in an amount's lead-in ("cost basis is not $100") rejects it, even
// after an explicit basis label.
const NEGATION_CONTEXT = /\b(?:not|never|no\s+longer)\b|n't\b/i;
const NEGATED_ACQUISITION = /(?:\b(?:not|never|no\s+longer)|n't)(?:\s+\w+)?\s*$/i;

// Case-sensitive: an uppercase ticker subject quoting a price ("AAPL is at").
const TICKER_QUOTE_CONTEXT = /\b[A-Z]{1,5}\s+(?:is|are)\s+(?:at|around|near)\b/;
const ISO_CURRENCY_CODES: ReadonlySet<string> = new Set([
  ...CURRENCY_CODES,
  ...Intl.supportedValuesOf("currency"),
]);
const NON_AMOUNT_SUFFIX =
  /^\s*(?:%|percent\b|x\b|(?:dte|days?|weeks?|wks?|months?|mos?|years?|yrs?|contracts?|lots?)\b)/i;

// Calendar years ("in 2020") and date components ("3/15", "March 15") are not
// amounts.
const DATE_PREFIX =
  /(?:\b(?:in|since|from|during|until|by|year|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?|\d[/-])\s*$/i;
const RATIO_SUFFIX = /^-for-\d|^:\d/i;
const RATIO_PREFIX = /\d-for-$|\d:$/i;
const DATE_SUFFIX = /^(?:[/-]\d|(?:st|nd|rd|th)\b)/i;

function isDateComponent(fraction: string | undefined, before: string, rest: string): boolean {
  return fraction === undefined && (DATE_SUFFIX.test(rest) || DATE_PREFIX.test(before));
}

interface StatedAmount {
  value: number;
  isTotal: boolean;
  isBasisLinked: boolean;
  isNonBasisContext: boolean;
  isPerShare: boolean;
  isBareAnswer: boolean;
  isCorrection: boolean;
  clauseQuantities: number[];
}

function segmentStart(text: string, index: number, boundary: RegExp): number {
  let start = 0;
  for (const match of text.matchAll(boundary)) {
    const at = match.index ?? 0;
    if (at >= index) break;
    start = at + match[0].length;
  }
  return start;
}

// The local lead-in to an amount: from the clause start or previous number,
// and after the last acquisition word, so "Sell calls on AAPL I bought at $150"
// judges only " at ".
// An explicit basis label ("cost basis is now $150") outranks quote wording.
const BASIS_LABEL =
  /^(?:cost\s*basis|basis|(?:average|avg)\s+(?:cost|price)|entry(?:\s*price)?|purchase\s+price|buy(?:-in|\s+price))$/i;

function localLeadIn(
  text: string,
  start: number,
  previousEnd: number,
): { leadIn: string; afterBasisLabel: boolean; isNegated: boolean } {
  const from = Math.max(segmentStart(text, start, CLAUSE_BOUNDARY), previousEnd);
  const fullLeadIn = text.slice(from, start);
  const lastAcquisition = [...fullLeadIn.matchAll(ACQUISITION_CONTEXT)].at(-1);
  if (lastAcquisition === undefined) {
    return {
      leadIn: fullLeadIn,
      afterBasisLabel: false,
      isNegated: NEGATION_CONTEXT.test(fullLeadIn),
    };
  }
  const acquisitionAt = lastAcquisition.index ?? 0;
  const leadIn = fullLeadIn.slice(acquisitionAt + lastAcquisition[0].length);
  // Negation counts when it sits between the acquisition word and the amount
  // ("basis is not $100") or directly before the acquisition word ("never
  // bought"), not when it modifies an earlier, separate claim.
  return {
    leadIn,
    afterBasisLabel: BASIS_LABEL.test(lastAcquisition[0]),
    isNegated:
      NEGATION_CONTEXT.test(leadIn) || NEGATED_ACQUISITION.test(fullLeadIn.slice(0, acquisitionAt)),
  };
}

// `contextText` is the unmasked turn (same length as `text`), so holding
// wording in a blanked clause still frames the sentence.
function parseStatedNumbers(
  text: string,
  resolvedSymbols: readonly string[],
  contextText: string = text,
  targetSymbol?: string,
): { amounts: StatedAmount[] } {
  const extractedSymbols = extractEntities(text).symbols;
  // A code right after a number is a currency ("150 INR") unless it is the
  // holding being priced ("100 AMD").
  const isTicker = (token: string) =>
    (token === targetSymbol || !ISO_CURRENCY_CODES.has(token)) &&
    (resolvedSymbols.includes(token) || extractedSymbols.includes(token));
  const candidates: Array<{
    value: number;
    start: number;
    end: number;
    previousEnd: number;
    before: string;
    rest: string;
  }> = [];
  const quantities: Array<{
    value: number;
    clauseStart: number;
    phraseStart: number;
    index: number;
  }> = [];
  let previousEnd = 0;
  for (const match of text.matchAll(STATED_NUMBER)) {
    const matchPreviousEnd = previousEnd;
    previousEnd = (match.index ?? 0) + match[0].length;
    const [whole, dollar, integer, fraction, scale] = match;
    const base = Number.parseFloat(`${integer.replace(/,/g, "")}${fraction ?? ""}`);
    if (!Number.isFinite(base)) continue;
    const start = match.index ?? 0;
    const rest = text.slice(start + whole.length);
    const ticker = rest.match(TICKER_SUFFIX)?.[1];
    const multiplier = scale ? (scale.toLowerCase() === "k" ? 1_000 : 1_000_000) : 1;
    // Scaled counts ("1k AAPL shares") are quantities too.
    if (
      !dollar &&
      (QUANTITY_SUFFIX.test(rest) || (ticker !== undefined && isTicker(ticker.toUpperCase())))
    ) {
      quantities.push({
        value: base * multiplier,
        clauseStart: segmentStart(text, start, CLAUSE_BOUNDARY),
        phraseStart: segmentStart(text, start, PHRASE_BOUNDARY),
        index: start,
      });
      continue;
    }
    if (!dollar && NON_AMOUNT_SUFFIX.test(rest)) continue;
    const before = text.slice(0, start);
    if (!dollar && !scale && isDateComponent(fraction, before, rest)) continue;
    // Ratio components ("4-for-1", "2:1") are neither amounts nor counts.
    if (!dollar && (RATIO_SUFFIX.test(rest) || RATIO_PREFIX.test(before))) continue;
    if (NON_BASIS_PREFIX.test(before) || NON_BASIS_SUFFIX.test(skipLeadingCurrency(rest))) {
      continue;
    }
    candidates.push({
      value: base * multiplier,
      start,
      end: start + whole.length,
      previousEnd: matchPreviousEnd,
      before,
      rest,
    });
  }
  const amounts = candidates.map(({ value, start, end, previousEnd: prevEnd, before, rest }) => {
    const perShare =
      PER_SHARE_PREFIX.test(before) || PER_SHARE_SUFFIX.test(skipLeadingCurrency(rest));
    const clauseStart = segmentStart(text, start, CLAUSE_BOUNDARY);
    const clause = segmentAround(text, start, CLAUSE_BOUNDARY);
    // A total pairs only with its nearest share count in the same clause, or
    // failing that in a comma appositive ("$15,000 for AAPL, representing
    // 100 shares"), never across and/but/then.
    const byDistance = (a: { index: number }, b: { index: number }) =>
      Math.abs(a.index - start) - Math.abs(b.index - start);
    const phraseStart = segmentStart(text, start, PHRASE_BOUNDARY);
    const nearestQuantity =
      quantities.filter((quantity) => quantity.clauseStart === clauseStart).sort(byDistance)[0] ??
      quantities.filter((quantity) => quantity.phraseStart === phraseStart).sort(byDistance)[0];
    const clauseQuantities = nearestQuantity === undefined ? [] : [nearestQuantity.value];
    const clauseWithoutAmount = `${text.slice(clauseStart, start)} ${text.slice(end, clauseStart + clause.length)}`;
    const sentence = segmentAround(contextText, start, SENTENCE_BOUNDARY);
    const { leadIn, afterBasisLabel, isNegated } = localLeadIn(text, start, prevEnd);
    const isNonBasisContext =
      isNegated ||
      (!afterBasisLabel && (NON_BASIS_CONTEXT.test(leadIn) || TICKER_QUOTE_CONTEXT.test(leadIn)));
    const acquisitionInClause = [...clause.matchAll(ACQUISITION_CONTEXT)].length > 0;
    // A correction ("cost basis is $100, but actually $150", or "... $100.
    // Actually, it is $150") carries earlier basis wording forward within the
    // same turn and supersedes the amounts stated before it.
    const isCorrection =
      !isNonBasisContext &&
      (CORRECTION_CONTEXT.test(
        contextText.slice(segmentStart(contextText, start, SENTENCE_BOUNDARY), start),
      ) ||
        (/\bbut\s*$/i.test(text.slice(0, clauseStart)) && NEGATION_CONTEXT.test(sentence))) &&
      [...contextText.slice(0, start).matchAll(ACQUISITION_CONTEXT)].length > 0;
    return {
      value,
      isTotal:
        clauseQuantities.length > 0 &&
        !perShare &&
        (TOTAL_PREFIX.test(before) || TOTAL_SUFFIX.test(rest)),
      isBasisLinked:
        !isNonBasisContext &&
        (acquisitionInClause || (perShare && HOLDING_CONTEXT.test(sentence)) || isCorrection),
      isNonBasisContext,
      isPerShare: perShare,
      isBareAnswer: clauseWithoutAmount.replace(BARE_ANSWER_FILLER, "").length === 0,
      isCorrection,
      clauseQuantities,
    };
  });
  return { amounts };
}

// A historical reply to a basis question qualifies only when it actually supplies
// a basis amount or holding context; a non-answer such as "I don't know" leaves
// no basis role for a later turn to inherit.
const BASIS_REPLY_AMOUNT = /(?<![A-Za-z\d])\$?\d[\d,]*(?:\.\d+)?(?![A-Za-z\d])/;

function suppliesBasisReply(text: string, entities: ReturnType<typeof extractEntities>): boolean {
  return (
    entities.costBasis !== undefined ||
    entities.heldSymbol !== undefined ||
    COST_BASIS_CONTEXT.test(text) ||
    BASIS_REPLY_AMOUNT.test(text)
  );
}

// The user turn immediately after an assistant request for a cost/purchase price
// replies to it; callers pass only the turns preceding the user turn, so a later
// assistant question never applies backwards. An assistant quote has no request
// form and never qualifies.
function answersBasisQuestion(
  symbols: string[],
  priorTurns: RouterInputContext["priorTurns"] | undefined,
): boolean {
  const lastAssistant = [...(priorTurns ?? [])].reverse().find((turn) => turn.role === "assistant");
  if (!lastAssistant || !asksForCostBasis(lastAssistant.text)) return false;
  const askedSymbols = extractEntities(lastAssistant.text).symbols;
  return (
    askedSymbols.length === 0 ||
    symbols.length === 0 ||
    askedSymbols.some((symbol) => symbols.includes(symbol))
  );
}

// A question counts as a cost-basis request with an explicit basis field or a
// personal purchase-price intent. Payment must be active-personal ("did you
// pay", "had you originally paid"), so passive "were you paid" receipts do not
// qualify; the price cue is linked to the user's acquisition in order, not by
// independent presence. The explicit basis field (including plain "basis")
// needs no pronoun.
const COST_BASIS_REQUEST_FORM =
  /\?|\b(?:what|which|how|tell\s+me|give\s+me|share|confirm|state)\b/i;
const COST_BASIS_REQUEST_FIELD =
  /\b(?:cost\s*basis|basis|purchase\s+price|average\s+cost|avg\s+cost|entry\s+price)\b/i;
// Bounded active modifiers ("originally") are allowed before the verb, but
// passive auxiliaries are excluded.
const ACTIVE_PAY_MODIFIER = String.raw`(?:(?!\b(?:were|was|are|is|be|been|being|get|got)\b)\w+\s+){0,2}`;
const COST_BASIS_REQUEST_PRICE = new RegExp(
  [
    String.raw`\b(?:did|do|does)\s+(?:you|i|we)\s+${ACTIVE_PAY_MODIFIER}pay(?:ing)?\b`,
    String.raw`\b(?:had|have|has)\s+(?:you|i|we)\s+${ACTIVE_PAY_MODIFIER}paid\b`,
    String.raw`\b(?:you|i|we)\s+(?:had|have|has)\s+${ACTIVE_PAY_MODIFIER}paid\b`,
    String.raw`(?<!\b(?:were|was|are|is|be|been|being|get|got)\s)\b(?:you|i|we)\s+${ACTIVE_PAY_MODIFIER}paid\b`,
    String.raw`\b(?:price|per\s+share|cost|for)\b[^.?!]{0,40}\b(?:you|your|i|we)\b[^.?!]{0,40}\b(?:bought|purchased|acquired)\b`,
    String.raw`\b(?:you|your|i|we)\b[^.?!]{0,40}\b(?:bought|purchased|acquired)\b[^.?!]{0,40}\b(?:price|per\s+share|cost|for)\b`,
  ].join("|"),
  "i",
);

function asksForCostBasis(text: string): boolean {
  if (!COST_BASIS_REQUEST_FORM.test(text)) return false;
  return COST_BASIS_REQUEST_FIELD.test(text) || COST_BASIS_REQUEST_PRICE.test(text);
}

function isConversationalRiskPreferenceUpdate(
  text: string,
  inputContext: Pick<RouterInputContext, "priorTurns" | "profileSnapshot"> | undefined,
): boolean {
  if (!/\b(?:now|lately|getting|becoming|thinking|feel|feeling|prefer|preference)\b/i.test(text)) {
    return false;
  }
  // Finance context must come from the conversation itself — a saved
  // risk_profile alone must not convert non-finance chat ("more aggressive
  // on the tennis court lately") into a routed preference write.
  const priorText = inputContext?.priorTurns.map((turn) => turn.text).join(" ") ?? "";
  return /\b(?:profile|risk|portfolio|position|invest|sizing)\b/i.test(`${text} ${priorText}`);
}

/**
 * The router's split, kept only when the user's words in this turn or an
 * earlier user turn state its numbers. Assistant turns do not count: a ratio
 * the assistant described is not one the user asked for.
 */
function splitStatedByUser(
  split: StockBondSplit | undefined,
  text: string,
  inputContext?: Pick<RouterInputContext, "priorTurns">,
): StockBondSplit | undefined {
  if (!split) return undefined;
  const userTexts = [
    text,
    ...(inputContext?.priorTurns ?? []).filter((turn) => turn.role === "user").map((t) => t.text),
  ];
  return isSplitStatedInText(split, userTexts) ? split : undefined;
}

function knownAppliesTo(raw: unknown): PreferenceAppliesTo | undefined {
  return raw === "this_request" || raw === "future_requests" ? raw : undefined;
}

/**
 * A scope or horizon the router says applies to future requests is saved
 * from the router's own entity value when it emitted no update for that key.
 * The value comes from `routerEntities`, before deterministic extraction
 * replaces it with this request's override ("10 years from now on, but this
 * one for 6 months" saves 10 years). Updates for a scope or horizon for this
 * request only were already dropped.
 */
function withLastingPreferenceUpdates(
  output: RouterOutput,
  routerEntities: RouterOutput["entities"],
): RouterOutput {
  const { assetScopeAppliesTo, timeHorizonAppliesTo } = output.entities;
  const { assetScope, timeHorizon } = routerEntities;
  let updates = output.preference_updates;
  const hasKey = (key: string) => updates.some((update) => update.key === key);
  if (assetScopeAppliesTo === "future_requests" && assetScope && !hasKey("asset_scope")) {
    updates = [
      ...updates,
      { key: "asset_scope", value: assetScope, confidence: "high", source: "inferred" },
    ];
  }
  if (timeHorizonAppliesTo === "future_requests" && timeHorizon && !hasKey("time_horizon")) {
    updates = [
      ...updates,
      { key: "time_horizon", value: timeHorizon, confidence: "high", source: "inferred" },
    ];
  }
  return updates === output.preference_updates
    ? output
    : { ...output, preference_updates: updates };
}

function ensurePreferenceUpdate(
  updates: RouterPreferenceUpdate[],
  update: RouterPreferenceUpdate,
): RouterPreferenceUpdate[] {
  if (updates.some((item) => item.key === update.key && item.value === update.value)) {
    return updates;
  }
  return [...updates, update];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function validatePreferenceUpdates(raw: unknown): RouterPreferenceUpdate[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("preference_updates must be an array");
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== "object") {
      throw new Error(`preference_updates[${idx}] must be an object`);
    }
    const p = item as Record<string, unknown>;
    if (typeof p.key !== "string" || p.key.length === 0) {
      throw new Error(`preference_updates[${idx}].key must be a non-empty string`);
    }
    if (typeof p.value !== "string") {
      throw new Error(`preference_updates[${idx}].value must be a string`);
    }
    if (!VALID_CONFIDENCE.has(p.confidence as string)) {
      throw new Error(`preference_updates[${idx}].confidence is invalid`);
    }
    // Router-emitted preferences are always inferred — absent is accepted
    // (normalized), but any explicit non-"inferred" value is an invariant
    // violation the caller should see rather than silently lose.
    if (p.source !== undefined && p.source !== "inferred") {
      throw new Error(
        `preference_updates[${idx}].source must be "inferred" (got ${JSON.stringify(p.source)})`,
      );
    }
    return {
      key: p.key,
      value: p.value,
      confidence: p.confidence as RouterPreferenceUpdate["confidence"],
      source: "inferred",
    };
  });
}

function validateToolBundles(raw: unknown): ToolBundleName[] {
  const bundles = validateStringArray(raw, "tool_bundles");
  return bundles.filter(isToolBundleName);
}

function removeDroppedSymbolSlots(
  slots: Record<string, RouterSlot>,
  droppedTokens: string[],
): Record<string, RouterSlot> {
  if (droppedTokens.length === 0) return slots;
  const dropped = new Set(droppedTokens.map((token) => token.toUpperCase()));
  const next = { ...slots };

  for (const key of ["symbol", "symbols"]) {
    const slot = next[key];
    if (!slot) continue;
    if (Array.isArray(slot.value)) {
      const value = slot.value.filter(
        (item) => typeof item !== "string" || !dropped.has(item.toUpperCase()),
      );
      if (value.length === 0) {
        delete next[key];
      } else {
        next[key] = { ...slot, value };
      }
      continue;
    }
    if (typeof slot.value === "string" && dropped.has(slot.value.toUpperCase())) {
      delete next[key];
    }
  }

  return next;
}

function validateDiagnostics(raw: unknown): RouterDiagnostic[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("diagnostics must be an array");
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== "object") {
      throw new Error(`diagnostics[${idx}] must be an object`);
    }
    const diagnostic = item as Record<string, unknown>;
    if (typeof diagnostic.code !== "string" || diagnostic.code.length === 0) {
      throw new Error(`diagnostics[${idx}].code must be a non-empty string`);
    }
    if (typeof diagnostic.message !== "string") {
      throw new Error(`diagnostics[${idx}].message must be a string`);
    }
    const out: RouterDiagnostic = {
      code: diagnostic.code,
      message: diagnostic.message,
    };
    if (
      diagnostic.details &&
      typeof diagnostic.details === "object" &&
      !Array.isArray(diagnostic.details)
    ) {
      out.details = diagnostic.details as Record<string, unknown>;
    }
    return out;
  });
}

function validateStringArray(raw: unknown, field: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error(`${field} must be an array`);
  }
  return raw.map((item, idx) => {
    if (typeof item !== "string") {
      throw new Error(`${field}[${idx}] must be a string`);
    }
    return item;
  });
}

function minimalFallback(text: string): RouterOutput {
  const entities = extractEntities(text);
  return {
    routeKind: "agent_task",
    workflow: "general_finance_qa",
    entities,
    slots: {},
    preference_updates: [],
    missing_required: [],
    tool_bundles: [],
    diagnostics: [
      {
        code: "router_validation_failed",
        message: "router validation failed persistently; emitted minimal fallback",
      },
    ],
    reasoning: "router validation failed; emitted minimal fallback",
  };
}
