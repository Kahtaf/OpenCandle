import { useCallback, useMemo, useRef, useState } from "react";
import { useRuntimeTransport } from "../runtime/runtime-transport-context.js";

const CURRENT_SESSION_KEY = "__current__";

function normalizeSessionId(sessionId) {
  return String(sessionId ?? "").trim();
}

function runStateKey(sessionId) {
  return normalizeSessionId(sessionId) || CURRENT_SESSION_KEY;
}

export function chatRunEndpoint(sessionId) {
  const targetSessionId = normalizeSessionId(sessionId);
  if (!targetSessionId) throw new Error("sessionId is required");
  return `/api/sessions/${encodeURIComponent(targetSessionId)}/runs`;
}

export function chatRunCancelEndpoint(sessionId) {
  const targetSessionId = normalizeSessionId(sessionId);
  if (!targetSessionId) throw new Error("sessionId is required");
  return `/api/sessions/${encodeURIComponent(targetSessionId)}/run-cancel`;
}

export function buildRunCancelRequestBody(sessionId, actionId, targetActionId) {
  const expectedSessionId = normalizeSessionId(sessionId);
  if (!expectedSessionId) throw new Error("sessionId is required");
  const target = normalizeSessionId(targetActionId);
  if (!target) throw new Error("targetActionId is required");
  return { sessionId: expectedSessionId, actionId, targetActionId: target };
}

export const RUN_CANCEL_UNCONFIRMED_MESSAGE =
  "Could not confirm the run stopped on the server. The response may still be running.";

/**
 * Returns a user-facing message when an explicit local cancellation could not
 * be confirmed by the server, or null when it succeeded (or there was no
 * active run). Only used for transports that expose `cancelChatRun`; the
 * hosted transport has none and cancels through its existing stream abort.
 */
export function runCancelUnconfirmedMessage(result) {
  if (result && result.ok !== false) return null;
  return RUN_CANCEL_UNCONFIRMED_MESSAGE;
}

