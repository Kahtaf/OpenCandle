import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { type AgentSession, ModelRegistry, SessionManager } from "@earendil-works/pi-coding-agent";
import { buildDoctorReport } from "../../src/doctor/report.js";
import { readJsonBody, writeJson } from "../../src/infra/http-json.js";
import { asRecord } from "../../src/infra/untyped-values.js";
import { MarketStateService } from "../../src/market-state/service.js";
import { initDefaultDatabase } from "../../src/memory/sqlite.js";
import { probeProviderStatus } from "../../src/onboarding/provider-status.js";
import {
  clearPendingSessionAction,
  hasAcceptedSessionAction,
  hasPendingSessionAction,
  recordAcceptedSessionAction,
  recordPendingSessionAction,
} from "../../src/pi/session-action-dedupe.js";
import {
  finishSessionRun,
  getSessionCancellationState,
  type SessionCancellationState,
  type SessionCancellationToken,
  startSessionRun,
} from "../../src/pi/session-cancellation.js";
import { getSessionCoordinator } from "../../src/pi/session-core.js";
import type { ChatEvent } from "../shared/chat-events.js";
import {
  buildDispatchedPromptFromState,
  chatRunAttachmentLabel,
  type ParsedChatRunBody,
  parseChatRunBody,
  shouldPersistOriginalInputMarker,
} from "../shared/chat-run-input.js";
import { createLiveChatEventAdapter } from "../shared/live-chat-event-adapter.js";
import { getInstrumentQuoteSnapshot, searchInstrumentCandidates } from "../shared/market-data.js";
import { sessionEntriesToChatEvents } from "./chat-event-adapter.js";
import { persistUnflushedSession } from "./durable-session-persist.js";
import type { DetachedSessionRegistry } from "./gui-session-manager.js";
import type { ToolInvokeController } from "./invoke-tool.js";
import {
  createLocalSessionCoordinator,
  type LocalSessionCoordinator,
  type SessionActionResult,
} from "./local-session-coordinator.js";
import type { MarketIndicesSnapshotStore } from "./market-indices-snapshot-store.js";
import {
  buildMarketStateSnapshot,
  getInstrumentHistorySnapshot,
  getInstrumentOverviewSnapshot,
  getSavedMarketStateSymbols,
} from "./market-state-api.js";
import { buildModelSetupState, type ModelSetupController } from "./model-setup.js";
import {
  deleteStoredPreference,
  deleteStoredToolDefault,
  getPreferencesSnapshot,
  type PreferencesSnapshot,
} from "./preferences-api.js";
import { isTrustedPrivateApiRequest, privateApiCookieHeader } from "./private-api-access.js";
import { projectDashboard } from "./projector.js";
import { createPromptObservation, observePromptEvent } from "./prompt-observation.js";
import type { QuoteSnapshotStore } from "./quote-snapshot-store.js";
import {
  applyGuiRunCancellation,
  createGuiRunRegistry,
  type GuiRunRegistry,
} from "./run-cancellation.js";
import {
  buildRunStoppedMarker,
  endsInUnfinishedTurn,
  RUN_STOPPED_CUSTOM_TYPE,
} from "./run-stop-marker.js";
import {
  promptAndSettle,
  type SessionActionsController,
  SessionBusyError,
} from "./session-actions.js";
import { waitForNewEntryId, waitWithStallGuard } from "./session-entry-wait.js";
import { listDisplaySessions } from "./session-list.js";
import { fetchTickerLineSparkline } from "./ticker-line-sparkline.js";
import { buildCatalog } from "./tool-metadata.js";
import {
  acquireWriterLock,
  isCoordinatorOwnerAlive,
  readWriterLock,
  releaseWriterLock,
  shouldBlockFailedCoordinatorAction,
  startWriterLockHeartbeat,
  writerLockScopeForSession,
} from "./writer-lock.js";
import {
  broadcastModelSetupChange,
  isHeldByAnotherProcess,
  reenableProvider,
  type WsHub,
} from "./ws-hub.js";

interface GuiHttpRouteOptions {
  host: string;
  port: number;
  webDist: string;
  role: string;
  cwd: string;
  agentDir: string;
  sessionDir: string;
  privateApiSessionToken: string;
  localCoordinatorEndpoint: string;
  localCoordinatorSecret: string;
  allowRemotePrivateApi: boolean;
  syncCurrentWriterLockScope?: () => void;
  getAddonProblems?: () => readonly string[];
  getSession: () => AgentSession;
  getSessionManager: () => SessionManager;
  createSessionForManager: (sessionManager: SessionManager) => Promise<{
    session: AgentSession;
    // Resolves once the session is idle AND any workflow it dispatched has
    // settled; see disposeAfterSettled. Without it, disposal is immediate.
    waitForSettled?: () => Promise<void>;
  }>;
  wsHub: WsHub;
  modelSetupController: ModelSetupController;
  sessionActionsController: SessionActionsController;
  toolInvokeController: ToolInvokeController;
  quoteSnapshotStore: QuoteSnapshotStore;
  indicesSnapshotStore: MarketIndicesSnapshotStore;
  /** Defaults to a fresh coordinator (tests). */
  localSessionCoordinator?: LocalSessionCoordinator;
  /** Settles a stopped session's open ask_user questions as cancelled. */
  cancelAskUserPromptsForSession?: (sessionId: string) => void;
  /** Injectable active-run registry (tests); defaults to a fresh registry. */
  runRegistry?: GuiRunRegistry;
  /** Fresh sessions started while the current session was running. */
  detachedSessions?: Pick<DetachedSessionRegistry, "get">;
}

