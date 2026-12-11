/**
 * What a final answer commits to:
 * - recommendation: specific assets or contracts, or a trade on them
 * - allocation: portfolio weights
 * - view: a market, macro or sentiment read with no trade
 * - explanation: teaches a concept
 * - none: gives no answer or declines
 */
export type AnswerKind = "recommendation" | "allocation" | "view" | "explanation" | "none";

/** The stance and horizon a final answer records about itself, once checked against it. */
export interface AnswerRecord {
  kind: AnswerKind;
  /** Upper-case tickers the answer recommends or allocates to. */
  symbols: string[];
  /** The horizon the answer is framed for, in months; null when it names none. */
  horizonMonths: number | null;
}

/** The per-answer session entry: the checked record, or why the answer has none. */
export type AnswerRecordEntryData = { record: AnswerRecord } | { rejected: string[] };
