import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "@sinclair/typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../../src/config.js";
import { httpGet } from "../../../src/infra/http-client.js";
import { getStateDbPath } from "../../../src/infra/opencandle-paths.js";
import { setDefault } from "../../../src/memory/tool-defaults.js";
import {
  agentToolToPiTool,
  getOpenCandleToolDefinitions,
  READ_ONLY_TOOL_NAMES,
} from "../../../src/pi/tool-adapter.js";
import { getAllTools } from "../../../src/tools/index.js";
import { leaksKey, thrownSecretForms } from "../../helpers/thrown-secret-forms.js";

describe("tool adapter", () => {
  it("maps an OpenCandle tool to a Pi tool with the same public shape", async () => {
    const execute = vi.fn().mockResolvedValue({
      content: [{ type: "text", text: "ok" }],
      details: { symbol: "MSFT" },
    });
    const source = {
      name: "fake_tool",
      label: "Fake Tool",
      description: "A fake tool for adapter tests",
      parameters: Type.Object({
        symbol: Type.String(),
      }),
      execute,
    };

    const adapted = agentToolToPiTool(source);
    const ctx = {} as never;
    const result = await adapted.execute("tool-1", { symbol: "MSFT" }, undefined, undefined, ctx);

    expect(execute).toHaveBeenCalledWith("tool-1", { symbol: "MSFT" }, undefined, undefined, ctx);
    expect(adapted.name).toBe(source.name);
    expect(adapted.label).toBe(source.label);
    expect(adapted.description).toBe(source.description);
    expect(adapted.parameters).toBe(source.parameters);
    expect(adapted.promptSnippet).toContain(source.name);
    expect(result.content[0].type).toBe("text");
  });

  it("exposes every OpenCandle tool as a Pi tool definition", () => {
    const sourceNames = getAllTools()
      .map((tool) => tool.name)
      .sort();
    const adaptedNames = getOpenCandleToolDefinitions()
      .map((tool) => tool.name)
      .sort();

    expect(adaptedNames).toEqual(sourceNames);
  });

  it("strips tool metadata defaults before wrapping tool params", async () => {
    vi.resetModules();
    const defaultsPassedToWrapper: Array<Record<string, unknown>> = [];
    const fakeTool = {
      name: "fake_tool",
      label: "Fake Tool",
      description: "Fake tool",
      parameters: Type.Object({ symbol: Type.String() }),
      execute: vi.fn(),
    };

    vi.doMock("../../../src/tools/index.js", () => ({
      getAllTools: () => [fakeTool],
    }));
    vi.doMock("../../../src/memory/tool-defaults.js", () => ({
      getDefaults: () => ({ __enabled: true, symbol: "NVDA" }),
    }));
    vi.doMock("../../../src/runtime/tool-defaults-wrapper.js", () => ({
      wrapWithDefaults: (tool: typeof fakeTool, defaults: Record<string, unknown>) => {
        defaultsPassedToWrapper.push(defaults);
        return tool;
      },
    }));

    const { getOpenCandleToolDefinitions: getDefinitions } = await import(
      "../../../src/pi/tool-adapter.js"
    );

    expect(getDefinitions().map((tool) => tool.name)).toEqual(["fake_tool"]);
    expect(defaultsPassedToWrapper).toEqual([{ symbol: "NVDA" }]);

    vi.doUnmock("../../../src/tools/index.js");
    vi.doUnmock("../../../src/memory/tool-defaults.js");
    vi.doUnmock("../../../src/runtime/tool-defaults-wrapper.js");
    vi.resetModules();
  });

  it("fails visibly instead of re-enabling disabled tools when their settings are unreadable", () => {
    const home = mkdtempSync(join(tmpdir(), "opencandle-tool-adapter-"));
    vi.stubEnv("OPENCANDLE_HOME", home);
    try {
      setDefault("get_fear_greed", "__enabled", false);
      expect(getOpenCandleToolDefinitions().map((tool) => tool.name)).not.toContain(
        "get_fear_greed",
      );

      for (const file of readdirSync(home)) rmSync(join(home, file), { recursive: true });
      writeFileSync(getStateDbPath(), "not a database ".repeat(400));

      expect(() => getOpenCandleToolDefinitions()).toThrow(/which tools are disabled/);
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  describe("Stop while a tool is executing", () => {
    const originalFetch = globalThis.fetch;
    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    function toolWith(
      execute: (...args: unknown[]) => Promise<unknown>,
      options: { abandonOnAbort?: boolean } = { abandonOnAbort: true },
    ) {
      return agentToolToPiTool(
        {
          name: "slow_tool",
          label: "Slow Tool",
          description: "A tool that may ignore its abort signal",
          parameters: Type.Object({}),
          execute,
        } as never,
        options,
      );
    }

    it("settles promptly as aborted when the tool ignores the run's abort signal", async () => {
      const adapted = toolWith(() => new Promise(() => {}));
      const controller = new AbortController();
      const run = adapted.execute("tool-1", {}, controller.signal, undefined, {} as never);
      const settled = run.then(
        () => "resolved",
        (error: Error) => error.message,
      );
      controller.abort();
      const outcome = await Promise.race([
        settled,
        new Promise((resolve) => setTimeout(() => resolve("still running"), 2_000)),
      ]);
      expect(outcome).toMatch(/aborted/i);
    });

    it("runs a read-only tool normally when no abort signal is supplied", async () => {
      const adapted = toolWith(async () => ({
        content: [{ type: "text", text: "ok" }],
        details: {},
      }));
      await expect(
        adapted.execute("tool-1", {}, undefined, undefined, {} as never),
      ).resolves.toMatchObject({ content: [{ type: "text", text: "ok" }] });
    });

    it("surfaces a read-only tool's own failure", async () => {
      const controller = new AbortController();
      const adapted = toolWith(async () => {
        throw new Error("Quote unavailable.");
      });
      await expect(
        adapted.execute("tool-1", {}, controller.signal, undefined, {} as never),
      ).rejects.toThrow("Quote unavailable.");
    });

    it("does not start a tool whose run was already stopped", async () => {
      const execute = vi.fn(async () => ({ content: [], details: {} }));
      const controller = new AbortController();
      controller.abort();
      await expect(
        toolWith(execute).execute("tool-1", {}, controller.signal, undefined, {} as never),
      ).rejects.toThrow(/aborted/i);
      expect(execute).not.toHaveBeenCalled();
    });

    it("keeps the result of a tool that settles cooperatively on abort", async () => {
      const adapted = toolWith(
        (_id, _params, signal) =>
          new Promise((resolve) => {
            (signal as AbortSignal).addEventListener("abort", () =>
              resolve({ content: [{ type: "text", text: "User cancelled" }], details: {} }),
            );
          }),
      );
      const controller = new AbortController();
      const run = adapted.execute("tool-1", {}, controller.signal, undefined, {} as never);
      controller.abort();
      await expect(run).resolves.toMatchObject({
        content: [{ type: "text", text: "User cancelled" }],
      });
    });

    it("aborts the provider fetch the tool has in flight", async () => {
      let fetchSignal: AbortSignal | undefined;
      globalThis.fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
        fetchSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("This operation was aborted", "AbortError")),
          );
        });
      }) as typeof fetch;
      const adapted = toolWith(() => httpGet("https://api.example.com/slow"));
      const controller = new AbortController();
      const run = adapted.execute("tool-1", {}, controller.signal, undefined, {} as never);
      run.catch(() => {});
      await vi.waitFor(() => expect(fetchSignal).toBeDefined());
      expect(fetchSignal?.aborted).toBe(false);
      controller.abort();
      await expect(run).rejects.toThrow(/aborted/i);
      expect(fetchSignal?.aborted).toBe(true);
      // An aborted run is never retried.
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it("waits for a stateful tool to finish instead of abandoning it mid-write", async () => {
      let finish!: () => void;
      const adapted = toolWith(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ content: [{ type: "text", text: "saved" }], details: {} });
          }),
        {},
      );
      const controller = new AbortController();
      const run = adapted.execute("tool-1", {}, controller.signal, undefined, {} as never);
      controller.abort();
      const early = await Promise.race([
        run.then(
          () => "settled",
          () => "settled",
        ),
        new Promise((resolve) => setTimeout(() => resolve("still running"), 500)),
      ]);
      expect(early).toBe("still running");
      finish();
      await expect(run).resolves.toMatchObject({ content: [{ type: "text", text: "saved" }] });
    });

    it("abandons only read-only data tools on Stop, never tools that change saved state", () => {
      for (const name of ["get_stock_quote", "get_option_chain", "compute_dcf", "search_web"]) {
        expect(READ_ONLY_TOOL_NAMES.has(name)).toBe(true);
      }
      for (const name of [
        "manage_watchlist",
        "track_portfolio",
        "manage_alerts",
        "daily_watchlist_report",
        "manage_notifications",
        "ask_user",
        "get_web_sentiment",
      ]) {
        expect(READ_ONLY_TOOL_NAMES.has(name)).toBe(false);
      }
      const registered = new Set(getAllTools().map((tool) => tool.name));
      for (const name of READ_ONLY_TOOL_NAMES) expect(registered.has(name)).toBe(true);
    });
  });
});

