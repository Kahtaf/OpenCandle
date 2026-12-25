import { describe, expect, it } from "vitest";
import { nextDailyReportRunAt } from "../../../src/market-state/daily-report.js";

// Expected instants come from published UTC offsets and clock-change dates,
// written out as local time in the comments.
describe("nextDailyReportRunAt", () => {
  it.each([
    // Auckland NZDT (UTC+13): just after 08:00 on 25 Dec → 08:00 on 26 Dec.
    ["Pacific/Auckland", "2026-12-24T19:00:30Z", "2026-12-25T19:00:00.000Z"],
    // Auckland NZST (UTC+12): just after 08:00 on 25 Jul → 08:00 on 26 Jul.
    ["Pacific/Auckland", "2026-07-24T20:00:30Z", "2026-07-25T20:00:00.000Z"],
    // Kiritimati (UTC+14) across a year end: 08:00 on 31 Dec → 08:00 on 1 Jan.
    ["Pacific/Kiritimati", "2026-12-30T18:00:30Z", "2026-12-31T18:00:00.000Z"],
    // Los Angeles PST (UTC-8): just after 08:00 on 15 Jan → 08:00 on 16 Jan.
    ["America/Los_Angeles", "2026-01-15T16:00:30Z", "2026-01-16T16:00:00.000Z"],
  ])("runs on the next local day in %s from %s", (timezone, now, expected) => {
    expect(nextDailyReportRunAt(timezone, "08:00", new Date(now))).toBe(expected);
  });

  it.each([
    // Spring forward 2027-03-14: 08:00 is PDT (UTC-7).
    ["America/Los_Angeles", "08:00", "2027-03-13T17:00:00Z", "2027-03-14T15:00:00.000Z"],
    // Fall back 2026-11-01: 08:00 is PST (UTC-8).
    ["America/Los_Angeles", "08:00", "2026-10-31T16:00:00Z", "2026-11-01T16:00:00.000Z"],
    // Auckland fall back 2026-04-05: 08:00 is NZST (UTC+12).
    ["Pacific/Auckland", "08:00", "2026-04-04T00:00:00Z", "2026-04-04T20:00:00.000Z"],
    // 02:30 does not exist on 2027-03-14; run at 03:30 PDT, as Temporal and cron-style clocks do.
    ["America/Los_Angeles", "02:30", "2027-03-13T17:00:00Z", "2027-03-14T10:30:00.000Z"],
    // 01:30 happens twice on 2026-11-01; run at the first (PDT), then next at 01:30 PST on 2 Nov.
    ["America/Los_Angeles", "01:30", "2026-10-31T16:00:00Z", "2026-11-01T08:30:00.000Z"],
    ["America/Los_Angeles", "01:30", "2026-11-01T08:30:30Z", "2026-11-02T09:30:00.000Z"],
  ])(
    "keeps the local time on a clock-change day: %s %s from %s",
    (timezone, time, now, expected) => {
      expect(nextDailyReportRunAt(timezone, time, new Date(now))).toBe(expected);
    },
  );
});
