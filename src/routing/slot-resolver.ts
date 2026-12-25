import { OPTIONS_SCREENER_DEFAULTS, PORTFOLIO_DEFAULTS } from "./defaults.js";
import { assetScopeHoldsBonds } from "./portfolio-universe.js";
import type {
  ExtractedEntities,
  OptionsScreenerSlots,
  PortfolioSlots,
  SlotResolution,
  SlotSource,
} from "./types.js";
import { optionUnderlying } from "./workflow-entities.js";

interface Preferences {
  riskProfile?: string;
  timeHorizon?: string;
  assetScope?: string;
  positionCount?: number;
  maxSinglePositionPct?: number;
  dteTarget?: string;
  objective?: string;
  moneynessPreference?: string;
  liquidityMinimum?: string;
}

export function mapDteHintToTarget(dteHint: string | undefined): string | undefined {
  const normalized = dteHint?.toLowerCase().trim();
  if (!normalized) return undefined;

  if (/^(?:\d+_to_\d+_days|\d+_plus_days)$/.test(normalized)) {
    return normalized;
  }
  if (/\bleaps?\b/.test(normalized) || /\blong[\s-]*dated\b/.test(normalized)) {
    return "180_plus_days";
  }
  if (/\b(?:1|one)\s*(?:-|to|or)\s*(?:2|two)\s*weeks?\b/.test(normalized)) {
    return "7_to_14_days";
  }
  if (/\bevent[_\s-]?week\b/.test(normalized)) {
    return "0_to_7_days";
  }
  const explicitDays = normalized.match(/\b(\d+)\s*(?:-|to|or)\s*(\d+)\s*(?:days?|dte)\b/);
  if (explicitDays) {
    return `${explicitDays[1]}_to_${explicitDays[2]}_days`;
  }
  if (/\b(?:week|weekly|weeks?)\b/.test(normalized)) {
    return "7_to_14_days";
  }
  if (/\b(?:month|monthly|months?)\b/.test(normalized)) {
    return "25_to_45_days";
  }

  switch (normalized) {
    case "week":
      return "7_to_14_days";
    case "event_week":
      return "0_to_7_days";
    case "month":
      return "25_to_45_days";
    case "leaps":
      return "180_plus_days";
    default:
      return undefined;
  }
}

const COUNT_WORDS = "one two three four five six seven eight nine ten eleven twelve".split(" ");
const COUNT = `(\\d{1,2}|${COUNT_WORDS.join("|")})`;
/** A hint that is a whole number of weeks or months, or a range of them, and nothing else. */
const NUMBERED_EXPIRY = new RegExp(
  `^(?:(?:about|around)\\s+|~\\s*)?${COUNT}(?:\\s*(?:[-–]|to|or)\\s*${COUNT})?[\\s-]*(week|month)s?(?:\\s+out)?$`,
);

/**
 * The router's expiry hint with its number kept: "3-4 weeks" becomes
 * "21_to_28_days" and "3 months" "75_to_105_days", where `mapDteHintToTarget`
 * reads only the unit. Any other hint ("1.5 months", "within 6 weeks", "month")
 * is returned as it is. A range is used as stated; a single count gets a week,
 * or half a month, either side.
 */
export function keepExpiryNumber(dteHint: string): string {
  const match = NUMBERED_EXPIRY.exec(dteHint.toLowerCase().trim());
  if (!match) return dteHint;
  const count = (raw: string) => COUNT_WORDS.indexOf(raw) + 1 || Number(raw);
  const first = count(match[1]);
  const second = match[2] === undefined ? first : count(match[2]);
  const [low, high] = [Math.min(first, second), Math.max(first, second)];
  // Up to two weeks and one month are what "week" and "month" already map to.
  if (high <= (match[3] === "week" ? 2 : 1)) return dteHint;
  const days = match[3] === "week" ? 7 : 30;
  if (low !== high) return `${low * days}_to_${high * days}_days`;
  if (match[3] === "week") return `${(low - 1) * 7}_to_${(low + 1) * 7}_days`;
  return `${low * 30 - 15}_to_${low * 30 + 15}_days`;
}

function resolve<T>(
  userValue: T | undefined,
  prefValue: T | undefined,
  defaultValue: T,
): { value: T; source: SlotSource } {
  if (userValue !== undefined) return { value: userValue, source: "user" };
  if (prefValue !== undefined) return { value: prefValue, source: "preference" };
  return { value: defaultValue, source: "default" };
}

