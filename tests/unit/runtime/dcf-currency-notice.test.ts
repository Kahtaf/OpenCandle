import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  buildDcfCurrencyNotice,
  DCF_CURRENCY_NOTICE_TYPE,
  dcfCurrencyNoticeForTurn,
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
