import { describe, expect, it } from "vitest";
import {
  formatExchangeLabel,
  formatInstrumentTypeLabel,
} from "../../../gui/web/src/features/instruments/exchange-labels.js";

describe("exchange labels", () => {
  it("uses a familiar name for a Nasdaq stock result", () => {
    expect(formatExchangeLabel("NMS")).toBe("Nasdaq");
    expect(formatInstrumentTypeLabel("EQUITY")).toBe("Stock");
  });

  it("preserves unknown exchange codes and title-cases unknown types", () => {
    expect(formatExchangeLabel("XYZ")).toBe("XYZ");
    expect(formatInstrumentTypeLabel("FUTURE_OPTION")).toBe("Future Option");
  });
});
