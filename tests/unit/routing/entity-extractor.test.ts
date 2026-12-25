import { describe, expect, it } from "vitest";
import { extractBudget, extractEntities } from "../../../src/routing/entity-extractor.js";

describe("extractEntities", () => {
  it("extracts portfolio catalog constraints deterministically", () => {
    const result = extractEntities(
      "Build me a portfolio for long-term growth. Constraints: $100,000 budget, balanced risk, 5y horizon, stocks only, 8 positions, max 15% per position.",
    );

    expect(result.assetScope).toBe("stocks_only");
    expect(result.positionCount).toBe(8);
    expect(result.maxSinglePositionPct).toBe(15);
  });
  describe("budget extraction", () => {
    it("extracts dollar amount with $ sign", () => {
      const result = extractEntities("I have $10,000 to invest");
      expect(result.budget).toBe(10_000);
    });

    it("extracts dollar amount without $ sign", () => {
      const result = extractEntities("I have 10000 dollars to invest");
      expect(result.budget).toBe(10_000);
    });

    it("extracts shorthand k notation", () => {
      const result = extractEntities("invest 10k in stocks");
      expect(result.budget).toBe(10_000);
    });

    it("extracts shorthand K notation uppercase", () => {
      const result = extractEntities("$5K portfolio");
      expect(result.budget).toBe(5_000);
    });

    it("returns undefined when no budget present", () => {
      const result = extractEntities("analyze NVDA");
      expect(result.budget).toBeUndefined();
    });

    it("does not treat a quoted price level as an investment budget", () => {
      const result = extractEntities("what about at $500?");
      expect(result.budget).toBeUndefined();
    });

    it("does not treat downside price levels as investment budgets", () => {
      const result = extractEntities("what if NVDA falls below $400?");
      expect(result.budget).toBeUndefined();
    });

    it("reads a premium cap written after the amount, including a k suffix", () => {
      expect(extractEntities("AAPL calls with a $800 max premium").maxPremium).toBe(800);
      expect(extractEntities("AAPL calls, $1.5k premium").maxPremium).toBe(1500);
    });

    it.each([
      "MSFT calls expiring in less than 30 days with $500 max premium",
      "MSFT calls under 30-45 DTE, $500 premium",
      "AAPL calls max 2 weeks out, $500 premium",
      "AAPL calls max 3 contracts, premium under $500",
      "AAPL calls up to 20% OTM with a $500 premium",
    ])("does not read a time limit or count as the premium cap in %j", (text) => {
      expect(extractEntities(text).maxPremium).toBe(500);
    });

    it("sets no premium cap when only a time limit is given", () => {
      expect(
        extractEntities("AAPL calls max 2 weeks out with a low premium").maxPremium,
      ).toBeUndefined();
    });

    it("sets no premium cap when the premium has no amount", () => {
      expect(extractEntities("AAPL calls with a low premium please").maxPremium).toBeUndefined();
      expect(extractEntities("AAPL calls with premium under , thanks").maxPremium).toBeUndefined();
    });

    it("extracts max premium separately from general budget", () => {
      const result = extractEntities("MSFT call options under $500 premium");
      expect(result.maxPremium).toBe(500);
      expect(result.budget).toBeUndefined();
    });

    it("does not treat lowercase trading verbs as tickers in options contexts", () => {
      // "sell calls" matched the lowercase ticker-context pattern and minted a
      // SELL symbol, which then leaked into catalystSymbols (fixture 031).
      const result = extractEntities(
        "should I sell calls against my AMD shares for the next 1-2 weeks?",
      );
      expect(result.symbols).toEqual(["AMD"]);
      expect(result.heldSymbol).toBe("AMD");
      expect(result.catalystSymbols).toBeUndefined();

      const buyResult = extractEntities("thinking to buy puts on my NVDA position");
      expect(buyResult.symbols).toEqual(["NVDA"]);
    });

    it("does not treat per-share wording as a ticker", () => {
      expect(extractEntities("about $150 per share").symbols).toEqual([]);
      expect(extractEntities("I paid $150 for each share of AAPL").symbols).toEqual(["AAPL"]);
    });

    it("does not treat cost basis as an investment budget", () => {
      const result = extractEntities(
        "I own AAPL with a $175 cost basis. What covered call should I sell?",
      );
      expect(result.costBasis).toBe(175);
      expect(result.budget).toBeUndefined();
    });

    it("does not treat non-budget dollar amounts as investment budgets", () => {
      expect(extractBudget("I own 100 shares of AAPL now worth $6,000")).toBeUndefined();
      expect(extractBudget("my position is valued at $12,500")).toBeUndefined();
      expect(extractBudget("it pays $2 per share in dividends")).toBeUndefined();
      expect(extractBudget("the stock is trading around $150")).toBeUndefined();
      expect(extractBudget("I am up $10k on NVDA")).toBeUndefined();
      expect(extractBudget("my position is worth $25k")).toBeUndefined();
      expect(extractBudget("I am up 10k on NVDA")).toBeUndefined();
      expect(extractBudget("my position is worth 25k")).toBeUndefined();
    });

    it.each([
      "I own 100 shares of AAPL at $150. Covered calls with MSFT earnings coming?",
      "I've got MSFT shares at $300 and AAPL at $150. With AAPL earnings, covered calls?",
      "I have 100 AAPL @ $150, sell calls?",
      "I have AAPL at around $150, sell calls?",
    ])("does not treat a share price as a budget in %j", (text) => {
      expect(extractBudget(text)).toBeUndefined();
    });

    it("keeps an amount the budget is set at", () => {
      expect(extractBudget("build a portfolio, budget capped at $5k")).toBe(5_000);
      expect(extractBudget("my budget is at $10,000 with balanced risk")).toBe(10_000);
    });

    it("preserves explicit budget dollar amount extraction", () => {
      expect(extractBudget("I have $10,000 to invest")).toBe(10_000);
      expect(extractBudget("invest $5k in ETFs")).toBe(5_000);
    });
  });

  it.each([
    ["Build me a portfolio with $1.5M", 1_500_000],
    ["I have $1M to invest", 1_000_000],
    ["$2 million to invest", 2_000_000],
    ["invest $2.5 million in stocks", 2_500_000],
    ["invest 1.5 million dollars", 1_500_000],
    ["invest $250 thousand", 250_000],
    ["invest 1,500k in stocks", 1_500_000],
    ["invest $10,000, balanced risk", 10_000],
  ])("reads the whole scaled budget in %j", (text, budget) => {
    expect(extractBudget(text)).toBe(budget);
  });

  it.each([
    ["Build me a portfolio with $1.5 mil", 1_500_000],
    ["Build me a portfolio with $1.5mil", 1_500_000],
    ["invest $1.5 mill in stocks", 1_500_000],
    ["invest $2 mln in stocks", 2_000_000],
    ["invest $2 mio in stocks", 2_000_000],
    ["invest $2.5 millions in stocks", 2_500_000],
    ["invest $1.5-million in stocks", 1_500_000],
    ["invest $2 bil in stocks", 2_000_000_000],
    ["invest $2 bln in stocks", 2_000_000_000],
    ["invest $2 billions in stocks", 2_000_000_000],
    ["invest $250 thousands in stocks", 250_000],
    ["invest $50 thou in stocks", 50_000],
    ["invest $10 grand in stocks", 10_000],
    ["invest 1.5 mil dollars in stocks", 1_500_000],
    ["add $100 to T and VZ", 100],
    ["invest $10,000 b/c rates fall", 10_000],
    ["invest $10,000 M&A fund", 10_000],
    ["I have $10,000. Million dollar question: what to buy?", 10_000],
    ["invest $5,000 to 10,000 dollars", 5_000],
    ["invest $500 total", 500],
    ["invest $500 in military stocks", 500],
    ["$10,000 mid-cap portfolio", 10_000],
  ])("reads the scale word in %j", (text, budget) => {
    expect(extractBudget(text)).toBe(budget);
  });

  it.each([
    "invest $1.5xyz in stocks",
    "invest $1.5 trillion in stocks",
    "invest $1.5 tn in stocks",
    "invest $2 milion in stocks",
    "invest $2 hundred thousand in stocks",
    "invest $5 lakh in stocks",
    "invest $5 crore in stocks",
    "invest $5-10k in stocks",
    "invest $1 to 2 million in stocks",
    "invest $1 or $2 million in stocks",
    "invest $1 1/2 million in stocks",
    "invest $1 and a half million in stocks",
  ])("reads no budget rather than an unscaled number in %j", (text) => {
    expect(extractBudget(text)).toBeUndefined();
  });

  it("does not read a spaced scale word as a ticker", () => {
    expect(extractEntities("Invest $1.5 MIL in VOO").symbols).toEqual(["VOO"]);
    expect(extractEntities("Invest $2 MLN in VOO").symbols).toEqual(["VOO"]);
  });

  it("does not read an amount's scale letter as a ticker", () => {
    expect(extractEntities("I want to invest $1.5M in VOO").symbols).toEqual(["VOO"]);
    expect(extractEntities("$5K portfolio").symbols).toEqual([]);
    expect(extractEntities("compare M and KSS").symbols).toEqual(["M", "KSS"]);
  });

  describe("symbol extraction", () => {
    it("extracts ticker with $ prefix", () => {
      const result = extractEntities("what about $MSFT calls");
      expect(result.symbols).toEqual(["MSFT"]);
    });

    it("extracts uppercase ticker in context", () => {
      const result = extractEntities("best MSFT calls a month out");
      expect(result.symbols).toEqual(["MSFT"]);
    });

    it("extracts multiple tickers", () => {
      const result = extractEntities("compare AAPL MSFT GOOGL");
      expect(result.symbols).toEqual(["AAPL", "MSFT", "GOOGL"]);
    });

    it("extracts lowercase tickers in explicit analysis and comparison contexts", () => {
      expect(extractEntities("ANALYZE nvda").symbols).toEqual(["NVDA"]);
      expect(extractEntities("Compare aapl and msft").symbols).toEqual(["AAPL", "MSFT"]);
    });

    it("does not extract lowercase asset-class or macro nouns as comparison tickers", () => {
      expect(extractEntities("compare bonds and cash").symbols).toEqual([]);
      expect(extractEntities("compare rates and cuts").symbols).toEqual([]);
    });

    it("extracts tickers separated by commas", () => {
      const result = extractEntities("compare AAPL, MSFT, and GOOGL");
      expect(result.symbols).toEqual(["AAPL", "MSFT", "GOOGL"]);
    });

    it("does not treat currency codes as tickers in cost-basis portfolio mutations", () => {
      const result = extractEntities(
        "Add 40 shares of ASTS to my portfolio at an average cost of 28 dollars USD.",
      );
      expect(result.symbols).toEqual(["ASTS"]);
    });

    it("extracts ticker with $ prefix and strips $", () => {
      const result = extractEntities("analyze $NVDA");
      expect(result.symbols).toEqual(["NVDA"]);
    });

    it("returns empty array when no symbols", () => {
      const result = extractEntities("what should I invest in?");
      expect(result.symbols).toEqual([]);
    });

    it("does not infer lowercase finance nouns as ticker symbols", () => {
      expect(extractEntities("what is the stock price").symbols).toEqual([]);
      expect(extractEntities("show me the options chain").symbols).toEqual([]);
    });

    it("does not match common English words as tickers", () => {
      const result = extractEntities("I have money to invest in ETFs");
      expect(result.symbols).not.toContain("I");
      expect(result.symbols).not.toContain("ETF");
    });

    it("does not treat macro/source/UI acronyms as tickers unless explicit", () => {
      expect(
        extractEntities("Use get_economic_data to show FRED CPI inflation data").symbols,
      ).toEqual([]);
      expect(extractEntities("render the options widget if the GUI supports it").symbols).toEqual(
        [],
      );
      expect(extractEntities("analyze $CPI as a stock").symbols).toEqual(["CPI"]);
    });

    it("does not extract finance acronym concepts as bare uppercase symbols", () => {
      expect(extractEntities("Compare these assets: IV, ASTS").symbols).toEqual(["ASTS"]);
      expect(extractEntities("What did the SEC say about TSLA filings?").symbols).toEqual(["TSLA"]);
      expect(extractEntities("How does FED policy affect TLT?").symbols).toEqual(["TLT"]);
      expect(extractEntities("Show CPI vs SPY YTD").symbols).toEqual(["SPY"]);
    });

    it("identifies the owned underlying and cost basis in catalyst-driven covered-call prompts", () => {
      const result = extractEntities(
        "NVDA earnings are today. If I have DRAM, what is the best covered call to sell right now? Cost basis is $51.",
      );

      expect(result.symbols).toEqual(["NVDA", "DRAM"]);
      expect((result as any).heldSymbol).toBe("DRAM");
      expect((result as any).catalystSymbols).toEqual(["NVDA"]);
      expect((result as any).costBasis).toBe(51);
      expect(result.dteHint).toBe("event_week");
    });

    it("identifies the owned underlying in catalyst-driven protective-put prompts", () => {
      const result = extractEntities(
        "NVDA earnings are today. I own 200 shares of AMD. What protective put should I buy for the next month?",
      );

      expect(result.symbols).toEqual(["NVDA", "AMD"]);
      expect(result.heldSymbol).toBe("AMD");
      expect(result.catalystSymbols).toEqual(["NVDA"]);
      expect(result.optionStrategy).toBe("protective_put");
      expect(result.shareQuantity).toBe(200);
      expect(result.dteHint).toBe("month");
    });
  });

  describe("direction extraction", () => {
    it("detects bullish from calls", () => {
      const result = extractEntities("best MSFT calls");
      expect(result.direction).toBe("bullish");
    });

    it("detects bearish from puts", () => {
      const result = extractEntities("safer TSLA puts next month");
      expect(result.direction).toBe("bearish");
    });

    it("returns undefined when no direction", () => {
      const result = extractEntities("analyze NVDA");
      expect(result.direction).toBeUndefined();
    });
  });

  describe("risk profile extraction", () => {
    it("detects conservative", () => {
      const result = extractEntities("I'm conservative, build me a portfolio");
      expect(result.riskProfile).toBe("conservative");
    });

    it("detects aggressive", () => {
      const result = extractEntities("aggressive growth portfolio");
      expect(result.riskProfile).toBe("aggressive");
    });

    it("detects explicit tolerance for large drawdowns as aggressive", () => {
      const result = extractEntities(
        "Remember that I can tolerate large drawdowns and substantial volatility",
      );
      expect(result.riskProfile).toBe("aggressive");
    });

    it("detects balanced", () => {
      const result = extractEntities("a balanced portfolio for $10k");
      expect(result.riskProfile).toBe("balanced");
    });

    it("detects risk averse as conservative", () => {
      const result = extractEntities("I'm pretty risk averse");
      expect(result.riskProfile).toBe("conservative");
    });

    it("returns undefined when no risk profile", () => {
      const result = extractEntities("best MSFT calls");
      expect(result.riskProfile).toBeUndefined();
    });
  });

  describe("DTE hint extraction", () => {
    it("preserves a maximum horizon expressed in weeks", () => {
      const result = extractEntities("Sell an AAPL covered call max 2 weeks out.");

      expect(result.dteHint).toBe("0-14 days");
    });

    it("preserves a spelled-out maximum week horizon", () => {
      const result = extractEntities("Sell an AAPL covered call at most two weeks out.");

      expect(result.dteHint).toBe("0-14 days");
    });

    it("does not treat an unrelated avoidance instruction as DTE negation", () => {
      const result = extractEntities(
        "Avoid illiquid options and sell an AAPL call max 2 weeks out.",
      );

      expect(result.dteHint).toBe("0-14 days");
    });

    it("uses a later positive day cap after a negated day cap", () => {
      const result = extractEntities(
        "Don't use options within 7 days; screen AAPL calls at most 30 days out.",
      );

      expect(result.dteHint).toBe("0-30 days");
    });

    it("uses a later positive week cap after a negated week cap", () => {
      const result = extractEntities(
        "Don't use options within one week; screen AAPL calls at most two weeks out.",
      );

      expect(result.dteHint).toBe("0-14 days");
    });

    it("does not treat a capped price-history lookback as DTE", () => {
      const result = extractEntities(
        "Screen monthly AAPL calls using at most two weeks of price history.",
      );

      expect(result.dteHint).toBe("month");
    });

    it("detects month out", () => {
      const result = extractEntities("calls a month out");
      expect(result.dteHint).toBe("month");
    });

    it("detects next month", () => {
      const result = extractEntities("puts for next month");
      expect(result.dteHint).toBe("month");
    });

    it("detects week/weekly", () => {
      const result = extractEntities("weekly AAPL puts");
      expect(result.dteHint).toBe("week");
    });

    it("detects LEAPS / long-dated", () => {
      const result = extractEntities("LEAPS on MSFT");
      expect(result.dteHint).toBe("leaps");
    });

    // Historical loss class: "1-2 weeks DTE preservation". A same-day
    // catalyst mention ("earnings are today") must not override the user's
    // explicit week-range DTE request into event_week/0-7 days.
    it("prefers an explicit week-range DTE over catalyst event-week inference", () => {
      const result = extractEntities(
        "I own 100 shares of DRAM at a $51 cost basis. NVDA earnings are today, but I want a covered call 1-2 weeks out. What strike and expiry should I look at?",
      );
      expect(result.dteHint).toBe("1-2 weeks");
    });

    it("extracts spelled-out and dashed week ranges", () => {
      expect(extractEntities("covered call one to two weeks out on AAPL").dteHint).toBe(
        "one-two weeks",
      );
      expect(extractEntities("puts 2–3 weeks out, earnings tonight").dteHint).toBe("2-3 weeks");
    });

    it.each([
      ["MSFT calls 6 weeks out", "6 weeks"],
      ["6-week MSFT calls", "6 weeks"],
      ["MSFT calls expiring in less than 6 weeks", "less than 6 weeks"],
      ["MSFT calls three weeks out, earnings this week", "three weeks"],
      ["3-month MSFT calls", "3 months"],
      ["MSFT calls 3 months out", "3 months"],
      ["MSFT calls 3-6 months out", "3-6 months"],
      ["3-month nvda calls", "3 months"],
      ["buy 3-month puts MSFT", "3 months"],
      ["a 3-month at-the-money put on MSFT", "3 months"],
      ["6-week MSFT covered call", "6 weeks"],
      ["MSFT options with a 3-month expiry", "3 months"],
      ["MSFT puts, expiration around 6 weeks", "6 weeks"],
      ["MSFT calls 6 weeks out of the money", "6 weeks"],
      ["MSFT calls under 6 weeks", "under 6 weeks"],
      ["MSFT calls that expire in 3-4 weeks", "3-4 weeks"],
      ["My 12-month price target is $600, buy 3-month MSFT calls?", "3 months"],
    ])("keeps the number in %j", (text, dteHint) => {
      expect(extractEntities(text).dteHint).toBe(dteHint);
    });

    // A numbered span is an expiry only where the words around it say so;
    // otherwise only the bare unit is read.
    it.each([
      ["Which MSFT calls should I buy? My 12-month price target is $600.", "month"],
      ["My 12-month PT puts MSFT at $600, which calls?", "month"],
      ["the 3-month trend puts MSFT at risk, which calls?", "month"],
      ["My 12-month PT calls for a 20% gain in MSFT, which calls?", "month"],
      ["MSFT looks strong on the 3-month chart, which calls should I buy?", "month"],
      ["3-month T-bill yields are 4%, should I sell MSFT puts?", "month"],
      ["Which MSFT calls suit a 6-month holding period?", "month"],
      ["The 3-month put/call ratio is high, which MSFT calls?", "month"],
      ["The 3-month call volume is high, which MSFT calls?", "month"],
      ["MSFT is down 10% in 3 weeks, which puts should I sell for next month?", "month"],
      ["MSFT fell in 3-4 weeks, which puts should I sell for next month?", "month"],
      ["MSFT fell 3-4 weeks ago, which puts should I sell for next month?", "month"],
      ["MSFT fell 3-4 weeks in a row, which puts should I sell for next month?", "month"],
      ["MSFT dropped in less than 3 weeks, which puts for next month?", "month"],
      ["MSFT earnings are 3 weeks out, which calls for next month?", "month"],
      ["MSFT was up 3 weeks out of 4, which calls for next month?", "month"],
      ["My calls expired 3 weeks ago, which puts for next month?", "month"],
      ["MSFT is down 10% in 3 weeks, which puts should I sell?", "week"],
    ])("does not read an unrelated span as the expiry in %j", (text, dteHint) => {
      expect(extractEntities(text).dteHint).toBe(dteHint);
    });

    // A span beside another expiry or a second option mention may describe a
    // contract the user already holds or rejects, so only the unit is read.
    it.each([
      ["I already own 6-month MSFT calls. Which calls should I sell for next month?", "month"],
      ["I already own 6-month MSFT calls. What about next month?", "month"],
      ["MSFT bought 6-month puts already, want next month calls", "month"],
      ["MSFT calls, no 3-month options please, weekly", "month"],
      ["I sold 3-month MSFT calls last quarter; which weekly calls now?", "month"],
      ["I own 6-month MSFT calls, which calls should I sell now?", "month"],
      ["I own 6-month MSFT calls and want something 30 days out", "month"],
      ["I own 6-month MSFT calls, now I want 3-month MSFT puts", "month"],
      ["I own 6-week MSFT calls, which calls should I sell for next month?", "month"],
      ["I own 6-week MSFT calls, which weeklies should I sell?", "week"],
      ["I own 6-month MSFT calls, which ones 3-4 weeks out should I sell?", "3-4 weeks"],
    ])("does not pick between competing expiries in %j", (text, dteHint) => {
      expect(extractEntities(text).dteHint).toBe(dteHint);
    });

    it.each([
      ["3-month MSFT call options", "3 months"],
      ["3-month MSFT calls or puts", "3 months"],
      ["6-week MSFT calls, 6 weeks out", "6 weeks"],
      ["I want to put $500 into 3-month MSFT calls", "3 months"],
      ["put my cash into 3-month MSFT calls", "3 months"],
    ])("still reads a single expiry in %j", (text, dteHint) => {
      expect(extractEntities(text).dteHint).toBe(dteHint);
    });

    it("does not read a price window or lookback as an expiry", () => {
      expect(extractEntities("MSFT is at its 52-week high, buy calls?").dteHint).toBeUndefined();
      expect(extractEntities("MSFT fell for the last 6 weeks, buy puts?").dteHint).toBeUndefined();
      expect(extractEntities("MSFT calls I have held for 6 months").dteHint).toBeUndefined();
    });

    it("returns undefined when no DTE hint", () => {
      const result = extractEntities("MSFT calls");
      expect(result.dteHint).toBeUndefined();
    });
  });

  describe("option strategy extraction", () => {
    it("detects covered calls", () => {
      const result = extractEntities("Sell a covered call on MSFT");
      expect(result.optionStrategy).toBe("covered_call");
    });

    it("detects selling calls against owned shares as a covered call", () => {
      const result = extractEntities(
        "Should I sell calls against my AMD shares for the next 1-2 weeks?",
      );

      expect(result.optionStrategy).toBe("covered_call");
      expect(result.heldSymbol).toBe("AMD");
    });

    it("detects protective puts with share quantity and held underlying", () => {
      const result = extractEntities(
        "I own 200 shares of NVDA after a big rally. What's a reasonable protective put 30-45 days out that doesn't cost too much?",
      );

      expect(result.symbols).toEqual(["NVDA"]);
      expect(result.optionStrategy).toBe("protective_put");
      expect(result.direction).toBe("bearish");
      expect(result.heldSymbol).toBe("NVDA");
      expect(result.catalystSymbols).toBeUndefined();
      expect(result.shareQuantity).toBe(200);
      expect(result.dteHint).toBe("30-45 days");
    });

    it("detects lowercase held underlyings in protective-put prompts", () => {
      const result = extractEntities(
        "I own 200 shares of nvda after a big rally. What's a reasonable protective put 30-45 days out?",
      );

      expect(result.symbols).toEqual(["NVDA"]);
      expect(result.heldSymbol).toBe("NVDA");
      expect(result.optionStrategy).toBe("protective_put");
      expect(result.shareQuantity).toBe(200);
    });

    it("detects protective puts from generic hedge language", () => {
      const result = extractEntities("Need a put hedge to protect 500 shares of MSFT");

      expect(result.optionStrategy).toBe("protective_put");
      expect(result.shareQuantity).toBe(500);
    });
  });

  describe("cost basis extraction", () => {
    it("extracts a numeric cost basis", () => {
      const result = extractEntities("Sell a covered call on MSFT with cost basis 123.45");
      expect(result.costBasis).toBe(123.45);
    });

    it("extracts a dollar-prefixed cost basis", () => {
      const result = extractEntities("covered call on AAPL; cost basis: $1,234.56");
      expect(result.costBasis).toBe(1234.56);
    });
  });

  describe("time horizon extraction", () => {
    it("detects short term", () => {
      const result = extractEntities("short term trades");
      expect(result.timeHorizon).toBe("short");
    });

    it("detects long term", () => {
      const result = extractEntities("long term investments");
      expect(result.timeHorizon).toBe("long");
    });

    it("returns undefined when no horizon", () => {
      const result = extractEntities("analyze NVDA");
      expect(result.timeHorizon).toBeUndefined();
    });

    it("detects explicit multi-year horizon", () => {
      const result = extractEntities(
        "Build a $25000 ETF portfolio for a conservative investor over 3 years.",
      );
      expect(result.timeHorizon).toBe("3_years");
    });

    it("detects a hyphenated explicit year horizon", () => {
      const result = extractEntities("Give me a 3-year portfolio for $25k.");
      expect(result.timeHorizon).toBe("3_years");
    });

    it("detects explicit month horizon", () => {
      const result = extractEntities("For the next 6 months, should I use BTC or GLD?");
      expect(result.timeHorizon).toBe("6mo");
    });
  });

  describe("asset scope extraction", () => {
    it("detects ETF-only scope", () => {
      const result = extractEntities(
        "Build a $25000 ETF portfolio for a conservative investor over 3 years.",
      );
      expect(result.assetScope).toBe("etf_focused");
    });

    it("detects an explicit US-stock scope", () => {
      const result = extractEntities(
        "Build a long-term growth portfolio with four US stocks and moderate risk.",
      );
      expect(result.assetScope).toBe("stocks_only");
    });

    it("detects a mixed stocks-and-crypto scope", () => {
      const result = extractEntities("Build a $10000 portfolio of stocks and crypto.");
      expect(result.assetScope).toBe("stocks_and_crypto");
    });

    it("detects an index-product scope", () => {
      const result = extractEntities("Build a $10000 portfolio from index products only.");
      expect(result.assetScope).toBe("index_focused");
    });
  });

  it("preserves an explicit maximum options horizon", () => {
    const result = extractEntities("Screen AAPL calls expiring within 60 days.");
    expect(result.dteHint).toBe("0-60 days");
  });

  describe("compare focus extraction", () => {
    it("detects sentiment focus", () => {
      const result = extractEntities("Compare AAPL and MSFT sentiment");
      expect(result.compareMetrics).toEqual(["sentiment"]);
    });

    it("detects macro hedge focus", () => {
      const result = extractEntities(
        "For the next 6 months, should I use BTC or GLD as a macro hedge?",
      );
      expect(result.compareMetrics).toEqual(["macro_hedge"]);
    });

    it("detects interest-rate comparison focus", () => {
      const result = extractEntities(
        "For the next 12 months, should I overweight SPY or QQQ if rates start falling?",
      );
      expect(result.compareMetrics).toEqual(["interest_rates"]);
    });

    it("detects ETF overlap comparison focus", () => {
      const result = extractEntities("Does buying QQQ on top of VOO create too much overlap?");
      expect(result.compareMetrics).toEqual(["overlap"]);
    });
  });
});

describe("extractBudget (exported for clarification parsing)", () => {
  it("extracts from '$15k and I'm aggressive'", () => {
    expect(extractBudget("$15k and I'm aggressive")).toBe(15_000);
  });

  it("extracts from 'around 25k and conservative'", () => {
    expect(extractBudget("around 25k and conservative")).toBe(25_000);
  });

  it("extracts from '5k max and ETFs only'", () => {
    expect(extractBudget("5k max and ETFs only")).toBe(5_000);
  });

  it("extracts from 'budget is $10,000'", () => {
    expect(extractBudget("budget is $10,000")).toBe(10_000);
  });

  it("extracts from '$50,000'", () => {
    expect(extractBudget("$50,000")).toBe(50_000);
  });

  it("extracts from 'about $2.5k'", () => {
    expect(extractBudget("about $2.5k")).toBe(2_500);
  });

  it("extracts from '10000 dollars total'", () => {
    expect(extractBudget("10000 dollars total")).toBe(10_000);
  });

  it("returns undefined for no money expression", () => {
    expect(extractBudget("I'm aggressive")).toBeUndefined();
  });
});