export function createHttpRequestHandler(options: GuiHttpRouteOptions) {
  options.runRegistry ??= createGuiRunRegistry();
  const activeGuiRuns = options.runRegistry;
  const runCoordinator = options.localSessionCoordinator ?? createLocalSessionCoordinator();

  // One failing request answers 500 and leaves every other tab and run alone.
  // A rejection here would reach the process guard, which exits the server.
  return async function handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    try {
      await routeHttpRequest(req, res);
    } catch (error) {
      console.error(
        `[opencandle-gui] event=http_request_failed method=${req.method} path=${JSON.stringify(
          req.url?.split("?")[0] ?? "",
        )} error=${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      );
      if (res.headersSent) res.destroy();
      else writeJson(res, { error: "OpenCandle could not complete this request." }, 500);
    }
  };

  async function routeHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${options.host}:${options.port}`);
    if (url.pathname === "/health") {
      writeJson(res, { ok: true, role: options.role });
      return;
    }

    if (url.pathname === "/api/bootstrap" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Bootstrap API", options)) return;
      writeJson(res, await options.wsHub.buildBootstrapPayload());
      return;
    }

    if (url.pathname === "/api/session/new" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Session API", options)) return;
      if (options.role !== "writer") {
        writeJson(
          res,
          { error: "OpenCandle is reconnecting to this session.", code: "syncing" },
          409,
        );
        return;
      }
      let created: Awaited<ReturnType<SessionActionsController["handleNewSession"]>>;
      try {
        created = await options.sessionActionsController.handleNewSession({ allowDetached: true });
      } catch (error) {
        if (error instanceof SessionBusyError) {
          writeJson(res, { error: error.message, code: error.code }, 409);
          return;
        }
        throw error;
      }
      const detachedSessionManager = created?.detachedSessionManager;
      if (detachedSessionManager) {
        // The current session is still running and stays the server's current
        // one; the browser routes to this separate session by id.
        writeJson(res, {
          ...(await buildSessionBootstrapPayload(options, detachedSessionManager)),
          detached: true,
        });
        return;
      }
      options.wsHub.broadcastState();
      options.wsHub.broadcastSessions();
      writeJson(res, await options.wsHub.buildBootstrapPayload());
      return;
    }

    if (url.pathname === "/api/sessions" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Session API", options)) return;
      writeJson(res, {
        currentSessionId: options.getSessionManager().getSessionId(),
        role: options.role,
        sessions: await listDisplaySessions(options.cwd, options.sessionDir),
      });
      return;
    }

    const sessionBootstrapId = sessionIdFromRoute(url.pathname, "bootstrap");
    if (sessionBootstrapId && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Session API", options)) return;
      const sessionManager = await resolveSessionManagerById(options, sessionBootstrapId);
      if (!sessionManager) {
        writeJson(res, { error: "Unknown saved session" }, 404);
        return;
      }
      writeJson(res, await buildSessionBootstrapPayload(options, sessionManager));
      return;
    }

    if (url.pathname === "/api/session/events" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Session API", options)) return;
      writeJson(res, {
        sessionId: options.getSessionManager().getSessionId(),
        role: options.role,
        events: options.wsHub.currentChatEvents(),
      });
      return;
    }

    if (url.pathname === "/api/model-setup/refresh" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Model setup API", options)) return;
      await handleTrustedGuiMutation(req, res, options, async () => {
        await options.getSession().modelRuntime.refresh();
        options.wsHub.broadcastModelSetup();
      });
      return;
    }

    if (url.pathname === "/api/model-setup/api-key" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Model setup API", options)) return;
      await handleTrustedGuiMutation(req, res, options, async (body) => {
        const target = await options.modelSetupController.handleSaveModelApiKey(
          String(body.provider ?? ""),
          String(body.apiKey ?? ""),
          optionalSessionId(body),
        );
        options.wsHub.broadcastModelSetup();
        const notice = target?.notice;
        if (target && !target.current && target.sessionManager) {
          options.wsHub.broadcastSessionSnapshot(target.sessionManager);
          return { sessionManager: target.sessionManager, notice };
        }
        return { notice };
      });
      return;
    }

    if (url.pathname === "/api/model-setup/model" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Model setup API", options)) return;
      await handleTrustedGuiMutation(req, res, options, async (body) => {
        const target = await options.modelSetupController.handleSelectModel(
          String(body.provider ?? ""),
          String(body.modelId ?? ""),
          optionalSessionId(body),
          ...(body.saveDefault === true ? [{ saveDefault: true }] : []),
        );
        if (body.saveDefault === true) options.wsHub.broadcastModelSetup();
        const sessionManager = broadcastModelSetupChange(options.wsHub, target);
        return { sessionManager, notice: target?.notice };
      });
      return;
    }

    if (url.pathname === "/api/model-setup/thinking" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Model setup API", options)) return;
      await handleTrustedGuiMutation(req, res, options, async (body) => {
        const target = await options.modelSetupController.handleSetThinkingLevel?.(
          String(body.level ?? ""),
          optionalSessionId(body),
        );
        return broadcastModelSetupChange(options.wsHub, target);
      });
      return;
    }

    if (url.pathname === "/api/provider-setup/api-key" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Provider setup API", options)) return;
      await handleTrustedGuiMutation(req, res, options, async (body) => {
        await options.modelSetupController.handleSaveProviderApiKey(
          String(body.providerId ?? ""),
          String(body.apiKey ?? ""),
        );
        options.wsHub.broadcast({ type: "catalog", catalog: buildCatalog() });
      });
      return;
    }

    if (url.pathname === "/api/provider-setup/reenable" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Provider setup API", options)) return;
      if (refusedSavedStateChange(res, options)) return;
      await handleTrustedGuiMutation(req, res, options, async (body) => {
        reenableProvider(String(body.providerId ?? ""));
        options.wsHub.broadcast({ type: "catalog", catalog: buildCatalog() });
      });
      return;
    }

    if (url.pathname === "/api/preferences" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Preferences API", options)) return;
      writeJson(res, getPreferencesSnapshot());
      return;
    }

    if (url.pathname === "/api/preferences/delete" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Preferences API", options)) return;
      await handleTrustedPreferencesMutation(req, res, options, (body) =>
        deleteStoredPreference(String(body.namespace ?? ""), String(body.key ?? "")),
      );
      return;
    }

    if (url.pathname === "/api/tool-defaults/delete" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Preferences API", options)) return;
      await handleTrustedPreferencesMutation(req, res, options, (body) =>
        deleteStoredToolDefault(String(body.toolName ?? ""), String(body.paramPath ?? "")),
      );
      return;
    }

    if (url.pathname === "/api/market-state" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Market-state API", options)) return;
      writeJson(res, buildMarketStateSnapshot());
      return;
    }

    if (url.pathname === "/api/market-state/quotes" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Market-state API", options)) return;
      writeJson(res, await options.quoteSnapshotStore.get());
      return;
    }

    if (url.pathname === "/api/market-state/indices" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Market-state API", options)) return;
      writeJson(res, await options.indicesSnapshotStore.get());
      return;
    }

    if (url.pathname === "/api/market-state/sparkline" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Market-state API", options)) return;
      const result = await fetchTickerLineSparkline(
        url.searchParams.get("symbol") ?? "",
        url.searchParams.get("assetType") ?? "",
      );
      if (result.status !== "ok") {
        writeJson(res, { error: result.reason }, result.status === "invalid_request" ? 400 : 502);
        return;
      }
      // Same body and STALE marker as Ticker Line's own JSON, so the browser
      // reads the proxy and the hosted direct fetch with one parser.
      const { dataAsOf, svg, stale } = result.sparkline;
      res.writeHead(200, {
        "content-type": "application/json",
        ...(stale ? { "x-cache": "STALE" } : {}),
      });
      res.end(JSON.stringify({ dataAsOf, svg }));
      return;
    }

    if (url.pathname === "/api/doctor" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Diagnostics API", options)) return;
      writeJson(
        res,
        await buildDoctorReport({
          cwd: options.cwd,
          agentDir: options.agentDir,
          includeSessions: url.searchParams.get("sessions") === "1",
          gui: {
            host: options.host,
            port: options.port,
            role: options.role,
          },
          addonProblems: options.getAddonProblems?.(),
          modelSetup: doctorModelSetup(options.modelSetupController),
        }),
      );
      return;
    }

    if (url.pathname === "/api/instruments/search" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Market-state API", options)) return;
      writeJson(res, await searchInstrumentCandidates(url.searchParams.get("q") ?? ""));
      return;
    }

    if (url.pathname === "/api/instruments/quote" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Market-state API", options)) return;
      writeJson(res, await getInstrumentQuoteSnapshot(url.searchParams.get("symbol") ?? ""));
      return;
    }

    if (url.pathname === "/api/instruments/overview" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Market-state API", options)) return;
      writeJson(res, await getInstrumentOverviewSnapshot(url.searchParams.get("symbol") ?? ""));
      return;
    }

    if (url.pathname === "/api/instruments/history" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Market-state API", options)) return;
      const snapshot = await getInstrumentHistorySnapshot(
        url.searchParams.get("symbol") ?? "",
        url.searchParams.get("range") ?? "1D",
      );
      if (snapshot.status === "invalid_request") {
        writeJson(res, snapshot, 400);
        return;
      }
      writeJson(res, snapshot);
      return;
    }

    if (url.pathname === "/api/diagnostics/twitter-cli" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Diagnostics API", options)) return;
      const mode = url.searchParams.get("mode") === "session" ? "session" : "install";
      const force = url.searchParams.get("force") === "1";
      writeJson(res, await probeProviderStatus("twitter", { mode, force }));
      return;
    }

    if (url.pathname === "/api/diagnostics/reddit-cli" && req.method === "GET") {
      if (!allowTrustedGuiRequest(req, res, "Diagnostics API", options)) return;
      const mode = url.searchParams.get("mode") === "session" ? "session" : "install";
      const force = url.searchParams.get("force") === "1";
      writeJson(res, await probeProviderStatus("reddit", { mode, force }));
      return;
    }

    if (url.pathname === "/api/local-coordinator/chat-run" && req.method === "POST") {
      if (!allowLocalCoordinatorRequest(req, res, options)) return;
      const body = asRecord(await readJsonBody(req));
      if (!requireSessionActionFields(res, body)) return;
      if (!(await waitForSessionChanges(res, options, String(body.sessionId)))) return;
      const sessionManager = await resolveSessionManagerById(options, String(body.sessionId));
      if (!sessionManager) {
        writeJson(res, { error: "Unknown saved session" }, 404);
        return;
      }
      // allowProxy: false — this endpoint is the proxy target; re-proxying loops.
      await handleSseChatRun(
        res,
        options,
        activeGuiRuns,
        runCoordinator,
        sessionManager,
        body,
        false,
      );
      return;
    }

    if (url.pathname === "/api/local-coordinator/run-cancel" && req.method === "POST") {
      if (!allowLocalCoordinatorRequest(req, res, options)) return;
      const body = asRecord(await readJsonBody(req));
      if (!requireSessionActionFields(res, body)) return;
      if (String(body.actionType ?? "") !== "run.cancel") {
        writeJson(res, { error: "Unknown coordinator action" }, 400);
        return;
      }
      const sessionManager = await resolveSessionManagerById(options, String(body.sessionId ?? ""));
      if (!sessionManager) {
        writeJson(res, { error: "Unknown saved session" }, 404);
        return;
      }
      await handleRunCancel(res, activeGuiRuns, runCoordinator, sessionManager, body, false);
      return;
    }

    if (url.pathname === "/api/tool-invoke" && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Tool invoke API", options)) return;
      const body = asRecord(await readJsonBody(req));
      if (!requireSessionActionFields(res, body)) return;
      await handleToolInvokeRequest(res, options, body, true);
      return;
    }

    if (url.pathname === "/api/local-coordinator/tool-invoke" && req.method === "POST") {
      if (!allowLocalCoordinatorRequest(req, res, options)) return;
      const body = asRecord(await readJsonBody(req));
      if (!requireSessionActionFields(res, body)) return;
      await handleToolInvokeRequest(res, options, body, false);
      return;
    }

    if (url.pathname === "/api/local-coordinator/ask-user" && req.method === "POST") {
      if (!allowLocalCoordinatorRequest(req, res, options)) return;
      const body = asRecord(await readJsonBody(req));
      if (!requireSessionActionFields(res, body)) return;
      const payload = asRecord(body.payload);
      try {
        const action = {
          actionId: String(body.actionId ?? ""),
          sessionId: String(body.sessionId ?? ""),
          allowProxy: false,
        };
        if (body.actionType === "ask_user.answer") {
          await options.sessionActionsController.handleAskUserAnswer(
            String(payload.id ?? ""),
            payload.answer,
            action,
          );
        } else if (body.actionType === "ask_user.cancel") {
          await options.sessionActionsController.handleAskUserCancel(
            String(payload.id ?? ""),
            action,
          );
        } else {
          writeJson(res, { error: "Unknown ask_user action" }, 400);
          return;
        }
        writeJson(res, { ok: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        writeJson(res, { error: message }, 409);
      }
      return;
    }

    const runSessionId = sessionIdFromRoute(url.pathname, "runs");
    if (runSessionId && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Chat run API", options)) return;
      const body = asRecord(await readJsonBody(req));
      if (!requireSessionActionFields(res, { ...body, sessionId: runSessionId }, false)) return;
      if (!(await waitForSessionChanges(res, options, runSessionId))) return;
      const sessionManager = await resolveSessionManagerById(options, runSessionId);
      if (!sessionManager) {
        writeJson(res, { error: "Unknown saved session" }, 404);
        return;
      }
      // allowProxy: true — forward to a live coordinator owned by another
      // process.
      await handleSseChatRun(
        res,
        options,
        activeGuiRuns,
        runCoordinator,
        sessionManager,
        body,
        true,
      );
      return;
    }

    const runCancelSessionId = sessionIdFromRoute(url.pathname, "run-cancel");
    if (runCancelSessionId && req.method === "POST") {
      if (!allowTrustedGuiRequest(req, res, "Chat run API", options)) return;
      const body = asRecord(await readJsonBody(req));
      if (!requireSessionActionFields(res, { ...body, sessionId: runCancelSessionId }, false))
        return;
      const sessionManager = await resolveSessionManagerById(options, runCancelSessionId);
      if (!sessionManager) {
        writeJson(res, { error: "Unknown saved session" }, 404);
        return;
      }
      await handleRunCancel(res, activeGuiRuns, runCoordinator, sessionManager, body, true);
      return;
    }

    await serveStaticAsset(url.pathname, res, options);
  }
}

async function handleToolInvokeRequest(
  res: ServerResponse,
  options: GuiHttpRouteOptions,
  body: Record<string, unknown>,
  // False on the proxy target; re-proxying there would loop.
  allowProxy: boolean,
): Promise<void> {
  let ack: unknown;
  await options.toolInvokeController.handleToolInvokeMessage(
    { send: (message) => (ack = message) },
    {
      requestId: "http-tool",
      actionId: String(body.actionId ?? ""),
      sessionId: String(body.sessionId ?? ""),
      toolName: String(body.toolName ?? ""),
      args: asRecord(body.args),
      allowProxy,
      ...(body.recordTranscript === false ? { recordTranscript: false } : {}),
    },
  );
  const message = asRecord(ack);
  const result = asRecord(message.result);
  if (message.ok === true && result.toolCallId) {
    writeJson(res, { result });
  } else {
    const error = String(asRecord(message.error).message ?? "Tool invocation failed");
    writeJson(res, { error }, 409);
  }
}

async function handleSseChatRun(
  res: ServerResponse,
  options: GuiHttpRouteOptions,
  activeGuiRuns: GuiRunRegistry,
  runCoordinator: LocalSessionCoordinator,
  runSessionManager: SessionManager,
  body: Record<string, unknown>,
  // The browser-facing runs route must forward to a live coordinator owned by
  // another process, while the local-coordinator endpoint IS the proxy target
  // and re-proxying there would loop.
  allowProxy: boolean,
): Promise<void> {
  const parsed = parseChatRunBody(body);
  if (!parsed.ok) {
    writeJson(res, { error: parsed.error }, 400);
    return;
  }
  const currentSessionManager = options.getSessionManager();
  const requestedSessionId = String(body.sessionId ?? "").trim();
  const sessionId = runSessionManager.getSessionId();
  if (requestedSessionId && requestedSessionId !== sessionId) {
    writeJson(
      res,
      { error: "Session route and request body disagree", code: "session_changed" },
      409,
    );
    return;
  }

  const actionId = String(body.actionId ?? "").trim();
  const shouldProxyChatRun = allowProxy && canProxyChatRunToCoordinator(runSessionManager);
  if (
    shouldProxyChatRun &&
    (await forwardToCoordinator(res, runSessionManager, "chat-run", body)) === "forwarded"
  ) {
    const useCurrentSession =
      currentSessionManager.getSessionFile() === runSessionManager.getSessionFile();
    await broadcastFreshRunSessionSnapshot(options, runSessionManager, useCurrentSession);
    return;
  }
  if (hasAcceptedSessionAction(runSessionManager, actionId)) {
    writeJson(res, { ok: true, duplicate: true });
    return;
  }
  if (
    hasPendingSessionAction(runSessionManager, actionId) ||
    (shouldProxyChatRun && shouldBlockFailedCoordinatorAction(runSessionManager))
  ) {
    writeJson(res, { error: "OpenCandle is reconnecting to this session.", code: "syncing" }, 409);
    return;
  }

  let result: SessionActionResult<{ streamed: boolean }>;
  try {
    result = await runCoordinator.runSessionAction(
      { sessionId, actionId, actionType: "chat.prompt" },
      async () => {
        const admitted = await streamAcceptedSseChatRun({
          res,
          options,
          activeGuiRuns,
          currentSessionManager,
          runSessionManager,
          sessionId,
          parsedRun: parsed.value,
          actionId,
        });
        if (!admitted) throw new SessionActionNotAdmitted();
        return { streamed: true };
      },
    );
  } catch (error) {
    if (error instanceof SessionActionNotAdmitted) return;
    throw error;
  }
  if (!result.ok) {
    writeJson(
      res,
      {
        error: result.message,
        code: result.code,
        ...(result.activeActionId ? { activeActionId: result.activeActionId } : {}),
      },
      409,
    );
    return;
  }
  if (result.duplicate && !res.headersSent) {
    writeJson(res, { ok: true, duplicate: true });
  }
}

export function canProxyChatRunToCoordinator(runSessionManager: SessionManager): boolean {
  const lock = readWriterLock(writerLockScopeForSession(runSessionManager));
  return hasLiveCoordinatorLock(lock);
}

/**
 * Outcome of trying to hand a request to a foreign owner.
 * - `not_forwarded`: no live foreign owner lock; the caller may handle locally.
 * - `forwarded`: the owner response was relayed to the client.
 * - `failed`: a live foreign owner was identified but could not be reached.
 */
type CoordinatorForwardOutcome = "not_forwarded" | "forwarded" | "failed";

async function forwardToCoordinator(
  res: ServerResponse,
  runSessionManager: SessionManager,
  route: "chat-run" | "run-cancel",
  body: Record<string, unknown>,
): Promise<CoordinatorForwardOutcome> {
  const lock = readWriterLock(writerLockScopeForSession(runSessionManager));
  if (!hasLiveCoordinatorLock(lock)) return "not_forwarded";
  const endpoint = new URL(`/api/local-coordinator/${route}`, lock.coordinatorEndpoint);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-opencandle-coordinator-secret": lock.coordinatorSecret,
      },
      body: JSON.stringify({ ...body, sessionId: runSessionManager.getSessionId() }),
    });
  } catch {
    return "failed";
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) {
    for await (const chunk of response.body) {
      res.write(chunk);
    }
  }
  res.end();
  return "forwarded";
}

