import { describe, expect, it } from "vitest";
import { computeGreeks } from "../../../src/tools/options/greeks.js";

describe("computeGreeks (Black-Scholes)", () => {
  it.each([{ iv: 0 }, { spot: 0 }, { strike: 0 }])(
    "has no Greeks before expiry without a positive %o",
    (missing) => {
      const input = {
        spot: 100,
        strike: 90,
        timeYears: 0.25,
        iv: 0.3,
        riskFreeRate: 0.05,
        dividendYield: 0,
      };
      expect(computeGreeks({ ...input, ...missing, type: "call" })).toBeNull();
      expect(computeGreeks({ ...input, ...missing, type: "put" })).toBeNull();
    },
  );

  it("matches Hull's published Greeks for a 20-week call", () => {
    // Hull, Options, Futures, and Other Derivatives, ch. 19: S=49, K=50, r=5%,
    // sigma=20%, T=0.3846. Delta 0.522, gamma 0.066, theta -4.31 per year,
    // vega 12.1 and rho 8.91 per unit change.
    const g = computeGreeks({
      type: "call",
      spot: 49,
      strike: 50,
      timeYears: 0.3846,
      iv: 0.2,
      riskFreeRate: 0.05,
      dividendYield: 0,
    });
    expect(g.delta).toBeCloseTo(0.522, 3);
    expect(g.gamma).toBeCloseTo(0.066, 3);
    expect(g.theta * 365).toBeCloseTo(-4.31, 2);
    expect(g.vega * 100).toBeCloseTo(12.1, 1);
    expect(g.rho * 100).toBeCloseTo(8.91, 2);
  });

  it.each([
    // With r=0, S=K and T=1, d1 = iv/2 and d2 = -iv/2: the values are standard normal table entries.
    { iv: 0.4, nd1: 0.5793 },
    { iv: 1, nd1: 0.6915 },
    { iv: 2, nd1: 0.8413 },
    { iv: 4, nd1: 0.9772 },
  ])("reads delta and rho off the normal table at d1 = $iv / 2", ({ iv, nd1 }) => {
    const input = { spot: 100, strike: 100, timeYears: 1, iv, riskFreeRate: 0, dividendYield: 0 };
    const call = computeGreeks({ ...input, type: "call" });
    const put = computeGreeks({ ...input, type: "put" });
    expect(call.delta).toBeCloseTo(nd1, 4);
    expect(put.delta).toBeCloseTo(nd1 - 1, 4);
    expect(call.rho).toBeCloseTo(1 - nd1, 4);
    expect(put.rho).toBeCloseTo(-nd1, 4);
  });

  // Standard test case: ATM call, 30 days to expiry, 30% IV, 5% risk-free
  const atm = {
    spot: 100,
    strike: 100,
    timeYears: 30 / 365,
    iv: 0.3,
    riskFreeRate: 0.05,
    dividendYield: 0,
  };

  describe("call options", () => {
    it("ATM call delta is approximately 0.5", () => {
      const g = computeGreeks({ ...atm, type: "call" });
      expect(g.delta).toBeCloseTo(0.53, 1); // ATM call delta ~0.5-0.55
    });

    it("deep ITM call delta approaches 1", () => {
      const g = computeGreeks({ ...atm, type: "call", strike: 50 });
      expect(g.delta).toBeGreaterThan(0.95);
    });

    it("deep OTM call delta approaches 0", () => {
      const g = computeGreeks({ ...atm, type: "call", strike: 200 });
      expect(g.delta).toBeLessThan(0.05);
    });

    it("theta is negative (time decay)", () => {
      const g = computeGreeks({ ...atm, type: "call" });
      expect(g.theta).toBeLessThan(0);
    });

    it("gamma is positive", () => {
      const g = computeGreeks({ ...atm, type: "call" });
      expect(g.gamma).toBeGreaterThan(0);
    });

    it("vega is positive", () => {
      const g = computeGreeks({ ...atm, type: "call" });
      expect(g.vega).toBeGreaterThan(0);
    });

    it("rho is positive for calls", () => {
      const g = computeGreeks({ ...atm, type: "call" });
      expect(g.rho).toBeGreaterThan(0);
    });
  });

  describe("put options", () => {
    it("ATM put delta is approximately -0.5", () => {
      const g = computeGreeks({ ...atm, type: "put" });
      expect(g.delta).toBeCloseTo(-0.47, 1); // ATM put delta ~-0.5 to -0.45
    });

    it("deep ITM put delta approaches -1", () => {
      const g = computeGreeks({ ...atm, type: "put", strike: 200 });
      expect(g.delta).toBeLessThan(-0.95);
    });

    it("deep OTM put delta approaches 0", () => {
      const g = computeGreeks({ ...atm, type: "put", strike: 50 });
      expect(g.delta).toBeGreaterThan(-0.05);
    });

    it("rho is negative for puts", () => {
      const g = computeGreeks({ ...atm, type: "put" });
      expect(g.rho).toBeLessThan(0);
    });

    it("gamma equals call gamma (same for puts and calls)", () => {
      const callG = computeGreeks({ ...atm, type: "call" });
      const putG = computeGreeks({ ...atm, type: "put" });
      expect(putG.gamma).toBeCloseTo(callG.gamma, 10);
    });

    it("vega equals call vega", () => {
      const callG = computeGreeks({ ...atm, type: "call" });
      const putG = computeGreeks({ ...atm, type: "put" });
      expect(putG.vega).toBeCloseTo(callG.vega, 10);
    });
  });

  describe("edge cases", () => {
    it("handles very short time to expiry", () => {
      const g = computeGreeks({ ...atm, type: "call", timeYears: 1 / 365 });
      expect(Number.isFinite(g.delta)).toBe(true);
      expect(Number.isFinite(g.gamma)).toBe(true);
      expect(Number.isFinite(g.theta)).toBe(true);
    });

    it("handles zero time to expiry (returns intrinsic)", () => {
      const g = computeGreeks({ ...atm, type: "call", timeYears: 0 });
      // ITM: delta should be 1, gamma/theta/vega should be 0
      expect(g.delta).toBe(1); // ATM treated as ITM at expiry
      expect(g.gamma).toBe(0);
      expect(g.vega).toBe(0);
    });

    it("handles very low IV", () => {
      const g = computeGreeks({ ...atm, type: "call", iv: 0.01 });
      expect(Number.isFinite(g.delta)).toBe(true);
    });
  });
});

