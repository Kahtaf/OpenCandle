import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAgentSessionRuntime,
  createAgentSessionServices,
  DefaultPackageManager,
  getAgentDir,
  InteractiveMode,
  initTheme,
  ModelRegistry,
  ModelRuntime,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { loadEnv } from "./config.js";
import { handleDoctorCommand } from "./doctor/cli-command.js";
import { createOpenCandleSession } from "./pi/session.js";
import { continueOpenCandleSession } from "./pi/session-storage.js";
import {
  acquireWriterLock,
  migrateWriterLockScope,
  refreshWriterLock,
  releaseWriterLock,
  writerLockScopeForSession,
} from "./pi/session-writer-lock.js";
import { runFollowerTuiProxy } from "./pi/tui-follower.js";
import { startTuiSessionCoordinatorServer } from "./pi/tui-session-coordinator.js";

const require = createRequire(import.meta.url);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function handlePackageCommand(
  args: string[],
  cwd: string,
  agentDir: string,
): Promise<boolean> {
  const [command, ...rest] = args;
  if (!command || !["install", "remove", "uninstall", "list", "update"].includes(command)) {
    return false;
  }

  const settingsManager = SettingsManager.create(cwd, agentDir);
  const packageManager = new DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager,
  });
  packageManager.setProgressCallback((event) => {
    if (event.type === "start" || event.type === "progress") {
      process.stdout.write(`${event.message}\n`);
    }
  });

  const source = rest.find((a) => !a.startsWith("-"));
  const local = rest.includes("-l") || rest.includes("--local");

  switch (command === "uninstall" ? "remove" : command) {
    case "install": {
      if (!source) {
        console.error("Usage: opencandle install <source> [-l]");
        process.exitCode = 1;
        return true;
      }
      await packageManager.install(source, { local });
      packageManager.addSourceToSettings(source, { local });
      console.log(`Installed ${source}`);
      return true;
    }
    case "remove": {
      if (!source) {
        console.error("Usage: opencandle remove <source> [-l]");
        process.exitCode = 1;
        return true;
      }
      await packageManager.remove(source, { local });
      const removed = packageManager.removeSourceFromSettings(source, {
        local,
      });
      if (!removed) {
        console.error(`No matching package found for ${source}`);
        process.exitCode = 1;
      } else {
        console.log(`Removed ${source}`);
      }
      return true;
    }
    case "list": {
      const globalPkgs = settingsManager.getGlobalSettings().packages ?? [];
      const projectPkgs = settingsManager.getProjectSettings().packages ?? [];
      if (globalPkgs.length === 0 && projectPkgs.length === 0) {
        console.log("No packages installed.");
        return true;
      }
      if (globalPkgs.length > 0) {
        console.log("User packages:");
        for (const pkg of globalPkgs) {
          const s = typeof pkg === "string" ? pkg : pkg.source;
          const path = packageManager.getInstalledPath(s, "user");
          console.log(`  ${s}${path ? `\n    ${path}` : ""}`);
        }
      }
      if (projectPkgs.length > 0) {
        console.log("Project packages:");
        for (const pkg of projectPkgs) {
          const s = typeof pkg === "string" ? pkg : pkg.source;
          const path = packageManager.getInstalledPath(s, "project");
          console.log(`  ${s}${path ? `\n    ${path}` : ""}`);
        }
      }
      return true;
    }
    case "update": {
      await packageManager.update(source);
      console.log(source ? `Updated ${source}` : "All packages updated.");
      return true;
    }
  }
  return false;
}

async function handleGuiCommand(args: string[], cwd: string): Promise<boolean> {
  if (args[0] !== "gui") return false;

  const compiledServerPath = resolve(packageRoot, "dist/gui/server/server.js");
  const sourceServerPath = resolve(packageRoot, "gui/server/server.ts");
  const commandArgs = existsSync(compiledServerPath)
    ? [compiledServerPath, ...args.slice(1)]
    : [require.resolve("tsx/cli"), sourceServerPath, ...args.slice(1)];
  const child = spawn(process.execPath, commandArgs, {
    cwd,
    env: process.env,
    stdio: "inherit",
  });

  const exitCode = await new Promise<number>((resolveExit) => {
    child.on("close", (code, signal) => {
      if (signal) {
        resolveExit(1);
      } else {
        resolveExit(code ?? 0);
      }
    });
  });
  process.exitCode = exitCode;
  return true;
}

