import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { parseSessionEntries } from "./session-entries.js";

export interface DashboardState {
  knownSymbols: string[];
  dataQuality: {
    softGaps: Array<{ provider: string; lastSeen: string }>;
    hardSkips: Array<{ provider: string; lastSeen: string }>;
  };
}

const DIRECT_TOOL_GAP_PROVIDERS: Record<string, string> = {
  get_company_overview: "alpha_vantage",
  get_financials: "alpha_vantage",
  get_earnings: "alpha_vantage",
  compute_dcf: "alpha_vantage",
  compare_companies: "alpha_vantage",
  get_economic_data: "fred",
  get_twitter_sentiment: "twitter",
  get_reddit_sentiment: "reddit",
};

const SOFT_GAP_TAG =
  /\[OPENCANDLE_(?:SKIPPED|SOFT_DEGRADED|EXTERNAL_TOOL_REQUIRED)[^\]]*provider=([a-z0-9_-]+)/gi;
const CREDENTIAL_REQUIRED_TAG = /\[OPENCANDLE_CREDENTIAL_REQUIRED[^\]]*provider=([a-z0-9_-]+)/gi;

export function createEmptyDashboardState(): DashboardState {
  return {
    knownSymbols: [],
    dataQuality: { softGaps: [], hardSkips: [] },
  };
}

export function projectDashboard(
  entries: SessionEntry[],
  savedSymbols: string[] = [],
): DashboardState {
  const state = createEmptyDashboardState();

  for (const entry of parseSessionEntries(entries)) {
    if (entry.type === "message") {
      const message = entry.message as Message;
      if (message.role === "toolResult") projectToolResult(state, message, entry.timestamp);
      continue;
    }

    if (entry.type === "custom" && entry.customType === "opencandle-route-context") {
      addKnownSymbols(state, asArray(asRecord(asRecord(entry.data).entities).symbols));
      continue;
    }

    if (entry.type === "custom" && entry.customType === "opencandle-turn-gap") {
      // The accumulator writes a single combined annotation string with one
      // [OPENCANDLE_SKIPPED ... provider=X ...] tag per fallback provider.
      const annotation = stringValue(asRecord(entry.data).annotation) ?? "";
      for (const provider of taggedProviders(annotation, SOFT_GAP_TAG)) {
        upsertProviderGap(state.dataQuality.softGaps, provider, entry.timestamp);
      }
    }
  }

  addKnownSymbols(state, savedSymbols);
  return state;
}

function projectToolResult(
  state: DashboardState,
  message: ToolResultMessage,
  timestamp: string,
): void {
  if (message.toolName === "get_stock_quote") {
    const rawDetails = asRecord(message.details);
    const nestedValue = asRecord(rawDetails.value);
    const details = Object.keys(nestedValue).length > 0 ? nestedValue : rawDetails;
    const symbol = stringValue(details.symbol) ?? inferSymbolFromContent(message.content);
    if (symbol) addKnownSymbols(state, [symbol]);
  }

  const text = message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  for (const provider of taggedProviders(text, SOFT_GAP_TAG)) {
    upsertProviderGap(state.dataQuality.softGaps, provider, timestamp);
  }
  for (const provider of taggedProviders(text, CREDENTIAL_REQUIRED_TAG)) {
    upsertProviderGap(state.dataQuality.hardSkips, provider, timestamp);
  }
  const provider = inferDirectToolGapProvider(message.toolName, text);
  if (provider) upsertProviderGap(state.dataQuality.softGaps, provider, timestamp);
}

function upsertProviderGap(
  gaps: Array<{ provider: string; lastSeen: string }>,
  provider: string,
  lastSeen: string,
): void {
  const existing = gaps.find((gap) => gap.provider === provider);
  if (!existing) {
    gaps.push({ provider, lastSeen });
    return;
  }

  const existingTime = Date.parse(existing.lastSeen);
  const nextTime = Date.parse(lastSeen);
  if (!Number.isFinite(existingTime) || (Number.isFinite(nextTime) && nextTime > existingTime)) {
    existing.lastSeen = lastSeen;
  }
}

function taggedProviders(text: string, tag: RegExp): string[] {
  return [...text.matchAll(tag)].map((match) => match[1]);
}

function inferDirectToolGapProvider(
  toolName: string | undefined,
  text: string,
): string | undefined {
  if (!toolName || !/(?:⚠|unavailable|No .*data found|EXTERNAL_TOOL_SETUP)/i.test(text)) {
    return undefined;
  }
  return DIRECT_TOOL_GAP_PROVIDERS[toolName];
}

function inferSymbolFromContent(content: ToolResultMessage["content"]): string | undefined {
  const text = content.find((part) => part.type === "text")?.text;
  const match = text?.match(/^([A-Z]{1,8})\b/);
  return match?.[1];
}

function addKnownSymbols(state: DashboardState, values: unknown[]): void {
  for (const value of values) {
    const symbol = normalizeSymbol(value);
    if (!symbol || state.knownSymbols.includes(symbol)) continue;
    if (state.knownSymbols.length >= 100) return;
    state.knownSymbols.push(symbol);
  }
}

function normalizeSymbol(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toUpperCase();
  return normalized ? normalized : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
