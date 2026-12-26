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
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { loadEnv } from "./config.js";
import { exitIfStateDatabaseIsUnusable } from "./memory/sqlite.js";
import { createOpenCandleSession } from "./pi/session.js";
import { runFollowerTuiProxy } from "./pi/tui-follower.js";
import { startTuiSessionCoordinatorServer } from "./pi/tui-session-coordinator.js";
import { TuiSessionLock } from "./pi/tui-session-lock.js";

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
      try {
        await packageManager.install(source, { local });
      } catch (error) {
        console.error(
          `Could not install ${source}: ${error instanceof Error ? error.message : String(error)}`,
        );
        process.exitCode = 1;
        return true;
      }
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

  await runPackagedScript(args.slice(1), cwd, "dist/gui/server/server.js", "gui/server/server.ts");
  return true;
}

async function handleMonitorCommand(args: string[], cwd: string): Promise<boolean> {
  if (args[0] !== "monitor") return false;

  await runPackagedScript(args.slice(1), cwd, "dist/monitor.js", "src/monitor.ts");
  return true;
}

/** Runs the compiled script when it was built, else its TypeScript source, and adopts its exit code. */
async function runPackagedScript(
  args: string[],
  cwd: string,
  compiled: string,
  source: string,
): Promise<void> {
  const compiledPath = resolve(packageRoot, compiled);
  const scriptArgs = existsSync(compiledPath)
    ? [compiledPath]
    : [require.resolve("tsx/cli"), resolve(packageRoot, source)];
  const child = spawn(process.execPath, [...scriptArgs, ...args], {
    cwd,
    env: process.env,
    stdio: "inherit",
  });
  // Ctrl-C reaches the child through the terminal; a signal sent to this
  // process alone does not, and would leave the child running.
  const forward = (signal: NodeJS.Signals) => void child.kill(signal);
  process.on("SIGTERM", forward);
  process.on("SIGHUP", forward);
  process.exitCode = await new Promise<number>((resolveExit) => {
    child.on("close", (code, signal) => resolveExit(signal ? 1 : (code ?? 0)));
  });
  process.off("SIGTERM", forward);
  process.off("SIGHUP", forward);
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

  if (await handlePackageCommand(rawArgs, cwd, agentDir)) {
    return;
  }

  // Default: start the OpenCandle interactive agent
  exitIfStateDatabaseIsUnusable();
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const modelRuntime = await ModelRuntime.create({
    authPath: resolve(agentDir, "auth.json"),
    modelsPath: resolve(agentDir, "models.json"),
  });
  const modelRegistry = new ModelRegistry(modelRuntime);
  const shouldSuppressFallbackMessage = modelRegistry.getAvailable().length === 0;

  initTheme(settingsManager.getTheme(), true);

  const sessionManager = SessionManager.continueRecent(cwd);
  let runtime: Awaited<ReturnType<typeof createAgentSessionRuntime>> | undefined;
  const tuiCoordinator = await startTuiSessionCoordinatorServer({
    getSession: () => {
      if (!runtime || sessionLock.switching) {
        throw new Error("OpenCandle is still starting this session.");
      }
      return runtime.session;
    },
    getSessionManager: () => sessionLock.sessionManager,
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
    syncWriterLockScope: () => sessionLock.sync(),
  });
  const sessionLock = new TuiSessionLock(sessionManager, tuiCoordinator);
  let acquired: Awaited<ReturnType<TuiSessionLock["acquire"]>>;
  try {
    acquired = await sessionLock.acquire();
  } catch (error) {
    await tuiCoordinator.close();
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  if (acquired.role !== "writer") {
    await tuiCoordinator.close();
    if (await runFollowerTuiProxy(acquired.lock, sessionManager, cwd)) return;
    console.error("OpenCandle is syncing this session in another window. Try again shortly.");
    process.exitCode = 1;
    return;
  }
  // Pi ends the terminal with process.exit() for a quit, a signal or a crash,
  // so the `finally` below does not run then.
  process.once("exit", () => sessionLock.release());
  const writerLockHeartbeat = setInterval(() => {
    try {
      sessionLock.refresh();
    } catch {
      // Retried on the next beat; other windows still see this process alive.
    }
  }, 5000);

  try {
    runtime = await createAgentSessionRuntime(
      // Pi calls this for the first chat and for every later one: /new,
      // /resume, /fork, /clone and /import.
      (opts) =>
        sessionLock.switchTo(opts.sessionManager, async () => {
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
            sessionSwitchRefusal: (sessionFile) => sessionLock.refusalFor(sessionFile),
          });
          return {
            ...result,
            services,
            diagnostics: services.diagnostics,
          };
        }),
      { cwd, agentDir, sessionManager },
    );
    sessionLock.sync();
    const interactiveMode = new InteractiveMode(runtime, {
      modelFallbackMessage: shouldSuppressFallbackMessage
        ? undefined
        : runtime.modelFallbackMessage,
    });
    await interactiveMode.run();
  } finally {
    clearInterval(writerLockHeartbeat);
    await runtime?.dispose();
    sessionLock.release();
    await tuiCoordinator.close();
  }
}

await main();
