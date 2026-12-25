import { describe, expect, it } from "vitest";
import { OPENCANDLE_WORKFLOWS } from "../../../gui/shared/catalog-metadata.js";
import { schemaForWorkflow } from "../../../gui/web/src/features/catalog/workflow-schemas.js";
import { normalizeSymbol } from "../../../src/analysts/orchestrator.js";

it("has a form for every workflow in the catalog", () => {
  for (const workflow of OPENCANDLE_WORKFLOWS) {
    expect(schemaForWorkflow(workflow.id), workflow.id).not.toBeNull();
  }
});

describe("portfolio builder catalog form", () => {
  it("offers an ETFs-plus-crypto asset scope and names it in the prompt (#375)", () => {
    const schema = schemaForWorkflow("portfolio_builder");
    const scope = schema.fields.find((field: { name: string }) => field.name === "assetScope");

    expect(scope.options).toContainEqual(expect.objectContaining({ value: "etfs_crypto" }));
    expect(schema.buildPrompt({ budget: 10_000, assetScope: "etfs_crypto" })).toContain(
      "ETFs and crypto",
    );
  });
});

describe("comprehensive analysis catalog form", () => {
  it("builds an /analyze argument the command accepts for every choice it offers", () => {
    const schema = schemaForWorkflow("comprehensive_analysis");
    const choices = schema.fields.flatMap(
      (field: { name: string; options?: { value: string }[] }) =>
        (field.options ?? []).map((option) => ({ [field.name]: option.value })),
    );

    for (const choice of [{}, { depth: "deep" }, ...choices]) {
      const prompt = schema.buildPrompt({ symbol: "NVDA", ...choice });
      expect(normalizeSymbol(prompt.replace(/^\/analyze /, ""))).toBe("NVDA");
    }
  });
});
