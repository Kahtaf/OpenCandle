import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import {
  auditRuntimeComposition,
  RUNTIME_LOG_OPTIONS,
} from "../../../gui/hosted/scripts/runtime-composition.mjs";

function audit(inputs: string[]) {
  return auditRuntimeComposition({
    output: "",
    metafile: {
      inputs: Object.fromEntries(inputs.map((input) => [input, { bytes: 1, imports: [] }])),
    },
    sensitiveValues: [],
    maxBytes: 1_000,
  });
}

describe("auditRuntimeComposition", () => {
  it("ignores Pi provider support modules that do not implement a provider", () => {
    expect(
      audit([
        "node_modules/@earendil-works/pi-ai/dist/providers/anthropic.js",
        "node_modules/@earendil-works/pi-ai/dist/providers/radius-config.js",
        "node_modules/@earendil-works/pi-ai/dist/providers/compat-schema.js",
        "node_modules/@earendil-works/pi-ai/dist/providers/model-schema.js",
        "node_modules/@earendil-works/pi-ai/dist/providers/schema-builders.js",
      ]).piProviders,
    ).toEqual(["anthropic"]);
  });

  it("continues to reject bundled provider implementations outside the allowlist", () => {
    expect(() =>
      audit(["node_modules/@earendil-works/pi-ai/dist/providers/openrouter.js"]),
    ).toThrow("Unapproved Pi provider found: openrouter");
  });
});

describe("RUNTIME_LOG_OPTIONS", () => {
  it("fails the build when a dependency calls something a replacement module does not export", async () => {
    const root = mkdtempSync(join(tmpdir(), "opencandle-hosted-build-guard-"));
    const dependency = join(root, "node_modules", "dependency");
    mkdirSync(dependency, { recursive: true });
    writeFileSync(join(dependency, "package.json"), '{"type":"module","main":"index.js"}');
    writeFileSync(join(dependency, "catalog.js"), "export const present = () => 1;");
    writeFileSync(
      join(dependency, "index.js"),
      'import * as catalog from "./catalog.js"; export default () => catalog.missing();',
    );
    writeFileSync(join(root, "entry.js"), 'import run from "dependency"; run();');
    const options = {
      entryPoints: [join(root, "entry.js")],
      bundle: true,
      format: "esm",
      write: false,
    } as const;

    // esbuild says nothing about this for code inside node_modules by default.
    expect((await build(options)).warnings).toEqual([]);
    await expect(build({ ...options, ...RUNTIME_LOG_OPTIONS, logLevel: "silent" })).rejects.toThrow(
      'Import "missing" will always be undefined',
    );
  });
});
