import { describe, expect, it } from "vitest";
import { redactSecretText, redactSecretValues } from "../../../src/infra/secret-redaction.js";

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
