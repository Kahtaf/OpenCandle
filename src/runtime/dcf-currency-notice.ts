import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { EvidenceRecord } from "./evidence.js";
import { captureToolEvidence } from "./prompt-step.js";
import { type DcfCurrencyRefusal, extractDcfCurrencyRefusal } from "./tool-evidence-utils.js";

/** Custom message type of the DCF currency notice (also its visible label). */
export const DCF_CURRENCY_NOTICE_TYPE = "DCF currency notice";

/**
 * The user-facing disclosure owed for a refused DCF. Built from the tool's
 * structured refusal, never from the model's wording.
 */
export function dcfCurrencyDisclosure(refusal: DcfCurrencyRefusal): string {
  return `OpenCandle's DCF for ${refusal.symbol} could not compare intrinsic value with the price: the ${refusal.reason}. It gives no converted intrinsic value, price target, upside, or rating from this DCF; any such figure based on an exchange rate from another source is unsupported.`;
}

/** The latest DCF refusal per symbol in `records`, dropping symbols whose latest DCF compared. */
function latestRefusals(records: readonly EvidenceRecord[]): DcfCurrencyRefusal[] {
  const latest = new Map<string, DcfCurrencyRefusal | null>();
  for (const record of records) {
    const value = asRecord(record.value);
    if (value.tool !== "compute_dcf" || !("dcfCurrencyRefusal" in value)) continue;
    const refusal = value.dcfCurrencyRefusal as DcfCurrencyRefusal | null;
    const symbol = refusal?.symbol ?? symbolArg(value.args);
    if (!symbol) continue;
    latest.set(symbol, refusal);
  }
  return [...latest.values()].filter((refusal): refusal is DcfCurrencyRefusal => refusal !== null);
}

/**
 * Disclosures for every symbol whose latest DCF in `records` refused the
 * currency comparison, in first-refusal order.
 */
export function dcfCurrencyDisclosures(records: readonly EvidenceRecord[]): string[] {
  return latestRefusals(records).map(dcfCurrencyDisclosure);
}

export function buildDcfCurrencyNotice(records: readonly EvidenceRecord[]): string | undefined {
  const disclosures = dcfCurrencyDisclosures(records);
  return disclosures.length > 0 ? disclosures.join(" ") : undefined;
}

/**
 * The DCF currency notice owed for the latest user turn, or undefined when
 * none is owed or one already follows the latest user message.
 */
export function dcfCurrencyNoticeForTurn(entries: readonly SessionEntry[]): string | undefined {
  const turn = latestTurn(entries);
  if (turn.some(isDcfCurrencyNotice)) return undefined;
  return buildDcfCurrencyNotice(captureToolEvidence([...turn]));
}

/** Tools whose input can fetch an exchange rate: the field that names it. */
const FX_LOOKUP_FIELDS: Record<string, "query" | "symbol"> = {
  search_web: "query",
  get_stock_quote: "symbol",
  get_stock_history: "symbol",
};

/** The input field a tool call names an exchange rate in, if the tool can fetch one. */
export function fxLookupField(toolName: string): "query" | "symbol" | undefined {
  return Object.hasOwn(FX_LOOKUP_FIELDS, toolName) ? FX_LOOKUP_FIELDS[toolName] : undefined;
}

/** The refusal whose rate a lookup of `value` with `toolName` would fetch, if any. */
function refusalForLookup(
  refusals: readonly DcfCurrencyRefusal[],
  toolName: string,
  value: string,
): DcfCurrencyRefusal | undefined {
  const field = fxLookupField(toolName);
  if (!field) return undefined;
  const text = value.toUpperCase();
  const names = (code: string) => text.includes(code);
  return refusals.find(({ statementCurrency, priceCurrency }) => {
    if (statementCurrency === null || priceCurrency === null) return false;
    if (field === "query") return names(statementCurrency) && names(priceCurrency);
    return (
      text.endsWith("=X") &&
      [statementCurrency, priceCurrency].some((code) => code !== "USD" && names(code))
    );
  });
}