/**
 * Explicit session- and original-action-targeted cancellation. The target
 * action id must name the run currently active for the session; a stale Stop
 * (older action id) is acknowledged without cancelling the newer run.
 */
async function handleRunCancel(
  res: ServerResponse,
  activeGuiRuns: GuiRunRegistry,
  runCoordinator: LocalSessionCoordinator,
  runSessionManager: SessionManager,
  body: Record<string, unknown>,
  allowProxy: boolean,
): Promise<void> {
  const targetActionId = String(body.targetActionId ?? "").trim();
  if (!targetActionId) {
    writeJson(res, { error: "targetActionId is required" }, 400);
    return;
  }
  const sessionId = runSessionManager.getSessionId();
  if (allowProxy) {
    // The owner endpoint requires the coordinator action type. Set it after the
    // spread, so a caller-supplied value can never override it.
    const outcome = await forwardToCoordinator(res, runSessionManager, "run-cancel", {
      ...body,
      actionType: "run.cancel",
    });
    if (outcome === "forwarded") return;
    if (outcome === "failed") {
      // A live foreign owner could not be reached. Fail closed so the browser
      // surfaces the unconfirmed-stop message instead of reading a local
      // "no active run" as an idle success.
      writeJson(
        res,
        {
          error: "Could not reach the session owner to confirm the run stopped.",
          code: "cancel_forward_failed",
        },
        503,
      );
      return;
    }
  }

  const result = await runCoordinator.runSessionAction(
    { sessionId, actionId: String(body.actionId ?? "").trim(), actionType: "run.cancel" },
    async () => activeGuiRuns.cancel(sessionId, targetActionId),
  );
  if (!result.ok) {
    writeJson(res, { error: result.message, code: result.code }, 409);
    return;
  }
  const outcome = result.result;
  writeJson(res, {
    ok: true,
    ...outcome,
    ...(result.duplicate && outcome.cancelled ? { duplicate: true } : {}),
  });
}