describe("provider status lines (#373)", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("sends a rate-limit wait to the tool's update callback, for the TUI and GUI tool card", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: { get: (name: string) => (name === "retry-after" ? "0" : null) },
        text: async () => "",
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) });
    const adapted = agentToolToPiTool({
      name: "throttled_tool",
      label: "Throttled Tool",
      description: "Fetches from a provider that throttles once",
      parameters: Type.Object({}),
      execute: async () => {
        await httpGet("https://api.example.com/data", {
          providerName: "Example",
          maxRetryAfterMs: 1,
        });
        return { content: [{ type: "text", text: "done" }], details: {} };
      },
    } as never);
    const onUpdate = vi.fn();

    await adapted.execute("tool-1", {}, undefined, onUpdate, {} as never);

    expect(onUpdate).toHaveBeenCalledWith({
      content: [{ type: "text", text: "Example rate limit: retrying in 1s" }],
      details: undefined,
    });
  });
});

describe("tool output secret redaction", () => {
  // Fake key; "123456" is one of its 6-character runs.
  const FAKE_FINNHUB_KEY = "ZZTESTKEY123456WXYZ";

  function toolReturning(execute: () => Promise<unknown>) {
    return agentToolToPiTool({
      name: "fake_tool",
      label: "Fake Tool",
      description: "A fake tool for redaction tests",
      parameters: Type.Object({}),
      execute: execute as never,
    });
  }

  beforeEach(() => {
    vi.stubEnv("FINNHUB_API_KEY", FAKE_FINNHUB_KEY);
    resetConfigCache();
  });

  afterEach(() => {
    resetConfigCache();
  });

  it("strips a configured key from a thrown provider error", async () => {
    const tool = toolReturning(() =>
      Promise.reject(
        new Error(
          `Failed to parse URL from https://finnhub.io/api/v1/company-news?symbol=AAPL&token=${FAKE_FINNHUB_KEY}`,
        ),
      ),
    );

    const error = await tool.execute("call-1", {}, undefined, undefined, {} as never).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("https://finnhub.io/api/v1/company-news");
    expect((error as Error).message).not.toContain("ZZTESTKEY");
    expect((error as Error).stack ?? "").not.toContain("ZZTESTKEY");
  });

  it("strips a configured CoinGecko demo key too (#373)", async () => {
    vi.stubEnv("COINGECKO_DEMO_API_KEY", "CG-TESTDEMOKEY98765");
    resetConfigCache();
    const tool = toolReturning(() =>
      Promise.reject(new Error("CoinGecko rejected x-cg-demo-api-key CG-TESTDEMOKEY98765")),
    );

    const error = await tool.execute("call-1", {}, undefined, undefined, {} as never).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect((error as Error).message).toContain("CoinGecko rejected");
    expect((error as Error).message).not.toContain("TESTDEMOKEY");
  });

  it.each(thrownSecretForms(FAKE_FINNHUB_KEY).map((form) => [form.name, form] as const))(
    "strips a configured key from %s",
    async (_name, form) => {
      const thrown = await toolReturning(form.execute)
        .execute("call-8", {}, undefined, undefined, {} as never)
        .then(
          () => undefined,
          (reason: unknown) => reason,
        );

      expect(thrown).toBeDefined();
      expect(leaksKey(thrown, FAKE_FINNHUB_KEY)).toBe(false);
      form.check(thrown);
    },
  );

  it("strips a configured key from tool content and details", async () => {
    const tool = toolReturning(() =>
      Promise.resolve({
        content: [{ type: "text", text: `Finnhub: request with key ${FAKE_FINNHUB_KEY} failed` }],
        details: { warnings: [`Finnhub token=${FAKE_FINNHUB_KEY}`], count: 3 },
      }),
    );

    const result = await tool.execute("call-2", {}, undefined, undefined, {} as never);

    expect(JSON.stringify(result)).not.toContain(FAKE_FINNHUB_KEY);
    expect(result.content[0]).toMatchObject({ type: "text" });
    expect((result.details as { count: number }).count).toBe(3);
  });

  it("leaves market data that shares a short run with a key unchanged", async () => {
    const output = {
      content: [{ type: "text", text: "Volume: 123456 shares" }],
      details: { volume: "123456", closes: [101.5, 102.25] },
    };
    const tool = toolReturning(() => Promise.resolve(output));

    const result = await tool.execute("call-3", {}, undefined, undefined, {} as never);

    expect(result).toEqual(output);
  });

  it("strips a configured key from partial results a tool streams through onUpdate", async () => {
    const tool = agentToolToPiTool({
      name: "fake_tool",
      label: "Fake Tool",
      description: "A fake tool for redaction tests",
      parameters: Type.Object({}),
      execute: (async (
        _id: string,
        _params: unknown,
        _signal: unknown,
        onUpdate?: (partial: unknown) => void,
      ) => {
        onUpdate?.({
          content: [{ type: "text", text: `partial from key ${FAKE_FINNHUB_KEY}` }],
          details: { progress: `token=${FAKE_FINNHUB_KEY}` },
        });
        return { content: [{ type: "text", text: "done" }], details: {} };
      }) as never,
    });
    const updates: unknown[] = [];

    await tool.execute("call-6", {}, undefined, (partial) => updates.push(partial), {} as never);

    expect(updates).toHaveLength(1);
    expect(JSON.stringify(updates)).toContain("partial from key [REDACTED]");
    expect(JSON.stringify(updates)).not.toContain(FAKE_FINNHUB_KEY);
  });

  it("strips a configured key from an Error returned in details", async () => {
    const tool = toolReturning(() =>
      Promise.resolve({
        content: [{ type: "text", text: "ok" }],
        details: { error: new Error(`Finnhub rejected key ${FAKE_FINNHUB_KEY}`) },
      }),
    );

    const result = await tool.execute("call-7", {}, undefined, undefined, {} as never);
    const error = (result.details as { error: { message?: unknown } }).error;

    expect(String(error.message)).toContain("Finnhub rejected key");
    expect(String(error.message)).not.toContain("ZZTESTKEY");
    expect(JSON.stringify(result)).not.toContain("ZZTESTKEY");
  });

  it("keeps Dates in details as they are", async () => {
    const asOf = new Date("2026-12-08T21:00:00Z");
    const tool = toolReturning(() =>
      Promise.resolve({ content: [{ type: "text", text: "ok" }], details: { asOf } }),
    );

    const result = await tool.execute("call-4", {}, undefined, undefined, {} as never);

    expect((result.details as { asOf: Date }).asOf).toBe(asOf);
  });

  it("rethrows a thrown non-Error value unchanged", async () => {
    const tool = toolReturning(() => Promise.reject("provider unavailable"));

    await expect(tool.execute("call-5", {}, undefined, undefined, {} as never)).rejects.toBe(
      "provider unavailable",
    );
  });
});