export function createSessionActionId(prefix = "action") {
  const random =
    globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`;
}

export function buildChatRunRequestBody(prompt, sessionId, actionId, extras = {}) {
  const expectedSessionId = normalizeSessionId(sessionId);
  if (!expectedSessionId) throw new Error("sessionId is required");
  const body = { prompt, actionId, ...extras };
  return { ...body, sessionId: expectedSessionId };
}

// Reusing the prior action id lets the server dedupe a transport retry of a run
// it may already have accepted. A deliberate new run of a terminal turn (a
// stopped turn's Retry) must mint a fresh id instead: a completed run keeps its
// id, and replaying it only earns a duplicate acknowledgement.
export function buildRetryChatRunOptions(lastRun, { freshActionId = false } = {}) {
  if (!lastRun) return null;
  return {
    sessionId: lastRun.sessionId,
    ...(lastRun.actionId && !freshActionId ? { actionId: lastRun.actionId } : {}),
    ...(Array.isArray(lastRun.images) && lastRun.images.length > 0
      ? { images: lastRun.images }
      : {}),
    ...(Array.isArray(lastRun.attachments) && lastRun.attachments.length > 0
      ? { attachments: lastRun.attachments }
      : {}),
  };
}

export function isSessionChangedChatRunError(status, errorBody) {
  return status === 409 && errorBody?.code === "session_changed";
}

export function isSessionBusyChatRunError(status, errorBody) {
  return status === 409 && errorBody?.code === "session_busy";
}

// After this tab stops a run, the server can still be releasing the session
// for a moment (a tool finishing, the workflow retiring). A run started in
// that window waits for the release instead of failing with a busy error.
const STOPPED_RUN_WINDOW_MS = 60_000;
const STOPPED_RUN_RELEASE_WAIT_MS = 30_000;
const STOPPED_RUN_RELEASE_POLL_MS = 250;

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// startChatRun's result when the server never accepted the run, so the caller
// still owns the prompt and can give it back to the user. Once the run has a
// target, the result also names that session as `sessionId`.
export const NOT_STARTED = Object.freeze({ started: false });

export function isDuplicateChatRunAck(body) {
  return body?.ok === true && body?.duplicate === true;
}

export function useChatRun({
  activeSessionId = "",
  sessionSnapshots = {},
  setToast,
  onEvent,
  onRunStart,
  onRunError,
  onRunSettled,
}) {
  const transport = useRuntimeTransport();
  const abortsRef = useRef(new Map());
  // The run this tab last stopped, per session key: { actionId, at,
  // confirmed }. Taken by the next start.
  const stoppedRunsRef = useRef(null);
  stoppedRunsRef.current ??= new Map();
  // The action id of the run whose stream last ended here, per session key.
  // The server releases a run after its terminal SSE event, so a snapshot can
  // still name it as active after it ended.
  const endedRunsRef = useRef(null);
  endedRunsRef.current ??= new Map();
  const runStatesRef = useRef({});
  const [runStates, setRunStates] = useState({});
  const [lastRuns, setLastRuns] = useState({});

  const setRunStateFor = useCallback((key, nextState) => {
    setRunStates((current) => {
      const updated = { ...current, [key]: nextState };
      runStatesRef.current = updated;
      return updated;
    });
  }, []);

  const startChatRun = useCallback(
    async (prompt, options = {}) => {
      const trimmed = String(prompt || "").trim();
      const targetSessionId = normalizeSessionId(options.sessionId || activeSessionId);
      const key = runStateKey(targetSessionId);
      const currentRunState = runStatesRef.current[key] || "ready";
      const notStarted = { ...NOT_STARTED, sessionId: targetSessionId };
      if (!trimmed || currentRunState === "connecting" || currentRunState === "streaming") {
        return notStarted;
      }
      if (!targetSessionId) {
        setToast("sessionId is required");
        return NOT_STARTED;
      }
      const actionId = options.actionId || createSessionActionId("chat");
      const runExtras = {
        ...(Array.isArray(options.images) && options.images.length > 0
          ? { images: options.images }
          : {}),
        ...(Array.isArray(options.attachments) && options.attachments.length > 0
          ? { attachments: options.attachments }
          : {}),
      };
      const optimisticAttachments = Array.isArray(options.optimisticAttachments)
        ? options.optimisticAttachments
        : [];
      setLastRuns((current) => ({
        ...current,
        [key]: { prompt: trimmed, sessionId: targetSessionId, actionId, ...runExtras },
      }));
      setRunStateFor(key, "connecting");
      setToast("");
      onRunStart?.(trimmed, options.baseEventCount, targetSessionId, {
        attachments: optimisticAttachments,
      });
      const abort = new AbortController();
      abortsRef.current.set(key, abort);
      let accepted = false;

      try {
        const stoppedRun = stoppedRunsRef.current.get(key);
        stoppedRunsRef.current.delete(key);
        // Wait only while the busy owner is the very run this tab stopped and
        // the server confirmed that Stop; any other owner is reported.
        const isStoppedRunReleasing = (status, body) =>
          Boolean(stoppedRun?.confirmed) &&
          Date.now() - stoppedRun.at < STOPPED_RUN_WINDOW_MS &&
          isSessionBusyChatRunError(status, body) &&
          body?.activeActionId === stoppedRun.actionId;
        const releaseDeadline = Date.now() + STOPPED_RUN_RELEASE_WAIT_MS;
        let response;
        let error;
        while (true) {
          response = await transport.startChatRun(
            targetSessionId,
            buildChatRunRequestBody(trimmed, targetSessionId, actionId, runExtras),
            abort.signal,
          );
          if (response.ok) break;
          error = await response.json().catch(() => ({ error: response.statusText }));
          if (!isStoppedRunReleasing(response.status, error) || Date.now() >= releaseDeadline) {
            break;
          }
          await delay(STOPPED_RUN_RELEASE_POLL_MS, abort.signal);
        }
        if (!response.ok) {
          if (isSessionChangedChatRunError(response.status, error)) {
            setRunStateFor(key, "ready");
            return { ...notStarted, sessionChanged: true };
          }
          throw new Error(error.error || response.statusText);
        }
        if (response.headers.get("content-type")?.includes("application/json")) {
          const body = await response.json().catch(() => null);
          if (isDuplicateChatRunAck(body)) {
            setRunStateFor(key, "ready");
            return { duplicate: true };
          }
        }
        accepted = true;
        setRunStateFor(key, "streaming");
        await drainSse(response, (event) => {
          onEvent?.(event, targetSessionId);
          if (event.type === "run.completed" || event.type === "run.failed") {
            endedRunsRef.current.set(key, actionId);
          }
          if (event.type === "run.failed") {
            setLastRuns((current) => ({
              ...current,
              [key]: { prompt: trimmed, sessionId: targetSessionId, actionId: "", ...runExtras },
            }));
            // A terminal failure can arrive as a valid SSE event rather than a
            // transport exception. Remove the local queued projection in both
            // cases; otherwise the composer leaves a permanently "Queued"
            // message even though the run has already reached its terminal
            // state.
            onRunError?.(targetSessionId);
            setRunStateFor(key, "failed");
            setToast(event.error?.message || "Run failed");
          }
          if (event.type === "run.completed") setRunStateFor(key, "ready");
        });
        setRunStates((current) => {
          const updated = {
            ...current,
            [key]: current[key] === "failed" ? "failed" : "ready",
          };
          runStatesRef.current = updated;
          return updated;
        });
      } catch (error) {
        onRunError?.(targetSessionId);
        if (error?.name === "AbortError") {
          setToast("Stopped response.");
          setRunStateFor(key, "ready");
          return;
        }
        setToast(error?.message || String(error));
        setRunStateFor(key, "failed");
        if (!accepted) return notStarted;
      } finally {
        abortsRef.current.delete(key);
        onRunSettled?.(targetSessionId);
      }
    },
    [
      activeSessionId,
      setRunStateFor,
      setToast,
      onEvent,
      onRunStart,
      onRunError,
      onRunSettled,
      transport,
    ],
  );

  const stopRun = useCallback(
    (sessionId = activeSessionId) => {
      const targetSessionId = normalizeSessionId(sessionId) || normalizeSessionId(activeSessionId);
      const key = runStateKey(targetSessionId);
      const targetActionId = normalizeSessionId(
        abortsRef.current.has(key)
          ? lastRuns[key]?.actionId
          : sessionSnapshots[targetSessionId]?.activeRun?.actionId,
      );
      const cancel = transport.cancelChatRun;
      const stoppedRun = targetActionId
        ? { actionId: targetActionId, at: Date.now(), confirmed: false }
        : null;
      if (stoppedRun) stoppedRunsRef.current.set(key, stoppedRun);
      if (targetSessionId && targetActionId && typeof cancel === "function") {
        // Explicit, original-action-targeted cancellation to the owning server.
        // The server matches targetActionId against the run it currently has
        // registered, so a stale Stop can never retire a newer run. When the
        // transport has no server-side cancel (hosted), this is skipped and
        // only the local stream abort below applies.
        void Promise.resolve(
          cancel.call(
            transport,
            targetSessionId,
            buildRunCancelRequestBody(
              targetSessionId,
              createSessionActionId("stop"),
              targetActionId,
            ),
          ),
        )
          .then((result) => {
            if (stoppedRun && result?.ok !== false && result?.cancelled === true) {
              stoppedRun.confirmed = true;
              // A late acknowledgement belongs to the stopped run, not a new stream.
              if (!abortsRef.current.has(key)) setRunStateFor(key, "ready");
            }
            // Never leave the user believing the server stopped when the
            // cancellation was refused (e.g. hosted has no server stop).
            const message = runCancelUnconfirmedMessage(result);
            if (message) setToast(message);
          })
          .catch(() => setToast(RUN_CANCEL_UNCONFIRMED_MESSAGE));
      }
      if (targetActionId) {
        // A stopped run is terminal. Retry must mint a fresh action id: reusing
        // the stopped one gets an idempotent duplicate acknowledgement (or is
        // retired by this Stop) instead of starting a new run.
        setLastRuns((current) =>
          current[key]?.actionId === targetActionId
            ? { ...current, [key]: { ...current[key], actionId: "" } }
            : current,
        );
      }
      abortsRef.current.get(key)?.abort();
    },
    [activeSessionId, lastRuns, sessionSnapshots, transport, setToast, setRunStateFor],
  );

  const retryRun = useCallback(
    (sessionId = activeSessionId, { freshActionId = false } = {}) => {
      const lastRun = lastRuns[runStateKey(sessionId)];
      const retryOptions = buildRetryChatRunOptions(lastRun, { freshActionId });
      if (lastRun && retryOptions) void startChatRun(lastRun.prompt, retryOptions);
    },
    [activeSessionId, lastRuns, startChatRun],
  );

  const activeKey = runStateKey(activeSessionId);
  const visibleRunStates = useMemo(() => {
    const states = { ...runStates };
    for (const [sessionId, snapshot] of Object.entries(sessionSnapshots)) {
      const actionId = snapshot.activeRun?.actionId;
      const stopped = stoppedRunsRef.current.get(sessionId);
      if (
        actionId &&
        endedRunsRef.current.get(sessionId) !== actionId &&
        !(stopped?.actionId === actionId && stopped.confirmed)
      ) {
        states[sessionId] = "streaming";
      }
    }
    return states;
  }, [runStates, sessionSnapshots]);
  const localRunState = runStates[activeKey] || "ready";
  const runState = visibleRunStates[activeKey] || "ready";
  const lastRun = lastRuns[activeKey] || null;
  const lastPrompt = lastRun?.prompt ?? "";

  return useMemo(
    () => ({
      runState,
      localRunState,
      runStates: visibleRunStates,
      lastPrompt,
      startChatRun,
      stopRun,
      retryRun,
    }),
    [runState, localRunState, visibleRunStates, lastPrompt, startChatRun, stopRun, retryRun],
  );
}

async function drainSse(response, onEvent) {
  const disconnected = () =>
    new Error(
      "Connection ended before the response finished. Reopen this chat to check its status.",
    );
  const reader = response.body?.getReader();
  if (!reader) throw disconnected();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminal = false;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index = buffer.indexOf("\n\n");
    while (index !== -1) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      index = buffer.indexOf("\n\n");
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n");
      if (!data) continue;
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        // Ignore malformed SSE blocks.
        continue;
      }
      if (event.type === "run.completed" || event.type === "run.failed") terminal = true;
      onEvent(event);
    }
  }
  if (!terminal) throw disconnected();
}
