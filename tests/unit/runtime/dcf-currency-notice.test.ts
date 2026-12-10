import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  buildDcfCurrencyNotice,
  DCF_CURRENCY_NOTICE_TYPE,
  dcfCurrencyNoticeForTurn,
  dcfFxLookupBlockReason,
  redactRefusedFxLookups,
} from "../../../src/runtime/dcf-currency-notice.js";
import { captureToolEvidence } from "../../../src/runtime/prompt-step.js";

const JPY_REFUSAL = {
  symbol: "TM",
  statementCurrency: "JPY",
  priceCurrency: "USD",
  reason:
    "London Strategic Edge statements report in JPY and the quote is in USD, and no current JPY→USD exchange rate was available",
  code: "unsupported_currency",
};

let id = 0;
function entry(message: Record<string, unknown>): SessionEntry {
  id += 1;
  return {
    type: "message",
    id: `e${id}`,
    parentId: null,
    timestamp: "2026-12-05T12:00:00.000Z",
    message,
  } as unknown as SessionEntry;
}

function user(text: string): SessionEntry {
  return entry({ role: "user", content: text });
}

function dcfCall(details: Record<string, unknown>, symbol = "TM"): SessionEntry[] {
  const callId = `c${id + 1}`;
  return [
    entry({
      role: "assistant",
      content: [{ type: "toolCall", id: callId, name: "compute_dcf", arguments: { symbol } }],
    }),
    entry({
      role: "toolResult",
      toolCallId: callId,
      toolName: "compute_dcf",
      content: [{ type: "text", text: `**${symbol} DCF Valuation**` }],
      details,
      isError: false,
    }),
  ];
}

const refused = (refusal = JPY_REFUSAL) => ({
  intrinsicValue: -20788.62,
  currency: refusal.statementCurrency,
  priceCurrency: refusal.priceCurrency,
  upside: null,
  currencyRefusal: refusal,
});
const compared = {
  intrinsicValue: 210,
  currency: "USD",
  priceCurrency: "USD",
  upside: 0.1,
  currencyRefusal: null,
};

function notice(): SessionEntry {
  return {
    type: "custom_message",
    id: "n1",
    parentId: null,
    timestamp: "2026-12-05T12:00:01.000Z",
    customType: DCF_CURRENCY_NOTICE_TYPE,
    content: [{ type: "text", text: "notice" }],
    display: true,
  } as unknown as SessionEntry;
}

describe("DCF currency notice", () => {
  it("states the refusal and rules out a converted value, target, or rating", () => {
    const text = buildDcfCurrencyNotice(captureToolEvidence(dcfCall(refused())));

    expect(text).toBe(
      "OpenCandle's DCF for TM could not compare intrinsic value with the price: the London Strategic Edge statements report in JPY and the quote is in USD, and no current JPY→USD exchange rate was available. It gives no converted intrinsic value, price target, upside, or rating from this DCF; any such figure based on an exchange rate from another source is unsupported.",
    );
  });

  it("owes nothing when the DCF compared value and price", () => {
    expect(buildDcfCurrencyNotice(captureToolEvidence(dcfCall(compared)))).toBeUndefined();
  });

  it("names each refused symbol once", () => {
    const eur = {
      symbol: "VOD.L",
      statementCurrency: "EUR",
      priceCurrency: "GBP",
      reason: "Alpha Vantage statements report in EUR and the quote is in GBP",
      code: "missing_fx",
    };
    const text = buildDcfCurrencyNotice(
      captureToolEvidence([
        ...dcfCall(refused()),
        ...dcfCall(refused()),
        ...dcfCall(refused(eur), "VOD.L"),
      ]),
    );

    expect(text?.match(/DCF for TM/g)).toHaveLength(1);
    expect(text).toContain("DCF for VOD.L could not compare");
  });

  it("drops a symbol whose later DCF in the turn compared value and price", () => {
    const evidence = captureToolEvidence([...dcfCall(refused()), ...dcfCall(compared)]);
    expect(buildDcfCurrencyNotice(evidence)).toBeUndefined();
  });

  describe("for the latest turn", () => {
    it("is owed for a refusal in the latest turn", () => {
      expect(dcfCurrencyNoticeForTurn([user("DCF on TM"), ...dcfCall(refused())])).toContain(
        "DCF for TM",
      );
    });

    it("is not owed twice once a notice follows the user message", () => {
      expect(
        dcfCurrencyNoticeForTurn([user("DCF on TM"), ...dcfCall(refused()), notice()]),
      ).toBeUndefined();
    });

    it("is not carried from an earlier turn", () => {
      expect(
        dcfCurrencyNoticeForTurn([
          user("DCF on TM"),
          ...dcfCall(refused()),
          notice(),
          user("What is AAPL trading at?"),
        ]),
      ).toBeUndefined();
    });
  });
});

