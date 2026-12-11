import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  ANSWER_RECORD_ENTRY,
  answerRecordEntry,
  answerRecordEntryForTurn,
  parseAnswerRecord,
  statedHorizonMonths,
  stripAnswerRecord,
} from "../../../src/runtime/answer-record.js";

let id = 0;
function message(message: Record<string, unknown>): SessionEntry {
  id += 1;
  return {
    type: "message",
    id: `e${id}`,
    parentId: null,
    timestamp: "2026-12-11T12:00:00.000Z",
    message,
  } as unknown as SessionEntry;
}

function custom(customType: string, data: unknown): SessionEntry {
  id += 1;
  return {
    type: "custom",
    id: `e${id}`,
    parentId: null,
    timestamp: "2026-12-11T12:00:00.000Z",
    customType,
    data,
  } as unknown as SessionEntry;
}

const user = (text: string) => message({ role: "user", content: text });
const assistant = (text: string) =>
  message({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" });

function toolCall(
  name: string,
  args: Record<string, unknown>,
  details: Record<string, unknown> = {},
  isError = false,
): SessionEntry[] {
  const callId = `c${id + 1}`;
  return [
    message({
      role: "assistant",
      content: [{ type: "toolCall", id: callId, name, arguments: args }],
    }),
    message({
      role: "toolResult",
      toolCallId: callId,
      toolName: name,
      content: [{ type: "text", text: `${name} result` }],
      details,
      isError,
    }),
  ];
}

function routeContext(entities: Record<string, unknown>): SessionEntry {
  return custom("opencandle-route-context", { entities, slots: {} });
}

const trailer = (record: Record<string, unknown>) =>
  `\n\n<!-- opencandle-answer ${JSON.stringify(record)} -->`;

describe("parseAnswerRecord", () => {
  it("reads the hidden record at the end of an answer and normalizes it", () => {
    expect(
      parseAnswerRecord(
        `My pick: AAPL.${trailer({ kind: "recommendation", symbols: ["aapl"], horizon: "6mo" })}`,
      ),
    ).toEqual({
      record: { kind: "recommendation", symbols: ["AAPL"], horizonMonths: 6 },
      errors: [],
    });
  });

  it("normalizes each horizon unit to months and keeps an explicit null", () => {
    const horizon = (value: unknown) =>
      parseAnswerRecord(trailer({ kind: "view", symbols: [], horizon: value })).record
        ?.horizonMonths;
    expect(horizon("1y")).toBe(12);
    expect(horizon("12mo")).toBe(12);
    expect(horizon("30d")).toBe(1);
    expect(horizon("2w")).toBeCloseTo(0.47, 2);
    expect(horizon(null)).toBeNull();
  });

  it("rejects a missing, duplicated or malformed record", () => {
    expect(parseAnswerRecord("Buy AAPL.").errors).toEqual(["the answer has no answer record"]);
    const record = trailer({ kind: "view", symbols: [], horizon: null });
    expect(parseAnswerRecord(`${record}${record}`).errors).toEqual([
      "the answer has more than one answer record",
    ]);
    expect(parseAnswerRecord("<!-- opencandle-answer {kind: view} -->").errors).toEqual([
      "the answer record is not valid JSON",
    ]);
    expect(
      parseAnswerRecord(trailer({ kind: "maybe", symbols: [], horizon: null })).errors,
    ).toEqual([
      "the answer record kind must be recommendation, allocation, view, explanation or none",
    ]);
    expect(
      parseAnswerRecord(trailer({ kind: "view", symbols: "AAPL", horizon: null })).errors,
    ).toEqual(["the answer record symbols must be a list of tickers"]);
    expect(
      parseAnswerRecord(trailer({ kind: "view", symbols: ["your shares"], horizon: null })).errors,
    ).toEqual(["the answer record symbols must be a list of tickers"]);
    expect(
      parseAnswerRecord(trailer({ kind: "view", symbols: [], horizon: "6-12 months" })).errors,
    ).toEqual(["the answer record horizon must be a number with d, w, mo or y, or null"]);
    expect(parseAnswerRecord(trailer({ kind: "view", symbols: [] })).errors).toEqual([
      "the answer record horizon must be a number with d, w, mo or y, or null",
    ]);
  });

  it("needs at least one symbol for a recommendation or an allocation", () => {
    expect(
      parseAnswerRecord(trailer({ kind: "recommendation", symbols: [], horizon: null })).errors,
    ).toEqual(["a recommendation or allocation record must name the symbols it commits to"]);
    expect(
      parseAnswerRecord(trailer({ kind: "allocation", symbols: [], horizon: null })).errors,
    ).toEqual(["a recommendation or allocation record must name the symbols it commits to"]);
  });
});

describe("stripAnswerRecord", () => {
  it("removes the record, and a partial record at the end of a streaming reply", () => {
    const record = trailer({ kind: "view", symbols: [], horizon: null });
    expect(stripAnswerRecord(`Rates matter.${record}`)).toBe("Rates matter.");
    expect(stripAnswerRecord('Rates matter.\n\n<!-- opencandle-answer {"kind":"vi')).toBe(
      "Rates matter.",
    );
    expect(stripAnswerRecord("Rates matter.\n\n<!-- opencan")).toBe("Rates matter.");
    expect(stripAnswerRecord("Rates matter.\n\n<!")).toBe("Rates matter.");
  });

  it("keeps ordinary text, including other comments and a trailing less-than sign", () => {
    expect(stripAnswerRecord("Buy if price < 100")).toBe("Buy if price < 100");
    expect(stripAnswerRecord("Note <!-- other --> here")).toBe("Note <!-- other --> here");
  });
});

describe("statedHorizonMonths", () => {
  it("reads durations the answer states, in months", () => {
    expect(statedHorizonMonths("Over a 6-month horizon")).toEqual([6]);
    expect(statedHorizonMonths("for the next six months")).toEqual([6]);
    expect(statedHorizonMonths("a one-year view; 12mo target; 1y hold")).toEqual([12, 12, 12]);
    expect(statedHorizonMonths("30 to 45 days to expiry")).toEqual([1, 1.5]);
    expect(statedHorizonMonths("a 3 year plan")).toEqual([36]);
    expect(statedHorizonMonths("no duration here, 6 shares")).toEqual([]);
  });
});

describe("answerRecordEntry", () => {
  const quotes = [
    ...toolCall("get_stock_quote", { symbol: "AAPL" }, { symbol: "AAPL", price: 200 }),
    ...toolCall("get_stock_quote", { symbol: "MSFT" }, { symbol: "MSFT", price: 400 }),
  ];
  const before = [routeContext({ symbols: ["AAPL", "MSFT"], timeHorizon: "6mo" })];

  it("records a commitment whose symbols the answer names and the tools fetched", () => {
    for (const text of ["Verdict: AAPL", "My pick: AAPL", "AAPL is the stronger choice."]) {
      expect(
        answerRecordEntry({
          before,
          run: [
            user("Compare AAPL and MSFT for 6 months"),
            ...quotes,
            assistant(
              `${text}${trailer({ kind: "recommendation", symbols: ["AAPL"], horizon: "6mo" })}`,
            ),
          ],
        }),
      ).toEqual({ record: { kind: "recommendation", symbols: ["AAPL"], horizonMonths: 6 } });
    }
  });

  it("records an explicit no-recommendation answer", () => {
    expect(
      answerRecordEntry({
        before,
        run: [
          user("Compare AAPL and MSFT"),
          assistant(
            `Bottom line: I can't help with that.${trailer({ kind: "none", symbols: [], horizon: null })}`,
          ),
        ],
      }),
    ).toEqual({ record: { kind: "none", symbols: [], horizonMonths: null } });
  });

  it("reads only the final assistant message of the run", () => {
    const early = trailer({ kind: "recommendation", symbols: ["AAPL"], horizon: "6mo" });
    expect(
      answerRecordEntry({
        before,
        run: [user("q"), ...quotes, assistant(`Draft AAPL${early}`), assistant("Final AAPL.")],
      }),
    ).toEqual({ rejected: ["the answer has no answer record"] });
  });

  it("rejects a symbol the answer does not name", () => {
    expect(
      answerRecordEntry({
        before,
        run: [
          user("q"),
          ...quotes,
          assistant(
            `MSFT looks better.${trailer({ kind: "recommendation", symbols: ["AAPL"], horizon: "6mo" })}`,
          ),
        ],
      }),
    ).toEqual({ rejected: ["recorded symbol AAPL is not named in the answer"] });
  });

  it("rejects a symbol no tool fetched, or only a failed tool call named", () => {
    const failed = toolCall("get_stock_quote", { symbol: "NVDA" }, {}, true);
    expect(
      answerRecordEntry({
        before,
        run: [
          user("q"),
          ...quotes,
          ...failed,
          assistant(
            `Buy NVDA.${trailer({ kind: "recommendation", symbols: ["NVDA"], horizon: "6mo" })}`,
          ),
        ],
      }),
    ).toEqual({
      rejected: ["recorded symbol NVDA is not in any tool data this conversation fetched"],
    });
  });

  it("grounds symbols in earlier turns, tool result details and share-class spellings", () => {
    const crypto = toolCall(
      "get_crypto_price",
      { id: "bitcoin" },
      { id: "bitcoin", symbol: "btc" },
    );
    const berkshire = toolCall("get_stock_quote", { symbol: "BRK-B" }, { symbol: "BRK-B" });
    expect(
      answerRecordEntry({
        before: [...crypto, ...berkshire, routeContext({ symbols: [] })],
        run: [
          user("q"),
          assistant(
            `Hold BTC and BRK.B.${trailer({ kind: "allocation", symbols: ["BTC", "BRK.B"], horizon: null })}`,
          ),
        ],
      }),
    ).toEqual({ record: { kind: "allocation", symbols: ["BTC", "BRK.B"], horizonMonths: null } });
  });

  it("accepts a horizon that matches the routed horizon or one the answer states", () => {
    const run = (text: string, horizon: string) => [
      user("q"),
      ...quotes,
      assistant(`${text}${trailer({ kind: "recommendation", symbols: ["AAPL"], horizon })}`),
    ];
    // Routed 6mo, answer phrased without the duration.
    expect(answerRecordEntry({ before, run: run("Verdict: AAPL", "26w") })).toEqual({
      record: { kind: "recommendation", symbols: ["AAPL"], horizonMonths: 6.07 },
    });
    // Not routed, but stated in the answer.
    expect(answerRecordEntry({ before: [], run: run("AAPL over the next 12mo.", "1y") })).toEqual({
      record: { kind: "recommendation", symbols: ["AAPL"], horizonMonths: 12 },
    });
    // Routed through a workflow's resolved slots (a saved or default horizon).
    expect(
      answerRecordEntry({
        before: [custom("opencandle-workflow", { resolved: { timeHorizon: "3_years" } })],
        run: run("AAPL core holding.", "3y"),
      }),
    ).toEqual({ record: { kind: "recommendation", symbols: ["AAPL"], horizonMonths: 36 } });
  });

  it("rejects a horizon neither routed nor stated", () => {
    expect(
      answerRecordEntry({
        before,
        run: [
          user("q"),
          ...quotes,
          assistant(
            `Verdict: AAPL${trailer({ kind: "recommendation", symbols: ["AAPL"], horizon: "1y" })}`,
          ),
        ],
      }),
    ).toEqual({
      rejected: [
        "recorded horizon 12 months is neither the routed horizon nor stated in the answer",
      ],
    });
  });

  it("does not read the routed horizon from an earlier turn's route context", () => {
    expect(
      answerRecordEntry({
        before: [...before, user("earlier"), assistant("earlier answer")],
        run: [
          user("q"),
          ...quotes,
          assistant(
            `Verdict: AAPL${trailer({ kind: "recommendation", symbols: ["AAPL"], horizon: "6mo" })}`,
          ),
        ],
      }),
    ).toEqual({
      rejected: [
        "recorded horizon 6 months is neither the routed horizon nor stated in the answer",
      ],
    });
  });
});

describe("answerRecordEntry edge shapes", () => {
  it("grounds symbols listed in an argument array and reads plain-string answers", () => {
    const compare = toolCall("compare_companies", { symbols: ["AAPL", "MSFT"] });
    expect(
      answerRecordEntry({
        before: [],
        run: [
          user("q"),
          ...compare,
          message({
            role: "assistant",
            content: `Prefer MSFT.${trailer({ kind: "recommendation", symbols: ["MSFT"], horizon: null })}`,
          }),
        ],
      }),
    ).toEqual({ record: { kind: "recommendation", symbols: ["MSFT"], horizonMonths: null } });
  });

  it("reads the routed horizon slot past the turn's system prompt", () => {
    const quotes = toolCall("get_stock_quote", { symbol: "AAPL" }, { symbol: "AAPL" });
    expect(
      answerRecordEntry({
        before: [
          ...quotes,
          custom("opencandle-route-context", {
            entities: {},
            slots: { time_horizon: { value: "2y" } },
          }),
          message({ role: "system", content: "system prompt" }),
        ],
        run: [
          user("q"),
          assistant(
            `Hold AAPL.${trailer({ kind: "recommendation", symbols: ["AAPL"], horizon: "24mo" })}`,
          ),
        ],
      }),
    ).toEqual({ record: { kind: "recommendation", symbols: ["AAPL"], horizonMonths: 24 } });
  });

  it("rejects a zero horizon and ignores short units after number words", () => {
    expect(
      parseAnswerRecord(trailer({ kind: "view", symbols: [], horizon: "0mo" })).errors,
    ).toEqual(["the answer record horizon must be a number with d, w, mo or y, or null"]);
    expect(statedHorizonMonths("a d rating, six w")).toEqual([]);
  });
});

describe("answerRecordEntryForTurn", () => {
  it("checks the turn after the latest user message, once", () => {
    const branch = [
      routeContext({ symbols: [], timeHorizon: "1y" }),
      user("How do falling rates affect growth stocks over the next year?"),
      assistant(
        `Falling rates are a tailwind.${trailer({ kind: "view", symbols: [], horizon: "1y" })}`,
      ),
    ];
    expect(answerRecordEntryForTurn(branch)).toEqual({
      record: { kind: "view", symbols: [], horizonMonths: 12 },
    });
    expect(
      answerRecordEntryForTurn([...branch, custom(ANSWER_RECORD_ENTRY, { rejected: [] })]),
    ).toBeUndefined();
  });

  it("rejects a turn with no assistant answer, and skips a branch with no user message", () => {
    expect(answerRecordEntryForTurn([user("q")])).toEqual({
      rejected: ["the run has no assistant answer"],
    });
    expect(answerRecordEntryForTurn([assistant("hello")])).toBeUndefined();
  });
});
