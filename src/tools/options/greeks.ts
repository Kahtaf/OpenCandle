import type { Greeks } from "../../types/options.js";

interface GreeksInput {
  type: "call" | "put";
  spot: number; // underlying price
  strike: number; // strike price
  timeYears: number; // time to expiration in years
  iv: number; // implied volatility (e.g. 0.30 for 30%)
  riskFreeRate: number; // continuous risk-free rate (e.g. 0.05 for 5%)
  dividendYield: number; // continuous annual dividend yield (e.g. 0.055 for 5.5%)
}

/**
 * Compute option Greeks using the Black-Scholes model with Merton's continuous
 * dividend yield. It values European options, so early exercise is left out.
 * Null when an input the model needs is missing (providers send 0), because the
 * result would be NaN.
 */
export function computeGreeks(input: GreeksInput): Greeks | null {
  const { type, spot, strike, timeYears, iv, riskFreeRate: r, dividendYield: q } = input;
  if (!(spot > 0 && strike > 0)) return null;

  // At expiration: return intrinsic values
  if (timeYears <= 0) {
    const isCall = type === "call";
    const itm = isCall ? spot >= strike : spot <= strike;
    return {
      delta: itm ? (isCall ? 1 : -1) : 0,
      gamma: 0,
      theta: 0,
      vega: 0,
      rho: 0,
    };
  }

  if (!(iv > 0)) return null;

  const sqrtT = Math.sqrt(timeYears);
  const d1 = (Math.log(spot / strike) + (r - q + (iv * iv) / 2) * timeYears) / (iv * sqrtT);
  const d2 = d1 - iv * sqrtT;

  const expRT = Math.exp(-r * timeYears);
  // The part of today's price that is not paid out as dividends before expiry.
  const expQT = Math.exp(-q * timeYears);
  const density = expQT * pdf(d1);

  const sign = type === "call" ? 1 : -1;
  const delta = sign * expQT * cdf(sign * d1);
  // Discounted strike times the probability of finishing in the money.
  const strikePv = strike * expRT * cdf(sign * d2);
  return {
    delta,
    gamma: density / (spot * iv * sqrtT),
    theta: (-(spot * density * iv) / (2 * sqrtT) - sign * r * strikePv + q * spot * delta) / 365,
    vega: (spot * density * sqrtT) / 100, // per 1% change in IV
    rho: (sign * timeYears * strikePv) / 100, // per 1% change in rate
  };
}

/** Standard normal cumulative distribution function */
function cdf(x: number): number {
  // N(x) = (1 + erf(x / sqrt 2)) / 2, with erf from Abramowitz and Stegun 7.1.26
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + p * z);
  const y = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-z * z);
  return 0.5 * (1 + sign * y);
}

/** Standard normal probability density function */
function pdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}
