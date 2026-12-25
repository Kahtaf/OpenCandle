import { describe, expect, it } from "vitest";
import { schemaForWorkflow } from "../../../gui/web/src/features/catalog/workflow-schemas.js";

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
