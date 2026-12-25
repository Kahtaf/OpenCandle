import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildModelSetupState,
  createModelSetupController,
  type ModelSetupRegistry,
} from "../../../gui/server/model-setup.js";
import {
  acquireWriterLock,
  readWriterLock,
  releaseWriterLock,
} from "../../../gui/server/writer-lock.js";
import { findPreferredModel, modelSetupProviders } from "../../../src/pi/model-provider-catalog.js";
import { createTestModelRuntime } from "../../helpers/pi-model-runtime.js";

function model(provider: string, id: string): Model<Api> {
  return { provider, id, name: id } as unknown as Model<Api>;
}

function registry(available: Model<Api>[], configured = new Set<string>()): ModelSetupRegistry {
  return {
    refresh() {},
    getAvailable() {
      return available;
    },
    hasConfiguredAuth(candidate) {
      return configured.has(`${candidate.provider}/${candidate.id}`);
    },
  };
}

describe("GUI model setup", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn(
      async () => new Response("{}", { status: 200 }),
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("requires auth when the active model is not configured and no models are available", () => {
    const active = model("google", "gemini-2.5-flash");

    const state = buildModelSetupState(registry([]), active);

    expect(state.requirement).toBe("connect_auth");
    // The placeholder model has no usable credentials, so it must not be
    // reported as the current model (the composer would render its raw id).
    expect(state.currentModel).toBeUndefined();
    expect(state.providers.map((provider) => provider.envVar)).toEqual([
      "GEMINI_API_KEY",
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
    ]);
  });

  it("asks the user to select a model when credentials already expose available models", () => {
    const available = [model("openai", "gpt-5-mini")];

    const state = buildModelSetupState(
      registry(available, new Set(["openai/gpt-5-mini"])),
      undefined,
    );

    expect(state.requirement).toBe("select_model");
    expect(state.availableModels).toEqual([
      { provider: "openai", id: "gpt-5-mini", label: "openai/gpt-5-mini" },
    ]);
  });

  it("requires auth when Pi exposes catalog models without configured credentials", () => {
    const available = [model("openai", "gpt-5-mini"), model("google", "gemini-2.5-flash")];

    const state = buildModelSetupState(registry(available), undefined);

    expect(state.requirement).toBe("connect_auth");
    expect(state.availableModels).toEqual([]);
  });

  it("includes authenticated Pi OAuth models outside the API-key setup providers", () => {
    const available = [model("openai-codex", "gpt-5.4")];

    const state = buildModelSetupState(
      registry(available, new Set(["openai-codex/gpt-5.4"])),
      undefined,
    );

    expect(state.requirement).toBe("select_model");
    expect(state.availableModels).toEqual([
      { provider: "openai-codex", id: "gpt-5.4", label: "openai-codex/gpt-5.4" },
    ]);
  });

  it("is ready when the active model has configured auth", () => {
    const active = model("anthropic", "claude-haiku-4-5");

    const state = buildModelSetupState(
      registry([active], new Set(["anthropic/claude-haiku-4-5"])),
      active,
    );

    expect(state.requirement).toBe("ready");
  });

  it("projects Pi thinking controls into the shared model setup state", () => {
    const active = model("openai", "gpt-5-mini");

    const state = buildModelSetupState(registry([active], new Set(["openai/gpt-5-mini"])), active, {
      current: "medium",
      available: ["off", "low", "medium", "high"],
    });

    expect(state).toMatchObject({
      currentThinkingLevel: "medium",
      availableThinkingLevels: ["off", "low", "medium", "high"],
    });
  });

  it("sets thinking through Pi and flushes its canonical settings", async () => {
    const setThinkingLevel = vi.fn();
    const flush = vi.fn(async () => undefined);
    const controller = createModelSetupController({
      role: "writer",
      getSession: () =>
        ({
          modelRuntime: {},
          getAvailableThinkingLevels: () => ["off", "high"],
          setThinkingLevel,
          settingsManager: { flush },
        }) as never,
      getSessionManager: () => ({ appendCustomMessageEntry: vi.fn() }),
      broadcastState: vi.fn(),
    });

    await controller.handleSetThinkingLevel?.("high");

    expect(setThinkingLevel).toHaveBeenCalledWith("high");
    expect(flush).toHaveBeenCalledOnce();
  });

  it("prefers the provider default model after saving an API key", () => {
    const google = modelSetupProviders.find((provider) => provider.id === "google");
    if (!google) throw new Error("Missing google provider setup");
    const fallback = model("google", "gemini-2.0-flash");
    const preferred = model("google", "gemini-2.5-flash");

    const selected = findPreferredModel([fallback, preferred], google);

    expect(selected).toBe(preferred);
  });

  it("saves a model API key, selects the preferred model, and records setup state", async () => {
    const preferred = model("google", "gemini-2.5-flash");
    const entries: unknown[] = [];
    const selectedModels: Model<Api>[] = [];
    const auth = new Map<string, unknown>();
    const modelRuntime = {
      login: async (
        provider: string,
        _type: string,
        interaction: { prompt(input: unknown): Promise<string> },
      ) => {
        auth.set(provider, { type: "api_key", key: await interaction.prompt({}) });
      },
      getAvailableSnapshot: () => [preferred],
      hasConfiguredAuth: () => true,
      getModel: () => preferred,
      refresh: async () => {},
    };
    const session = {
      modelRuntime,
      setModel: async (selected: Model<Api>) => {
        selectedModels.push(selected);
      },
      settingsManager: {
        flush: async () => {},
      },
    };
    const controller = createModelSetupController({
      role: "writer",
      getSession: () => session,
      getSessionManager: () => ({
        appendCustomMessageEntry: (...args: unknown[]) => {
          entries.push(args);
        },
      }),
      broadcastState: () => {},
    });

    await controller.handleSaveModelApiKey("google", " gem-key ");

    expect(auth.get("google")).toEqual({ type: "api_key", key: "gem-key" });
    expect(selectedModels).toEqual([preferred]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual([
      "opencandle-model-setup",
      "Connected Google Gemini and selected google/gemini-2.5-flash.",
      true,
      { source: "gui", provider: "google", model: "google/gemini-2.5-flash" },
    ]);
  });

  it("does not save a model key rejected by its provider", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response("Unauthorized", { status: 401 }),
    ) as unknown as typeof fetch;
    const auth = new Map<string, unknown>();
    const session = {
      modelRuntime: {
        login: async () => {},
        getAvailableSnapshot: () => [model("openai", "gpt-5-mini")],
        hasConfiguredAuth: () => true,
        getModel: () => model("openai", "gpt-5-mini"),
        refresh: async () => {},
      },
      setModel: async () => {},
      settingsManager: { flush: async () => {} },
    };
    const controller = createModelSetupController({
      role: "writer",
      getSession: () => session,
      getSessionManager: () => ({ appendCustomMessageEntry: () => {} }),
      broadcastState: () => {},
    });

    await expect(controller.handleSaveModelApiKey("openai", "bad-key")).rejects.toThrow(
      "Key was rejected by OpenAI",
    );
    expect(auth).toHaveLength(0);
  });

  it("does not save a model key when its probe has a network failure", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const anthropic = model("anthropic", "claude-haiku-4-5");
    const login = vi.fn(async () => {});
    const session = {
      modelRuntime: {
        login,
        getAvailableSnapshot: () => [anthropic],
        hasConfiguredAuth: () => true,
        getModel: () => anthropic,
        refresh: async () => {},
      },
      setModel: async () => {},
      settingsManager: { flush: async () => {} },
    };
    const controller = createModelSetupController({
      role: "writer",
      getSession: () => session,
      getSessionManager: () => ({ appendCustomMessageEntry: vi.fn() }),
      broadcastState: () => {},
    });

    await expect(controller.handleSaveModelApiKey("anthropic", "network-key")).rejects.toThrow(
      "Couldn't verify",
    );

    expect(login).not.toHaveBeenCalled();
  });

  it("does not advertise or record a provider key when its shared probe cannot verify it", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const appendCustomMessageEntry = vi.fn();
    const broadcastState = vi.fn();
    const controller = createModelSetupController({
      role: "writer",
      // Provider admission must fail before it can touch the Pi session.
      getSession: () => {
        throw new Error("provider validation must not access the session");
      },
      getSessionManager: () => ({ appendCustomMessageEntry }),
      broadcastState,
    });

    await expect(controller.handleSaveProviderApiKey("fred", "unverified-key")).rejects.toThrow(
      "Couldn't verify the FRED key",
    );

    expect(appendCustomMessageEntry).not.toHaveBeenCalled();
    expect(broadcastState).not.toHaveBeenCalled();
  });

  it("rejects model selection in follower mode", async () => {
    const controller = createModelSetupController({
      role: "follower",
      getSession: () => {
        throw new Error("should not read session");
      },
      getSessionManager: () => {
        throw new Error("should not read session manager");
      },
      broadcastState: () => {},
    });

    await expect(controller.handleSelectModel("google", "gemini-2.5-flash")).rejects.toThrow(
      "Read-only follower mode",
    );
  });

  describe("per-session model and thinking level (issue #217)", () => {
    async function setup(options: { busy?: boolean } = {}) {
      const { modelRuntime } = await createTestModelRuntime({
        google: { type: "api_key", key: "test-key" },
        openai: { type: "api_key", key: "test-key" },
      });
      const settingsManager = SettingsManager.inMemory({
        defaultProvider: "google",
        defaultModel: "gemini-2.5-flash",
      });
      const currentManager = SessionManager.inMemory();
      const other = SessionManager.inMemory();
      other.appendModelChange("google", "gemini-2.5-flash");
      const globalSession = {
        modelRuntime,
        model: modelRuntime.getModel("google", "gemini-2.5-flash"),
        thinkingLevel: "off" as const,
        getAvailableThinkingLevels: () => ["off" as const],
        setModel: vi.fn(async () => {}),
        setThinkingLevel: vi.fn(),
        settingsManager,
      };
      const controller = createModelSetupController({
        role: "writer",
        getSession: () => globalSession as never,
        getSessionManager: () => currentManager,
        broadcastState: vi.fn(),
        settingsManager,
        resolveSessionManager: async (sessionId) =>
          sessionId === other.getSessionId() ? other : null,
        hasActiveRun: () => options.busy === true,
      });
      return { controller, globalSession, currentManager, other, settingsManager };
    }

    it("changes the model of the addressed non-current session only", async () => {
      const { controller, globalSession, other, settingsManager } = await setup();

      const target = await controller.handleSelectModel("openai", "gpt-5.5", other.getSessionId());

      expect(target).toMatchObject({ current: false });
      expect(other.buildSessionContext().model).toEqual({ provider: "openai", modelId: "gpt-5.5" });
      expect(globalSession.setModel).not.toHaveBeenCalled();
      // A pick is session-scoped; it never rewrites the saved default.
      expect(settingsManager.getDefaultModel()).toBe("gemini-2.5-flash");
    });

    it("reports the addressed session's own model, not the current session's", async () => {
      const { controller, other } = await setup();
      other.appendModelChange("openai", "gpt-5.5");

      expect(await controller.buildSessionModelState?.(other)).toMatchObject({
        currentModel: "openai/gpt-5.5",
      });
      expect(await controller.buildModelSetupStateForSession?.(other)).toMatchObject({
        requirement: "ready",
        currentModel: "openai/gpt-5.5",
      });
    });

    it("sets the thinking level of the addressed non-current session only", async () => {
      const { controller, globalSession, other } = await setup();
      other.appendModelChange("openai", "gpt-5.5");

      await controller.handleSetThinkingLevel?.("high", other.getSessionId());

      expect(other.buildSessionContext().thinkingLevel).toBe("high");
      expect(globalSession.setThinkingLevel).not.toHaveBeenCalled();
      expect(await controller.buildSessionModelState?.(other)).toMatchObject({
        currentThinkingLevel: "high",
      });
    });

    it("reports the current session's model from the live Pi session", async () => {
      const { controller, currentManager } = await setup();
      const live = {
        currentModel: "google/gemini-2.5-flash",
        currentThinkingLevel: "off",
        availableThinkingLevels: ["off"],
      };

      expect(controller.buildCurrentSessionModelState?.()).toEqual(live);
      expect(await controller.buildSessionModelState?.(currentManager)).toEqual(live);
    });

    it("routes a change addressed to the current session through the live Pi session", async () => {
      const { controller, globalSession, currentManager } = await setup();

      const target = await controller.handleSelectModel(
        "openai",
        "gpt-5.5",
        currentManager.getSessionId(),
      );

      expect(target).toMatchObject({ current: true });
      expect(globalSession.setModel).toHaveBeenCalledOnce();
    });

    it("refuses to change a non-current session while its reply is running", async () => {
      const { controller, other } = await setup({ busy: true });

      await expect(
        controller.handleSelectModel("openai", "gpt-5.5", other.getSessionId()),
      ).rejects.toThrow("finish");
      expect(other.buildSessionContext().model?.modelId).toBe("gemini-2.5-flash");
    });

    it("re-checks that the session is idle after awaiting, right before writing", async () => {
      const state = { busy: false };
      const { modelRuntime } = await createTestModelRuntime({
        google: { type: "api_key", key: "test-key" },
        openai: { type: "api_key", key: "test-key" },
      });
      const settingsManager = SettingsManager.inMemory();
      const other = SessionManager.inMemory();
      other.appendModelChange("google", "gemini-2.5-flash");
      const refresh = modelRuntime.refresh.bind(modelRuntime);
      // A chat run is admitted while the model catalog refreshes.
      modelRuntime.refresh = async (...args: Parameters<typeof refresh>) => {
        await refresh(...args);
        state.busy = true;
      };
      const controller = createModelSetupController({
        role: "writer",
        getSession: () => ({ modelRuntime, setModel: vi.fn(), settingsManager }) as never,
        getSessionManager: () => SessionManager.inMemory(),
        broadcastState: vi.fn(),
        settingsManager,
        resolveSessionManager: async () => other,
        hasActiveRun: () => state.busy,
      });

      await expect(
        controller.handleSelectModel("openai", "gpt-5.5", other.getSessionId()),
      ).rejects.toThrow("finish");
      expect(other.buildSessionContext().model?.modelId).toBe("gemini-2.5-flash");
    });

    it("shows and changes the fallback model of a stored chat whose recorded model is gone", async () => {
      const { modelRuntime } = await createTestModelRuntime({
        xai: { type: "api_key", key: "test-key" },
      });
      const settingsManager = SettingsManager.inMemory();
      const other = SessionManager.inMemory();
      other.appendModelChange("openai", "gpt-5.5");
      const controller = createModelSetupController({
        role: "writer",
        getSession: () => ({ modelRuntime, setModel: vi.fn(), settingsManager }) as never,
        getSessionManager: () => SessionManager.inMemory(),
        broadcastState: vi.fn(),
        settingsManager,
        resolveSessionManager: async () => other,
      });

      expect((await controller.buildSessionModelState?.(other))?.currentModel).toMatch(/^xai\//);
      await controller.handleSetThinkingLevel?.("high", other.getSessionId());
      expect(await controller.buildSessionModelState?.(other)).toMatchObject({
        currentThinkingLevel: "high",
      });
    });

    it("refuses to change the current session's model while its reply is running", async () => {
      const { controller, globalSession, currentManager } = await setup({ busy: true });

      await expect(
        controller.handleSelectModel("openai", "gpt-5.5", currentManager.getSessionId()),
      ).rejects.toThrow("finish");
      await expect(
        controller.handleSetThinkingLevel?.("off", currentManager.getSessionId()),
      ).rejects.toThrow("finish");
      expect(globalSession.setModel).not.toHaveBeenCalled();
      expect(globalSession.setThinkingLevel).not.toHaveBeenCalled();
    });

    it("selects a newly connected provider's model in the addressed session only", async () => {
      const preferred = model("google", "gemini-2.5-flash");
      const setModel = vi.fn(async () => {});
      const settingsManager = SettingsManager.inMemory();
      const currentManager = SessionManager.inMemory();
      const currentEntries = vi.spyOn(currentManager, "appendCustomMessageEntry");
      const other = SessionManager.inMemory();
      const modelRuntime = {
        login: async () => {},
        getAvailableSnapshot: () => [preferred],
        hasConfiguredAuth: () => true,
        getModel: (provider: string, id: string) =>
          provider === "google" && id === "gemini-2.5-flash" ? preferred : undefined,
        refresh: async () => {},
      };
      const broadcastState = vi.fn();
      const controller = createModelSetupController({
        role: "writer",
        getSession: () => ({ modelRuntime, setModel, settingsManager }) as never,
        getSessionManager: () => currentManager,
        broadcastState,
        settingsManager,
        resolveSessionManager: async (sessionId) =>
          sessionId === other.getSessionId() ? other : null,
      });

      const target = await controller.handleSaveModelApiKey(
        "google",
        "gem-key",
        other.getSessionId(),
      );

      expect(target).toMatchObject({ current: false });
      expect(setModel).not.toHaveBeenCalled();
      expect(currentEntries).not.toHaveBeenCalled();
      expect(other.buildSessionContext().model).toEqual({
        provider: "google",
        modelId: "gemini-2.5-flash",
      });
      expect(JSON.stringify(other.getEntries())).toContain("opencandle-model-setup");
      // The server's current session did not change, so its state is not
      // rebroadcast (that would switch a browser's Settings context to it).
      expect(broadcastState).not.toHaveBeenCalled();
    });

    it("still reports the addressed stored session when a key save finds it busy", async () => {
      const preferred = model("google", "gemini-2.5-flash");
      const setModel = vi.fn(async () => {});
      const broadcastState = vi.fn();
      const other = SessionManager.inMemory();
      other.appendSessionInfo("Rate check");
      const controller = createModelSetupController({
        role: "writer",
        getSession: () =>
          ({
            modelRuntime: {
              login: async () => {},
              getAvailableSnapshot: () => [preferred],
              hasConfiguredAuth: () => true,
              getModel: () => preferred,
              refresh: async () => {},
            },
            setModel,
            settingsManager: SettingsManager.inMemory(),
          }) as never,
        getSessionManager: () => SessionManager.inMemory(),
        broadcastState,
        settingsManager: SettingsManager.inMemory(),
        resolveSessionManager: async () => other,
        hasActiveRun: () => true,
      });

      const target = await controller.handleSaveModelApiKey(
        "google",
        "gem-key",
        other.getSessionId(),
      );

      // The HTTP response must bootstrap the chat on screen, not the current one,
      // and say which chat kept its model and why (issue #386): the user may
      // be on Settings, not in the chat.
      expect(target).toEqual({
        current: false,
        sessionManager: other,
        notice:
          'Saved the Google Gemini key. The chat "Rate check" keeps its model while its reply runs; pick google/gemini-2.5-flash there when it finishes.',
      });
      expect(other.buildSessionContext().model).toBeNull();
      expect(broadcastState).not.toHaveBeenCalled();
    });

    it("says why a saved key left the server's current chat on its model while it replies", async () => {
      const preferred = model("google", "gemini-2.5-flash");
      const setModel = vi.fn(async () => {});
      const current = SessionManager.inMemory();
      const controller = createModelSetupController({
        role: "writer",
        getSession: () =>
          ({
            modelRuntime: {
              login: async () => {},
              getAvailableSnapshot: () => [preferred],
              hasConfiguredAuth: () => true,
              getModel: () => preferred,
              refresh: async () => {},
            },
            setModel,
            settingsManager: SettingsManager.inMemory(),
          }) as never,
        getSessionManager: () => current,
        broadcastState: vi.fn(),
        settingsManager: SettingsManager.inMemory(),
        hasActiveRun: (id) => id === current.getSessionId(),
      });

      const target = await controller.handleSaveModelApiKey("google", "gem-key");

      expect(target).toEqual({
        current: true,
        notice:
          "Saved the Google Gemini key. The open chat keeps its model while its reply runs; pick google/gemini-2.5-flash there when it finishes.",
      });
      expect(setModel).not.toHaveBeenCalled();
    });

    it("rejects a model without a configured key for a non-current session", async () => {
      const { controller, other } = await setup();

      await expect(
        controller.handleSelectModel("anthropic", "claude-haiku-4-5", other.getSessionId()),
      ).rejects.toThrow("No API key");
    });
  });

  // A stored chat's transcript is a file other writers share: this server's
  // runs and tool invokes, other GUI servers, and the TUI. A model or
  // thinking change must write it as the only writer, or one of the writes
  // ends up on an abandoned branch (#343).
  describe("stored chat transcript ownership (#343)", () => {
    const dirs: string[] = [];
    const otherPid = process.ppid;

    afterEach(() => {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    async function storedChatSetup(options: { hasActiveRun?: (id: string) => boolean } = {}) {
      const root = mkdtempSync(join(tmpdir(), "opencandle-stored-model-change-"));
      dirs.push(root);
      const cwd = join(root, "cwd");
      const sessionDir = join(root, "sessions");
      const stored = SessionManager.create(cwd, sessionDir);
      stored.appendModelChange("google", "gemini-2.5-flash");
      stored.appendMessage({ role: "user", content: "Earlier question", timestamp: Date.now() });
      stored.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "Earlier answer" }],
        api: "openai-completions",
        provider: "google",
        model: "gemini-2.5-flash",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      });
      const file = String(stored.getSessionFile());
      const sessionId = stored.getSessionId();
      const { modelRuntime } = await createTestModelRuntime({
        google: { type: "api_key", key: "test-key" },
        openai: { type: "api_key", key: "test-key" },
      });
      const settingsManager = SettingsManager.inMemory();
      const hooks: { onResolve?: (opened: SessionManager) => void } = {};
      const controller = createModelSetupController({
        role: "writer",
        getSession: () => ({ modelRuntime, setModel: vi.fn(), settingsManager }) as never,
        getSessionManager: () => SessionManager.inMemory(),
        broadcastState: vi.fn(),
        settingsManager,
        // Like the server: each request opens the chat from disk.
        resolveSessionManager: async (id) => {
          if (id !== sessionId) return null;
          const opened = SessionManager.open(file, sessionDir, cwd);
          hooks.onResolve?.(opened);
          return opened;
        },
        hasActiveRun: options.hasActiveRun,
      });
      const reopen = () => SessionManager.open(file, sessionDir, cwd);
      return { controller, file, sessionId, reopen, hooks };
    }

    it("changes an idle stored chat's model and thinking level on disk and frees its lock", async () => {
      const { controller, file, sessionId, reopen } = await storedChatSetup();

      await controller.handleSelectModel("openai", "gpt-5.5", sessionId);
      await controller.handleSetThinkingLevel?.("high", sessionId);

      const onDisk = reopen().buildSessionContext();
      expect(onDisk.model).toEqual({ provider: "openai", modelId: "gpt-5.5" });
      expect(onDisk.thinkingLevel).toBe("high");
      expect(readWriterLock(file)).toBeNull();
    });

    it("holds the chat's writer lock while it writes the change", async () => {
      const { controller, file, sessionId, hooks } = await storedChatSetup();
      const lockOwnersDuringWrite: Array<number | undefined> = [];
      hooks.onResolve = (opened) => {
        const append = opened.appendModelChange.bind(opened);
        opened.appendModelChange = (provider, modelId) => {
          lockOwnersDuringWrite.push(readWriterLock(file)?.pid);
          return append(provider, modelId);
        };
      };

      await controller.handleSelectModel("openai", "gpt-5.5", sessionId);

      expect(lockOwnersDuringWrite).toEqual([process.pid]);
      expect(readWriterLock(file)).toBeNull();
    });

    it("refuses while another process holds the chat, and leaves that process's lock alone", async () => {
      const { controller, file, sessionId, reopen } = await storedChatSetup();
      await acquireWriterLock(file, "tui", { pid: otherPid, ownerId: `${otherPid}:other` });

      const change = controller.handleSelectModel("openai", "gpt-5.5", sessionId);
      await expect(change).rejects.toThrow("open in another OpenCandle window");
      await expect(change).rejects.not.toThrow("reply");
      await expect(controller.handleSetThinkingLevel?.("high", sessionId)).rejects.toThrow(
        "open in another OpenCandle window",
      );

      expect(reopen().buildSessionContext().model?.modelId).toBe("gemini-2.5-flash");
      expect(readWriterLock(file)?.pid).toBe(otherPid);
    });

    it("refuses while a tool invoke in this process holds the chat", async () => {
      const { controller, file, sessionId, reopen } = await storedChatSetup();
      await acquireWriterLock(file, "gui");

      await expect(controller.handleSelectModel("openai", "gpt-5.5", sessionId)).rejects.toThrow(
        "open in another OpenCandle window",
      );

      expect(reopen().buildSessionContext().model?.modelId).toBe("gemini-2.5-flash");
      expect(readWriterLock(file)?.pid).toBe(process.pid);
      releaseWriterLock(file);
    });

    it("refuses while a run is admitted in this process, and frees the lock", async () => {
      const { controller, file, sessionId, reopen } = await storedChatSetup({
        hasActiveRun: (id) => id === sessionId,
      });

      await expect(controller.handleSelectModel("openai", "gpt-5.5", sessionId)).rejects.toThrow(
        "Wait for this chat's reply to finish",
      );

      expect(reopen().buildSessionContext().model?.modelId).toBe("gemini-2.5-flash");
      expect(readWriterLock(file)).toBeNull();
    });

    it("refuses when another writer appended after the change read the chat", async () => {
      const { controller, file, sessionId, reopen, hooks } = await storedChatSetup();
      hooks.onResolve = () => {
        // Another writer appends between this change's read and its write.
        SessionManager.open(file).appendCustomEntry("other-writer", { note: "appended" });
      };

      const change = controller.handleSelectModel("openai", "gpt-5.5", sessionId);
      // No reply is running, so the message must not say one is (issue #386).
      await expect(change).rejects.toThrow("This chat changed while its model was being changed");
      await expect(change).rejects.not.toThrow("reply");

      const onDisk = reopen();
      expect(onDisk.buildSessionContext().model?.modelId).toBe("gemini-2.5-flash");
      expect(onDisk.getBranch()).toHaveLength(onDisk.getEntries().length);
      expect(readWriterLock(file)).toBeNull();
    });

    it("writes the key-save note inside the chat's writer lock", async () => {
      const { controller, file, sessionId, hooks } = await storedChatSetup();
      const lockOwnersDuringNote: Array<number | undefined> = [];
      hooks.onResolve = (opened) => {
        const append = opened.appendCustomMessageEntry.bind(opened);
        opened.appendCustomMessageEntry = (...args: Parameters<typeof append>) => {
          lockOwnersDuringNote.push(readWriterLock(file)?.pid);
          return append(...args);
        };
      };

      await controller.handleSaveModelApiKey("openai", "sk-test", sessionId);

      expect(lockOwnersDuringNote).toEqual([process.pid]);
      expect(readWriterLock(file)).toBeNull();
    });

    // Issue #386: a crashed process leaves a lock that the first change waits
    // out. A second pick in that wait is the user's latest choice: it waits its
    // turn and wins, instead of being refused as if a reply were running.
    it("applies a pick made while an earlier one waits out a crashed process's lock", async () => {
      const { controller, file, sessionId, reopen } = await storedChatSetup();
      const deadPid = spawnSync(process.execPath, ["-e", ""]).pid as number;
      await acquireWriterLock(file, "gui", { pid: deadPid, ownerId: `${deadPid}:crashed` });
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      try {
        const first = controller.handleSelectModel("openai", "gpt-5.5", sessionId);
        const firstSettled = Promise.allSettled([first]);
        // The user picks again while the first change is still waiting.
        await vi.advanceTimersByTimeAsync(5_000);
        const second = controller.handleSelectModel("google", "gemini-2.5-flash-lite", sessionId);
        const settled = Promise.all([firstSettled, Promise.allSettled([second])]).then((all) =>
          all.flat(),
        );
        // The lock wait alternates a fake timer with real lock-file I/O, so
        // each step also yields to the event loop: a fixed number of timer
        // advances can end before a slow read has scheduled the next timer,
        // and the picks then never settle.
        let done = false;
        void settled.finally(() => {
          done = true;
        });
        for (let waited = 0; !done && waited < 600_000; waited += 1_000) {
          await vi.advanceTimersByTimeAsync(1_000);
          await new Promise((resolve) => setImmediate(resolve));
        }

        expect((await settled).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
      } finally {
        vi.useRealTimers();
      }

      expect(reopen().buildSessionContext().model).toEqual({
        provider: "google",
        modelId: "gemini-2.5-flash-lite",
      });
      expect(readWriterLock(file)).toBeNull();
    }, 30_000);

    // Issue #386: a saved key that cannot change a held or moved chat's model
    // says why, instead of leaving the chat's model unchanged with no message.
    it("says why a saved key left a held chat's model alone", async () => {
      const { controller, file, sessionId, reopen } = await storedChatSetup();
      await acquireWriterLock(file, "tui", { pid: otherPid, ownerId: `${otherPid}:other` });

      const target = await controller.handleSaveModelApiKey("openai", "sk-test", sessionId);

      expect(target.notice).toMatch(
        /^Saved the OpenAI key\. The open chat keeps its model while another OpenCandle window or a running tool has it open; pick openai\/.+ there after closing it\.$/,
      );
      expect(reopen().buildSessionContext().model?.modelId).toBe("gemini-2.5-flash");
      expect(readWriterLock(file)?.pid).toBe(otherPid);
    });

    it("says why a saved key left a chat that changed under it alone", async () => {
      const { controller, file, sessionId, reopen, hooks } = await storedChatSetup();
      hooks.onResolve = () => {
        SessionManager.open(file).appendCustomEntry("other-writer", { note: "appended" });
      };

      const target = await controller.handleSaveModelApiKey("openai", "sk-test", sessionId);

      expect(target.notice).toMatch(
        /^Saved the OpenAI key\. The open chat changed while its model was being changed, so it keeps its model; pick openai\/.+ there to use it\.$/,
      );
      expect(reopen().buildSessionContext().model?.modelId).toBe("gemini-2.5-flash");
    });

    it("still applies a queued pick after the change before it failed", async () => {
      const { controller, file, sessionId, reopen, hooks } = await storedChatSetup();
      let opens = 0;
      hooks.onResolve = (opened) => {
        opens += 1;
        if (opens === 1) {
          opened.appendModelChange = () => {
            throw new Error("disk full");
          };
        }
      };

      const first = controller.handleSelectModel("openai", "gpt-5.5", sessionId);
      const second = controller.handleSelectModel("google", "gemini-2.5-flash-lite", sessionId);

      await expect(first).rejects.toThrow("disk full");
      await expect(second).resolves.toMatchObject({ current: false });
      expect(reopen().buildSessionContext().model?.modelId).toBe("gemini-2.5-flash-lite");
      expect(readWriterLock(file)).toBeNull();
    });

    it("frees the chat's lock when the write throws", async () => {
      const { controller, file, sessionId, hooks } = await storedChatSetup();
      hooks.onResolve = (opened) => {
        opened.appendModelChange = () => {
          throw new Error("disk full");
        };
      };

      await expect(controller.handleSelectModel("openai", "gpt-5.5", sessionId)).rejects.toThrow(
        "disk full",
      );

      expect(readWriterLock(file)).toBeNull();
    });
  });
});