export function resolvePortfolioSlots(
  entities: ExtractedEntities,
  preferences: Preferences = {},
): SlotResolution<PortfolioSlots> {
  const sources = {} as Record<keyof PortfolioSlots, SlotSource>;
  const defaultsUsed: string[] = [];
  const missingRequired: string[] = [];

  // Budget: required, no default
  let budget = 0;
  if (entities.budget !== undefined) {
    budget = entities.budget;
    sources.budget = "user";
  } else {
    missingRequired.push("budget");
    sources.budget = "default";
  }

  const risk = resolve(
    entities.riskProfile,
    preferences.riskProfile,
    PORTFOLIO_DEFAULTS.riskProfile,
  );
  sources.riskProfile = risk.source;
  if (risk.source === "default") defaultsUsed.push("riskProfile");

  const horizon = resolve(
    entities.timeHorizon,
    preferences.timeHorizon,
    PORTFOLIO_DEFAULTS.timeHorizon,
  );
  sources.timeHorizon = horizon.source;
  if (horizon.source === "default") defaultsUsed.push("timeHorizon");

  const scope = resolve(entities.assetScope, preferences.assetScope, PORTFOLIO_DEFAULTS.assetScope);
  sources.assetScope = scope.source;
  if (scope.source === "default") defaultsUsed.push("assetScope");

  const count = resolve(
    entities.positionCount,
    preferences.positionCount,
    PORTFOLIO_DEFAULTS.positionCount,
  );
  sources.positionCount = count.source;
  if (count.source === "default") defaultsUsed.push("positionCount");

  const maxPct = resolve(
    entities.maxSinglePositionPct,
    preferences.maxSinglePositionPct,
    PORTFOLIO_DEFAULTS.maxSinglePositionPct,
  );
  sources.maxSinglePositionPct = maxPct.source;
  if (maxPct.source === "default") defaultsUsed.push("maxSinglePositionPct");

  // Only the request itself states a split; it has no default or preference.
  // A scope with no bonds wins over it, as a scope wins over named classes.
  const stockBondSplit = assetScopeHoldsBonds(scope.value) ? entities.stockBondSplit : undefined;
  if (stockBondSplit) sources.stockBondSplit = "user";

  return {
    resolved: {
      budget,
      riskProfile: risk.value,
      timeHorizon: horizon.value,
      assetScope: scope.value,
      positionCount: count.value,
      maxSinglePositionPct: maxPct.value,
      ...(stockBondSplit ? { stockBondSplit } : {}),
    },
    sources,
    defaultsUsed,
    missingRequired,
  };
}

export function resolveOptionsScreenerSlots(
  entities: ExtractedEntities,
  preferences: Preferences = {},
): SlotResolution<OptionsScreenerSlots> {
  const sources = {} as Record<keyof OptionsScreenerSlots, SlotSource>;
  const defaultsUsed: string[] = [];
  const missingRequired: string[] = [];

  // Symbol: required, no default
  let symbol = "";
  const requestedUnderlying = optionUnderlying(entities);
  if (requestedUnderlying) {
    symbol = requestedUnderlying;
    sources.symbol = "user";
  } else {
    missingRequired.push("symbol");
    sources.symbol = "default";
  }

  // Direction: default to bullish unless the user specified a protective put hedge.
  const inferredDirection =
    entities.optionStrategy === "protective_put" ? "bearish" : entities.direction;
  const dir = resolve(inferredDirection, undefined, "bullish" as const);
  sources.direction = dir.source;
  if (dir.source === "default") defaultsUsed.push("direction");

  const dte = resolve(
    mapDteHintToTarget(entities.dteHint),
    preferences.dteTarget,
    OPTIONS_SCREENER_DEFAULTS.dteTarget,
  );
  sources.dteTarget = dte.source;
  if (dte.source === "default") defaultsUsed.push("dteTarget");

  const obj = resolve(undefined, preferences.objective, OPTIONS_SCREENER_DEFAULTS.objective);
  sources.objective = obj.source;
  if (obj.source === "default") defaultsUsed.push("objective");

  const moneyness = resolve(
    undefined,
    preferences.moneynessPreference,
    OPTIONS_SCREENER_DEFAULTS.moneynessPreference,
  );
  sources.moneynessPreference = moneyness.source;
  if (moneyness.source === "default") defaultsUsed.push("moneynessPreference");

  const liquidity = resolve(
    undefined,
    preferences.liquidityMinimum,
    OPTIONS_SCREENER_DEFAULTS.liquidityMinimum,
  );
  sources.liquidityMinimum = liquidity.source;
  if (liquidity.source === "default") defaultsUsed.push("liquidityMinimum");

  if (entities.budget !== undefined) sources.budget = "user";
  if (entities.maxPremium !== undefined) sources.maxPremium = "user";
  if (entities.optionStrategy) sources.optionStrategy = "user";
  if (entities.costBasis !== undefined) {
    sources.costBasis =
      entities.costBasisFrom === "saved_position"
        ? "memory"
        : entities.costBasisFrom === "earlier_turn"
          ? "prior_context"
          : "user";
  }
  if (entities.shareQuantity !== undefined) sources.shareQuantity = "user";
  if (entities.catalystSymbols !== undefined) sources.catalystSymbols = "user";

  return {
    resolved: {
      symbol,
      direction: dir.value,
      dteTarget: dte.value,
      objective: obj.value,
      moneynessPreference: moneyness.value,
      liquidityMinimum: liquidity.value,
      budget: entities.budget,
      maxPremium: entities.maxPremium,
      optionStrategy: entities.optionStrategy,
      heldSymbol: entities.heldSymbol,
      costBasis: entities.costBasis,
      shareQuantity: entities.shareQuantity,
      catalystSymbols: entities.catalystSymbols,
    },
    sources,
    defaultsUsed,
    missingRequired,
  };
}