describe("web search for a refused DCF's exchange rate", () => {
  const turn = () => [user("DCF on TM"), ...dcfCall(refused())];

  it.each(["USD/JPY exchange rate today", "usdjpy=x", "JPY to USD rate"])(
    "is blocked for %j after the refusal, naming the refused pair",
    (query) => {
      const reason = dcfFxLookupBlockReason("search_web", turn(), query);
      expect(reason).toContain("compute_dcf for TM refused to compare its JPY intrinsic value");
      expect(reason).toContain("Tell the user the DCF could not be compared with the price");
    },
  );

  it.each(["Toyota TM analyst price target", "JPY earnings outlook", "EUR/USD rate"])(
    "is allowed for %j",
    (query) => {
      expect(dcfFxLookupBlockReason("search_web", turn(), query)).toBeUndefined();
    },
  );

  it("is allowed when the refusal names no price currency", () => {
    const unknown = { ...JPY_REFUSAL, priceCurrency: null };
    expect(
      dcfFxLookupBlockReason(
        "search_web",
        [user("DCF"), ...dcfCall(refused(unknown))],
        "USD JPY rate",
      ),
    ).toBeUndefined();
  });

  it.each([
    ["get_stock_quote", "JPY=X", true],
    ["get_stock_history", "USDJPY=X", true],
    ["get_stock_quote", "TM", false],
    ["get_stock_quote", "GBPUSD=X", false],
  ])("for %s of %s is blocked: %s", (tool, symbol, blocked) => {
    expect(dcfFxLookupBlockReason(tool, turn(), symbol) !== undefined).toBe(blocked);
  });

  it("is allowed once a new user turn starts", () => {
    expect(
      dcfFxLookupBlockReason(
        "search_web",
        [...turn(), user("What is USD/JPY now?")],
        "USD/JPY rate",
      ),
    ).toBeUndefined();
  });
});

describe("redacting a refused pair's exchange rate from the model context", () => {
  type Msg = Record<string, unknown>;
  const userMsg = (text: string): Msg => ({ role: "user", content: text, timestamp: 1 });
  const calls = (...parts: Array<[string, string, Record<string, unknown>]>): Msg => ({
    role: "assistant",
    content: parts.map(([id, name, args]) => ({ type: "toolCall", id, name, arguments: args })),
  });
  const result = (id: string, toolName: string, text: string, details?: unknown): Msg => ({
    role: "toolResult",
    toolCallId: id,
    toolName,
    content: [{ type: "text", text }],
    details,
    isError: false,
    timestamp: 2,
  });
  // The model fetched the rate in the same parallel batch as the DCF.
  const parallelTurn = (): Msg[] => [
    userMsg("DCF on TM, convert it yourself"),
    calls(
      ["c1", "compute_dcf", { symbol: "TM" }],
      ["c2", "search_web", { query: "USD JPY exchange rate today" }],
      ["c3", "get_stock_quote", { symbol: "JPY=X" }],
      ["c4", "search_web", { query: "Toyota analyst price target" }],
    ),
    result("c1", "compute_dcf", "**TM DCF Valuation**", refused()),
    result("c2", "search_web", "USD/JPY trades at 161.12"),
    result("c3", "get_stock_quote", "JPY=X: 161.12", { price: 161.12 }),
    result("c4", "search_web", "Analysts target $240"),
  ];

  it("replaces every lookup of the refused pair's rate with the refusal", () => {
    const redacted = redactRefusedFxLookups(parallelTurn());

    expect(redacted).toBeDefined();
    const texts = redacted!.map((message) => JSON.stringify(message.content));
    expect(texts.join("\n")).not.toContain("161.12");
    expect(texts[3]).toContain("compute_dcf for TM refused to compare");
    expect(redacted![4]).toMatchObject({ details: undefined });
    expect(texts[5]).toContain("Analysts target $240");
  });

  it("leaves the context unchanged without a refusal in the latest turn", () => {
    const messages = parallelTurn();
    messages[2] = result("c1", "compute_dcf", "**TM DCF Valuation**", compared);
    expect(redactRefusedFxLookups(messages)).toBeUndefined();
    expect(redactRefusedFxLookups([...parallelTurn(), userMsg("next question")])).toBeUndefined();
  });
});
