import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { WriterLock } from "../../../src/pi/session-writer-lock.js";
import {
  type DeterministicModelServer,
  startDeterministicModelServer,
} from "../../helpers/deterministic-model-server.js";
import { blankedCredentialEnv } from "../credential-env.js";
import { allocatePort } from "../gui/server.js";
import { type GuiServerProcess, startGuiServer } from "../gui-journey/gui-process.js";

/**
 * Drives the real terminal app (`src/cli.ts`) in a pseudo-terminal against a
 * scripted local model, in a throwaway home.
 *
 * The pseudo-terminal comes from util-linux `script`, which every Debian and
 * Ubuntu image ships, so no native dependency is needed.
 */

export const ENTER = "\r";
export const DOWN = "\u001b[B";
export const CTRL_D = "\u0004";

/** Generous, because a start takes several seconds on a busy machine. */
const WAIT_MS = 30_000;
const REPO_ROOT = process.cwd();

export interface TerminalApp {
  /** Process id of the app itself, not of the pseudo-terminal around it. */
  pid(): number;
  /** Everything printed so far, without colours and without any whitespace. */
  screen(): string;
  /** Wait until `text` is printed after the last `mark()`. */
  sees(text: string): Promise<void>;
  /** Forget what was printed so far. */
  mark(): void;
  press(keys: string): void;
  /** Type a line and submit it. */
  say(line: string): Promise<void>;
  /** Wait for the app to end; returns its exit code. */
  ended(): Promise<number | null>;
}

export interface SessionEntry {
  id: string;
  parentId?: string | null;
  type: string;
  message?: { role?: string; content?: unknown };
}

export interface TerminalHome {
  modelServer: DeterministicModelServer;
  start(): TerminalApp;
  /** Starts the real GUI server on the same home and work folder. */
  startGui(): Promise<GuiServerProcess>;
  /** Saved chats, oldest first. */
  chats(): string[];
  entries(chat: string): SessionEntry[];
  /** Chats that have a lock, with the lock. */
  locks(): Array<{ chat: string; lock: WriterLock }>;
  stop(): Promise<void>;
}

/**
 * `connected` starts with a working model instead of the first-run setup;
 * `savedDefault` is the default model an earlier version saved.
 */
