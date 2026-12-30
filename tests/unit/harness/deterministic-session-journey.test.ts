import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import exaMcpFixture from "../../fixtures/exa/mcp-json-response.json";
import quoteFixture from "../../fixtures/yahoo/AAPL-journey-quote.json";
import { runOpenCandleSession } from "../../harness/opencandle-runner.js";
import type { FetchRoute } from "../../helpers/deterministic-fetch-guard.js";
import {
  SCRIPTED_MODEL,
  SCRIPTED_MODEL_KEY,
  startScriptedModel,
  withRouter,
  yahooRoutes,
} from "../../helpers/scripted-session.js";
import { tempDir, tempHome } from "../../support/temp-dir.js";

/**
 * Deterministic end-to-end journey through the real agent/TUI session stack.
 *
 * This suite drives `runOpenCandleSession` -> `createOpenCandleSession` with a
 * real Pi `ModelRuntime` and a persisted `SessionManager`. Model responses are
 * FIXTURE-SYNTHESIZED at the HTTP transport boundary by a local fixture server,
 * and the only outbound data call (the Yahoo quote) is served from a checked-in
 * fixture. The scripted model text is a transport-level fixture: it proves the
 * orchestration, real tool execution, session-event, and persistence wiring,
 * not model intelligence. No OpenCandle session, coordinator, provider, or
 * `wrapProvider` internals are mocked; everything that tries to leave the
 * process is either served locally or rejected by the fetch guard.
 *
 * Isolation: the model runtime uses an in-memory credential store and no `models.json`, and the unit
 * project's `isolate-env` setup blanks provider keys and moves the Pi agent directory.
 */

const QUOTE_PRICE = 189.42;
const QUOTE_AS_OF_ISO = "2026-07-15T20:00:00.000Z";
const USER_PROMPT = "What is AAPL trading at?";

const ROUTER_RESPONSE = {
  routeKind: "agent_task",
  workflow: "general_finance_qa",
  entities: { symbols: ["AAPL"] },
  slots: {},
  preference_updates: [],
  missing_required: [],
  tool_bundles: ["core_market"],
  diagnostics: [],
  reasoning: "Simple quote request routed straight to the main agent.",
};

/** Runs one prompt with a persisted transcript; `call` is the model's first step, `answer` its last. */
async function runJourney(
  prompt: string,
  call: { name: string; arguments: Record<string, unknown> },
  answer: string,
  routes: FetchRoute[],
) {
  const { guard, modelRuntime, server } = await startScriptedModel(
    withRouter(ROUTER_RESPONSE, (request) =>
      request.messages.some((message) => message.role === "tool")
        ? { kind: "text", text: answer }
        : { kind: "tool_call", id: "call-journey", ...call },
    ),
    { routes },
  );
  const sessionManager = SessionManager.create(process.cwd(), tempDir());
  const result = await runOpenCandleSession({
    prompt,
    cwd: process.cwd(),
    openCandleHome: tempHome(),
    modelRuntime,
    sessionManager,
    ...SCRIPTED_MODEL,
    settleGraceMs: 1000,
    timeoutMs: 30_000,
  });
  return { result, guard, server, sessionManager };
}

const AAPL_CHART = "https://query1.finance.yahoo.com/v8/finance/chart/AAPL";
const QUOTE_CALL = { name: "get_stock_quote", arguments: { symbol: "AAPL" } };

function persistedMessageRoles(entries: readonly unknown[]): string[] {
  return entries
    .filter(
      (entry): entry is { type: "message"; message: { role?: unknown } } =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { type?: unknown }).type === "message",
    )
    .map((entry) => String(entry.message.role));
}

function persistedEntryJson(entries: readonly unknown[]): string {
  return JSON.stringify(entries);
}

