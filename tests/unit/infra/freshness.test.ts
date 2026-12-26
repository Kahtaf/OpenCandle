import { describe, expect, it } from "vitest";
import {
  buildFreshnessStamp,
  formatAsOfLine,
  quoteVenue,
  UNKNOWN_VENUE,
  US_LISTING,
} from "../../../src/infra/freshness.js";
import {
  classifyMarketStatusAt,
  lastTradingDay,
  marketEarlyCloseName,
  marketHolidayName,
} from "../../../src/infra/market-calendar.js";

describe("buildFreshnessStamp", () => {
  it("accepts the last completed trading day before the market opens", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-07-02",
      now: new Date("2026-07-06T12:00:00.000Z"),
      venue: US_LISTING,
    });

    expect(stamp.marketSession).toBe("pre_market");
    expect(stamp.isStaleForSession).toBe(false);
    expect(formatAsOfLine(stamp)).toBe("As of 2026-07-02 ET (pre-market).");
  });

  it("falls back to stale-cache status when provider market time is absent", () => {
    const stamp = buildFreshnessStamp({
      stale: true,
      cachedAt: "2026-07-03T18:10:00.000Z",
      now: new Date("2026-07-03T19:00:00.000Z"),
      venue: US_LISTING,
    });

    expect(stamp.cacheStatus).toBe("stale");
    expect(stamp.cachedAt).toBe("2026-07-03T18:10:00.000Z");
    expect(stamp.isStaleForSession).toBe(true);
  });

  it("preserves fresh cache-hit status separately from live and stale", () => {
    const stamp = buildFreshnessStamp({
      cached: true,
      cachedAt: "2026-07-03T18:10:00.000Z",
      now: new Date("2026-07-03T18:11:00.000Z"),
      venue: US_LISTING,
    });

    expect(stamp.cacheStatus).toBe("cached");
    expect(stamp.cachedAt).toBe("2026-07-03T18:10:00.000Z");
    expect(stamp.isStaleForSession).toBe(false);
  });

  it("normalizes epoch seconds, epoch milliseconds, ISO strings, Dates, and date-only inputs", () => {
    const now = new Date("2024-03-23T16:00:00.000Z");

    expect(buildFreshnessStamp({ asOf: 1711137600, now, venue: US_LISTING }).providerDataAt).toBe(
      "2024-03-22T20:00:00.000Z",
    );
    expect(
      buildFreshnessStamp({ asOf: 1711137600000, now, venue: US_LISTING }).providerDataAt,
    ).toBe("2024-03-22T20:00:00.000Z");
    expect(
      buildFreshnessStamp({ asOf: "2024-03-22T20:00:00.000Z", now, venue: US_LISTING })
        .providerDataAt,
    ).toBe("2024-03-22T20:00:00.000Z");
    expect(
      buildFreshnessStamp({ asOf: new Date("2024-03-22T20:00:00.000Z"), now, venue: US_LISTING })
        .providerDataAt,
    ).toBe("2024-03-22T20:00:00.000Z");
    expect(buildFreshnessStamp({ asOf: "2024-03-22", now, venue: US_LISTING }).providerDataAt).toBe(
      "2024-03-22T00:00:00.000Z",
    );
    expect(
      buildFreshnessStamp({ asOf: "2024-03-22", now, venue: US_LISTING }).providerDataDate,
    ).toBe("2024-03-22");
  });

  it("uses a 15-minute freshness rule for crypto", () => {
    const fresh = buildFreshnessStamp({
      assetClass: "crypto",
      asOf: "2026-07-03T18:50:01.000Z",
      now: new Date("2026-07-03T19:05:00.000Z"),
    });
    const stale = buildFreshnessStamp({
      assetClass: "crypto",
      asOf: "2026-07-03T18:49:59.000Z",
      now: new Date("2026-07-03T19:05:00.000Z"),
    });

    expect(fresh.marketSession).toBe("always_open");
    expect(fresh.isStaleForSession).toBe(false);
    expect(stale.isStaleForSession).toBe(true);
  });

  it("computes market holidays beyond the current year", () => {
    expect(marketHolidayName("2027-01-01")).toBe("New Year's Day");
    expect(classifyMarketStatusAt(new Date("2027-01-01T15:00:00.000Z"))).toBe("closed_holiday");
    expect(lastTradingDay("2027-01-04")).toBe("2026-12-31");
  });
});

