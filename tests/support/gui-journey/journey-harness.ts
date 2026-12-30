import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { startBrowserCoverage, stopBrowserCoverage } from "../../helpers/browser-coverage.js";
import {
  type DeterministicModelServer,
  type ModelScript,
  startDeterministicModelServer,
} from "../../helpers/deterministic-model-server.js";
import { createExternalTrafficGuard } from "../gui/browser-helpers.js";
import { allocatePort, isolatedGuiServerEnv } from "../gui/server.js";
import { launchJourneyBrowser } from "./browser.js";
import {
  type GuiJourneyFixtureServer,
  type StartFixtureServerOptions,
  startGuiJourneyFixtureServer,
} from "./fixture-server.js";
import { type GuiServerProcess, startGuiServer } from "./gui-process.js";
import { writeModelRuntimeConfig } from "./pi-config.js";

/**
 * Composes one isolated full-stack GUI journey:
 *
 *   Playwright browser  ->  real gui/server/server.ts child process
 *                       ->  local HTTP model fixture (scripted SSE)
 *                       ->  local fixture server for external data/tool/font HTTP
 *
 * No GUI HTTP/SSE/WebSocket/controller/storage code is faked. The child uses an
 * isolated HOME, OPENCANDLE_HOME, PI_CODING_AGENT_DIR, blanked
 * PI_CODING_AGENT_SESSION_DIR, and blanked credentials.
 */

export interface GuiJourneyHarness {
  readonly baseUrl: string;
  readonly page: Page;
  readonly modelServer: DeterministicModelServer;
  readonly aux: GuiJourneyFixtureServer;
  readonly browserGuard: ReturnType<typeof createExternalTrafficGuard>;
  readonly unexpectedServerRequests: () => string[];
  readonly openCandleHome: string;
  /** Parsed JSONL entries of the persisted session, one object per line. */
  readSessionEntries(sessionId: string): unknown[];
  /** Resolves once the harness is stopped; safe to call once. */
  stop(): Promise<void>;
}

export interface StartHarnessOptions {
  modelScript: ModelScript;
  /** Optional bounded external-HTTP fixture holds (e.g. held tool fetch). */
  fixture?: StartFixtureServerOptions;
  /** Extra fixture model ids beside the default one. */
  extraModelIds?: string[];
  /** Pi compaction settings for the child's agent dir. */
  compaction?: { keepRecentTokens?: number; reserveTokens?: number };
  /** Provider id the fixture model is served under; a custom one by default. */
  providerId?: string;
  modelId?: string;
  /** Changes the isolated homes before the server starts, e.g. to an older version's. */
  prepareHome?: (home: { agentDir: string; openCandleHome: string; cwd: string }) => void;
}

/**
 * Child environment for the journey's real GUI server. Reuses the isolated GUI
 * server baseline so the developer's HOME/USERPROFILE, OPENCANDLE_HOME,
 * PI_CODING_AGENT_DIR, PI_CODING_AGENT_SESSION_DIR, and provider credentials
 * never reach the child; the journey's agent dir and fixture wiring override it.
 * `root` must hold the `home` and `opencandle` directories the harness creates.
 */
