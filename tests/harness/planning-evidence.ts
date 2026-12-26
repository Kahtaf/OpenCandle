import type { ParsedTag } from "../../src/onboarding/tool-tags.js";
import { parseToolTag } from "../../src/onboarding/tool-tags.js";
import type { CapabilityGapId } from "../../src/routing/planning.js";
import { extractQuoteStatusSummary, nonLiveQuoteKind } from "../../src/runtime/quote-freshness.js";

export type PlanningEvidenceType =
  | "market_status"
  | "ticker_disambiguation"
  | "portfolio_exposure_map"
  | "tool_result"
  | "provider_gap";

export type PlanningProviderStatus =
  "available" | "unavailable" | "credential_required" | "soft_degraded" | "skipped";

export interface EvidenceSource {
  toolName?: string;
  provider?: string;
}

export interface EntityScope {
  symbols?: string[];
  query?: string;
}

export interface RawTracePointer {
  traceId?: string;
  turnIndex?: number;
  toolCallIndex?: number;
  toolCallId?: string;
  toolName?: string;
  customEntryType?: string;
}

export interface EvidenceGap {
  kind: "provider_status" | "capability_gap" | "roadmap_placeholder" | "quote_freshness";
  providerStatus?: Exclude<PlanningProviderStatus, "available">;
  provider?: string;
  capabilityGapId?: CapabilityGapId;
  reason: string;
  remediation?: string;
  silenced?: boolean;
  rawTag?: string;
}

export interface PlanningEvidenceRecord {
  id: string;
  evidenceType: PlanningEvidenceType;
  source: EvidenceSource;
  entityScope: EntityScope;
  observedAt: string;
  providerStatus: PlanningProviderStatus;
  normalizedFacts: Record<string, unknown>;
  rawTracePointer?: RawTracePointer;
  gaps: EvidenceGap[];
  caveats: string[];
}

export interface TickerDisambiguationInput {
  text: string;
  symbols?: string[];
  traceId?: string;
}

export interface ToolCallEvidenceInput {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  isError?: boolean;
}

export interface ToolTraceOptions {
  traceId?: string;
  turnIndex?: number;
  toolCallIndex?: number;
  toolCallId?: string;
}

export interface NormalizedProviderGap {
  providerStatus: Exclude<PlanningProviderStatus, "available">;
  provider: string;
  reason: string;
  remediation?: string;
  silenced?: boolean;
  rawTag: string;
}

/** What a planned route grounds without a tool call, with the gap it leaves open. */
function plannedEvidence(
  evidenceType: PlanningEvidenceType,
  query: string,
  capabilityGapId: CapabilityGapId,
  reason: string,
): PlanningEvidenceRecord {
  return {
    id: `${evidenceType}:deterministic`,
    evidenceType,
    source: { toolName: `deterministic_${evidenceType}` },
    entityScope: { query },
    observedAt: new Date().toISOString(),
    providerStatus: "available",
    normalizedFacts: {},
    gaps: [{ kind: "capability_gap", capabilityGapId, reason }],
    caveats: [],
  };
}

export function buildMarketStatusEvidence(prompt: string): PlanningEvidenceRecord {
  return plannedEvidence(
    "market_status",
    prompt,
    "market_calendar",
    "V1 uses deterministic weekday and known-holiday grounding, not a live exchange-calendar provider.",
  );
}

export function buildTickerDisambiguationEvidence(
  input: TickerDisambiguationInput,
): PlanningEvidenceRecord {
  const gaps: EvidenceGap[] = [
    {
      kind: "capability_gap",
      capabilityGapId: "earnings_event_risk",
      reason:
        "Ticker disambiguation can preserve symbol-verification gaps, but V1 does not add richer earnings-event data.",
    },
  ];

  return {
    id: "ticker_disambiguation:selected_slice",
    evidenceType: "ticker_disambiguation",
    source: { toolName: "planning_ticker_disambiguation" },
    entityScope: { symbols: [...(input.symbols ?? [])], query: input.text },
    observedAt: new Date(0).toISOString(),
    providerStatus: "available",
    normalizedFacts: {
      selectedMigrationSlice: "ticker_disambiguation",
      requestedSymbols: [...(input.symbols ?? [])],
      requiresSymbolVerification: true,
      legacyBehaviorRemainsActive: true,
    },
    rawTracePointer: input.traceId
      ? { traceId: input.traceId, toolName: "planning_ticker_disambiguation" }
      : undefined,
    gaps,
    caveats: input.symbols?.length
      ? []
      : [
          "No symbol was verified by this evidence plan; active tools remain responsible for lookup.",
        ],
  };
}

export function buildPortfolioExposureMapEvidence(prompt: string): PlanningEvidenceRecord {
  return plannedEvidence(
    "portfolio_exposure_map",
    prompt,
    "etf_holdings_overlap",
    "V1 does not fetch exact ETF/index holdings or issuer weights.",
  );
}