function hasLiveCoordinatorLock(
  lock: ReturnType<typeof readWriterLock>,
  staleGraceMs = 15_000,
): lock is NonNullable<ReturnType<typeof readWriterLock>> & {
  coordinatorEndpoint: string;
  coordinatorSecret: string;
} {
  if (!lock?.coordinatorEndpoint || !lock.coordinatorSecret || lock.pid === process.pid) {
    return false;
  }
  const heartbeat = Date.parse(lock.lastHeartbeat);
  const hasFreshHeartbeat = Number.isFinite(heartbeat) && Date.now() - heartbeat <= staleGraceMs;
  return hasFreshHeartbeat && isCoordinatorOwnerAlive(lock.pid);
}

async function streamAcceptedSseChatRun({
  res,
  options,
  activeGuiRuns,
  currentSessionManager,
  runSessionManager,
  sessionId,
  parsedRun,
  actionId,
}: {
  res: ServerResponse;
  options: GuiHttpRouteOptions;
  activeGuiRuns: GuiRunRegistry;
  currentSessionManager: SessionManager;
  runSessionManager: SessionManager;
  sessionId: string;
  parsedRun: ParsedChatRunBody;
  actionId: string;
}): Promise<boolean> {
  const prompt = parsedRun.prompt;
  // Name the run that owns the session so a client that just stopped that
  // run can wait for its release without queueing behind any other run.
  const writeSessionBusy = () => {
    const activeActionId = activeGuiRuns.activeActionId(sessionId);
    writeJson(
      res,
      {
        error: "Session already has an active run",
        code: "session_busy",
        ...(activeActionId ? { activeActionId } : {}),
      },
      409,
    );
  };
  // Admission is the session's busy state in this process: register it
  // before any await or session creation so a Stop that lands while the run
  // is still being set up is remembered and applied, and a stored chat's
  // model change sees the run before the run holds the writer lock.
  const runHandle = activeGuiRuns.start({ sessionId, actionId });
  if (!runHandle) {
    writeSessionBusy();
    return false;
  }
  let runCancellationState: SessionCancellationState | null = null;
  let runToken: SessionCancellationToken | null = null;
  let acquiredLockScope = "";
  let lockHeartbeat: ReturnType<typeof setInterval> | undefined;
  let createdSession: {
    session: AgentSession;
    waitForSettled?: () => Promise<void>;
  } | null = null;
  let runOwnershipReleased = false;
  // The busy guard, heartbeat, and writer lock are one unit of run
  // ownership: release them together, exactly once, and only after the
  // deferred session disposal has finished. This is defined before the first
  // setup await so that ANY unsuccessful exit after the run handle was
  // registered -- prompt dispatch, writer-lock storage, session creation, or
  // any other setup throw -- can never leak ownership and wedge the session
  // on 409 session_busy after the underlying fault recovers.
  const releaseRunOwnership = () => {
    if (runOwnershipReleased) return;
    runOwnershipReleased = true;
    activeGuiRuns.finish(runHandle);
    if (runCancellationState && runToken) finishSessionRun(runCancellationState, runToken);
    if (lockHeartbeat) clearInterval(lockHeartbeat);
    if (acquiredLockScope) releaseWriterLock(acquiredLockScope);
    // Reloaded clients have no request stream. Publish ownership release even
    // when there is no further transcript event to clear their Stop control.
    if (useCurrentSession) options.wsHub.broadcastState();
    else options.wsHub.broadcastSessionSnapshot(runSessionManager);
    options.wsHub.broadcastSessions();
  };

  let dispatchedPrompt = "";
  let promptImages: Array<{ type: "image"; data: string; mimeType: string }> = [];
  let inputAttachmentLabels: Array<{ kind: string; label: string }> = [];
  let useCurrentSession = false;
  let runSession: AgentSession;
  try {
    try {
      dispatchedPrompt = await buildDispatchedPrompt(parsedRun);
    } catch (error) {
      // Prompt dispatch is a client/state problem, not an infrastructure one.
      throw new RunSetupRejected(error instanceof Error ? error.message : String(error), 400);
    }
    promptImages = parsedRun.images.map((image) => ({
      type: "image" as const,
      data: image.data,
      mimeType: image.mimeType,
    }));
    const attachmentLabels = parsedRun.attachments.map((attachment) => ({
      kind: attachment.kind,
      label: chatRunAttachmentLabel(attachment),
    }));
    inputAttachmentLabels = [
      ...promptImages.map((image, index) => ({
        kind: "image",
        label: `${image.mimeType || "image"} #${index + 1}`,
      })),
      ...attachmentLabels,
    ];

    useCurrentSession =
      currentSessionManager.getSessionFile() === runSessionManager.getSessionFile();
    const needsWriterLock = !useCurrentSession || options.role !== "writer";
    if (needsWriterLock) {
      const lockScope = writerLockScopeForSession(runSessionManager);
      const lockResult = await acquireWriterLock(lockScope, "gui", {
        coordinatorEndpoint: options.localCoordinatorEndpoint,
        coordinatorSecret: options.localCoordinatorSecret,
      });
      if (lockResult.role !== "writer") {
        throw new RunSetupRejected("OpenCandle is reconnecting to this session.", 409, "syncing");
      }
      acquiredLockScope = lockScope;
      lockHeartbeat = startWriterLockHeartbeat(lockScope);
    }

    createdSession = useCurrentSession
      ? null
      : await options.createSessionForManager(runSessionManager);

    runSession = createdSession?.session ?? options.getSession();
    // Wire explicit cancellation now that the session exists. If a Stop already
    // arrived, setApplyCancel fires immediately and the run token is cancelled
    // before prompt() reaches the extension input hook.
    runCancellationState = getSessionCancellationState(runSession) ?? null;
    runToken = runCancellationState ? startSessionRun(runCancellationState) : null;
    runHandle.setApplyCancel(() =>
      applyGuiRunCancellation({
        token: runToken,
        coordinator: getSessionCoordinator(runSession),
        session: runSession,
        cancelPendingQuestions: () => options.cancelAskUserPromptsForSession?.(sessionId),
      }),
    );
    // Name the chat after what the user typed. A workflow command such as
    // `/analyze AAPL` counts: otherwise the name falls back to Pi's first
    // message, the expanded internal workflow prompt.
    const userFacingPrompt =
      !prompt.startsWith("/") || shouldPersistOriginalInputMarker(prompt, inputAttachmentLabels);
    if (userFacingPrompt && !runSessionManager.getSessionName()) {
      runSessionManager.appendSessionInfo(
        prompt.length > 80 ? `${prompt.slice(0, 77)}...` : prompt,
      );
    }
  } catch (error) {
    try {
      // Nothing was prompted yet, so there is no workflow to wait for.
      createdSession?.session.dispose();
    } finally {
      releaseRunOwnership();
    }
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof RunSetupRejected) {
      writeJson(res, { error: message, ...(error.code ? { code: error.code } : {}) }, error.status);
    } else {
      // Writer-lock storage, session creation, or other setup infrastructure
      // threw after the handle was registered: fail closed with 500 and no
      // lingering ownership.
      writeJson(res, { error: message }, 500);
    }
    return false;
  }

  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
  });

  let seq = 1;
  const runId = `gui-run-${Date.now()}`;
  // A Stop that landed while setup was awaiting (prompt dispatch, writer lock,
  // session creation) must keep the queued prompt from ever starting. The
  // token cancel above only reaches the extension input hook, which slash
  // commands such as `/analyze` never pass through.
  const cancelledDuringSetup = runHandle.cancelRequested;
  // The transcript shows an interrupted turn as Stopped while it is the last
  // one. Record that before another turn follows it.
  if (endsInUnfinishedTurn(runSessionManager.getEntries())) {
    runSessionManager.appendCustomEntry(
      RUN_STOPPED_CUSTOM_TYPE,
      buildRunStoppedMarker([], { actionId: "", prompt: "" }),
    );
  }
  const beforeEntries = runSessionManager.getEntries();
  const beforeCount = beforeEntries.length;
  const beforeIds = new Set(beforeEntries.map((entry) => entry.id));
  const lastEntryId = () => runSessionManager.getEntries().at(-1)?.id;
  writeSse(res, {
    type: "run.started",
    runId,
    sessionId,
    lastEntryId: lastEntryId(),
    seq: seq++,
  });
  res.flushHeaders?.();
  const liveStartSeq = seq;
  const liveAdapter = createLiveChatEventAdapter({
    runId,
    sessionId,
    startSeq: seq,
    emit: (event) => writeSse(res, event),
    originalPrompt: prompt,
    dispatchedPrompt,
    originalAttachments: inputAttachmentLabels,
  });
  const observation = createPromptObservation();
  let originalInputMarkerAppended = false;
  const appendOriginalInputMarker = () => {
    if (
      !shouldPersistOriginalInputMarker(prompt, inputAttachmentLabels) ||
      originalInputMarkerAppended
    ) {
      return;
    }
    runSessionManager.appendCustomEntry("opencandle-user-input", {
      original: prompt,
      attachments: inputAttachmentLabels,
    });
    originalInputMarkerAppended = true;
  };
  let actionAccepted = false;
  const recordAcceptedAction = () => {
    if (actionAccepted) return;
    appendOriginalInputMarker();
    recordAcceptedSessionAction(runSessionManager, actionId);
    if (useCurrentSession) options.syncCurrentWriterLockScope?.();
    actionAccepted = true;
  };

  // A new chat is listed once Pi has saved its first reply, which a workflow
  // run reaches long before it ends.
  let listed = isSessionPersisted(runSessionManager);
  const unsubscribeLive = runSession.subscribe((event) => {
    liveAdapter.handle(event);
    if (!listed && event.type === "turn_end" && isSessionPersisted(runSessionManager)) {
      listed = true;
      options.wsHub.broadcastSessions();
    }
    observePromptEvent(observation, event);
    if (
      !prompt.startsWith("/") &&
      !actionAccepted &&
      observation.userTexts.some((text) => text.trim() === dispatchedPrompt.trim())
    ) {
      recordAcceptedAction();
    }
  });

  try {
    if (cancelledDuringSetup) {
      // Nothing was dispatched: no pending action and no turn. Record the
      // prompt as a stopped turn, the same trace the extension input hook
      // writes for a turn stopped while routing, and persist it: a new chat
      // has no session file until Pi flushes its first assistant reply, so
      // without this a reload of the session URL opened an empty chat. The
      // action stays unaccepted so Retry mints a fresh run. Settle as a
      // stopped run, never as a completed one; finally releases ownership and
      // ends the stream.
      appendOriginalInputMarker();
      runSessionManager.appendCustomEntry("opencandle-run-cancelled", {
        text: dispatchedPrompt || prompt,
      });
      persistUnflushedSession(runSessionManager);
      await broadcastRunSessionSnapshot(options, runSessionManager, useCurrentSession);
      writeSse(res, {
        type: "run.failed",
        runId,
        sessionId,
        error: { message: "Run stopped." },
        lastEntryId: lastEntryId(),
        seq,
      });
      return actionAccepted;
    }
    recordPendingSessionAction(runSessionManager, actionId);
    appendOriginalInputMarker();
    const modelSetup = buildModelSetupState(
      new ModelRegistry(runSession.modelRuntime),
      runSession.model,
    );
    if (!prompt.startsWith("/") && modelSetup.requirement !== "ready") {
      runSessionManager.appendMessage({ role: "user", content: prompt, timestamp: Date.now() });
      recordAcceptedAction();
      const message =
        modelSetup.requirement === "select_model"
          ? "Choose an available model before chat can run. OpenCandle found configured credentials but no active model."
          : "Connect an AI model before chat can run. Paste a Google Gemini, OpenAI, or Anthropic API key in the setup panel.";
      runSessionManager.appendCustomMessageEntry("opencandle-model-setup", message, true, {
        source: "gui",
        requirement: modelSetup.requirement,
      });
      await broadcastRunSessionSnapshot(options, runSessionManager, useCurrentSession);
    } else {
      await promptAndSettle(
        runSession,
        dispatchedPrompt,
        beforeIds,
        observation,
        promptImages.length > 0 ? { images: promptImages } : undefined,
        () => runHandle.cancelRequested,
      );
      if (runHandle.cancelRequested) {
        // User stopped this run. Keep it terminal: the extension records an
        // interrupted marker for routing-cancelled turns, and the cancellation
        // callback aborts an already-active model/tool run. Do NOT record the
        // action as accepted, so a retry is not mistaken for a duplicate.
        clearPendingSessionAction(runSessionManager, actionId);
        // A Stop during a tool call lets the tool finish, and the next model
        // request then fails with an abort-shaped error persisted as
        // stopReason "error". Record the user's Stop, naming those replies,
        // so the transcript renders the turn as Stopped instead of a model
        // connection failure, live and after reload.
        runSessionManager.appendCustomEntry(
          RUN_STOPPED_CUSTOM_TYPE,
          buildRunStoppedMarker(
            runSessionManager.getEntries().filter((entry) => !beforeIds.has(entry.id)),
            { actionId, prompt },
          ),
        );
        // A Stop that lands before the first assistant reply leaves Pi's
        // SessionManager unflushed: the cancelled-turn marker is in memory
        // only and would vanish on reload. Persist the canonical header +
        // entries now, while writer ownership is held and before the terminal
        // event. Errors propagate to this run's catch, which emits run.failed;
        // the cancel POST only acknowledges delivery, not durability.
        persistUnflushedSession(runSessionManager);
        await broadcastRunSessionSnapshot(options, runSessionManager, useCurrentSession);
      } else {
        recordAcceptedAction();
        await broadcastRunSessionSnapshot(options, runSessionManager, useCurrentSession);
      }
    }
    seq = liveAdapter.nextSeq();
    if (seq === liveStartSeq) {
      await waitForNewEntryId(
        () => runSessionManager.getEntries().map((entry) => entry.id),
        beforeIds,
      );
      const newEntries = runSessionManager
        .getEntries()
        .slice(beforeCount)
        .filter((entry) => !beforeIds.has(entry.id));
      const events = sessionEntriesToChatEvents(newEntries, {
        sessionId,
        updatedAt: new Date().toISOString(),
        startSeq: seq,
      });
      for (const event of events) {
        writeSse(res, event);
        seq = event.seq + 1;
      }
    }
    if (runHandle.cancelRequested) {
      // Terminal, not completed success.
      writeSse(res, {
        type: "run.failed",
        runId,
        sessionId,
        error: { message: "Run stopped." },
        lastEntryId: lastEntryId(),
        seq,
      });
    } else {
      writeSse(res, {
        type: "run.completed",
        runId,
        sessionId,
        lastEntryId: lastEntryId(),
        seq,
      });
    }
  } catch (error) {
    if (!actionAccepted) clearPendingSessionAction(runSessionManager, actionId);
    seq = liveAdapter.nextSeq();
    const message = error instanceof Error ? error.message : String(error);
    if (isModelAuthenticationFailure(error)) {
      runSessionManager.appendCustomMessageEntry(
        "opencandle-model-run-failed",
        `Chat could not authenticate the configured model key. ${message}`,
        true,
        // prompt lets the failure card's Retry re-send this run's prompt even
        // after later prompts change the session's most-recent input.
        { source: "gui", reason: "model_auth", prompt },
      );
      const failureEntry = runSessionManager.getEntries().at(-1);
      if (failureEntry) {
        const failureEvents = sessionEntriesToChatEvents([failureEntry], {
          sessionId,
          updatedAt: new Date().toISOString(),
          startSeq: seq,
        });
        for (const failureEvent of failureEvents) {
          writeSse(res, failureEvent);
          seq = failureEvent.seq + 1;
        }
      }
      await broadcastRunSessionSnapshot(options, runSessionManager, useCurrentSession);
    }
    writeSse(res, {
      type: "run.failed",
      runId,
      sessionId,
      error: { message },
      lastEntryId: lastEntryId(),
      seq,
    });
  } finally {
    unsubscribeLive();
    void disposeAfterSettled(createdSession).finally(releaseRunOwnership);
    res.end();
  }
  return actionAccepted;
}

