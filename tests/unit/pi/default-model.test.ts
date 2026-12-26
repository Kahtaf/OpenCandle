import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  chooseOpenCandleInitialModel,
  describeMissingModel,
  findMissingModel,
} from "../../../src/pi/default-model.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

const KEY = { type: "api_key" as const, key: "test-key" };

async function setup(options: {
  keys: string[];
  saved?: [provider: string, modelId: string];
  recorded?: [provider: string, modelId: string];
}) {
  const { modelRuntime } = await createTestModelRuntime(
    Object.fromEntries(options.keys.map((provider) => [provider, KEY])),
  );
  const settingsManager = SettingsManager.inMemory(
    options.saved ? { defaultProvider: options.saved[0], defaultModel: options.saved[1] } : {},
  );
  const sessionManager = SessionManager.inMemory();
  if (options.recorded) {
    sessionManager.appendModelChange(...options.recorded);
    sessionManager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
  }
  const inputs = { modelRuntime, settingsManager, sessionManager };
  const chosen = chooseOpenCandleInitialModel(inputs);
  return { ...inputs, chosen: chosen && `${chosen.provider}/${chosen.id}` };
}

describe("a model Pi no longer lists", () => {
  it("keeps a chat with its own provider before the saved default's", async () => {
    const { chosen } = await setup({
      keys: ["google", "openai", "anthropic"],
      saved: ["google", "gemini-2.5-flash"],
      recorded: ["anthropic", "claude-sonnet-4-5"],
    });
    expect(chosen).toBe("anthropic/claude-haiku-4-5");
  });

  it("keeps new chats with the missing default's provider", async () => {
    const { chosen } = await setup({
      keys: ["google", "openai"],
      saved: ["openai", "o4-mini"],
    });
    expect(chosen).toBe("openai/gpt-6-luna");
  });

  it("stays with a provider OpenCandle has no default for", async () => {
    const { chosen } = await setup({
      keys: ["google", "xai"],
      recorded: ["xai", "grok-retired"],
    });
    expect(chosen).toMatch(/^xai\/grok/);
  });

  it("names the missing model, its replacement and a change of provider", async () => {
    const moved = await setup({
      keys: ["openai"],
      recorded: ["anthropic", "claude-sonnet-4-5"],
    });
    expect(moved.chosen).toBe("openai/gpt-6-luna");
    const missing = findMissingModel(moved);
    expect(missing).toMatchObject({ source: "chat" });
    const text = describeMissingModel(missing!, { provider: "openai", id: "gpt-6-luna" });
    expect(text).toContain("anthropic/claude-sonnet-4-5");
    expect(text).toContain("openai/gpt-6-luna");
    expect(text).toContain("different provider");
  });

  it("reports a missing default for a new chat until the user picks a model there", async () => {
    const inputs = await setup({ keys: ["openai"], saved: ["openai", "o4-mini"] });
    // Pi records the model a new chat starts on.
    inputs.sessionManager.appendModelChange("openai", "gpt-6-luna");
    expect(findMissingModel(inputs)).toMatchObject({ source: "default", modelId: "o4-mini" });

    inputs.sessionManager.appendModelChange("openai", "gpt-5.5");
    expect(findMissingModel(inputs)).toBeUndefined();
  });

  it("reports nothing for a chat that runs on its own model", async () => {
    const inputs = await setup({
      keys: ["openai"],
      saved: ["openai", "o4-mini"],
      recorded: ["openai", "gpt-5.5"],
    });
    expect(findMissingModel(inputs)).toBeUndefined();
  });
});