export function captureEvidenceFromToolCall(
  toolCall: ToolCallEvidenceInput,
  options: ToolTraceOptions = {},
): PlanningEvidenceRecord {
  const text = toolResultText(toolCall.result);
  const providerGap = text ? normalizeProviderGapFromToolText(text) : undefined;
  const providerStatus =
    providerGap?.providerStatus ?? (toolCall.isError ? "unavailable" : "available");
  const gaps = providerGap ? [providerGapToEvidenceGap(providerGap)] : [];
  if (toolCall.isError && !providerGap) {
    gaps.push({
      kind: "provider_status",
      providerStatus: "unavailable",
      reason: "Tool call returned an error.",
    });
  }
  const quoteStatus = toolCall.isError ? undefined : extractQuoteStatusSummary(toolCall.result);
  const quoteFreshnessReason = toolCall.isError ? undefined : nonLiveQuoteReason(toolCall.result);
  if (quoteFreshnessReason) {
    gaps.push({ kind: "quote_freshness", reason: quoteFreshnessReason });
  }

  return {
    id: `tool_result:${toolCall.name}`,
    evidenceType: providerGap ? "provider_gap" : "tool_result",
    source: {
      toolName: toolCall.name,
      provider: providerGap?.provider,
    },
    entityScope: symbolsFromArgs(toolCall.args),
    observedAt: toolObservedAt(toolCall.result) ?? new Date(0).toISOString(),
    providerStatus,
    normalizedFacts: {
      toolName: toolCall.name,
      args: { ...toolCall.args },
      isError: toolCall.isError === true,
      providerStatus,
      ...(quoteStatus ? { quoteStatus } : {}),
    },
    rawTracePointer: {
      ...options,
      toolName: toolCall.name,
    },
    gaps,
    caveats: [],
  };
}

export function normalizeProviderGapFromToolText(text: string): NormalizedProviderGap | undefined {
  const parsed = parseToolTag(text);
  if (!parsed || parsed.kind === "connected") return undefined;

  return {
    providerStatus: providerStatusFromTag(parsed),
    provider: parsed.provider,
    reason: reasonFromTag(parsed),
    remediation: remediationFromTag(parsed),
    silenced: parsed.kind === "skipped" ? parsed.silenced : undefined,
    rawTag: text,
  };
}

function providerGapToEvidenceGap(gap: NormalizedProviderGap): EvidenceGap {
  return {
    kind: "provider_status",
    providerStatus: gap.providerStatus,
    provider: gap.provider,
    reason: gap.reason,
    remediation: gap.remediation,
    silenced: gap.silenced,
    rawTag: gap.rawTag,
  };
}

function providerStatusFromTag(
  tag: Exclude<ParsedTag, { kind: "connected" }>,
): Exclude<PlanningProviderStatus, "available"> {
  if (tag.kind === "credential_required") return "credential_required";
  if (tag.kind === "soft_degraded") return "soft_degraded";
  return "skipped";
}

function reasonFromTag(tag: Exclude<ParsedTag, { kind: "connected" }>): string {
  if (tag.kind === "credential_required") {
    return tag.reason === "stale" ? "credential_stale" : "credential_missing";
  }
  if (tag.kind === "soft_degraded") {
    return `soft_degraded_to_${tag.fallback}`;
  }
  return tag.reason;
}

function remediationFromTag(tag: Exclude<ParsedTag, { kind: "connected" }>): string | undefined {
  if (tag.kind === "soft_degraded") return tag.remediation;
  if (tag.kind === "skipped") return tag.remediation;
  return "run /connect";
}

/**
 * The tool's own fetch time: `details.freshness.fetchedAt`, else a top-level
 * `details.fetchedAt`. Undefined when the result carries neither, so callers
 * fall back to a sentinel instead of inventing a wall-clock time.
 */
function toolObservedAt(result: unknown): string | undefined {
  if (!isRecord(result)) return undefined;
  const details = isRecord(result.details) ? result.details : result;
  const freshness = isRecord(details.freshness) ? details.freshness : undefined;
  const candidate = freshness?.fetchedAt ?? details.fetchedAt;
  if (typeof candidate !== "string") return undefined;
  const parsed = new Date(candidate);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function toolResultText(result: unknown): string | undefined {
  if (typeof result === "string") return result;
  if (!isRecord(result)) return undefined;
  const content = result.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") return item;
        if (isRecord(item) && typeof item.text === "string") return item.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return undefined;
}

function symbolsFromArgs(args: Record<string, unknown>): EntityScope {
  const symbol = args.symbol;
  const symbols = args.symbols;
  if (typeof symbol === "string") return { symbols: [symbol] };
  if (Array.isArray(symbols) && symbols.every((item) => typeof item === "string")) {
    return { symbols: [...symbols] };
  }
  return {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Why a tool result's quotes are not live, or undefined when they are live
 * (or the result carries no quote status at all).
 */
function nonLiveQuoteReason(value: unknown): string | undefined {
  const kind = nonLiveQuoteKind(value);
  if (!kind) return undefined;
  if (kind === "stale_cache") {
    return "Option quotes were served from a stale cache after a provider failure; bid/ask and premiums are not live.";
  }
  const status = extractQuoteStatusSummary(value);
  return `Option quotes are ${status?.bidAskState} (market session: ${status?.marketSession}); bid/ask and premiums are not live or executable now.`;
}