describe("deterministic fixture-scripted agent/session journey", () => {
  it("runs a fixture-scripted quote journey, persists it, and reopens the transcript", {
    timeout: 30_000,
  }, async () => {
    const { result, guard, server, sessionManager } = await runJourney(
      USER_PROMPT,
      QUOTE_CALL,
      `AAPL is trading at $${QUOTE_PRICE.toFixed(2)} as of ${QUOTE_AS_OF_ISO}.`,
      [
        { prefix: AAPL_CHART, json: quoteFixture },
        // Best-effort extended-hours enrichment probes these hosts; deny it without network.
        ...yahooRoutes(404),
      ],
    );

    // 1. Real tool execution: the fixture-scripted assistant asked for a
    // quote and the provider fixture actually flowed through the real tool.
    expect(result.agentTrace.toolSequence).toEqual(["get_stock_quote"]);
    const toolCall = result.agentTrace.turns[0]?.toolCalls[0];
    expect(toolCall?.name).toBe("get_stock_quote");
    expect(toolCall?.args).toEqual({ symbol: "AAPL" });
    expect(toolCall?.isError).toBe(false);
    const toolResult = toolCall?.result as {
      content: Array<{ type: string; text: string }>;
      details: { price: number; asOf: string };
    };
    expect(toolResult.details.price).toBe(QUOTE_PRICE);
    expect(toolResult.details.asOf).toBe(QUOTE_AS_OF_ISO);
    expect(toolResult.content[0]?.text).toContain(`$${QUOTE_PRICE.toFixed(2)}`);

    // 2. The final assistant turn cites the fixture value and as-of date.
    expect(result.agentTrace.finalText).toContain(`$${QUOTE_PRICE.toFixed(2)}`);
    expect(result.agentTrace.finalText).toContain("2026-07-15");

    // 3. The router classified the turn as a direct agent task.
    const routerEntry = result.agentTrace.customEntries?.find(
      (entry) => entry.customType === "opencandle-router",
    );
    const routerOutput = (
      routerEntry?.data as { output?: { routeKind?: string; workflow?: string } } | undefined
    )?.output;
    expect(routerOutput?.routeKind).toBe("agent_task");
    expect(routerOutput?.workflow).toBe("general_finance_qa");

    // 4. The semantically required model requests happened, judged by
    // content rather than position: the router ran, the main agent had
    // tools available, and the real quote result was transported back into
    // a model request as a tool message.
    expect(
      server.requests.some((request) => JSON.stringify(request.messages).includes("routing agent")),
    ).toBe(true);
    expect(
      server.requests.some(
        (request) => (request.tools?.length ?? 0) > 0 && request.messages.at(-1)?.role === "user",
      ),
    ).toBe(true);
    expect(
      server.requests.some((request) =>
        request.messages.some(
          (message) =>
            message.role === "tool" &&
            JSON.stringify(message).includes(`$${QUOTE_PRICE.toFixed(2)}`),
        ),
      ),
    ).toBe(true);

    // 5. Exactly one user turn, persisted and readable after reopening. The
    // tool evidence and the final answer both reach the transcript, and the
    // test provider key never does.
    const sessionFile = sessionManager.getSessionFile();
    expect(sessionFile).toBeDefined();
    const reopened = SessionManager.open(sessionFile as string);
    const entries = reopened.getEntries();
    expect(persistedMessageRoles(entries).filter((role) => role === "user")).toHaveLength(1);
    const transcript = persistedEntryJson(entries);
    const finalText = result.agentTrace.finalText;
    expect(transcript).toContain("get_stock_quote");
    expect(transcript).toContain(finalText);
    expect(transcript).toContain(`$${QUOTE_PRICE.toFixed(2)}`);
    expect(transcript).not.toContain(SCRIPTED_MODEL_KEY);

    // 6. No unrecognized external traffic escaped the process.
    expect(guard.unrecognizedUrls).toEqual([]);
  });

  it("reports an honest unavailable quote when every provider fails", {
    timeout: 30_000,
  }, async () => {
    const { result, guard } = await runJourney(
      USER_PROMPT,
      QUOTE_CALL,
      "I could not retrieve a live AAPL quote because the quote provider is unavailable. No price can be confirmed.",
      [
        {
          prefix: AAPL_CHART,
          json: {
            chart: { result: null, error: { code: "Not Found", description: "No data found" } },
          },
        },
        ...yahooRoutes(404),
      ],
    );

    expect(result.agentTrace.toolSequence).toEqual(["get_stock_quote"]);
    const unavailableResult = result.agentTrace.turns[0]?.toolCalls[0]?.result as
      | { content?: Array<{ text?: string }> }
      | undefined;
    const toolText = unavailableResult?.content?.[0]?.text ?? "";
    expect(toolText.toLowerCase()).toContain("unavailable");

    // Honest failure: no invented price, no dollar figure.
    expect(toolText).not.toMatch(/\$\s?\d/);
    expect(toolText).not.toContain(String(QUOTE_PRICE));

    expect(guard.unrecognizedUrls).toEqual([]);
  });

  it("records a real brave soft-degradation turn gap when web search falls back", {
    timeout: 30_000,
  }, async () => {
    const { result, guard, sessionManager } = await runJourney(
      "Search for the latest Fed rate decision.",
      {
        name: "search_web",
        arguments: {
          query: "Fed rate decision",
          category: "news",
          freshness: "day",
          limit: 5,
          provider: "exa",
        },
      },
      "Web search used the keyless fallback because Brave is not connected; the result came from the fallback source.",
      [
        { prefix: "https://mcp.exa.ai/", json: exaMcpFixture },
        ...[
          "https://api.exa.ai/",
          "https://api.search.brave.com/",
          "https://duckduckgo.com/",
          "https://html.duckduckgo.com/",
          "https://links.duckduckgo.com/",
        ].map((prefix) => ({ prefix, status: 404 })),
      ],
    );

    expect(result.agentTrace.toolSequence).toEqual(["search_web"]);
    const searchResult = result.agentTrace.turns[0]?.toolCalls[0]?.result as
      | { content?: Array<{ text?: string }> }
      | undefined;
    const searchText = searchResult?.content?.[0]?.text ?? "";

    // The real registered tool result carries the genuine soft-degraded tags
    // emitted by buildSoftDegradedPrefix (Brave unconfigured, Exa keyless).
    // Both distinct providers must be present in the tool text.
    expect(searchText).toContain("OPENCANDLE_SOFT_DEGRADED");
    expect(searchText).toContain("provider=brave");
    expect(searchText).toContain("provider=exa");

    // The real turn interceptor recorded the degradation and flushed a real
    // opencandle-turn-gap entry carrying provider metadata.
    const customEntryTypes = (result.agentTrace.customEntries ?? []).map(
      (entry) => entry.customType,
    );
    const gap = result.agentTrace.customEntries?.find(
      (entry) => entry.customType === "opencandle-turn-gap",
    );
    expect(
      gap,
      `opencandle-turn-gap missing; custom entries were ${JSON.stringify(customEntryTypes)}`,
    ).toBeDefined();
    const annotation = (gap?.data as { annotation?: string } | undefined)?.annotation ?? "";
    expect(annotation).toContain("OPENCANDLE_SKIPPED");
    // Independent expectations: every distinct soft-degraded provider in the
    // real tool result must survive into the real runtime annotation.
    expect(annotation).toContain("provider=brave");
    expect(annotation).toContain("provider=exa");
    expect(annotation).toContain("reason=credential_not_provided");

    // Persisted across session reopen, not just in memory.
    const sessionFile = sessionManager.getSessionFile();
    expect(sessionFile).toBeDefined();
    const reopened = SessionManager.open(sessionFile as string);
    const persistedGap = reopened
      .getEntries()
      .find((entry) => (entry as { customType?: string }).customType === "opencandle-turn-gap");
    expect(persistedGap).toBeDefined();
    expect(JSON.stringify(persistedGap)).toContain("provider=brave");
    expect(JSON.stringify(persistedGap)).toContain("provider=exa");

    expect(guard.unrecognizedUrls).toEqual([]);
  });
});