describe("formatAsOfLine", () => {
  it("formats a live current line", () => {
    expect(
      formatAsOfLine(
        buildFreshnessStamp({
          asOf: "2026-07-02T15:00:00.000Z",
          now: new Date("2026-07-02T15:05:00.000Z"),
          venue: US_LISTING,
        }),
      ),
    ).toMatchInlineSnapshot(`"As of 2026-07-02 11:00 ET (market open)."`);
  });

  it("formats a delayed line", () => {
    expect(
      formatAsOfLine(
        buildFreshnessStamp({
          asOf: "2026-07-02T14:45:00.000Z",
          dataDelayMs: 15 * 60_000,
          now: new Date("2026-07-02T15:00:00.000Z"),
          venue: US_LISTING,
        }),
      ),
    ).toMatchInlineSnapshot(`"As of 2026-07-02 10:45 ET (~15m delayed)."`);
  });

  it("says the price time is unknown, not the cache time, for delayed data with no market time", () => {
    expect(
      formatAsOfLine(
        buildFreshnessStamp({
          cached: true,
          cachedAt: "2026-07-03T18:10:00.000Z",
          dataDelayMs: 15 * 60_000,
          now: new Date("2026-07-03T19:00:00.000Z"),
          venue: US_LISTING,
        }),
      ),
    ).toMatchInlineSnapshot(
      `"Price time unknown: the provider reported no market time (typically ~15m delayed), so this may not be a live price."`,
    );
  });

  it("says the price time is unknown, not the fetch time or market open, when no market time is reported", () => {
    // Monday 11:00 ET: the market is open at fetch time.
    const stamp = buildFreshnessStamp({
      now: new Date("2026-07-06T15:00:00.000Z"),
      venue: US_LISTING,
    });

    expect(stamp.marketTime).toBe("unknown");
    expect(stamp.providerDataAt).toBeUndefined();
    expect(formatAsOfLine(stamp)).toMatchInlineSnapshot(
      `"Price time unknown: the provider reported no market time, so this may not be a live price."`,
    );
  });

  it("says the price time is unknown for a crypto quote with no market time", () => {
    const stamp = buildFreshnessStamp({
      assetClass: "crypto",
      now: new Date("2026-07-06T15:00:00.000Z"),
    });

    expect(stamp.marketTime).toBe("unknown");
    expect(stamp.isStaleForSession).toBe(false);
    expect(formatAsOfLine(stamp)).toBe(
      "Price time unknown: the provider reported no market time, so this may not be a live price.",
    );
  });

  it("names the holiday when an earlier session's quote is read on a market holiday", () => {
    expect(
      formatAsOfLine(
        buildFreshnessStamp({
          asOf: "2026-12-23T21:00:00.000Z",
          now: new Date("2026-12-25T16:00:00.000Z"),
          venue: US_LISTING,
        }),
      ),
    ).toBe(
      "Last available price as of 2026-12-23 (market closed — holiday). This is not a live quote.",
    );
  });

  it("treats an unparseable market time as unknown", () => {
    const stamp = buildFreshnessStamp({
      asOf: "not a date",
      now: new Date("2026-07-06T15:00:00.000Z"),
      venue: US_LISTING,
    });

    expect(stamp.marketTime).toBe("unknown");
    expect(formatAsOfLine(stamp)).not.toContain("market open");
  });

  it("formats a session-stale line", () => {
    expect(
      formatAsOfLine(
        buildFreshnessStamp({
          asOf: "2024-03-21T20:00:00.000Z",
          now: new Date("2024-03-23T16:00:00.000Z"),
          venue: US_LISTING,
        }),
      ),
    ).toMatchInlineSnapshot(
      `"Last available price as of 2024-03-21 (market closed — weekend). This is not a live quote."`,
    );
  });

  it("formats stale date-only provider as-of values as the market date", () => {
    expect(
      formatAsOfLine(
        buildFreshnessStamp({
          asOf: "2026-07-02",
          now: new Date("2026-07-06T14:00:00.000Z"),
          venue: US_LISTING,
        }),
      ),
    ).toMatchInlineSnapshot(`"Last available price as of 2026-07-02. This is not a live quote."`);
  });

  it("formats a stale-cache line", () => {
    expect(
      formatAsOfLine(
        buildFreshnessStamp({
          stale: true,
          cachedAt: "2026-07-03T18:10:00.000Z",
          now: new Date("2026-07-03T19:00:00.000Z"),
          assetClass: "crypto",
        }),
      ),
    ).toMatchInlineSnapshot(
      `"Using cached data from 2026-07-03 14:10 ET (provider unavailable). This is not a live quote."`,
    );
  });
});