// A dispatched multi-step workflow (comprehensive_analysis,
// options_screener, ...) keeps sending itself further steps on this session
// well after promptAndSettle returns for the first one, and disposing early
// cancels it silently, with no error or trace entry. Wait for the session to
// settle, without blocking this request's response on the workflow.
//
// The returned promise resolves only after session.dispose() has run so the
// caller can keep run ownership -- the busy-session guard, the writer-lock
// heartbeat, and the writer lock itself -- until the deferred disposal has
// finished, rather than releasing them while the workflow is still writing.
export function disposeAfterSettled(
  createdSession: { session: AgentSession; waitForSettled?: () => Promise<void> } | null,
): Promise<void> {
  if (!createdSession) return Promise.resolve();
  const { session, waitForSettled } = createdSession;
  if (!waitForSettled) {
    session.dispose();
    return Promise.resolve();
  }
  const progress = trackSessionProgress(session);
  return waitWithStallGuard(waitForSettled(), progress.getToken)
    .catch(() => {})
    .finally(() => {
      progress.stop();
      session.dispose();
    });
}

// Session events are the only activity signal that distinguishes a live
// long-running workflow from a hung one; they reset the stall guard's clock
// so a healthy workflow can run for as long as it keeps making progress.
function trackSessionProgress(session: AgentSession): {
  getToken: () => number;
  stop: () => void;
} {
  let token = 0;
  const unsubscribe = session.subscribe(() => {
    token += 1;
  });
  return {
    getToken: () => token,
    stop: () => unsubscribe(),
  };
}