export function journeyGuiServerEnv(options: {
  root: string;
  agentDir: string;
  port: number;
  modelBaseUrl: string;
  auxBaseUrl: string;
  unexpectedLog: string;
  parentEnv?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  return isolatedGuiServerEnv({
    homeDir: options.root,
    port: options.port,
    parentEnv: options.parentEnv,
    overrides: {
      PI_CODING_AGENT_DIR: options.agentDir,
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
      OPENCANDLE_AUTOMATION_HEARTBEAT_MS: "3600000",
      OC_GUI_JOURNEY_MODEL_BASE_URL: options.modelBaseUrl,
      OC_GUI_JOURNEY_AUX_BASE_URL: options.auxBaseUrl,
      OC_GUI_JOURNEY_UNEXPECTED_LOG: options.unexpectedLog,
    },
  });
}

export async function startGuiJourneyHarness(
  options: StartHarnessOptions,
): Promise<GuiJourneyHarness> {
  const root = mkdtempSync(join(tmpdir(), "oc-gui-journey-"));
  const agentDir = join(root, "agent");
  const home = join(root, "home");
  const openCandleHome = join(root, "opencandle");
  const unexpectedLog = join(root, "unexpected-server-requests.log");
  mkdirSync(home, { recursive: true });
  mkdirSync(openCandleHome, { recursive: true });

  let modelServer: DeterministicModelServer | undefined;
  let aux: GuiJourneyFixtureServer | undefined;
  let gui: GuiServerProcess | undefined;
  let browser: Browser | undefined;
  let page: Page | undefined;
  let coverageStarted = false;

  try {
    modelServer = await startDeterministicModelServer(options.modelScript);
    aux = await startGuiJourneyFixtureServer(options.fixture);
    writeModelRuntimeConfig({
      agentDir,
      modelBaseUrl: modelServer.baseUrl,
      extraModelIds: options.extraModelIds,
      compaction: options.compaction,
      providerId: options.providerId,
      modelId: options.modelId,
    });
    options.prepareHome?.({ agentDir, openCandleHome, cwd: process.cwd() });

    const port = await allocatePort();
    gui = await startGuiServer({
      cwd: process.cwd(),
      bootstrapPath: join(process.cwd(), "tests/support/gui-journey/gui-server-bootstrap.ts"),
      port,
      env: journeyGuiServerEnv({
        root,
        agentDir,
        port,
        modelBaseUrl: modelServer.baseUrl,
        auxBaseUrl: aux.baseUrl,
        unexpectedLog,
      }),
    });

    browser = await launchJourneyBrowser();
    const browserGuard = createExternalTrafficGuard(gui.baseUrl);
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await browserGuard.guard(page);
    // Opt-in raw browser coverage starts before any navigation and stops before
    // the page/browser closes, including when a test fails.
    await startBrowserCoverage(page);
    coverageStarted = true;

    const activeModel = modelServer;
    const activeAux = aux;
    const activeGui = gui;
    const activeBrowser = browser;
    const activePage = page;
    const activeGuard = browserGuard;

    let stopped = false;
    return {
      baseUrl: activeGui.baseUrl,
      page: activePage,
      openCandleHome,
      modelServer: activeModel,
      aux: activeAux,
      browserGuard: activeGuard,
      unexpectedServerRequests: () => readUnexpected(unexpectedLog),
      readSessionEntries(sessionId: string) {
        const file = findSessionFile(join(agentDir, "sessions"), sessionId);
        if (!file) return [];
        return readFileSync(file, "utf-8")
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => JSON.parse(line) as unknown);
      },
      async stop() {
        if (stopped) return;
        stopped = true;
        const failures: Error[] = [];
        // Capture browser coverage before the page/browser closes. The helper
        // is a no-op unless OPENCANDLE_BROWSER_COVERAGE=1, so normal journeys
        // pay nothing. Every step is attempted even if an earlier one fails.
        await attempt(() => stopBrowserCoverage(activePage, "gui-session-journey"), failures);
        await attempt(() => activeBrowser.close(), failures);
        // The guard only aborts and records; this is what fails the journey.
        await attempt(() => {
          if (activeGuard.unexpected.length > 0) {
            throw new Error(
              `unexpected external browser requests: ${activeGuard.unexpected.join(", ")}`,
            );
          }
        }, failures);
        await attempt(() => activeGui.stop(), failures);
        await attempt(() => activeAux.stop(), failures);
        await attempt(() => activeModel.stop(), failures);
        await attempt(() => rmSync(root, { recursive: true, force: true }), failures);
        if (failures.length > 0) {
          throw new Error(
            `GUI journey harness stop failed: ${failures.map((error) => error.message).join("; ")}`,
            { cause: failures[0] },
          );
        }
      },
    };
  } catch (error) {
    // Setup failed partway through: best-effort close whatever was already
    // created (coverage, browser, GUI child, fixtures) and remove the temp dir,
    // then rethrow the original startup error.
    const failures: Error[] = [];
    if (coverageStarted && page) {
      await attempt(() => stopBrowserCoverage(page as Page, "gui-session-journey"), failures);
    }
    if (browser) await attempt(() => (browser as Browser).close(), failures);
    if (gui) await attempt(() => (gui as GuiServerProcess).stop(), failures);
    if (aux) await attempt(() => (aux as GuiJourneyFixtureServer).stop(), failures);
    if (modelServer) {
      await attempt(() => (modelServer as DeterministicModelServer).stop(), failures);
    }
    await attempt(() => rmSync(root, { recursive: true, force: true }), failures);
    if (failures.length > 0) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `${message}; startup cleanup failed: ${failures.map((failure) => failure.message).join("; ")}`,
        { cause: error },
      );
    }
    throw error;
  }
}

async function attempt(step: () => void | Promise<void>, failures: Error[]): Promise<void> {
  try {
    await step();
  } catch (error) {
    failures.push(error instanceof Error ? error : new Error(String(error)));
  }
}

function readUnexpected(path: string): string[] {
  try {
    return readFileSync(path, "utf-8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

function findSessionFile(dir: string, sessionId: string): string | undefined {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findSessionFile(full, sessionId);
      if (nested) return nested;
    } else if (entry.name.includes(sessionId) && entry.name.endsWith(".jsonl")) {
      return full;
    }
  }
  return undefined;
}
