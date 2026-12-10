import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../../src/config.js";
import {
  redactSecretText,
  redactSecretValues,
  redactToolExecute,
  redactToolResult,
} from "../../../src/infra/secret-redaction.js";
import { leaksKey, thrownSecretForms } from "../../helpers/thrown-secret-forms.js";

// Fake key only.
const KEY = "TESTKEY1234567890ABCD";

describe("redactSecretText (provider error text)", () => {
  it("removes a whole key and any run of 6 or more of its characters, in any case", () => {
    const text = `key ${KEY}; echoed ****34567890ab****; masked TESTK...ABCD`;

    const redacted = redactSecretText(text, [KEY]);

    expect(redacted).not.toContain(KEY);
    expect(redacted.toLowerCase()).not.toContain("34567890ab");
    // Runs shorter than 6 characters are not recognisable and stay.
    expect(redacted).toContain("TESTK...ABCD");
  });

  it.each([
    ["apikey", "https://www.alphavantage.co/query?function=OVERVIEW&apikey=OLDKEY99999"],
    ["api_key", "https://api.stlouisfed.org/fred/series?series_id=GDP&api_key=OLDKEY99999"],
    ["token", "https://finnhub.io/api/v1/company-news?symbol=AAPL&token=OLDKEY99999"],
    ["key", "https://example.com/v1?key=OLDKEY99999&q=1"],
  ])("masks the %s query parameter even when the key is not configured", (param, url) => {
    const redacted = redactSecretText(`fetch failed for ${url}`, []);

    expect(redacted).not.toContain("OLDKEY99999");
    expect(redacted).toContain(`${param}=`);
  });

  it("returns text with no secret unchanged", () => {
    const text = "Alpha Vantage rate limited: Our standard API rate limit is 25 requests per day.";

    expect(redactSecretText(text, [KEY])).toBe(text);
  });

  it("ignores a configured value too short to be a real key", () => {
    expect(redactSecretText("HTTP 500 Internal Server Error", ["500"])).toBe(
      "HTTP 500 Internal Server Error",
    );
  });
});

describe("redactSecretValues (tool output data)", () => {
  it("removes a whole configured key, inside a URL too", () => {
    const redacted = redactSecretValues(`key ${KEY} at https://x.test/?apikey=${KEY}`, [KEY]);

    expect(redacted).not.toContain(KEY);
  });

  it("keeps links whose query carries an unrelated key or token", () => {
    const text =
      "https://news.example/story?key=driver&id=4 and https://img.example/a.png?token=abc123";

    expect(redactSecretValues(text, [KEY])).toBe(text);
  });

  it("keeps a short run that a key shares with market data", () => {
    expect(redactSecretValues("Volume: 1234567 shares", [KEY])).toBe("Volume: 1234567 shares");
  });
});

describe("redactToolResult (tool output objects)", () => {
  // Every string reachable from a value, including Error messages and stacks,
  // Map keys and values, Set members and non-enumerable own properties.
  function reachableStrings(value: unknown, seen = new Set<unknown>()): string[] {
    if (typeof value === "string") return [value];
    if (value === null || typeof value !== "object" || seen.has(value)) return [];
    seen.add(value);
    const nested: unknown[] = [];
    if (value instanceof Map) for (const [k, v] of value) nested.push(k, v);
    if (value instanceof Set) for (const v of value) nested.push(v);
    for (const key of Reflect.ownKeys(value)) {
      nested.push(Object.getOwnPropertyDescriptor(value, key)?.value);
    }
    return nested.flatMap((item) => reachableStrings(item, seen));
  }

  const leaks = (value: unknown) => reachableStrings(value).some((text) => text.includes(KEY));

  class ProviderReply {
    constructor(
      public url: string,
      public body: { note: string },
    ) {}
  }

  it.each([
    ["an Error", () => new Error(`request failed with key ${KEY}`)],
    [
      "a TypeError with an extra field",
      () => Object.assign(new TypeError(`bad ${KEY}`), { url: `https://x.test/?token=${KEY}` }),
    ],
    [
      "a Map",
      () =>
        new Map<unknown, unknown>([
          ["url", `https://x.test/?key=${KEY}`],
          [KEY, 1],
        ]),
    ],
    ["a Set", () => new Set([`token ${KEY}`])],
    ["a class instance", () => new ProviderReply(`https://x.test/?k=${KEY}`, { note: KEY })],
    ["an object with no prototype", () => Object.assign(Object.create(null), { note: KEY })],
    [
      "an object with toJSON",
      () => ({
        url: `https://x.test/?k=${KEY}`,
        toJSON() {
          return { url: this.url };
        },
      }),
    ],
  ])("removes a configured key from %s in details", (_name, make) => {
    const details = { nested: [make()] };
    expect(leaks(details)).toBe(true);

    const result = redactToolResult({ content: [], details }, [KEY]);

    expect(leaks(result)).toBe(false);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("keeps the message of an Error in details, redacted", () => {
    const result = redactToolResult(
      { content: [], details: { error: new Error(`request failed with key ${KEY}`) } },
      [KEY],
    );

    expect(JSON.stringify(result.details)).toContain("request failed with key [REDACTED]");
  });

  it("removes a configured key used as an object key", () => {
    const details = { [KEY]: 1, nested: { [`token ${KEY}`]: "value" } };

    const result = redactToolResult({ content: [], details }, [KEY]);

    expect(Object.keys(result.details)).toEqual(["[REDACTED]", "nested"]);
    expect(Object.keys(result.details.nested)).toEqual(["token [REDACTED]"]);
    expect(leaks(result)).toBe(false);
  });

  it("keeps Dates as they are", () => {
    const asOf = new Date("2026-12-08T21:00:00Z");

    expect(redactToolResult({ content: [], details: { asOf } }, [KEY]).details.asOf).toBe(asOf);
  });

  it("handles details that refer to themselves", () => {
    const details: Record<string, unknown> = { note: KEY };
    details.self = details;

    const result = redactToolResult({ content: [], details }, [KEY]);

    expect(leaks(result)).toBe(false);
  });
});

describe("redactToolExecute (what a tool throws)", () => {
  beforeEach(() => {
    vi.stubEnv("FINNHUB_API_KEY", KEY);
    resetConfigCache();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigCache();
  });

  it.each(thrownSecretForms(KEY).map((form) => [form.name, form] as const))(
    "removes a configured key from %s",
    async (_name, form) => {
      const thrown = await redactToolExecute(form.execute)("call-1", {}, undefined, undefined).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(thrown).toBeDefined();
      expect(leaksKey(thrown, KEY)).toBe(false);
      form.check(thrown);
    },
  );
});
