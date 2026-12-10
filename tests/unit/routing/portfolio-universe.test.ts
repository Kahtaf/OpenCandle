import { describe, expect, it } from "vitest";
import {
  assetScopeHoldsBonds,
  portfolioUniverse,
} from "../../../src/routing/portfolio-universe.js";

describe("portfolioUniverse", () => {
  it("gives an ETFs-plus-crypto scope its own universe instead of the fund or stock-and-crypto one (#375)", () => {
    expect(portfolioUniverse("etfs_and_crypto")).toBe("etfs_and_crypto");
  });

  it("lets an ETFs-plus-crypto portfolio hold bond ETFs (#375)", () => {
    expect(assetScopeHoldsBonds("etfs_and_crypto")).toBe(true);
  });
});
