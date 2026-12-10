import { once } from "node:events";
import { createServer } from "node:http";
import { type AssistantMessage, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  type AgentSessionEvent,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpenCandleSession } from "../../../src/pi/session.js";

type Part =
  | { text: string; thought?: boolean }
  | { functionCall: { name: string; args: Record<string, string> } };
const tool: Part[] = [
  {
    functionCall: {
      name: "ask_user",
      args: { question: "Would you like an example?", question_type: "confirm" },
    },
  },
];
const answer: Part[] = [{ text: "Investments can lose value." }];
const followUp: Part[] = [{ text: "Bonds can lose value too." }];
// Long enough that compaction summarizes it and keeps the latest question.
const longAnswer: Part[] = [{ text: "Investments can lose value. ".repeat(20).trim() }];
// A silent context overflow: the provider accepts a prompt larger than the
// model's 8192-token window and ends with an ordinary STOP.
type Reply = Part[] | { parts: Part[]; promptTokens: number };
const overflow = (parts: Part[] = []): Reply => ({ parts, promptTokens: 9000 });

async function runLocalSession(
  replies: Reply[],
  options: {
    enabled?: boolean;
    abort?: "backoff" | "active";
    summary?: boolean;
    compaction?: boolean;
    prompts?: string[];
  } = {},
) {
  const requests: Record<string, unknown>[] = [];
  const summaryBodies: string[] = [];
  const events: AgentSessionEvent[] = [];
  let cancelActiveRequest: (() => Promise<void>) | undefined;
  let activeRequestCancelled = false;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    const compactionSummary = body.includes("context summarization assistant");
    if (compactionSummary) summaryBodies.push(body);
    const ancillary =
      compactionSummary ||
      body.includes("routing agent") ||
      body.includes("Write a 4-8 word title");
    const reply = ancillary ? undefined : replies[Math.min(requests.length, replies.length - 1)];
    const responseParts = body.includes("routing agent")
      ? [
          {
            text: JSON.stringify({
              routeKind: "agent_task",
              entities: { symbols: [] },
              slots: {},
              preference_updates: [],
              missing_required: [],
              tool_bundles: ["clarification"],
              diagnostics: [],
              reasoning: "Educational question.",
            }),
          },
        ]
      : compactionSummary
        ? [{ text: "## Goal\nThe user asked about investment uncertainty." }]
        : ancillary
          ? [{ text: "Investment uncertainty" }]
          : Array.isArray(reply)
            ? reply
            : (reply?.parts ?? []);
    const promptTokens = reply && !Array.isArray(reply) ? reply.promptTokens : 12;
    if (!ancillary) requests.push(request);
    if (!ancillary && options.abort === "active" && requests.length === 2) {
      res.once("close", () => {
        activeRequestCancelled = true;
      });
      void cancelActiveRequest?.();
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: responseParts }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: promptTokens, candidatesTokenCount: responseParts.length, totalTokenCount: promptTokens + responseParts.length } })}\n\n`,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Local server did not bind");
  const baseUrl = `http://127.0.0.1:${address.port}/v1beta`;
  const fetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(baseUrl)) throw new Error("Nonlocal fetch blocked by regression test");
    return fetch(input, init);
  });
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
  });
  runtime.registerProvider("google", {
    api: "google-generative-ai",
    baseUrl,
    apiKey: "synthetic-local-only",
    models: [
      {
        id: "gemini-2.5-flash",
        name: "Local Gemini SSE",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 8192,
        maxTokens: 1024,
      },
    ],
  });
  await runtime.refresh({ allowNetwork: false });
  const manager = SessionManager.inMemory();
  const askUser = vi.fn(async () => ({ answer: "yes", cancelled: false }));
  const created = await createOpenCandleSession({
    modelRuntime: runtime,
    sessionManager: manager,
    settingsManager: SettingsManager.inMemory({
      defaultProvider: "google",
      defaultModel: "gemini-2.5-flash",
      retry: {
        enabled: options.enabled ?? true,
        maxRetries: 2,
        baseDelayMs: options.abort ? 200 : 1,
        maxAgentDelayMs: 200,
      },
      // When compaction runs, keep the latest question out of the summary, as
      // Pi's default keeps the recent turns.
      compaction: {
        enabled: options.compaction ?? false,
        keepRecentTokens: options.compaction ? 20 : 1,
        reserveTokens: 128,
      },
    }),
    askUserHandler: askUser,
    useInlineExtension: !options.summary,
  });
  try {
    cancelActiveRequest = () => created.session.abort();
    created.session.subscribe((event) => {
      events.push(structuredClone(event));
      if (options.abort === "backoff" && event.type === "auto_retry_start")
        setTimeout(() => void created.session.abort(), 10);
    });
    for (const prompt of options.prompts ?? ["Explain investment uncertainty."]) {
      await created.session.prompt(prompt);
      await created.waitForSettled();
    }
    expect(created.session.isIdle).toBe(true);
    if (options.abort === "backoff") await new Promise((resolve) => setTimeout(resolve, 250));
    if (options.abort === "active") {
      await vi.waitFor(() => expect(activeRequestCancelled).toBe(true));
    }
    let summaryAuthCalls: number | undefined;
    let summaryRequests: number | undefined;
    if (options.summary) {
      await created.session.prompt("Explain another uncertainty.");
      await created.waitForSettled();
      const getAuth = vi.spyOn(runtime, "getAuth");
      const before = summaryBodies.length;
      const summary = await created.session.compact();
      summaryRequests = summaryBodies.length - before;
      expect(summary.summary).toContain("The user asked about investment uncertainty.");
      summaryAuthCalls = getAuth.mock.calls.length;
    }
    const entries = manager.getEntries();
    const messages = entries.flatMap((entry) => (entry.type === "message" ? [entry.message] : []));
    const assistants = messages.filter(
      (message): message is AssistantMessage => message.role === "assistant",
    );
    return {
      requests,
      summaryBodies,
      events,
      entries,
      messages,
      assistants,
      projected: manager.buildSessionContext().messages,
      toolExecutions: askUser.mock.calls.length,
      summaryAuthCalls,
      summaryRequests,
      title: created.session.sessionName,
      activeRequestCancelled,
    };
  } finally {
    created.session.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("OpenCandle local Gemini SSE completion", () => {
  it("preserves SDK summary auth ownership", async () => {
    const proof = await runLocalSession([answer], { summary: true });
    expect(proof.summaryRequests).toBeGreaterThan(0);
    expect(proof.summaryAuthCalls).toBe(proof.summaryRequests);
  });

  it("recovers after a completed tool without replay and retains the failed attempt", async () => {
    const proof = await runLocalSession([tool, [], answer]);
    expect(proof.requests).toHaveLength(3);
    expect(proof.toolExecutions).toBe(1);
    expect(proof.messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(JSON.stringify(proof.requests[2])).toContain("functionResponse");
    expect(JSON.stringify(proof.requests[2])).toContain("yes");
    expect(proof.assistants.map((message) => message.stopReason)).toEqual([
      "toolUse",
      "error",
      "stop",
    ]);
    expect(proof.assistants[1].rawStopReason).toBe("STOP");
    expect(proof.assistants[1].diagnostics).toContainEqual(
      expect.objectContaining({ details: { originalStopReason: "stop" } }),
    );
    expect(
      proof.projected.filter(
        (message) => message.role === "assistant" && message.stopReason === "error",
      ),
    ).toHaveLength(0);
    expect(proof.projected.filter((message) => message.role === "toolResult")).toHaveLength(1);
    expect(proof.events.filter((event) => event.type === "auto_retry_start")).toHaveLength(1);
    expect(proof.events).toContainEqual(
      expect.objectContaining({ type: "auto_retry_end", success: true }),
    );
    expect(proof.assistants.at(-1)?.content).toContainEqual(
      expect.objectContaining({ type: "text", text: "Investments can lose value." }),
    );
  });

  it("exhausts exactly Pi's configured retry bound with explicit failure", async () => {
    const proof = await runLocalSession([[]]);
    expect(proof.requests).toHaveLength(3);
    expect(proof.assistants).toHaveLength(3);
    expect(
      proof.assistants.every(
        (message) => message.stopReason === "error" && message.rawStopReason === "STOP",
      ),
    ).toBe(true);
    expect(proof.assistants.at(-1)?.errorMessage).toBeTruthy();
    expect(proof.events.filter((event) => event.type === "auto_retry_start")).toHaveLength(2);
    expect(proof.events).toContainEqual(
      expect.objectContaining({ type: "auto_retry_end", success: false }),
    );
  });

  it("fails explicitly when retries are disabled", async () => {
    const proof = await runLocalSession([[]], { enabled: false });
    expect(proof.requests).toHaveLength(1);
    expect(proof.assistants.at(-1)?.stopReason).toBe("error");
    expect(proof.events.some((event) => event.type === "auto_retry_start")).toBe(false);
  });

  it("cancels Pi backoff without another request", async () => {
    const proof = await runLocalSession([[], answer], { abort: "backoff" });
    expect(proof.requests).toHaveLength(1);
    expect(proof.events.filter((event) => event.type === "auto_retry_start")).toHaveLength(1);
    expect(proof.events).toContainEqual(
      expect.objectContaining({ type: "auto_retry_end", success: false }),
    );
  });

  it("cancels an active recovery request without another attempt", async () => {
    const proof = await runLocalSession([[], answer], { abort: "active" });
    expect(proof.requests).toHaveLength(2);
    expect(proof.activeRequestCancelled).toBe(true);
    expect(proof.assistants.at(-1)?.stopReason).toBe("aborted");
    expect(proof.events.filter((event) => event.type === "auto_retry_start")).toHaveLength(1);
  });

  it("leaves a nonempty normal STOP alone", async () => {
    const proof = await runLocalSession([answer]);
    expect(proof.requests).toHaveLength(1);
    expect(proof.title).toBe("Investment uncertainty");
    expect(proof.assistants.at(-1)?.stopReason).toBe("stop");
    expect(proof.events.some((event) => event.type === "auto_retry_start")).toBe(false);
  });
});

describe("OpenCandle retry after a silent context overflow", () => {
  const prompts = ["Explain investment uncertainty.", "Explain another uncertainty."];
  const compactionEnds = (proof: Awaited<ReturnType<typeof runLocalSession>>) =>
    proof.events.filter((event) => event.type === "compaction_end");
  const contents = (request: Record<string, unknown> | undefined) =>
    (request?.contents ?? []) as { role: string; parts: Part[] }[];

  it("retries once after Pi's overflow compaction and answers the question", async () => {
    const proof = await runLocalSession([longAnswer, overflow(), followUp], {
      compaction: true,
      prompts,
    });
    expect(compactionEnds(proof)).toEqual([
      expect.objectContaining({ reason: "overflow", willRetry: false, aborted: false }),
    ]);
    expect(proof.summaryBodies).toHaveLength(1);
    expect(proof.requests).toHaveLength(3);
    expect(proof.messages.filter((message) => message.role === "user")).toHaveLength(2);
    // The retry asks the question again instead of continuing from the empty reply.
    const retry = contents(proof.requests[2]);
    expect(retry.at(-1)?.role).toBe("user");
    expect(JSON.stringify(retry.at(-1))).toContain("Explain another uncertainty.");
    expect(proof.assistants.map((message) => message.stopReason)).toEqual(["stop", "stop", "stop"]);
    expect(proof.assistants.at(-1)?.content).toContainEqual(
      expect.objectContaining({ type: "text", text: "Bonds can lose value too." }),
    );
    expect(proof.events.some((event) => event.type === "auto_retry_start")).toBe(false);
  });

  it("retries only once when the retry overflows again", async () => {
    const proof = await runLocalSession([longAnswer, overflow(), overflow(), followUp], {
      compaction: true,
      prompts,
    });
    expect(proof.requests).toHaveLength(3);
    expect(proof.assistants.at(-1)?.stopReason).toBe("stop");
    expect(proof.assistants.at(-1)?.content).toEqual([]);
  });

  it("stops after one retry when the retry calls a tool and overflows again", async () => {
    // The retry adds new history (a tool call and its result) before it
    // overflows, so Pi has something new to summarize and compacts a second
    // time. Only the one-retry limit stops a third request here.
    const proof = await runLocalSession([longAnswer, overflow(), tool, overflow(), followUp], {
      compaction: true,
      prompts,
    });
    expect(compactionEnds(proof)).toEqual([
      expect.objectContaining({ reason: "overflow", willRetry: false }),
      expect.objectContaining({ reason: "overflow", willRetry: false }),
    ]);
    expect(proof.toolExecutions).toBe(1);
    expect(proof.requests).toHaveLength(4);
    expect(proof.assistants.at(-1)?.content).toEqual([]);
  });

  it("ends in the empty-reply failure when the retry comes back empty", async () => {
    const proof = await runLocalSession([longAnswer, overflow(), []], {
      compaction: true,
      enabled: false,
      prompts,
    });
    expect(proof.requests).toHaveLength(3);
    expect(proof.assistants.at(-1)?.stopReason).toBe("error");
    expect(proof.assistants.at(-1)?.errorMessage).toBe(
      "Model response ended without visible text or tool calls.",
    );
  });

  it("keeps Pi's bounded empty-reply retries after an empty retry, then stops", async () => {
    const proof = await runLocalSession([longAnswer, overflow(), []], {
      compaction: true,
      prompts,
    });
    // One overflow retry, then Pi's two configured retries of the empty reply.
    expect(proof.requests).toHaveLength(5);
    expect(proof.events.filter((event) => event.type === "auto_retry_start")).toHaveLength(2);
    expect(proof.assistants.at(-1)?.stopReason).toBe("error");
  });

  it("does not retry an overflowing reply that already answered", async () => {
    const proof = await runLocalSession([longAnswer, overflow(followUp), answer], {
      compaction: true,
      prompts,
    });
    expect(compactionEnds(proof)).toEqual([
      expect.objectContaining({ reason: "overflow", willRetry: false }),
    ]);
    expect(proof.requests).toHaveLength(2);
  });

  it("does not retry when compaction has nothing earlier to summarize", async () => {
    const proof = await runLocalSession([overflow(), followUp], { compaction: true });
    // Pi skips compaction, so a retry would overflow the same way: none runs.
    expect(compactionEnds(proof)).toEqual([]);
    expect(proof.requests).toHaveLength(1);
    expect(proof.assistants.at(-1)?.content).toEqual([]);
  });

  it("does not retry when Pi did not compact", async () => {
    const proof = await runLocalSession([longAnswer, overflow(), followUp], { prompts });
    expect(compactionEnds(proof)).toEqual([]);
    expect(proof.requests).toHaveLength(2);
    expect(proof.assistants.at(-1)?.content).toEqual([]);
  });

  it("starts with a fresh retry for the next question", async () => {
    const proof = await runLocalSession([longAnswer, overflow(), followUp, overflow(), answer], {
      compaction: true,
      prompts: [...prompts, "Explain one more uncertainty."],
    });
    expect(proof.requests).toHaveLength(5);
    expect(proof.assistants.at(-1)?.content).toContainEqual(
      expect.objectContaining({ type: "text", text: "Investments can lose value." }),
    );
  });
});