describe("US early closes", () => {
  it("knows the NYSE half days", () => {
    expect(marketEarlyCloseName("2026-11-27")).toBe("Day after Thanksgiving");
    expect(marketEarlyCloseName("2026-12-24")).toBe("Christmas Eve");
    expect(marketEarlyCloseName("2025-07-03")).toBe("Independence Day eve");
    // July 3, 2026 is the observed Independence Day holiday, not a half day.
    expect(marketEarlyCloseName("2026-07-03")).toBeUndefined();
    expect(marketHolidayName("2026-07-03")).toBe("Independence Day observed");
    // December 24, 2027 is the observed Christmas holiday.
    expect(marketEarlyCloseName("2027-12-24")).toBeUndefined();
    expect(marketEarlyCloseName("2026-12-23")).toBeUndefined();
  });

  it("closes the market at 13:00 ET on Black Friday", () => {
    // 2026-11-27 12:30 and 14:00 ET.
    expect(classifyMarketStatusAt(new Date("2026-11-27T17:30:00.000Z"))).toBe("open");
    expect(classifyMarketStatusAt(new Date("2026-11-27T19:00:00.000Z"))).toBe("closed_after_hours");
  });

  it("does not call the market open after the Christmas Eve half day", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-24T18:00:00.000Z",
      now: new Date("2026-12-24T19:00:00.000Z"),
      venue: US_LISTING,
    });

    expect(stamp.marketSession).toBe("closed_after_hours");
    expect(stamp.isStaleForSession).toBe(false);
    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-24 13:00 ET (market closed).");
  });
});

describe("non-US exchange sessions", () => {
  // London's regular session on Tuesday 2026-12-08: 08:00-16:30 GMT.
  const londonTuesday = {
    exchangeTimezone: "Europe/London",
    regularSession: { start: "2026-12-08T08:00:00.000Z", end: "2026-12-08T16:30:00.000Z" },
  };

  it("does not call London open at 14:00 ET, after London has closed", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-08T16:30:00.000Z",
      now: new Date("2026-12-08T19:00:00.000Z"),
      venue: { ...londonTuesday, marketState: "CLOSED" },
    });

    expect(stamp.marketSession).toBe("closed_after_hours");
    expect(stamp.isStaleForSession).toBe(false);
    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-08 11:30 ET (market closed).");
  });

  it("flags Friday's London close as stale at 08:00 ET Monday, while London trades", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-04T16:30:00.000Z",
      now: new Date("2026-12-07T13:00:00.000Z"),
      venue: {
        exchangeTimezone: "Europe/London",
        regularSession: { start: "2026-12-07T08:00:00.000Z", end: "2026-12-07T16:30:00.000Z" },
        marketState: "REGULAR",
      },
    });

    expect(stamp.marketSession).toBe("open");
    expect(stamp.isStaleForSession).toBe(true);
    expect(formatAsOfLine(stamp)).toBe(
      "Last available price as of 2026-12-04. This is not a live quote.",
    );
  });

  it("calls London open from its own session, though New York is still pre-market", () => {
    // 2026-12-08 09:00 ET is 14:00 in London.
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-08T13:59:00.000Z",
      now: new Date("2026-12-08T14:00:00.000Z"),
      venue: londonTuesday,
    });

    expect(stamp.marketSession).toBe("open");
    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-08 08:59 ET (market open).");
  });

  it("says before the London open from its own session", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-07T16:30:00.000Z",
      now: new Date("2026-12-08T07:00:00.000Z"),
      venue: londonTuesday,
    });

    expect(stamp.marketSession).toBe("pre_market");
    expect(stamp.isStaleForSession).toBe(false);
  });

  it("uses the provider's market state when the reported session is for another day", () => {
    // Saturday 2026-12-05; the provider still reports Friday's session.
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-04T16:30:00.000Z",
      now: new Date("2026-12-05T15:00:00.000Z"),
      venue: {
        exchangeTimezone: "Europe/London",
        regularSession: { start: "2026-12-04T08:00:00.000Z", end: "2026-12-04T16:30:00.000Z" },
        marketState: "CLOSED",
      },
    });

    expect(stamp.marketSession).toBe("closed_after_hours");
    expect(stamp.isStaleForSession).toBe(false);
  });

  it("trusts a provider CLOSED state over a session window it reports for today", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-07T16:30:00.000Z",
      now: new Date("2026-12-08T12:00:00.000Z"),
      venue: { ...londonTuesday, marketState: "CLOSED" },
    });

    expect(stamp.marketSession).toBe("closed_after_hours");
  });

  it("ignores the market state of a stale cache", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-04T16:30:00.000Z",
      stale: true,
      cachedAt: "2026-12-04T16:31:00.000Z",
      now: new Date("2026-12-07T13:00:00.000Z"),
      venue: { exchangeTimezone: "Europe/London", marketState: "REGULAR" },
    });

    expect(stamp.marketSession).toBe("unknown");
  });

  it("says the session is unknown, never open, with no session data of its own", () => {
    // 2026-12-08 10:00 ET: New York is open, but this listing trades in Tokyo.
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-08T06:00:00.000Z",
      now: new Date("2026-12-08T15:00:00.000Z"),
      venue: { exchangeTimezone: "Asia/Tokyo" },
    });

    expect(stamp.marketSession).toBe("unknown");
    expect(stamp.isStaleForSession).toBe(false);
    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-08 01:00 ET (market session unknown).");
  });

  it("keeps the New York calendar for a New York listing", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-08T14:59:00.000Z",
      now: new Date("2026-12-08T15:00:00.000Z"),
      venue: { exchangeTimezone: "America/New_York" },
    });

    expect(stamp.marketSession).toBe("open");
  });
});

