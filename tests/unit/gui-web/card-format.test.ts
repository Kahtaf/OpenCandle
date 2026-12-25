import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatDateShort,
  relativeTime,
} from "../../../gui/web/src/features/renderers/cards/card-format.js";

describe("calendar dates west of UTC", () => {
  const timezone = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = "America/New_York";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-16T16:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    if (timezone === undefined) delete process.env.TZ;
    else process.env.TZ = timezone;
  });

  it("prints a date-only value as the day it names", () => {
    expect(formatDateShort("2024-12-31")).toBe("Dec 31");
    expect(relativeTime("2026-06-30")).toBe("Jun 30, 2026");
  });

  it("still prints a timestamp in the reader's timezone", () => {
    expect(formatDateShort("2026-07-16T01:00:00.000Z")).toBe("Jul 15");
  });
});
