import type { PromptOutputValidation } from "../runtime/prompt-step.js";

const STANDARD_MULTIPLIER = 100;
const SIZING_HEADERS = ["put contracts", "covered shares", "uncovered shares", "excess shares"];
const COST_HEADERS = [
  "option",
  "put contracts",
  "premium per share",
  "total premium",
  "stock mark",
  "premium % of owned position",
];
const SCENARIO_COLUMNS =
  "| Option | Strike | Put contracts | Premium per share | Stock mark | Price at expiry | Stock P/L | Put payoff | Premium paid | Net P/L |";
const SCENARIO_HEADERS = pipeRowCells(SCENARIO_COLUMNS).map((header) => header.toLowerCase());
const UNAVAILABLE = "Premium percentage unavailable:";
// "assuming 100 shares" or "100-share multiplier ... assumption": both orders, within one line.
const ASSUMPTION_LABEL =
  /\b(?:assuming|assumption)\b[^\n]{0,80}\b100(?:\s+|-)shares?\b|\b100(?:\s+|-)shares?\b[^\n]{0,80}\b(?:assuming|assumption)\b/i;
const PNL_TARGET = `show it only in the payoff scenarios table with columns ${SCENARIO_COLUMNS}`;

export interface ProtectivePutScenario {
  ownedShares: number;
  contracts: number;
  strike: number;
  /** Put premium per share. */
  premium: number;
  /** Stock mark the hedge is opened against. */
  mark: number;
  /** Underlying price at expiry. */
  price: number;
}

export interface ProtectivePutScenarioPnl {
  stockPnl: number;
  putPayoff: number;
  premiumPaid: number;
  net: number;
}

/** One displayed payoff-scenario row; unparseable cells are NaN. */
export interface ProtectivePutScenarioRow extends Omit<ProtectivePutScenario, "ownedShares"> {
  option: string;
  shown: ProtectivePutScenarioPnl;
}

/** Standard-contract protective-put P/L at expiry for the whole owned position. */
export function protectivePutScenarioPnl({
  ownedShares,
  contracts,
  strike,
  premium,
  mark,
  price,
}: ProtectivePutScenario): ProtectivePutScenarioPnl {
  const stockPnl = ownedShares * (price - mark);
  const putPayoff = contracts * STANDARD_MULTIPLIER * Math.max(strike - price, 0);
  const premiumPaid = contracts * STANDARD_MULTIPLIER * premium;
  return { stockPnl, putPayoff, premiumPaid, net: stockPnl + putPayoff - premiumPaid };
}

/** Conditional standard-contract arithmetic, never a claim about an adjusted option. */
export function protectivePutCoverage(ownedShares: number) {
  if (!Number.isFinite(ownedShares) || ownedShares <= 0)
    throw new Error("Owned shares must be positive and finite");
  return [
    ...new Set([
      Math.floor(ownedShares / STANDARD_MULTIPLIER),
      Math.ceil(ownedShares / STANDARD_MULTIPLIER),
    ]),
  ].map((contracts) => ({
    contracts,
    covered: contracts * STANDARD_MULTIPLIER,
    uncovered: Math.max(0, ownedShares - contracts * STANDARD_MULTIPLIER),
    excess: Math.max(0, contracts * STANDARD_MULTIPLIER - ownedShares),
  }));
}

export function buildProtectivePutSizingContract(ownedShares: number): string {
  const rows = protectivePutCoverage(ownedShares);
  return `Position sizing and cost contract:
Include this standard-contract illustration in the final answer. It is conditional, not proof of the selected option's actual multiplier; adjusted contracts can differ. Verify the actual multiplier with a broker before trading.
Standard-contract illustration: assuming 100 shares per put contract.
Owned position: ${ownedShares} shares.
| Put contracts | Covered shares | Uncovered shares | Excess shares |
| --- | --- | --- | --- |
${rows.map((row) => `| ${row.contracts} puts | ${row.covered} shares | ${row.uncovered} shares | ${row.excess} shares |`).join("\n")}
Explain that uncovered shares remain exposed and excess shares represent surplus long-put exposure, not additional stock owned. Do not claim a single numerical floor for the whole position when coverage differs; describe the strike sell right for covered shares and premium cost separately.
State total premium for the required number of contracts. Total premium = put contracts × 100 × premium per share. Premium as a percent of position value = total premium / (${ownedShares} owned shares × stock mark) × 100, never divided by rounded contract coverage.
When you call get_option_chain for this position, pass position_shares: ${ownedShares}; the chain then states a protective-put cost table with these figures for each shown put and whole-contract choice. Copy premium per share, total premium, stock mark and premium % of owned position from that table's row for the option and contract count; do not recompute them.
If numerical premium percentages are shown, use this separate calculation table with one row for each quoted calculation, and retain these column names:
| Option | Put contracts | Premium per share | Total premium | Stock mark | Premium % of owned position |
| --- | --- | --- | --- | --- | --- |
Identify each option by strike and expiry or a matching row label from the ranked contracts. Display total premium and premium percentage to two decimal places.
Use only dated tool evidence for prices; the arithmetic check does not verify market authenticity. Identify indicative/historical prices as such, never executable quotes. Do not repeat numerical premium percentages in prose or other tables. Other metrics such as IV may still use percentages.
If reliable premium/stock-mark inputs are unavailable, omit the cost table and numerical premium percentages. Instead state "${UNAVAILABLE}" followed by the missing evidence; still provide sizing, qualitative cost tradeoffs and broker-verification conditions.
Payoff scenarios are optional. If you show dollar profit/loss at an expiry price, use this table with one row per option, put-contract choice and expiry price, and retain these column names:
${SCENARIO_COLUMNS}
|${" --- |".repeat(SCENARIO_HEADERS.length)}
Stock P/L = ${ownedShares} owned shares × (price at expiry − stock mark). Put payoff = put contracts × 100 × max(strike − price at expiry, 0). Premium paid = put contracts × 100 × premium per share. Net P/L = stock P/L + put payoff − premium paid. Show the strike as a number, dollar values to two decimal places, and a leading minus sign for losses.
Do not state dollar profit/loss for a price scenario in prose or other tables; describe the floor as a price (strike, strike minus premium), not as a dollar gain or loss.`;
}