describe("listings without their own session data", () => {
  // Tuesday 2026-12-08 14:00 ET: New York is open, London has closed.
  const NY_AFTERNOON = new Date("2026-12-08T19:00:00.000Z");

  it("reads a listing with no venue data as session unknown, never New York hours", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-08",
      now: NY_AFTERNOON,
      venue: UNKNOWN_VENUE,
    });

    expect(stamp.marketSession).toBe("unknown");
    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-08 (market session unknown).");
  });

  it("does not label a non-New York listing's market date as an ET date", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-10",
      now: new Date("2026-12-10T03:00:00.000Z"),
      venue: { exchangeTimezone: "Australia/Sydney" },
    });

    expect(stamp.providerDataDate).toBe("2026-12-10");
    expect(stamp.isStaleForSession).toBe(false);
    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-10 (market session unknown).");
  });

  it("keeps the ET label on a New York listing's market date", () => {
    const stamp = buildFreshnessStamp({ asOf: "2026-12-08", now: NY_AFTERNOON, venue: US_LISTING });

    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-08 ET (market open).");
  });
});

describe("quoteVenue", () => {
  it("uses the exchange session the quote reports", () => {
    const session = { start: "2026-12-08T08:00:00.000Z", end: "2026-12-08T16:30:00.000Z" };
    expect(
      quoteVenue({
        exchangeTimezone: "Europe/London",
        regularSession: session,
        marketState: "REGULAR",
        currency: "GBP",
      }),
    ).toEqual({
      exchangeTimezone: "Europe/London",
      regularSession: session,
      marketState: "REGULAR",
    });
  });

  it("treats a non-dollar quote with no exchange timezone as a listing of unknown session", () => {
    expect(quoteVenue({ currency: "GBP", marketState: "REGULAR" })).toEqual({
      marketState: "REGULAR",
    });
  });

  it("keeps the US calendar for a dollar quote or one with no currency", () => {
    expect(quoteVenue({ currency: "USD" })).toEqual(US_LISTING);
    expect(quoteVenue({})).toEqual(US_LISTING);
  });
});

describe("provider market state without a session for today", () => {
  const londonState = (marketState: "PRE" | "POST" | "CLOSED") => ({
    exchangeTimezone: "Europe/London",
    marketState,
  });
  const now = new Date("2026-12-08T12:00:00.000Z");

  it("reads REGULAR as open and requires today's price", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-07T16:30:00.000Z",
      now,
      venue: { exchangeTimezone: "Europe/London", marketState: "REGULAR" },
    });

    expect(stamp.marketSession).toBe("open");
    expect(stamp.isStaleForSession).toBe(true);
  });

  it("reads PRE as pre-market and does not require today's price", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-07T16:30:00.000Z",
      now,
      venue: londonState("PRE"),
    });

    expect(stamp.isStaleForSession).toBe(false);
    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-07 11:30 ET (pre-market).");
  });

  it("reads POST as after close and requires today's price", () => {
    const fresh = buildFreshnessStamp({
      asOf: "2026-12-08T11:59:00.000Z",
      now,
      venue: londonState("POST"),
    });
    const stale = buildFreshnessStamp({
      asOf: "2026-12-07T16:30:00.000Z",
      now,
      venue: londonState("POST"),
    });

    expect(formatAsOfLine(fresh)).toBe("As of 2026-12-08 06:59 ET (after close).");
    expect(stale.isStaleForSession).toBe(true);
  });

  it("reads CLOSED as closed, without treating today as a trading day", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-07T16:30:00.000Z",
      now,
      venue: londonState("CLOSED"),
    });

    expect(stamp.isStaleForSession).toBe(false);
    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-07 11:30 ET (market closed).");
  });
});