export async function startTerminalHome(
  options: { connected?: boolean; savedDefault?: { provider: string; modelId: string } } = {},
): Promise<TerminalHome> {
  const root = mkdtempSync(join(tmpdir(), "oc-terminal-"));
  const agentDir = join(root, "agent");
  const work = join(root, "work");
  for (const dir of [agentDir, work, join(root, "home"), join(root, "opencandle")]) {
    mkdirSync(dir, { recursive: true });
  }
  mkdirSync(join(agentDir, "sessions"));
  const modelServer = await startDeterministicModelServer((request) => {
    const flat = JSON.stringify(request.messages);
    if (flat.includes("routing agent")) return { kind: "text", text: JSON.stringify(ROUTE) };
    if (flat.includes("Write a 4-8 word title")) {
      return { kind: "text", text: `Chat about the ${/(\w+) question/.exec(flat)?.[1]} question` };
    }
    const question = request.messages.filter((message) => message.role === "user").at(-1);
    return { kind: "text", text: `Reply(${messageText(question?.content)})` };
  });
  const keyProbe = await startKeyProbe();
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProjectTrust: "never",
      ...(options.savedDefault && {
        defaultProvider: options.savedDefault.provider,
        defaultModel: options.savedDefault.modelId,
      }),
    }),
  );
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        google: scriptedProvider(modelServer.baseUrl, "gemini-2.5-flash"),
        openai: {
          ...scriptedProvider(modelServer.baseUrl, "gpt-6-luna"),
          ...(options.connected ? { apiKey: "test-key" } : {}),
        },
      },
    }),
  );

  const running = new Map<ChildProcessWithoutNullStreams, TerminalApp>();
  let started = 0;
  let gui: GuiServerProcess | undefined;
  const env = {
    PATH: process.env.PATH,
    SHELL: "/bin/sh",
    TERM: "xterm-256color",
    LANG: "C.UTF-8",
    ...blankedCredentialEnv(),
    HOME: join(root, "home"),
    OPENCANDLE_HOME: join(root, "opencandle"),
    PI_CODING_AGENT_DIR: agentDir,
    PI_OFFLINE: "1",
    PI_SKIP_VERSION_CHECK: "1",
    OPENCANDLE_MODEL_KEY_PROBE_BASE_URL: keyProbe.url,
  };
  const sessionsDir = join(agentDir, "sessions");
  const files = () =>
    readdirSync(sessionsDir, { recursive: true, encoding: "utf8" })
      .map((name) => join(sessionsDir, name))
      .sort();

  return {
    modelServer,
    start() {
      const pidFile = join(root, `app-${++started}.pid`);
      const child = spawn(
        "script",
        [
          "-qfec",
          `stty cols 150 rows 50 && echo $$ > '${pidFile}' && exec '${process.execPath}' --import '${import.meta.resolve("tsx")}' '${join(REPO_ROOT, "src/cli.ts")}'`,
          "/dev/null",
        ],
        { cwd: work, env },
      );
      const app = terminalApp(child, pidFile);
      running.set(child, app);
      child.once("exit", () => running.delete(child));
      return app;
    },
    async startGui() {
      const port = await allocatePort();
      gui = await startGuiServer({
        cwd: work,
        bootstrapPath: join(REPO_ROOT, "gui/server/server.ts"),
        port,
        env: {
          ...env,
          OPENCANDLE_GUI_HOST: "127.0.0.1",
          OPENCANDLE_GUI_PORT: String(port),
          OPENCANDLE_AUTOMATION_HEARTBEAT_MS: "3600000",
        },
      });
      return gui;
    },
    chats: () => files().filter((file) => file.endsWith(".jsonl")),
    entries: (chat) =>
      readFileSync(chat, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as SessionEntry),
    locks: () =>
      files()
        .filter((file) => file.endsWith(".writer.lock"))
        .map((file) => ({
          chat: file.slice(0, -".writer.lock".length),
          lock: JSON.parse(readFileSync(file, "utf8")) as WriterLock,
        })),
    async stop() {
      await Promise.all(
        [...running].map(async ([child, app]) => {
          const exited = new Promise((resolve) => child.once("exit", resolve));
          process.kill(app.pid(), "SIGKILL");
          await exited;
        }),
      );
      await gui?.stop();
      keyProbe.server.close();
      await modelServer.stop();
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

function terminalApp(child: ChildProcessWithoutNullStreams, pidFile: string): TerminalApp {
  let raw = "";
  let start = 0;
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    raw += chunk;
  });
  child.stdin.on("error", () => {});
  const exit = new Promise<number | null>((resolve) => child.once("exit", resolve));
  const screen = () => squash(stripVTControlCharacters(raw.slice(start)));
  return {
    pid: () => Number(readFileSync(pidFile, "utf8")),
    screen,
    async sees(text) {
      await until(() => screen().includes(squash(text)), `"${text}"`, screen);
    },
    mark() {
      start = raw.length;
    },
    press: (keys) => {
      child.stdin.write(keys);
    },
    async say(line) {
      child.stdin.write(line);
      // Enter in the same chunk would be read as part of a paste.
      await sleep(150);
      child.stdin.write(ENTER);
    },
    async ended() {
      let code: number | null = null;
      let done = false;
      void exit.then((value) => {
        code = value;
        done = true;
      });
      await until(() => done, "the app to end", screen);
      return code;
    },
  };
}

/** The terminal redraws lines with cursor moves, so spacing is not comparable. */
function squash(text: string): string {
  return text.replace(/\s+/g, "");
}

export async function until(
  check: () => boolean,
  what: string,
  detail: () => string = () => "",
): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out after ${WAIT_MS} ms waiting for ${what}\n${detail().slice(-3000)}`,
      );
    }
    await sleep(50);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const ROUTE = {
  routeKind: "agent_task",
  workflow: "general_finance_qa",
  entities: { symbols: [] },
  slots: {},
  preference_updates: [],
  missing_required: [],
  tool_bundles: [],
  diagnostics: [],
  reasoning: "Simple request routed to the main agent.",
};

function scriptedProvider(baseUrl: string, modelId: string) {
  return {
    baseUrl,
    api: "openai-completions",
    compat: { supportsDeveloperRole: false },
    models: [
      {
        id: modelId,
        name: modelId,
        reasoning: true,
        input: ["text"],
        contextWindow: 200_000,
        maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  };
}

/** Stands in for the providers' key check; accepts every key. */
async function startKeyProbe(): Promise<{ server: Server; url: string }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" }).end('{"models":[]}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { text?: string }) => part.text ?? "").join("");
}
