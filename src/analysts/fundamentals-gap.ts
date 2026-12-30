import { asRecord } from "../infra/untyped-values.js";
import type { EvidenceRecord } from "../runtime/evidence.js";
import type { PromptOutputValidation } from "../runtime/prompt-step.js";
import { toolSymbolArg } from "../runtime/tool-evidence-utils.js";

/**
 * Highest confidence, out of 10, a verdict may carry when neither the company
 * overview nor the financial statements were fetched. Half the scale: without
 * them the valuation case is unchecked, so the verdict rests on price, options
 * and sentiment alone and cannot be more sure than not.
 */
const CONFIDENCE_CAP_WITHOUT_FUNDAMENTALS = 5;

const FUNDAMENTALS: ReadonlyArray<{ tool: string; label: string; core: boolean }> = [
  {
    tool: "get_company_overview",
    label: "the company overview (P/E, EPS, profit margin)",
    core: true,
  },
  {
    tool: "get_financials",
    label: "the annual financial statements (revenue, income, cash flow)",
    core: true,
  },
  { tool: "get_earnings", label: "the quarterly earnings history", core: false },
];

interface FundamentalsGap {
  disclosure: string;
  confidenceCap?: number;
}

/**
 * The company fundamentals `symbol` lacks, judged from recorded tool outcomes.
 * With no overview and no statements, fundamentals are missing even if nothing
 * asked for them. With either, only a call that failed counts as a gap.
 */
function fundamentalsGap(
  symbol: string,
  evidence: readonly EvidenceRecord[],
): FundamentalsGap | undefined {
  const called = new Set<string>();
  const fetched = new Set<string>();
  for (const record of evidence) {
    const value = asRecord(record.value);
    const tool = String(value.tool);
    if (listingKey(toolSymbolArg(value.args)) !== listingKey(symbol)) continue;
    // Funds, crypto, indexes, futures and currencies have no company fundamentals.
    if (value.instrumentType !== undefined && value.instrumentType !== "EQUITY") return undefined;
    called.add(tool);
    if (value.outcome === "ok") fetched.add(tool);
  }

  const noFundamentals = !FUNDAMENTALS.some(({ tool, core }) => core && fetched.has(tool));
  const missing = FUNDAMENTALS.filter(
    ({ tool, core }) => !fetched.has(tool) && (called.has(tool) || (noFundamentals && core)),
  ).map(({ label }) => label);
  if (missing.length === 0) return undefined;

  const list = new Intl.ListFormat("en").format(missing);
  if (!noFundamentals) {
    return {
      disclosure: `Some company fundamentals for ${symbol} are missing from this analysis: ${list} could not be used because no data was retrieved.`,
    };
  }
  const dcfNote = fetched.has("compute_dcf")
    ? " Only the discounted cash flow estimate used cash flow statements, which it looked up itself."
    : "";
  return {
    disclosure: `Company fundamentals for ${symbol} are missing from this analysis: no data was retrieved for ${list}.${dcfNote} The verdict was reached without them, so its confidence is limited to ${CONFIDENCE_CAP_WITHOUT_FUNDAMENTALS} out of 10.`,
    confidenceCap: CONFIDENCE_CAP_WITHOUT_FUNDAMENTALS,
  };
}

/** The disclosure a verdict on `symbol` owes for missing fundamentals, if any. */
export function fundamentalsGapDisclosure(
  symbol: string,
  evidence: readonly EvidenceRecord[],
): string | undefined {
  return fundamentalsGap(symbol, evidence)?.disclosure;
}

/**
 * Holds the synthesis answer to the fundamentals gap: it must name the gap and
 * keep its confidence within the cap. An answer that still does not after one
 * correction completes, and the run's notice overrules it.
 */
export function fundamentalsGapValidation(symbol: string): PromptOutputValidation {
  return {
    validate(rawText, context) {
      const gap = fundamentalsGap(symbol, [
        ...(context?.priorEvidence ?? []),
        ...(context?.currentEvidence ?? []),
      ]);
      if (!gap) return [];
      const errors: string[] = [];
      if (!namesDataGap(rawText)) {
        errors.push(`The DATA GAPS line does not name this gap: ${gap.disclosure}`);
      }
      const confidence = statedConfidence(rawText);
      if (gap.confidenceCap !== undefined && !(confidence && confidence <= gap.confidenceCap)) {
        errors.push(`The CONFIDENCE line must be a number from 1 to ${gap.confidenceCap}.`);
      }
      return errors;
    },
    repairPrompt(errors) {
      return [
        "Your verdict does not account for data that is missing from this analysis:",
        ...errors.map((error) => `- ${error}`),
        "Give the complete verdict again in the required format, with DATA GAPS and CONFIDENCE corrected. Do not add new tool calls.",
      ].join("\n");
    },
    evidenceGap(context, rawText) {
      const cap = fundamentalsGap(symbol, [
        ...context.priorEvidence,
        ...context.currentEvidence,
      ])?.confidenceCap;
      const confidence = statedConfidence(rawText);
      if (cap === undefined || (confidence && confidence <= cap)) {
        return "The verdict above does not name this gap.";
      }
      return confidence
        ? `The verdict above states a confidence of ${confidence} out of 10. Read it as no higher than ${cap}.`
        : `The verdict above states no clear confidence. Read it as no higher than ${cap}.`;
    },
  };
}

/** Class shares are written BRK.B, BRK-B or BRK/B depending on the source. */
function listingKey(symbol: string | undefined): string | undefined {
  return symbol?.toUpperCase().replace(/[./]/g, "-");
}

function namesDataGap(text: string): boolean {
  const named = text.match(/DATA GAPS[*_\s]*:[*_ \t]*([^\n]*)/i)?.[1].trim() ?? "";
  return named !== "" && !/^\W*(?:none|n\/a)\b/i.test(named);
}

/** The last CONFIDENCE line's number: the required format ends the answer. */
function statedConfidence(text: string): number | undefined {
  const last = [...text.matchAll(/CONFIDENCE[*_\s]*:[*_\s[]*(\d+(?:\.\d+)?)/gi)].at(-1);
  return last ? Number(last[1]) : undefined;
}