function lookupRefusalText(refusal: DcfCurrencyRefusal): string {
  return `Blocked: compute_dcf for ${refusal.symbol} refused to compare its ${refusal.statementCurrency} intrinsic value with the ${refusal.priceCurrency} price because no supported exchange rate was available. OpenCandle does not convert a DCF with an exchange rate from web search, a quote, or memory. Tell the user the DCF could not be compared with the price, and give no converted intrinsic value, price target, or rating based on it.`;
}

/**
 * Why a tool call must not run, or undefined when it may. After a DCF in the
 * latest turn refused a currency pair, a web search naming both codes of that
 * pair, or a quote of a Yahoo FX symbol (=X) for either non-USD code, would
 * fetch the self-sourced rate the refusal rules out.
 */
export function dcfFxLookupBlockReason(
  toolName: string,
  entries: readonly SessionEntry[],
  value: string,
): string | undefined {
  if (!fxLookupField(toolName)) return undefined;
  const refusals = latestRefusals(captureToolEvidence([...latestTurn(entries)]));
  const refusal = refusalForLookup(refusals, toolName, value);
  return refusal ? lookupRefusalText(refusal) : undefined;
}

type ContextMessage = Record<string, unknown>;

/**
 * The model context with every exchange-rate lookup for a refused DCF pair in
 * the latest user turn replaced by the refusal, or undefined when nothing
 * changes. A lookup that ran before or alongside the refusing DCF (a parallel
 * batch) escaped the tool_call guard; this keeps its rate out of the answer.
 */
export function redactRefusedFxLookups(
  messages: readonly ContextMessage[],
): ContextMessage[] | undefined {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      start = i + 1;
      break;
    }
  }
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
  const latest = new Map<string, DcfCurrencyRefusal | null>();
  for (const message of messages.slice(start)) {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content) {
        const call = asRecord(part);
        if (
          call.type === "toolCall" &&
          typeof call.id === "string" &&
          typeof call.name === "string"
        )
          calls.set(call.id, { name: call.name, args: asRecord(call.arguments) });
      }
    }
    if (message.role !== "toolResult" || message.toolName !== "compute_dcf") continue;
    const refusal = extractDcfCurrencyRefusal({ details: message.details });
    const call = calls.get(String(message.toolCallId));
    const symbol = refusal?.symbol ?? call?.args.symbol;
    if (refusal !== undefined && typeof symbol === "string")
      latest.set(symbol.toUpperCase(), refusal);
  }
  const refusals = [...latest.values()].filter(
    (refusal): refusal is DcfCurrencyRefusal => refusal !== null,
  );
  if (refusals.length === 0) return undefined;
  let changed = false;
  const redacted = messages.map((message, index) => {
    if (index < start || message.role !== "toolResult") return message;
    const toolName = String(message.toolName);
    const field = fxLookupField(toolName);
    const value = field ? calls.get(String(message.toolCallId))?.args[field] : undefined;
    if (typeof value !== "string") return message;
    const refusal = refusalForLookup(refusals, toolName, value);
    if (!refusal) return message;
    changed = true;
    return {
      ...message,
      content: [{ type: "text", text: lookupRefusalText(refusal) }],
      details: undefined,
    };
  });
  return changed ? redacted : undefined;
}

function latestTurn(entries: readonly SessionEntry[]): readonly SessionEntry[] {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "message" && entry.message.role === "user") return entries.slice(i + 1);
  }
  return entries;
}

function isDcfCurrencyNotice(entry: SessionEntry): boolean {
  return (
    entry.type === "custom_message" &&
    (entry as { customType?: unknown }).customType === DCF_CURRENCY_NOTICE_TYPE
  );
}

/** compute_dcf evidence args are a truncated JSON string; recover the symbol when it parses. */
function symbolArg(args: unknown): string | undefined {
  if (typeof args !== "string") return undefined;
  try {
    const symbol = asRecord(JSON.parse(args)).symbol;
    return typeof symbol === "string" ? symbol.toUpperCase() : undefined;
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
