import { readdirSync, readFileSync } from "node:fs";
import type { RouterInputContext, RouterOutput } from "../../src/routing/router-types.js";

interface RouterFixture {
  input: string;
  priorTurns: RouterInputContext["priorTurns"];
  profileSnapshot: RouterInputContext["profileSnapshot"];
  portfolioPositions?: RouterInputContext["portfolioPositions"];
  expectedRouterOutput: RouterOutput;
  tags: string[];
}

const FIXTURE_DIR = new URL("../fixtures/router/", import.meta.url);

/** The labelled router cases that both the CI test and the live eval read. */
export function loadRouterFixtures(): Array<{ name: string; data: RouterFixture }> {
  return readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith(".json") && name !== "BASELINE.json")
    .sort()
    .map((name) => ({
      name,
      data: JSON.parse(readFileSync(new URL(name, FIXTURE_DIR), "utf-8")) as RouterFixture,
    }));
}
