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
});