class SessionActionNotAdmitted extends Error {}

/**
 * A deliberate, client-visible setup rejection (bad dispatched prompt, writer
 * lock held by a peer) that still must release run ownership before returning.
 * Anything else thrown from run setup is treated as infrastructure failure and
 * surfaced as 500.
 */
class RunSetupRejected extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "RunSetupRejected";
  }
}

export function isModelAuthenticationFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b(?:401|403|unauthorized|forbidden|authentication|invalid[_ -]?api[_ -]?key|api[_ -]?key[_ -]?invalid|api key not valid)\b/i.test(
    message,
  );
}

async function broadcastRunSessionSnapshot(
  options: GuiHttpRouteOptions,
  sessionManager: SessionManager,
  useCurrentSession: boolean,
): Promise<void> {
  if (useCurrentSession) {
    options.syncCurrentWriterLockScope?.();
    options.wsHub.broadcastState();
  } else {
    options.wsHub.broadcastSessionSnapshot(sessionManager);
  }
}

async function broadcastFreshRunSessionSnapshot(
  options: GuiHttpRouteOptions,
  sessionManager: SessionManager,
  useCurrentSession: boolean,
): Promise<void> {
  const freshSessionManager = await reloadSessionManager(sessionManager, options);
  if (useCurrentSession) {
    options.syncCurrentWriterLockScope?.();
    options.wsHub.broadcast({
      type: "state.snapshot",
      ...buildSnapshotPayload(freshSessionManager),
    });
  } else {
    options.wsHub.broadcastSessionSnapshot(freshSessionManager);
  }
  options.wsHub.broadcastSessions();
}