describe("computeGreeks with a dividend yield (Merton)", () => {
  // Haug, The Complete Guide to Option Pricing Formulas, ch. 2 worked examples.
  // His cost of carry b is the rate less the yield, and theta is per year.
  it("matches Haug's published delta and theta", () => {
    const delta = { spot: 105, strike: 100, timeYears: 0.5, iv: 0.36, riskFreeRate: 0.1 };
    expect(computeGreeks({ ...delta, dividendYield: 0.1, type: "call" })?.delta).toBeCloseTo(
      0.5946,
      4,
    );
    expect(computeGreeks({ ...delta, dividendYield: 0.1, type: "put" })?.delta).toBeCloseTo(
      -0.3566,
      4,
    );
    const theta = computeGreeks({
      type: "put",
      spot: 430,
      strike: 405,
      timeYears: 1 / 12,
      iv: 0.2,
      riskFreeRate: 0.07,
      dividendYield: 0.05,
    });
    expect((theta?.theta ?? 0) * 365).toBeCloseTo(-31.1924, 3);
  });

  const cases = [
    {
      spot: 50.9,
      strike: 50,
      timeYears: 0.96,
      iv: 0.23,
      riskFreeRate: 0.044,
      dividendYield: 0.055,
    },
    { spot: 100, strike: 130, timeYears: 2, iv: 0.4, riskFreeRate: 0.02, dividendYield: 0.12 },
    { spot: 100, strike: 80, timeYears: 0.1, iv: 0.2, riskFreeRate: 0.05, dividendYield: 0 },
    { spot: 6, strike: 5, timeYears: 1, iv: 0.9, riskFreeRate: 0.04, dividendYield: 0.6 },
  ];

  it.each(cases)("obeys put-call parity for $strike / $spot at yield $dividendYield", (input) => {
    const call = computeGreeks({ ...input, type: "call" })!;
    const put = computeGreeks({ ...input, type: "put" })!;
    const { spot, strike, timeYears: t, riskFreeRate: r, dividendYield: q } = input;
    // call - put = S e^(-qT) - K e^(-rT), differentiated in each input.
    expect(call.delta - put.delta).toBeCloseTo(Math.exp(-q * t), 6);
    expect(call.gamma).toBeCloseTo(put.gamma, 10);
    expect(call.vega).toBeCloseTo(put.vega, 10);
    expect(call.theta - put.theta).toBeCloseTo(
      (q * spot * Math.exp(-q * t) - r * strike * Math.exp(-r * t)) / 365,
      6,
    );
    expect(call.rho - put.rho).toBeCloseTo((t * strike * Math.exp(-r * t)) / 100, 6);
  });

  it.each(
    cases.flatMap((c) => [
      { ...c, type: "call" as const },
      { ...c, type: "put" as const },
    ]),
  )(
    "matches finite differences of the price for the $type at $strike / $spot, yield $dividendYield",
    (input) => {
      const greeks = computeGreeks(input)!;
      const slope = (key: "spot" | "iv" | "timeYears" | "riskFreeRate", h: number) =>
        (price({ ...input, [key]: input[key] + h }) - price({ ...input, [key]: input[key] - h })) /
        (2 * h);
      const h = input.spot * 1e-3;
      const bend =
        (price({ ...input, spot: input.spot + h }) -
          2 * price(input) +
          price({ ...input, spot: input.spot - h })) /
        h ** 2;
      expect(greeks.delta).toBeCloseTo(slope("spot", h), 4);
      expect(greeks.gamma).toBeCloseTo(bend, 4);
      expect(greeks.vega).toBeCloseTo(slope("iv", 1e-4) / 100, 5);
      expect(greeks.rho).toBeCloseTo(slope("riskFreeRate", 1e-4) / 100, 5);
      expect(greeks.theta).toBeCloseTo(-slope("timeYears", 1e-4) / 365, 5);
    },
  );
});

/**
 * The discounted average payoff over the lognormal price at expiry, integrated
 * numerically so that it shares no formula with the code under test.
 */
function price(o: Parameters<typeof computeGreeks>[0]): number {
  const width = o.iv * Math.sqrt(o.timeYears);
  const drift = (o.riskFreeRate - o.dividendYield - o.iv ** 2 / 2) * o.timeYears;
  const sign = o.type === "call" ? 1 : -1;
  // Integrate only where the option pays, so the payoff's corner is an endpoint.
  const edge = (Math.log(o.strike / o.spot) - drift) / width;
  const [from, to] = sign === 1 ? [edge, 12] : [-12, edge];
  const steps = 4000;
  const dz = (to - from) / steps;
  let sum = 0;
  for (let i = 0; i <= steps; i++) {
    const z = from + i * dz;
    const payoff = sign * (o.spot * Math.exp(drift + width * z) - o.strike);
    const simpson = i === 0 || i === steps ? 1 : i % 2 === 1 ? 4 : 2;
    sum += (simpson * payoff * Math.exp((-z * z) / 2)) / Math.sqrt(2 * Math.PI);
  }
  return Math.exp(-o.riskFreeRate * o.timeYears) * sum * (dz / 3);
}
