import { describe, expect, it } from "vitest";
import { keywordScore } from "../../../src/sentiment/scorer.js";
import { sentimentRecord } from "../../support/sentiment-record.js";

describe("keywordScore", () => {
  it("scores neutral text at 0 with 0 confidence", () => {
    const rec = sentimentRecord({ text: "AAPL reported earnings today" });
    const result = keywordScore(rec);
    expect(result.score).toBe(0);
    expect(result.confidence).toBe(0);
  });

  it("confidence higher for longer text with multiple keywords", () => {
    const short = sentimentRecord({ text: "bullish" });
    const long = sentimentRecord({
      text: "Very bullish on AAPL, undervalued and a great breakout candidate. I'm going long, accumulate on dips.",
    });
    const shortResult = keywordScore(short);
    const longResult = keywordScore(long);
    expect(longResult.confidence).toBeGreaterThan(shortResult.confidence);
  });

  it("twitter source gets confidence penalty", () => {
    const tweet = sentimentRecord({ source: "twitter", text: "bullish on this moon shot" });
    const reddit = sentimentRecord({ source: "reddit", text: "bullish on this moon shot" });
    const tweetResult = keywordScore(tweet);
    const redditResult = keywordScore(reddit);
    expect(tweetResult.confidence).toBeLessThan(redditResult.confidence);
  });

  it.each([
    "Pfizer's new drug wins approval",
    "Subscription revenue tripled",
    "FDA reviews new drug description",
    "The company belongs to an index and will report shortly",
    "Existing holders of the stripe business",
  ])("does not read a sentiment term inside an ordinary word: %s", (text) => {
    expect(keywordScore(sentimentRecord({ text }))).toMatchObject({
      score: 0,
      confidence: 0,
      bullishTerms: [],
      bearishTerms: [],
    });
  });

  it.each([
    ["mooning", "moon"],
    ["Buying.", "buy"],
    ["breakouts", "breakout"],
    ["accumulating", "accumulate"],
    ["#squeeze", "squeeze"],
    ["squeezed", "squeeze"],
    ["ripping", "rip"],
    ["longs", "long"],
  ])("matches the bullish term in %s", (word, term) => {
    const result = keywordScore(sentimentRecord({ text: `everyone is ${word} today` }));
    expect(result).toMatchObject({ score: 1, bullishTerms: [term], bearishTerms: [] });
  });

  it.each([
    ["crashes", "crash"],
    ["selling", "sell"],
    ["sell-off", "sell"],
    ["selloff", "selloff"],
    ["dumped", "dump"],
    ["shorting", "short"],
    ["exited", "exit"],
    ["tanking", "tank"],
    ["rugged", "rug"],
    ["rugpull", "rugpull"],
    ["sellers", "sell"],
  ])("matches the bearish term in %s", (word, term) => {
    const result = keywordScore(sentimentRecord({ text: `everyone is ${word} today` }));
    expect(result).toMatchObject({ score: -1, bullishTerms: [], bearishTerms: [term] });
  });

  it.each([-2, -1, 0, 5])("scores the same text alike at engagement %i", (score) => {
    const engagement = { score, replies: null, shares: null, views: null };
    const text = "this will crash, sell";
    expect(keywordScore(sentimentRecord({ source: "reddit", text, engagement })).score).toBe(-1);
  });

  it("extracts tickers from text", () => {
    const rec = sentimentRecord({ text: "$AAPL is mooning, also watching $TSLA" });
    const result = keywordScore(rec);
    expect(result.tickers).toContain("AAPL");
    expect(result.tickers).toContain("TSLA");
  });
});