async function reloadSessionManager(
  sessionManager: SessionManager,
  options: Pick<GuiHttpRouteOptions, "sessionDir" | "cwd">,
): Promise<SessionManager> {
  const sessionFile = sessionManager.getSessionFile();
  return sessionFile
    ? SessionManager.open(sessionFile, options.sessionDir, options.cwd)
    : sessionManager;
}

function buildSnapshotPayload(sessionManager: SessionManager): Record<string, unknown> {
  const sessionId = sessionManager.getSessionId();
  const entries = sessionManager.getEntries();
  return {
    sessionId,
    state: projectDashboard(entries, getSavedMarketStateSymbols()),
    entries,
    events: sessionEntriesToChatEvents(entries, {
      sessionId,
      title: sessionManager.getSessionName(),
    }),
  };
}

export async function buildSessionBootstrapPayload(
  options: Pick<
    GuiHttpRouteOptions,
    | "cwd"
    | "sessionDir"
    | "role"
    | "modelSetupController"
    | "getSessionManager"
    | "wsHub"
    | "runRegistry"
  >,
  sessionManager: SessionManager,
): Promise<Record<string, unknown>> {
  const sessionId = sessionManager.getSessionId();
  const entries = sessionManager.getEntries();
  const activeRunActionId = options.runRegistry?.activeActionId(sessionId);
  const bootstrap = await options.wsHub.buildBootstrapPayload();
  // The model and thinking level this session runs on, not the server's
  // current session's (issue #217). A failed preview still loads the chat,
  // flagged so the browser shows no other chat's model (issue #398).
  const controller = options.modelSetupController;
  let sessionModelUnavailable = false;
  const unavailable = (error: unknown) => {
    console.warn(`Could not read a session's model for its bootstrap: ${String(error)}`);
    sessionModelUnavailable = true;
    return undefined;
  };
  const sessionModelSetup = await controller
    .buildModelSetupStateForSession?.(sessionManager)
    .catch(unavailable);
  const sessionModel = await controller.buildSessionModelState?.(sessionManager).catch(unavailable);
  return {
    role: roleForSessionBootstrap(options, sessionManager),
    sessionId,
    sessionPersisted: isSessionPersisted(sessionManager),
    coordination: {
      sessionId,
      status: roleForSessionBootstrap(options, sessionManager) === "writer" ? "ready" : "syncing",
      // See coordinationStateForSession in ws-hub.ts: this local runtime
      // never proxies market-state mutations cross-process, so a non-writer
      // connection must report itself as non-writable for actionSurfaceRole()
      // without touching supportsSessionActions (which also gates chat).
      marketStateWritable: roleForSessionBootstrap(options, sessionManager) === "writer",
      ownerKind: ownerKindForSessionBootstrap(options, sessionManager),
    },
    catalog: buildCatalog(),
    modelSetup: sessionModelSetup ?? controller.buildCurrentModelSetupState(),
    askUserPrompts: Array.isArray(bootstrap.askUserPrompts) ? bootstrap.askUserPrompts : [],
    sessions: await listDisplaySessions(options.cwd, options.sessionDir),
    snapshot: {
      sessionId,
      activeRun: activeRunActionId ? { actionId: activeRunActionId } : null,
      state: projectDashboard(entries, getSavedMarketStateSymbols()),
      ...(sessionModelUnavailable ? { sessionModelUnavailable } : { sessionModel }),
      entries,
      events: sessionEntriesToChatEvents(entries, {
        sessionId,
        title: sessionManager.getSessionName(),
        markInterruptedTurn: !activeRunActionId && !isHeldByAnotherProcess(sessionManager),
      }),
    },
  };
}

function isSessionPersisted(sessionManager: SessionManager): boolean {
  const sessionFile = sessionManager.getSessionFile();
  return Boolean(sessionFile && existsSync(sessionFile));
}

function ownerKindForSessionBootstrap(
  options: Pick<GuiHttpRouteOptions, "getSessionManager" | "role">,
  sessionManager: SessionManager,
): string | undefined {
  if (roleForSessionBootstrap(options, sessionManager) === "writer") return "gui";
  return readWriterLock(writerLockScopeForSession(sessionManager))?.processKind;
}

function roleForSessionBootstrap(
  options: Pick<GuiHttpRouteOptions, "role" | "getSessionManager">,
  sessionManager: SessionManager,
): string {
  if (options.role !== "writer") return options.role;
  const currentSessionManager = options.getSessionManager();
  if (currentSessionManager.getSessionFile() === sessionManager.getSessionFile()) return "writer";
  const lock = readWriterLock(writerLockScopeForSession(sessionManager));
  return lock && lock.pid !== process.pid ? "follower" : "writer";
}

export async function resolveSessionManagerById(
  options: Pick<
    GuiHttpRouteOptions,
    "cwd" | "sessionDir" | "getSessionManager" | "detachedSessions"
  >,
  sessionId: string,
): Promise<SessionManager | null> {
  const currentSessionManager = options.getSessionManager();
  if (currentSessionManager.getSessionId() === sessionId) return currentSessionManager;
  const detached = options.detachedSessions?.get(sessionId);
  if (detached) return detached;
  const sessions = await SessionManager.list(options.cwd, options.sessionDir);
  const match = sessions.find((candidate) => candidate.id === sessionId);
  return match ? SessionManager.open(match.path, options.sessionDir, options.cwd) : null;
}

