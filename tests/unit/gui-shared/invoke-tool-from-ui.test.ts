import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invokeToolFromUi } from "../../../gui/shared/invoke-tool-from-ui.js";
import { resetConfigCache } from "../../../src/config.js";
import { leaksKey, thrownSecretForms } from "../../helpers/thrown-secret-forms.js";

describe("invokeToolFromUi secret redaction", () => {
  // Fake key; "123456" is one of its 6-character runs.
  const FAKE_FINNHUB_KEY = "ZZTESTKEY123456WXYZ";
  const params = Type.Object({});

  function sessionRecording(messages: Message[]): SessionManager {
    return {
      getSessionId: () => "session-1",
      appendMessage(message: Message) {
        messages.push(message);
      },
    } as unknown as SessionManager;
  }

  function fakeTool(execute: () => Promise<unknown>): AgentTool<typeof params> {
    return {
      name: "fake_tool",
      label: "Fake Tool",
      description: "test",
      parameters: params,
      execute: execute as never,
    };
  }

  beforeEach(() => {
    vi.stubEnv("FINNHUB_API_KEY", FAKE_FINNHUB_KEY);
    resetConfigCache();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfigCache();
  });

  it("keeps a configured key out of the session when a UI-run tool throws", async () => {
    const messages: Message[] = [];
    const outcome = await invokeToolFromUi(
      sessionRecording(messages),
      fakeTool(async () => {
        throw new Error(`fetch failed: https://finnhub.io/api/v1/quote?token=${FAKE_FINNHUB_KEY}`);
      }),
      {},
    );

    expect(outcome.isError).toBe(true);
    expect(JSON.stringify(messages)).not.toContain("123456");
    expect(JSON.stringify(outcome)).not.toContain("123456");
  });

  it.each(thrownSecretForms(FAKE_FINNHUB_KEY).map((form) => [form.name, form] as const))(
    "keeps a configured key out of the session when a UI-run tool throws %s",
    async (_name, form) => {
      const messages: Message[] = [];
      const outcome = await invokeToolFromUi(
        sessionRecording(messages),
        fakeTool(form.execute),
        {},
      );

      expect(outcome.isError).toBe(true);
      expect(leaksKey(messages, FAKE_FINNHUB_KEY)).toBe(false);
      expect(leaksKey(outcome, FAKE_FINNHUB_KEY)).toBe(false);
    },
  );

  it("keeps a configured key out of the session when a UI-run tool returns it", async () => {
    const messages: Message[] = [];
    await invokeToolFromUi(
      sessionRecording(messages),
      fakeTool(async () => ({
        content: [{ type: "text", text: `request with key ${FAKE_FINNHUB_KEY} failed` }],
        details: { note: `token ${FAKE_FINNHUB_KEY}` },
      })),
      {},
    );

    expect(JSON.stringify(messages)).not.toContain(FAKE_FINNHUB_KEY);
  });

  it("keeps a configured key out of the session and result when details hold an Error", async () => {
    const messages: Message[] = [];
    const outcome = await invokeToolFromUi(
      sessionRecording(messages),
      fakeTool(async () => ({
        content: [{ type: "text", text: "ok" }],
        details: { error: new Error(`Finnhub rejected key ${FAKE_FINNHUB_KEY}`) },
      })),
      {},
    );

    const error = (outcome.result.details as { error: { message?: unknown } }).error;
    expect(String(error.message)).toContain("Finnhub rejected key [REDACTED]");
    expect(JSON.stringify(messages)).toContain("Finnhub rejected key [REDACTED]");
    expect(JSON.stringify(messages)).not.toContain(FAKE_FINNHUB_KEY);
  });
});
