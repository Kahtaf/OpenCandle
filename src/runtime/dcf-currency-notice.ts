import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { EvidenceRecord } from "./evidence.js";
import { captureToolEvidence } from "./prompt-step.js";
import type { DcfCurrencyRefusal } from "./tool-evidence-utils.js";

/** Custom message type of the DCF currency notice (also its visible label). */
export const DCF_CURRENCY_NOTICE_TYPE = "DCF currency notice";

/**
 * The user-facing disclosure owed for a refused DCF. Built from the tool's
 * structured refusal, never from the model's wording.
 */
export function dcfCurrencyDisclosure(refusal: DcfCurrencyRefusal): string {
  return `OpenCandle's DCF for ${refusal.symbol} could not compare intrinsic value with the price: the ${refusal.reason}. It gives no converted intrinsic value, price target, upside, or rating from this DCF; any such figure based on an exchange rate from another source is unsupported.`;
}

/**
 * Disclosures for every symbol whose latest DCF in `records` refused the
 * currency comparison, in first-refusal order.
 */
export function dcfCurrencyDisclosures(records: readonly EvidenceRecord[]): string[] {
  const latest = new Map<string, DcfCurrencyRefusal | null>();
  for (const record of records) {
    const value = asRecord(record.value);
    if (value.tool !== "compute_dcf" || !("dcfCurrencyRefusal" in value)) continue;
    const refusal = value.dcfCurrencyRefusal as DcfCurrencyRefusal | null;
    const symbol = refusal?.symbol ?? symbolArg(value.args);
    if (!symbol) continue;
    latest.set(symbol, refusal);
  }
  return [...latest.values()]
    .filter((refusal): refusal is DcfCurrencyRefusal => refusal !== null)
    .map(dcfCurrencyDisclosure);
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
  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.type === "message" && entry.message.role === "user") {
      start = i + 1;
      break;
    }
  }
  const turn = entries.slice(start);
  if (turn.some(isDcfCurrencyNotice)) return undefined;
  return buildDcfCurrencyNotice(captureToolEvidence([...turn]));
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