export function sessionIdFromRoute(
  pathname: string,
  action: "bootstrap" | "runs" | "run-cancel",
): string {
  const match = pathname.match(new RegExp(`^/api/sessions/([^/]+)/${action}$`));
  if (!match) return "";
  try {
    return decodeURIComponent(match[1] ?? "");
  } catch {
    return "";
  }
}

export async function buildDispatchedPrompt(parsed: ParsedChatRunBody): Promise<string> {
  const db = initDefaultDatabase();
  try {
    return buildDispatchedPromptFromState(parsed, new MarketStateService(db));
  } finally {
    db.close();
  }
}

function requireSessionActionFields(
  res: ServerResponse,
  body: Record<string, unknown>,
  requireSessionId = true,
): boolean {
  if (requireSessionId && !String(body.sessionId ?? "").trim()) {
    writeJson(res, { error: "sessionId is required" }, 400);
    return false;
  }
  if (!String(body.actionId ?? "").trim()) {
    writeJson(res, { error: "actionId is required" }, 400);
    return false;
  }
  return true;
}

/**
 * Only the writer may change saved state. A stale server role is not enough:
 * the current session's live writer lock can belong to a TUI, and its data must
 * not change out from under it. Answers 409 and returns true when refused.
 */
function refusedSavedStateChange(res: ServerResponse, options: GuiHttpRouteOptions): boolean {
  if (options.role === "writer" && !isHeldByAnotherProcess(options.getSessionManager())) {
    return false;
  }
  writeJson(res, { error: "OpenCandle is reconnecting to this session.", code: "syncing" }, 409);
  return true;
}

/**
 * Socket-unavailable fallback for the preference deletes. It mirrors the WS
 * commands: writer-only, and it answers with the refreshed list rather than a
 * bootstrap payload, so the caller renders the result of its own mutation.
 */
async function handleTrustedPreferencesMutation(
  req: IncomingMessage,
  res: ServerResponse,
  options: GuiHttpRouteOptions,
  mutate: (body: Record<string, unknown>) => PreferencesSnapshot,
): Promise<void> {
  if (refusedSavedStateChange(res, options)) return;
  try {
    const snapshot = mutate(asRecord(await readJsonBody(req)));
    options.wsHub.broadcast({ type: "preferences", ...snapshot });
    writeJson(res, snapshot);
  } catch (error) {
    writeJson(res, { error: error instanceof Error ? error.message : String(error) }, 400);
  }
}

/**
 * A message sent while the chat's model or reasoning change is still queued
 * (issue #386) waits for it, and the chat is opened only after, so the run
 * reads the picked model. When that change failed the message is not sent:
 * answers 409 and returns false, and the browser keeps the text. A replacement
 * of the server's current session is waited for the same way.
 */
async function waitForSessionChanges(
  res: ServerResponse,
  options: GuiHttpRouteOptions,
  sessionId: string,
): Promise<boolean> {
  const outcome = await options.modelSetupController.waitForStoredChanges?.(sessionId);
  if (outcome?.failure) {
    writeJson(res, { error: outcome.failure, code: "model_change_failed" }, 409);
    return false;
  }
  await options.sessionActionsController.waitForSessionReplacement?.();
  return true;
}

function optionalSessionId(body: Record<string, unknown>): string | undefined {
  const sessionId = String(body.sessionId ?? "").trim();
  return sessionId || undefined;
}

/** Diagnostics report on the model new chats start on, as `opencandle doctor` does. */
function doctorModelSetup(controller: ModelSetupController) {
  const { defaultModel, defaultModelNotice, ...setup } = controller.buildCurrentModelSetupState();
  return {
    ...setup,
    ...(defaultModel ? { requirement: "ready" as const, currentModel: defaultModel } : {}),
    missingDefault: defaultModelNotice,
  };
}

async function handleTrustedGuiMutation(
  req: IncomingMessage,
  res: ServerResponse,
  options: GuiHttpRouteOptions,
  // An action that changed a non-current session returns it, so the response
  // bootstraps that session instead of the server's current one. A `notice`
  // rides along for the browser to show.
  action: (
    body: Record<string, unknown>,
  ) => Promise<
    SessionManager | { sessionManager?: SessionManager; notice?: string } | undefined | void
  >,
): Promise<void> {
  try {
    const result = await action(asRecord(await readJsonBody(req)));
    const { sessionManager: targetSessionManager, notice } =
      result && "notice" in result ? result : { sessionManager: result || undefined };
    const payload = targetSessionManager
      ? await buildSessionBootstrapPayload(options, targetSessionManager)
      : await options.wsHub.buildBootstrapPayload();
    writeJson(res, notice ? { ...payload, notice } : payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const coordinationError = message === "Read-only follower mode";
    writeJson(
      res,
      {
        error: coordinationError ? "OpenCandle is reconnecting to this session." : message,
        ...(coordinationError ? { code: "syncing" } : {}),
      },
      coordinationError ? 409 : 400,
    );
  }
}

async function serveStaticAsset(
  pathname: string,
  res: ServerResponse,
  options: GuiHttpRouteOptions,
): Promise<void> {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const path = resolve(join(options.webDist, requested));
  const body = await readStaticFile(path, options);
  if (!body) {
    // A symbol route is a client route even when its ticker has a dot (TEVA.TA, BRK.B).
    const clientRoute = !extname(requested) || /^\/symbol\/[^/]+$/.test(requested);
    const shell = clientRoute
      ? await readStaticFile(resolve(join(options.webDist, "index.html")), options)
      : null;
    if (shell) {
      res.writeHead(200, privateGuiHeaders("text/html; charset=utf-8", options));
      res.end(shell);
      return;
    }
    res.writeHead(404).end("Not found");
    return;
  }

  res.writeHead(200, privateGuiHeaders(contentType(path), options));
  res.end(body);
}

// Null for anything that is not a readable file: missing, a directory, or
// replaced by a rebuild between requests.
async function readStaticFile(path: string, options: GuiHttpRouteOptions): Promise<Buffer | null> {
  if (!path.startsWith(options.webDist)) return null;
  return readFile(path).catch(() => null);
}

function allowTrustedGuiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  label: string,
  options: GuiHttpRouteOptions,
): boolean {
  if (
    isTrustedPrivateApiRequest(
      req.headers,
      options.privateApiSessionToken,
      req.socket.remoteAddress,
      {
        allowRemote: options.allowRemotePrivateApi,
      },
    )
  )
    return true;
  res.writeHead(403, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      error: `${label} is only available to trusted GUI browser sessions.`,
    }),
  );
  return false;
}

function allowLocalCoordinatorRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: GuiHttpRouteOptions,
): boolean {
  if (req.headers["x-opencandle-coordinator-secret"] === options.localCoordinatorSecret) {
    return true;
  }
  res.writeHead(403, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "Local coordinator request was not authorized." }));
  return false;
}

function privateGuiHeaders(
  contentTypeValue: string,
  options: GuiHttpRouteOptions,
): Record<string, string> {
  const headers: Record<string, string> = { "content-type": contentTypeValue };
  if (contentTypeValue.startsWith("text/html")) {
    headers["set-cookie"] = privateApiCookieHeader(options.privateApiSessionToken);
  }
  return headers;
}

function writeSse(res: ServerResponse, event: ChatEvent): void {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function contentType(path: string): string {
  switch (extname(path)) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}