describe("New York session labels on a current price", () => {
  it("says pre-market before the open", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-07T21:00:00.000Z",
      now: new Date("2026-12-08T13:00:00.000Z"),
      venue: US_LISTING,
    });

    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-07 16:00 ET (pre-market).");
  });

  it("names the weekend for Friday's close read on Saturday", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-04T21:00:00.000Z",
      now: new Date("2026-12-05T15:00:00.000Z"),
      venue: US_LISTING,
    });

    expect(formatAsOfLine(stamp)).toBe("As of 2026-12-04 16:00 ET (market closed — weekend).");
  });

  it("names the holiday for the last session's close read on a market holiday", () => {
    // Thanksgiving 2026-11-26; the last session closed Wednesday.
    const stamp = buildFreshnessStamp({
      asOf: "2026-11-25T21:00:00.000Z",
      now: new Date("2026-11-26T15:00:00.000Z"),
      venue: US_LISTING,
    });

    expect(formatAsOfLine(stamp)).toBe("As of 2026-11-25 16:00 ET (market closed — holiday).");
  });
});

describe("market times in the future", () => {
  const now = new Date("2026-12-08T15:00:00.000Z");

  it("treats a market time two hours ahead as unknown, never as open", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-08T17:00:00.000Z",
      now,
      venue: US_LISTING,
    });

    expect(stamp.marketTime).toBe("unknown");
    expect(stamp.providerDataAt).toBeUndefined();
    expect(formatAsOfLine(stamp)).toBe(
      "Price time unknown: the provider reported a market time in the future, so this may not be a live price.",
    );
  });

  it("treats a market date after the listing's own date as unknown", () => {
    const stamp = buildFreshnessStamp({ asOf: "2026-12-09", now, venue: US_LISTING });

    expect(stamp.marketTime).toBe("unknown");
  });

  it("allows a minute of clock skew", () => {
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-08T15:01:00.000Z",
      now,
      venue: US_LISTING,
    });

    expect(stamp.marketTime).toBe("known");
  });

  it("allows a date one day past UTC for a listing whose timezone is unknown", () => {
    // 23:30 UTC on Dec 9 is already Dec 10 in Sydney.
    const stamp = buildFreshnessStamp({
      asOf: "2026-12-10",
      now: new Date("2026-12-09T23:30:00.000Z"),
      venue: UNKNOWN_VENUE,
    });

    expect(stamp.marketTime).toBe("known");
  });
});

describe("New Year's Day on a Saturday", () => {
  it("is not observed on the Friday before: NYSE traded on 2021-12-31", () => {
    expect(marketHolidayName("2021-12-31")).toBeUndefined();
    expect(classifyMarketStatusAt(new Date("2021-12-31T15:00:00.000Z"))).toBe("open");
  });

  it("is still observed on the Monday after a Sunday", () => {
    expect(marketHolidayName("2023-01-02")).toBe("New Year's Day observed");
  });
});

