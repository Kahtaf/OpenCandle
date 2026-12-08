import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpenCandleSession } from "../../../src/pi/session.js";
import { previewSessionModel } from "../../../src/pi/session-core.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

describe("previewSessionModel", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    for (const name of [
      "GEMINI_API_KEY",
      "GOOGLE_CLOUD_API_KEY",
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_OAUTH_TOKEN",
    ]) {
      delete process.env[name];
    }
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("reports a stored session's own model and thinking level", async () => {
    const { modelRuntime } = await createTestModelRuntime({
      google: { type: "api_key", key: "test-key" },
      openai: { type: "api_key", key: "test-key" },
    });
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendModelChange("openai", "gpt-5.5");
    sessionManager.appendThinkingLevelChange("high");

    const selection = await previewSessionModel({
      modelRuntime,
      settingsManager: SettingsManager.inMemory({
        defaultProvider: "google",
        defaultModel: "gemini-2.5-flash",
        defaultThinkingLevel: "low",
      }),
      sessionManager,
    });

    expect(selection.model?.id).toBe("gpt-5.5");
    expect(selection.thinkingLevel).toBe("high");
    expect(selection.availableThinkingLevels).toContain("high");
  });

  it("falls back to the saved default when the session's model has no key", async () => {
    const { modelRuntime } = await createTestModelRuntime({
      google: { type: "api_key", key: "test-key" },
    });
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendModelChange("openai", "gpt-5.5");

    const selection = await previewSessionModel({
      modelRuntime,
      settingsManager: SettingsManager.inMemory({
        defaultProvider: "google",
        defaultModel: "gemini-2.5-flash",
      }),
      sessionManager,
    });

    expect(selection.model?.provider).toBe("google");
    expect(selection.model?.id).toBe("gemini-2.5-flash");
  });

  it("reports no model when no provider has a key", async () => {
    const { modelRuntime } = await createTestModelRuntime();

    const selection = await previewSessionModel({
      modelRuntime,
      settingsManager: SettingsManager.inMemory(),
      sessionManager: SessionManager.inMemory(),
    });

    expect(selection).toEqual({ thinkingLevel: "off", availableThinkingLevels: [] });
  });

  it("reports the model a stored session runs on when only a non-default provider has a key", async () => {
    const { modelRuntime } = await createTestModelRuntime({
      xai: { type: "api_key", key: "test-key" },
    });
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendModelChange("openai", "gpt-5.5");
    sessionManager.appendMessage({ role: "user", content: "old prompt", timestamp: Date.now() });
    const settingsManager = SettingsManager.inMemory();

    const selection = await previewSessionModel({
      modelRuntime,
      settingsManager,
      sessionManager,
    });
    const { session } = await createOpenCandleSession({
      modelRuntime,
      settingsManager,
      sessionManager,
      useInlineExtension: false,
    });

    expect(session.model?.provider).toBe("xai");
    expect(selection.model && `${selection.model.provider}/${selection.model.id}`).toBe(
      `${session.model?.provider}/${session.model?.id}`,
    );
    expect(selection.thinkingLevel).toBe(session.thinkingLevel);
    session.dispose();
  });

  it.each(["deepseek", "mistral", "xai", "github-copilot"])(
    "shows the model the next reply runs on when only %s has a key",
    async (provider) => {
      const { modelRuntime } = await createTestModelRuntime({
        [provider]: { type: "api_key", key: "test-key" },
      });
      const sessionManager = SessionManager.inMemory();
      sessionManager.appendModelChange("openai", "gpt-5.5");
      const settingsManager = SettingsManager.inMemory();

      const selection = await previewSessionModel({
        modelRuntime,
        settingsManager,
        sessionManager,
      });
      const { session } = await createOpenCandleSession({
        modelRuntime,
        settingsManager,
        sessionManager,
        useInlineExtension: false,
      });

      expect(session.model?.provider).toBe(provider);
      expect(selection.model && `${selection.model.provider}/${selection.model.id}`).toBe(
        `${session.model?.provider}/${session.model?.id}`,
      );
      expect(selection.thinkingLevel).toBe(session.thinkingLevel);
      session.dispose();
    },
  );

  it("leaves the stored session's transcript unchanged", async () => {
    const { modelRuntime } = await createTestModelRuntime({
      xai: { type: "api_key", key: "test-key" },
    });
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendModelChange("openai", "gpt-5.5");
    sessionManager.appendMessage({ role: "user", content: "old prompt", timestamp: Date.now() });
    const entries = sessionManager.getEntries().length;

    await previewSessionModel({
      modelRuntime,
      settingsManager: SettingsManager.inMemory(),
      sessionManager,
    });

    expect(sessionManager.getEntries()).toHaveLength(entries);
  });

  it("matches Pi's thinking restore for a legacy session with messages but no thinking entry", async () => {
    const { modelRuntime } = await createTestModelRuntime({
      openai: { type: "api_key", key: "test-key" },
    });
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendModelChange("openai", "gpt-5.5");
    sessionManager.appendMessage({ role: "user", content: "old prompt", timestamp: Date.now() });
    const settingsManager = SettingsManager.inMemory({ defaultThinkingLevel: "high" });
    settingsManager.setModelThinkingLevel("openai", "gpt-5.5", "low");

    const selection = await previewSessionModel({
      modelRuntime,
      settingsManager,
      sessionManager,
    });
    const { session } = await createOpenCandleSession({
      modelRuntime,
      settingsManager,
      sessionManager,
      useInlineExtension: false,
    });

    expect(selection.thinkingLevel).toBe(session.thinkingLevel);
    expect(selection.thinkingLevel).toBe("high");
    session.dispose();
  });
});
