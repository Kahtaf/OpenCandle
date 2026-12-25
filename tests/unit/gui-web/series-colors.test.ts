import { expect, it } from "vitest";
import { SERIES_COLORS } from "../../../gui/web/src/lib/series-colors.js";

it("uses only colors the chart library can parse, or it throws and draws no lines", () => {
  // lightweight-charts accepts what a browser computes to rgb(); oklch() stays oklch().
  for (const color of SERIES_COLORS) expect(color).toMatch(/^#[0-9a-f]{6}$/);
});