export interface MarkdownTable {
  /** Header cells as written, for naming a column in an error. */
  labels: string[];
  headers: string[];
  rows: Array<{ line: number; cells: string[] }>;
}

/** A markdown pipe row's cells, without bold markers. */
export function pipeRowCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim().replace(/\*\*|__/g, ""));
}

/** Consecutive pipe lines form one table: a lower-cased header row, then body rows. */
export function markdownTables(lines: string[]): MarkdownTable[] {
  const tables: MarkdownTable[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].includes("|")) continue;
    const labels = pipeRowCells(lines[index]);
    const table: MarkdownTable = {
      labels,
      headers: labels.map((value) => value.toLowerCase()),
      rows: [],
    };
    while (index + 1 < lines.length && lines[index + 1].includes("|")) {
      index += 1;
      const row = pipeRowCells(lines[index]);
      if (!row.every((value) => /^:?-+:?$/.test(value)))
        table.rows.push({ line: index, cells: row });
    }
    tables.push(table);
  }
  return tables;
}
function hasHeaders(table: MarkdownTable, required: string[]): boolean {
  return required.every((header) => table.headers.includes(header));
}
function number(cell: string | undefined): number {
  if (!cell) return NaN;
  const value = cell
    .replace(/^\$/, "")
    .replace(/\s*(?:puts?|contracts?|shares?|%)$/i, "")
    .trim();
  return /^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/.test(value)
    ? Number(value.replace(/,/g, ""))
    : NaN;
}
/** A dollar cell with an optional leading sign before or after the dollar sign. */
function signedNumber(cell: string | undefined): number {
  const match = cell?.trim().match(/^([+\-−–])?\s?(\$)?\s?([+\-−–])?\s?(.*)$/);
  if (!match || (match[1] && match[3])) return NaN;
  const sign = match[1] ?? match[3];
  const magnitude = number(match[4]);
  return sign && sign !== "+" ? -magnitude : magnitude;
}
/** A cell that is only a dollar amount: signed, unsigned or accounting "($X)"; never prose, shares or a percent. */
function amount(cell: string | undefined): number {
  const text = cell?.trim() ?? "";
  if (/[a-z%]/i.test(text)) return NaN;
  const accounting = text.match(/^\((.+)\)$/);
  return accounting ? -number(accounting[1]) : signedNumber(text);
}
function same(actual: number, expected: number, tolerance = 0.000001): boolean {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function scenarioRow(headers: string[], row: string[]): ProtectivePutScenarioRow {
  const cell = (header: string) => row[headers.indexOf(header)] ?? "";
  return {
    option: cell("option"),
    strike: number(cell("strike")),
    contracts: number(cell("put contracts")),
    premium: number(cell("premium per share")),
    mark: number(cell("stock mark")),
    price: number(cell("price at expiry")),
    shown: {
      stockPnl: amount(cell("stock p/l")),
      putPayoff: amount(cell("put payoff")),
      premiumPaid: Math.abs(amount(cell("premium paid"))),
      net: amount(cell("net p/l")),
    },
  };
}

/** Rows of every complete payoff scenarios table in an answer. */
export function parseProtectivePutScenarioRows(text: string): ProtectivePutScenarioRow[] {
  return markdownTables(text.split("\n"))
    .filter((table) => hasHeaders(table, SCENARIO_HEADERS))
    .flatMap((table) => table.rows.map((row) => scenarioRow(table.headers, row.cells)));
}

// One display rounding per column; the issue's contract tolerance is one cent.
const SCENARIO_TOLERANCE = 0.010001;

function scenarioErrors(row: ProtectivePutScenarioRow, ownedShares: number): string[] {
  if (
    !row.option ||
    !(row.strike > 0) ||
    !(row.premium >= 0) ||
    !(row.mark > 0) ||
    !(row.price >= 0)
  )
    return [
      "Payoff scenario rows need an option label, a positive numeric strike, a non-negative premium, a positive stock mark and a non-negative price at expiry",
    ];
  const expected = protectivePutScenarioPnl({ ownedShares, ...row });
  const errors: string[] = [];
  if (!same(row.shown.stockPnl, expected.stockPnl, SCENARIO_TOLERANCE))
    errors.push("Stock P/L must be owned shares × (price at expiry − stock mark)");
  if (!same(row.shown.putPayoff, expected.putPayoff, SCENARIO_TOLERANCE))
    errors.push("Put payoff must be put contracts × 100 × max(strike − price at expiry, 0)");
  if (!same(row.shown.premiumPaid, expected.premiumPaid, SCENARIO_TOLERANCE))
    errors.push("Premium paid must be put contracts × 100 × premium per share");
  if (!same(row.shown.net, expected.net, SCENARIO_TOLERANCE))
    errors.push(
      "Net P/L must be stock P/L + put payoff − premium paid, recomputed from the row inputs",
    );
  return errors;
}

// Columns that hold dollar profit or loss. "Net cost" and "Net debit" hold premium, so bare "net"
// does not count; a "%" or "percent" header holds a rate, not dollars.
const PNL_HEADER = /\bp\s?[/&]\s?l\b|\bpnl\b|\bprofit|\bloss|\bgain|\bpayoff\b/;
const PERCENT_HEADER = /%|\bpercent/;

/** P/L columns holding a dollar amount alone; "at $270" wording in a payoff-profile column is not a claim. */
function pnlAmountColumns(table: MarkdownTable): number[] {
  return table.headers.flatMap((header, column) =>
    PNL_HEADER.test(header) &&
    !PERCENT_HEADER.test(header) &&
    table.rows.some(({ cells: row }) => Number.isFinite(amount(row[column])))
      ? [column]
      : [],
  );
}

function tableName(table: MarkdownTable, sizing: boolean, cost: boolean): string {
  if (sizing) return "whole-contract sizing table";
  if (cost) return "premium calculation table";
  return `"${table.labels.join(" | ")}" table`;
}

function tablePnlError(column: string, table: string): string {
  return `Dollar profit/loss in the "${column}" column of the ${table} is not validated; ${PNL_TARGET}`;
}

function prosePnlError(sentence: string): string {
  const quoted = sentence.length > 160 ? `${sentence.slice(0, 157)}...` : sentence;
  return `Dollar profit/loss in prose ("${quoted}") is not validated; ${PNL_TARGET}`;
}

const MONEY = String.raw`\$\s?\d[\d,]*(?:\.\d+)?`;
// A sign that starts a token, so "$270 -$3.67" arithmetic is not a signed amount.
const SIGNED_MONEY = new RegExp(String.raw`(?<![\d$.,%)]\s*)[+\-−–]${MONEY}`);
const PNL_TERM_MONEY = new RegExp(
  String.raw`\b(?:net|p\s?[/&]\s?l|pnl|profit|loss|gain|payoff|payout|pays(?:\s+out)?|loses|lose|nets)\b(?:\s+(?:of|is|was|would|will|be|about|approximately|around|roughly|totals?|equals?)){0,3}\s*[:=]?\s*[~≈]?\s*${MONEY}`,
  "i",
);
const MONEY_PNL_TERM = new RegExp(String.raw`${MONEY}\s+(?:net\s+)?(?:profit|loss|gain)\b`, "i");
const SCENARIO_PRICE = new RegExp(String.raw`\b(?:at|to|below|above|under)\s+${MONEY}`, "i");

/** A dollar P/L amount tied to an expiry-price scenario, e.g. "+$X at $Y". Misses fail safe. */
function isProsePnlScenario(sentence: string): boolean {
  if ((sentence.match(new RegExp(MONEY, "g")) ?? []).length < 2) return false;
  if (!SCENARIO_PRICE.test(sentence)) return false;
  return (
    SIGNED_MONEY.test(sentence) || PNL_TERM_MONEY.test(sentence) || MONEY_PNL_TERM.test(sentence)
  );
}

/** Validates the deliberately bounded displayed tables; it is not a prose financial parser. */
export function validateProtectivePutOutput(text: string, ownedShares: number): string[] {
  const expected = protectivePutCoverage(ownedShares);
  const errors: string[] = [];
  const lines = text.split("\n");
  let sizingTables = 0;
  let costTables = 0;
  const costLineIndexes = new Set<number>();
  const scenarioLineIndexes = new Set<number>();

  for (const table of markdownTables(lines)) {
    const sizing = hasHeaders(table, SIZING_HEADERS);
    const cost = hasHeaders(table, COST_HEADERS);
    const scenario = hasHeaders(table, SCENARIO_HEADERS);
    if (!scenario) {
      const name = tableName(table, sizing, cost);
      for (const column of pnlAmountColumns(table))
        errors.push(tablePnlError(table.labels[column], name));
    }
    if (!sizing && !cost && !scenario) {
      if (
        table.headers.some((header) => /premium.*(?:%|percent)|(?:%|percent).*premium/.test(header))
      )
        errors.push(
          "Numerical premium percentages must use the complete premium calculation table",
        );
      continue;
    }
    if (sizing) sizingTables += 1;
    if (cost) costTables += 1;
    const observedContracts: number[] = [];
    for (const { line, cells: row } of table.rows) {
      if (cost) costLineIndexes.add(line);
      if (scenario) scenarioLineIndexes.add(line);
      const value = (header: string) => number(row[table.headers.indexOf(header)]);
      const contracts = value("put contracts");
      const coverage = expected.find((choice) => choice.contracts === contracts);
      if (!Number.isInteger(contracts) || !coverage) {
        errors.push(
          "Put contracts must be one of the whole-contract coverage choices for the owned position",
        );
        continue;
      }
      observedContracts.push(contracts);
      if (
        sizing &&
        (!same(value("covered shares"), coverage.covered) ||
          !same(value("uncovered shares"), coverage.uncovered) ||
          !same(value("excess shares"), coverage.excess))
      )
        errors.push(
          "Covered, uncovered or excess shares do not reconcile with the actual owned quantity",
        );
      if (cost) {
        if (!row[table.headers.indexOf("option")]?.trim())
          errors.push("Identify the option for each premium calculation row");
        const premium = value("premium per share");
        const total = value("total premium");
        const mark = value("stock mark");
        const percent = value("premium % of owned position");
        if (
          !Number.isFinite(premium) ||
          premium < 0 ||
          !Number.isFinite(mark) ||
          mark <= 0 ||
          !same(total, contracts * STANDARD_MULTIPLIER * premium, 0.005001) ||
          !same(percent, (total / (ownedShares * mark)) * 100, 0.005001)
        )
          errors.push(
            "Premium arithmetic must use total contract cost divided by actual owned shares times the positive stock mark",
          );
      }
      if (scenario) errors.push(...scenarioErrors(scenarioRow(table.headers, row), ownedShares));
    }
    if (!table.rows.length) errors.push("A financial calculation table cannot be empty");
    if (
      sizing &&
      (observedContracts.length !== expected.length ||
        expected.some((choice) => !observedContracts.includes(choice.contracts)))
    )
      errors.push("Show each distinct whole-contract coverage choice exactly once");
  }
  if (sizingTables !== 1)
    errors.push(
      "Include one complete whole-contract sizing table with uncovered and excess shares",
    );
  if (!ASSUMPTION_LABEL.test(text))
    errors.push(
      'Label the 100-share multiplier as a standard-contract assumption on one line, for example "assuming 100 shares per put contract"; it is not verified contract data',
    );
  if (!costTables && !text.includes(UNAVAILABLE))
    errors.push(
      "Provide the premium calculation table or explicitly state why premium percentage is unavailable",
    );
  for (const [index, line] of lines.entries()) {
    if (
      !costLineIndexes.has(index) &&
      /\bpremium(?:\s+(?:cost|paid|percentage))?\s*(?:is|:|=|represents|of|about|approximately)?\s*\d+(?:\.\d+)?\s*%/i.test(
        line,
      )
    )
      errors.push("Keep numerical premium percentages in the validated cost table");
    if (scenarioLineIndexes.has(index)) continue;
    const prose = line.split(/(?<=[.!?;])\s+|\|/).find(isProsePnlScenario);
    if (prose !== undefined) errors.push(prosePnlError(prose.trim()));
  }
  return [...new Set(errors)];
}

export function createProtectivePutValidation(ownedShares: number): PromptOutputValidation {
  return {
    validate: (text) => validateProtectivePutOutput(text, ownedShares),
    repairPrompt: (errors) =>
      `The protective-put answer failed position-sizing or premium arithmetic validation:\n${errors.map((error) => `- ${error}`).join("\n")}\n\nReturn a complete corrected answer using the existing evidence. Preserve the original assumptions, requested horizon, option identities, data limitations, hedge mechanics and risk tradeoffs. Do not make new tool calls or invent missing prices.\n${buildProtectivePutSizingContract(ownedShares)}`,
  };
}
