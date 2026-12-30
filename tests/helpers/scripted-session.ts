import { join } from "node:path";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { onTestFinished } from "vitest";
import { createOpenCandleSessionCore } from "../../src/pi/session-core.js";
import { getOpenCandleToolDefinitions } from "../../src/pi/tool-adapter.js";
import { tempHome } from "../support/temp-dir.js";
import { type FetchRoute, installDeterministicFetchGuard } from "./deterministic-fetch-guard.js";
import {
  type ModelChatRequest,
  type ModelScript,
  startDeterministicModelServer,
} from "./deterministic-model-server.js";
import { createTestModelRuntime } from "./pi-model-runtime.js";

/** The model a scripted runtime serves, in the shape session settings and runner options take. */
export const SCRIPTED_MODEL = { defaultProvider: "scripted", defaultModel: "local" };
export const SCRIPTED_MODEL_KEY = "test-scripted-model-key";

/**
 * Serves `reply` as the model over local HTTP, allows only `routes` beside it, and returns a real
 * Pi runtime for it. Everything stops when the test finishes. `model` overrides the registered
 * model's limits or prices.
 */
export async function startScriptedModel(
  reply: ModelScript,
  { routes = [], model = {} }: { routes?: FetchRoute[]; model?: object } = {},
) {
  const server = await startDeterministicModelServer(reply);
  onTestFinished(() => server.stop());
  const guard = installDeterministicFetchGuard([
    { prefix: server.baseUrl, passthrough: true },
    ...routes,
  ]);
  onTestFinished(() => guard.restore());
  const { modelRuntime } = await createTestModelRuntime();
  modelRuntime.registerProvider(SCRIPTED_MODEL.defaultProvider, {
    api: "openai-completions",
    baseUrl: server.baseUrl,
    apiKey: SCRIPTED_MODEL_KEY,
    models: [
      {
        id: SCRIPTED_MODEL.defaultModel,
        name: "Scripted model",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 16384,
        maxTokens: 2048,
        ...model,
      },
    ],
  });
  await modelRuntime.refresh({ allowNetwork: false });
  return { server, guard, modelRuntime };
}

/** Opens a real in-memory OpenCandle session on a scripted model; `route` is each router answer. */
export async function openScriptedSession(
  modelRuntime: Awaited<ReturnType<typeof startScriptedModel>>["modelRuntime"],
  route: () => object,
  {
    settings = {},
    toolDefinitions = getOpenCandleToolDefinitions(),
  }: {
    settings?: object;
    toolDefinitions?: ReturnType<typeof getOpenCandleToolDefinitions>;
  } = {},
) {
  const manager = SessionManager.inMemory();
  const created = await createOpenCandleSessionCore({
    cwd: process.cwd(),
    agentDir: join(tempHome(), "agent"),
    modelRuntime,
    sessionManager: manager,
    settingsManager: SettingsManager.inMemory({ ...SCRIPTED_MODEL, ...settings }),
    askUserHandler: async () => ({ answer: null, cancelled: true }),
    toolDefinitions,
    titleCompletion: async () => "Scripted title",
    routerLlmClient: { complete: async () => JSON.stringify(route()) },
  });
  onTestFinished(() => created.session.dispose());
  return {
    manager,
    session: created.session,
    async prompt(text: string) {
      await created.session.prompt(text);
      await created.waitForSettled();
    },
  };
}

/** Answers the router and title requests a full session makes, and leaves the rest to `reply`. */
export function withRouter(route: object, reply: ModelScript): ModelScript {
  return (request) => {
    const messages = JSON.stringify(request.messages);
    if (messages.includes("routing agent")) return { kind: "text", text: JSON.stringify(route) };
    if (messages.includes("Write a 4-8 word title")) {
      return { kind: "text", text: "Scripted title" };
    }
    return reply(request);
  };
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : "",
    )
    .join("");
}

export function lastUserText(request: ModelChatRequest): string {
  return textOf(request.messages.findLast((message) => message.role === "user")?.content);
}

/** Answers every Yahoo host with `status`. */
export const yahooRoutes = (status: number): FetchRoute[] =>
  [
    "https://query1.finance.yahoo.com/",
    "https://query2.finance.yahoo.com/",
    "https://finance.yahoo.com/",
  ].map((prefix) => ({ prefix, status }));

/** AAPL's current quote: one day whose session candle matches the current price. */
export const AAPL_QUOTE_ROUTE: FetchRoute = {
  prefix: "https://query1.finance.yahoo.com/v8/finance/chart/AAPL?interval=1d&range=1d",
  json: chartFixture("AAPL", 1),
};

/** A portfolio run's data: AAPL's quote and history work, and every other Yahoo request is a 404. */
export const PORTFOLIO_ROUTES: FetchRoute[] = [
  AAPL_QUOTE_ROUTE,
  {
    prefix: "https://query1.finance.yahoo.com/v8/finance/chart/AAPL",
    json: chartFixture("AAPL", 60),
  },
  ...yahooRoutes(404),
];

export const PORTFOLIO_ROUTE = {
  routeKind: "workflow_dispatch",
  workflow: "portfolio_builder",
  entities: { symbols: [], budget: 50_000 },
  slots: {},
  preference_updates: [],
  missing_required: [],
  tool_bundles: ["core_market"],
  diagnostics: [],
  reasoning: "Budget supplied; dispatch the portfolio builder.",
};

/** Asks for `tool` on AAPL, then says `text` once its result is back. */
export function callThenSay(request: ModelChatRequest, tool: string, text: string) {
  return request.messages.at(-1)?.role === "tool"
    ? { kind: "text" as const, text }
    : {
        kind: "tool_call" as const,
        id: `call-${tool}-${request.messages.length}`,
        name: tool,
        arguments: { symbol: "AAPL" },
      };
}

function chartFixture(symbol: string, days: number): unknown {
  const start = Date.UTC(2026, 5, 1) / 1000;
  const timestamp = Array.from({ length: days }, (_, day) => start + day * 86_400);
  const close = timestamp.map((_, day) => 180 + Math.sin(day / 4) * 4 + day * 0.1);
  return {
    chart: {
      result: [
        {
          meta: {
            symbol,
            regularMarketPrice: close.at(-1),
            chartPreviousClose: close.at(-2),
            regularMarketTime: timestamp.at(-1),
            currency: "USD",
          },
          timestamp,
          indicators: {
            quote: [
              {
                open: close.map((price) => price - 0.5),
                high: close.map((price) => price + 1),
                low: close.map((price) => price - 1),
                close,
                volume: close.map((_, day) => 1_000_000 + day),
              },
            ],
          },
        },
      ],
      error: null,
    },
  };
}