describe("a foreign listing's last close over holidays, with no holiday calendar", () => {
  const LONDON_XMAS_EVE = {
    // Yahoo keeps reporting the last real session while the exchange is shut:
    // recorded for VOD.L on 2026-12-26 (tests/fixtures/yahoo/VOD.L-holiday-weekend.json).
    regularSession: { start: "2026-12-24T08:00:00.000Z", end: "2026-12-24T12:30:00.000Z" },
    asOf: "2026-12-24T12:48:08.000Z",
  };
  const monday = { start: "2026-12-28T08:00:00.000Z", end: "2026-12-28T16:30:00.000Z" };
  const tuesday = { start: "2026-12-29T08:00:00.000Z", end: "2026-12-29T16:30:00.000Z" };
  const stamp = (
    now: string,
    asOf: string,
    regularSession: { start: string; end: string },
    marketState?: "PRE" | "REGULAR" | "CLOSED",
    exchangeTimezone = "Europe/London",
  ) =>
    buildFreshnessStamp({
      asOf,
      now: new Date(now),
      venue: { exchangeTimezone, regularSession, marketState },
    });

  it.each([
    ["Christmas Day", "2026-12-25T12:00:00Z"],
    ["Saturday the 26th", "2026-12-26T12:00:00Z"],
    ["Sunday the 27th", "2026-12-27T12:00:00Z"],
    ["the substitute holiday on Monday the 28th", "2026-12-28T12:00:00Z"],
  ])("keeps London's 24 December close usable on %s, with its date", (_day, now) => {
    for (const marketState of ["CLOSED", undefined] as const) {
      const london = stamp(now, LONDON_XMAS_EVE.asOf, LONDON_XMAS_EVE.regularSession, marketState);
      expect(london.isStaleForSession).toBe(false);
      expect(formatAsOfLine(london)).toContain("As of 2026-12-24 07:48 ET");
    }
  });

  it("keeps the close usable when Yahoo already shows the holiday's own window as closed", () => {
    expect(
      stamp("2026-12-28T12:00:00Z", LONDON_XMAS_EVE.asOf, monday, "CLOSED").isStaleForSession,
    ).toBe(false);
  });

  it("keeps the pre-holiday close through the next open's quote delay, then flags it", () => {
    const at = (time: string) =>
      stamp(`2026-12-29T${time}:00Z`, LONDON_XMAS_EVE.asOf, tuesday, "REGULAR");

    expect(at("08:10").isStaleForSession).toBe(false);
    expect(formatAsOfLine(at("08:10"))).toBe(
      "As of 2026-12-24 07:48 ET (last close; the market has just opened and today's delayed price is not in yet).",
    );
    expect(at("08:45").isStaleForSession).toBe(true);
  });

  it.each(["07:00", "08:10"])(
    "flags a price that missed several sessions at %s, around the open",
    (time) => {
      const today = { start: "2026-12-08T08:00:00.000Z", end: "2026-12-08T16:30:00.000Z" };
      const at = (asOf: string) => stamp(`2026-12-08T${time}:00Z`, asOf, today);

      expect(at("2026-12-02T16:35:00Z").isStaleForSession).toBe(true);
      expect(at("2026-12-07T16:35:00Z").isStaleForSession).toBe(false);
    },
  );

  it("allows the delay on an ordinary Monday open while Yahoo still shows Friday's session", () => {
    const friday = { start: "2026-12-04T08:00:00.000Z", end: "2026-12-04T16:30:00.000Z" };
    const at = (time: string) =>
      stamp(`2026-12-07T${time}:00Z`, "2026-12-04T16:35:00Z", friday, "REGULAR");

    expect(at("08:10").isStaleForSession).toBe(false);
    expect(at("13:00").isStaleForSession).toBe(true);
  });

  it("keeps a close usable across a midweek holiday", () => {
    // Tokyo is shut from Monday 2026-09-21 to Wednesday the 23rd.
    const lastSession = { start: "2026-09-18T00:00:00.000Z", end: "2026-09-18T06:30:00.000Z" };
    expect(
      stamp("2026-09-23T03:00:00Z", "2026-09-18T06:30:00Z", lastSession, "CLOSED", "Asia/Tokyo")
        .isStaleForSession,
    ).toBe(false);
  });

  it("flags a suspended listing whose price is older than the exchange's last session", () => {
    expect(
      stamp(
        "2026-12-26T12:00:00Z",
        "2026-12-17T16:35:00Z",
        LONDON_XMAS_EVE.regularSession,
        "CLOSED",
      ).isStaleForSession,
    ).toBe(true);
  });

  it("flags a dead quote whose own session is frozen with it", () => {
    const frozen = { start: "2026-12-01T08:00:00.000Z", end: "2026-12-01T16:30:00.000Z" };
    expect(
      stamp("2026-12-26T12:00:00Z", "2026-12-01T16:35:00Z", frozen, "CLOSED").isStaleForSession,
    ).toBe(true);
  });

  it("judges a Chicago listing by the US calendar: Yahoo rolls ^VIX onto Christmas Day", () => {
    const vix = stamp(
      "2026-12-26T12:00:00Z",
      "2026-12-24T18:15:00Z",
      { start: "2026-12-25T08:00:00.000Z", end: "2026-12-25T21:15:00.000Z" },
      "CLOSED",
      "America/Chicago",
    );
    expect(vix.isStaleForSession).toBe(false);
    expect(vix.marketSession).toBe("closed_weekend");
  });
});