async function handleMonitorCommand(args: string[], cwd: string): Promise<boolean> {
  if (args[0] !== "monitor") return false;

  const compiledMonitorPath = resolve(packageRoot, "dist/monitor.js");
  const sourceMonitorPath = resolve(packageRoot, "src/monitor.ts");
  const commandArgs = existsSync(compiledMonitorPath)
    ? [compiledMonitorPath, ...args.slice(1)]
    : [require.resolve("tsx/cli"), sourceMonitorPath, ...args.slice(1)];
  const child = spawn(process.execPath, commandArgs, {
    cwd,
    env: process.env,
    stdio: "inherit",
  });

  const exitCode = await new Promise<number>((resolveExit) => {
    child.on("close", (code, signal) => {
      if (signal) {
        resolveExit(1);
      } else {
        resolveExit(code ?? 0);
      }
    });
  });
  process.exitCode = exitCode;
  return true;
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const cwd = process.cwd();
  const agentDir = getAgentDir();

  loadEnv();

  if (await handleGuiCommand(rawArgs, cwd)) {
    return;
  }

  if (await handleMonitorCommand(rawArgs, cwd)) {
    return;
  }

  if (await handleDoctorCommand(rawArgs, cwd, agentDir)) {
    return;
  }

  if (await handlePackageCommand(rawArgs, cwd, agentDir)) {
    return;
  }

  // Default: start the OpenCandle interactive agent
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const modelRuntime = await ModelRuntime.create({
    authPath: resolve(agentDir, "auth.json"),
    modelsPath: resolve(agentDir, "models.json"),
  });
  const modelRegistry = new ModelRegistry(modelRuntime);
  const shouldSuppressFallbackMessage = modelRegistry.getAvailable().length === 0;

  initTheme(settingsManager.getTheme(), true);

  const sessionManager = continueOpenCandleSession(cwd);
  let activeSessionManager = sessionManager;
  const sessionWriterLockScope = writerLockScopeForSession(sessionManager);
  let runtime: Awaited<ReturnType<typeof createAgentSessionRuntime>> | undefined;
  const tuiCoordinator = await startTuiSessionCoordinatorServer({
    getSession: () => {
      if (!runtime) throw new Error("OpenCandle is still starting this session.");
      return runtime.session;
    },
    getSessionManager: () => activeSessionManager,
    getModelUnavailableMessage: () => {
      if (!runtime) return "OpenCandle is still starting this session.";
      const session = runtime.session;
      const model = session.model;
      if (!model) {
        return "Connect an AI model before chat can run. Paste a Google Gemini, OpenAI, or Anthropic API key in the setup panel.";
      }
      if (!session.modelRuntime.hasConfiguredAuth(model.provider)) {
        return "Connect an AI model before chat can run. Paste a Google Gemini, OpenAI, or Anthropic API key in the setup panel.";
      }
      return null;
    },
    syncWriterLockScope: () => syncActiveSessionWriterLockScope(),
  });
  const sessionWriterLock = await acquireWriterLock(sessionWriterLockScope, "tui", {
    coordinatorEndpoint: tuiCoordinator.endpoint,
    coordinatorSecret: tuiCoordinator.secret,
  });
  if (sessionWriterLock.role !== "writer") {
    await tuiCoordinator.close();
    if (await runFollowerTuiProxy(sessionWriterLock.lock, sessionManager, cwd)) return;
    console.error("OpenCandle is syncing this session in another window. Try again shortly.");
    process.exitCode = 1;
    return;
  }
  let activeSessionWriterLockScope = sessionWriterLockScope;
  let activeSessionWriterLockLost = false;
  function syncActiveSessionWriterLockScope(): void {
    if (activeSessionWriterLockLost) throw new Error("OpenCandle is reconnecting to this session.");
    const nextScope = writerLockScopeForSession(activeSessionManager);
    if (nextScope === activeSessionWriterLockScope) return;
    if (migrateWriterLockScope(activeSessionWriterLockScope, nextScope)) {
      activeSessionWriterLockScope = nextScope;
    } else {
      activeSessionWriterLockLost = true;
      throw new Error("OpenCandle is reconnecting to this session.");
    }
  }
  const writerLockHeartbeat = setInterval(() => {
    try {
      syncActiveSessionWriterLockScope();
      refreshWriterLock(activeSessionWriterLockScope);
    } catch {
      clearInterval(writerLockHeartbeat);
    }
  }, 5000);

  try {
    runtime = await createAgentSessionRuntime(
      async (opts) => {
        const services = await createAgentSessionServices({
          cwd: opts.cwd,
          agentDir: opts.agentDir,
          settingsManager,
          modelRuntime,
        });
        const result = await createOpenCandleSession({
          cwd: opts.cwd,
          agentDir: opts.agentDir,
          settingsManager,
          modelRuntime,
          sessionManager: opts.sessionManager,
          bindExtensions: false,
        });
        return {
          ...result,
          services,
          diagnostics: services.diagnostics,
        };
      },
      { cwd, agentDir, sessionManager },
    );
    syncActiveSessionWriterLockScope();
    runtime.setRebindSession(async (nextSession) => {
      const nextSessionWriterLockScope = writerLockScopeForSession(nextSession.sessionManager);
      if (nextSessionWriterLockScope === activeSessionWriterLockScope) {
        activeSessionManager = nextSession.sessionManager;
        syncActiveSessionWriterLockScope();
        return;
      }
      const nextSessionWriterLock = await acquireWriterLock(nextSessionWriterLockScope, "tui", {
        coordinatorEndpoint: tuiCoordinator.endpoint,
        coordinatorSecret: tuiCoordinator.secret,
      });
      if (nextSessionWriterLock.role !== "writer") {
        throw new Error("OpenCandle is syncing this session in another window. Try again shortly.");
      }
      releaseWriterLock(activeSessionWriterLockScope);
      activeSessionWriterLockScope = nextSessionWriterLockScope;
      activeSessionManager = nextSession.sessionManager;
    });
    const interactiveMode = new InteractiveMode(runtime, {
      modelFallbackMessage: shouldSuppressFallbackMessage
        ? undefined
        : runtime.modelFallbackMessage,
    });
    await interactiveMode.run();
  } finally {
    clearInterval(writerLockHeartbeat);
    releaseWriterLock(activeSessionWriterLockScope);
    await tuiCoordinator.close();
    await runtime?.dispose();
  }
}

await main();
