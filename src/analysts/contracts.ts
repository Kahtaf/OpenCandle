import type { AnalystOutput, AnalystSignal } from "../runtime/workflow-types.js";

/**
 * Parse an LLM response into a structured AnalystOutput, or undefined when it
 * lacks a signal, a conviction from 1 to 10, or a thesis line.
 */
export function parseAnalystOutput(role: string, responseText: string): AnalystOutput | undefined {
  const signal = extractSignal(responseText);
  const conviction = extractConviction(responseText);
  const thesis = extractThesis(responseText);
  if (signal === null || conviction === null || thesis === null) return undefined;

  return {
    role,
    signal,
    conviction,
    thesis,
    evidence: [],
    rawText: responseText,
  };
}

function extractSignal(text: string): AnalystSignal | null {
  const match = text.match(/SIGNAL:\s*(BUY|HOLD|SELL)/i);
  if (match) return match[1].toUpperCase() as AnalystSignal;
  return null;
}

function extractConviction(text: string): number | null {
  const match = text.match(/CONVICTION:\s*(\d+)/i);
  if (match) {
    const value = parseInt(match[1], 10);
    if (value >= 1 && value <= 10) return value;
  }
  return null;
}

function extractThesis(text: string): string | null {
  const match = text.match(/THESIS:\s*(.+)/i);
  return match ? match[1].trim() : null;
}

/** Build a structured vote tally from analyst outputs. */
export function tallyVotes(outputs: AnalystOutput[]): {
  buy: number;
  hold: number;
  sell: number;
  weightedConviction: number;
  verdict: AnalystSignal;
} {
  let buy = 0;
  let hold = 0;
  let sell = 0;
  let totalWeight = 0;
  let weightedSum = 0;

  for (const output of outputs) {
    switch (output.signal) {
      case "BUY":
        buy++;
        break;
      case "HOLD":
        hold++;
        break;
      case "SELL":
        sell++;
        break;
    }
    totalWeight += output.conviction;
    const signalValue = output.signal === "BUY" ? 1 : output.signal === "SELL" ? -1 : 0;
    weightedSum += signalValue * output.conviction;
  }

  const weightedConviction =
    totalWeight > 0 ? Math.round((totalWeight / outputs.length) * 10) / 10 : 0;

  let verdict: AnalystSignal;
  if (weightedSum > 0) verdict = "BUY";
  else if (weightedSum < 0) verdict = "SELL";
  else verdict = "HOLD";

  return { buy, hold, sell, weightedConviction, verdict };
}

/** Check whether analysts produced a BUY+SELL split. */
export function isAnalystSplit(outputs: AnalystOutput[]): boolean {
  const votes = tallyVotes(outputs);
  return votes.buy > 0 && votes.sell > 0;
}
