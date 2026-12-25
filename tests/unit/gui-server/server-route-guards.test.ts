import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("GUI server route guards", () => {
  // The 13 trusted-GUI route authorization rows that previously lived here were
  // source-text substring checks on `http-routes.ts`. Equivalent real
  // request/response proof now lives in
  // tests/unit/gui-server/route-auth-boundary.test.ts, with additional
  // route-level authorization coverage in market-indices-route.test.ts,
  // instrument-history-route.test.ts, and instrument-overview-route.test.ts.

  it("requires trusted GUI requests before session-addressed bootstrap", () => {
    const routeBlock = routeBlockBefore(
      'sessionIdFromRoute(url.pathname, "bootstrap")',
      "const sessionManager = await resolveSessionManagerById(options, sessionBootstrapId);",
    );

    expect(routeBlock).toContain('allowTrustedGuiRequest(req, res, "Session API", options)');
  });

  it("requires trusted GUI requests before session-addressed chat runs", () => {
    const routeBlock = routeBlockBefore(
      'sessionIdFromRoute(url.pathname, "runs")',
      "const sessionManager = await resolveSessionManagerById(options, runSessionId);",
    );

    expect(routeBlock).toContain('allowTrustedGuiRequest(req, res, "Chat run API", options)');
  });

  it("requires local coordinator authorization before accepting proxied chat runs", () => {
    const routeBlock = routeBlockBefore(
      'url.pathname === "/api/local-coordinator/chat-run"',
      "const body = asRecord(await readJsonBody(req));",
    );

    expect(routeBlock).toContain("allowLocalCoordinatorRequest(req, res, options)");
  });

  it("requires local coordinator authorization before accepting proxied tool invokes", () => {
    const routeBlock = routeBlockBefore(
      'url.pathname === "/api/local-coordinator/tool-invoke"',
      "const body = asRecord(await readJsonBody(req));",
    );

    expect(routeBlock).toContain("allowLocalCoordinatorRequest(req, res, options)");
  });

  it("requires trusted GUI authorization before accepting HTTP fallback tool invokes", () => {
    const routeBlock = routeBlockBefore(
      'url.pathname === "/api/tool-invoke"',
      "const body = asRecord(await readJsonBody(req));",
    );

    expect(routeBlock).toContain('allowTrustedGuiRequest(req, res, "Tool invoke API", options)');
  });

  it.each([
    [
      'url.pathname === "/api/tool-invoke"',
      'url.pathname === "/api/local-coordinator/tool-invoke"',
    ],
    [
      'url.pathname === "/api/local-coordinator/tool-invoke"',
      'url.pathname === "/api/local-coordinator/ask-user"',
    ],
  ])(
    "returns an error response when $route reports a failed tool invocation",
    (route, nextRoute) => {
      const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");
      const routeStart = source.indexOf(route);
      const routeEnd = source.indexOf(nextRoute, routeStart + route.length);
      const routeSource = source.slice(routeStart, routeEnd);

      expect(routeSource).toContain("const result = asRecord(message.result);");
      expect(routeSource).toContain("if (message.ok === true && result.toolCallId)");
    },
  );

  it("requires local coordinator authorization before accepting proxied ask_user actions", () => {
    const routeBlock = routeBlockBefore(
      'url.pathname === "/api/local-coordinator/ask-user"',
      "const body = asRecord(await readJsonBody(req));",
    );

    expect(routeBlock).toContain("allowLocalCoordinatorRequest(req, res, options)");
  });

  it("authorizes coordinator calls with the coordinator secret instead of browser cookies", () => {
    const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");
    const guardStart = source.indexOf("function allowLocalCoordinatorRequest");
    const guardEnd = source.indexOf("function privateGuiHeaders", guardStart);
    const guardSource = source.slice(guardStart, guardEnd);

    expect(guardSource).toContain('req.headers["x-opencandle-coordinator-secret"]');
    expect(guardSource).not.toContain("isTrustedPrivateApiRequest");
    expect(guardSource).not.toContain("isLoopbackAddress");
    expect(guardSource).not.toContain("cookie");
  });

  it("keeps the model-setup gate on the session-addressed chat-run path", () => {
    const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");
    const sseStart = source.indexOf("async function streamAcceptedSseChatRun");

    // The legacy controller handlePrompt carried this gate; after its
    // removal the SSE chat-run path is the only owner: a not-ready model
    // must record the user message plus an opencandle-model-setup entry
    // instead of prompting the model.
    const sseBlock = source.slice(sseStart);
    expect(sseBlock).toContain('modelSetup.requirement !== "ready"');
    expect(sseBlock).toContain('appendCustomMessageEntry("opencandle-model-setup"');
    const wsSource = readFileSync(resolve("gui/server/ws-hub.ts"), "utf-8");
    expect(wsSource).not.toContain("handlePrompt");
    expect(wsSource).toContain("Legacy active-session chat prompts are no longer supported");
  });

  it("persists slash-command input before the local GUI dispatches a workflow", () => {
    const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");
    const sseStart = source.indexOf("async function streamAcceptedSseChatRun");
    const dispatchStart = source.indexOf("await promptAndSettle(", sseStart);
    const beforeDispatch = source.slice(sseStart, dispatchStart);

    expect(beforeDispatch).toContain(
      "if (shouldPersistOriginalInputMarker(prompt, inputAttachmentLabels))",
    );
  });

  it("records attachment metadata in chat action envelopes without image bytes", async () => {
    const { buildChatRunActionEnvelope } = await import("../../../gui/server/http-routes.js");

    expect(
      buildChatRunActionEnvelope(
        {
          prompt: "review this",
          actionId: "chat-1",
          images: [{ data: Buffer.from("image-bytes").toString("base64"), mimeType: "image/png" }],
          attachments: [{ kind: "portfolio" }],
        },
        "session-1",
      ),
    ).toEqual({
      sessionId: "session-1",
      actionId: "chat-1",
      actionType: "chat.prompt",
      payload: {
        prompt: "review this",
        imageCount: 1,
        attachments: [{ kind: "portfolio" }],
      },
      source: "browser",
    });
  }, 20_000);

  it("records image labels in user input metadata without image bytes", () => {
    const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");

    expect(source).toContain("inputAttachmentLabels");
    expect(source).toContain('kind: "image"');
    expect(source).toContain(
      "label: `" + "$" + '{image.mimeType || "image"} #' + "$" + "{index + 1}`",
    );
    expect(source).toContain("attachments: inputAttachmentLabels");
    expect(source).not.toContain("attachments: promptImages");
  });

  it("forwards image and saved-context attachment fields through the chat-run proxy", () => {
    const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");
    const proxyStart = source.indexOf("async function proxyChatRunToCoordinator");
    const proxyBlock = source.slice(
      proxyStart,
      source.indexOf("async function streamAcceptedSseChatRun", proxyStart),
    );

    expect(proxyBlock).toContain("body: JSON.stringify({ ...body, sessionId:");
    expect(proxyBlock).not.toContain("prompt:");
    expect(proxyBlock).not.toContain("actionId:");
  });

  it("syncs the current writer lock scope when a chat action is admitted", () => {
    const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");
    const acceptedStart = source.indexOf("const recordAcceptedAction = () =>");
    const acceptedBlock = source.slice(acceptedStart, source.indexOf("};", acceptedStart) + 2);

    expect(acceptedBlock).toContain("recordAcceptedSessionAction(runSessionManager, actionId)");
    expect(acceptedBlock).toContain("options.syncCurrentWriterLockScope?.()");
  });

  it("holds run ownership until the deferred session disposal finishes", () => {
    const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");
    const handlerStart = source.indexOf("async function streamAcceptedSseChatRun");
    const handlerEnd = source.indexOf("// A dispatched multi-step workflow", handlerStart);
    const handlerSource = source.slice(handlerStart, handlerEnd);
    const finallyStart = handlerSource.indexOf("} finally {");
    const finallyEnd = handlerSource.indexOf("return actionAccepted;", finallyStart);
    const finallyBlock = handlerSource.slice(finallyStart, finallyEnd);

    // The HTTP response and live subscription still end immediately, but the
    // busy guard, heartbeat, and writer lock must outlive a still-running
    // deferred workflow so a second request cannot write concurrently.
    expect(finallyBlock).toContain("unsubscribeLive();");
    expect(finallyBlock).toContain(
      "void disposeAfterSettled(createdSession).finally(releaseRunOwnership);",
    );
    expect(finallyBlock).toContain("res.end();");
    expect(finallyBlock).not.toContain("activeGuiRuns.finish(runHandle)");
    expect(finallyBlock).not.toContain("clearInterval(lockHeartbeat)");
    expect(finallyBlock).not.toContain("releaseWriterLock(acquiredLockScope)");
    expect(handlerSource).toContain("const releaseRunOwnership = () => {");
  });

  it("refreshes GUI heartbeats against the migrated canonical session lock scope", () => {
    const source = readFileSync(resolve("gui/server/server.ts"), "utf-8");
    const syncStart = source.indexOf("function syncCurrentWriterLockScope");
    const heartbeatStart = source.indexOf("const heartbeat = setInterval", syncStart);
    const heartbeatBlock = source.slice(
      heartbeatStart,
      source.indexOf("const backgroundQuoteRefreshes", heartbeatStart),
    );
    const syncBlock = source.slice(syncStart, heartbeatStart);

    expect(syncBlock).toContain("migrateWriterLockScope");
    expect(syncBlock).toContain("currentWriterLockLost = true");
    expect(syncBlock).toContain("OpenCandle is reconnecting to this session.");
    expect(heartbeatBlock).toContain("syncCurrentWriterLockScope()");
    expect(heartbeatBlock).toContain("refreshWriterLock(activeWriterLockScope)");
    expect(heartbeatBlock).toContain("clearInterval(heartbeat)");
  });

  it("records chat actions as accepted when the user turn is admitted", () => {
    const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");
    const handlerStart = source.indexOf("async function handleSseChatRun");
    const handlerEnd = source.indexOf("class SessionActionNotAdmitted", handlerStart);
    const handlerSource = source.slice(handlerStart, handlerEnd);
    const subscribeStart = handlerSource.indexOf("const unsubscribeLive = runSession.subscribe");
    const subscribeBlock = handlerSource.slice(
      subscribeStart,
      handlerSource.indexOf("});", subscribeStart) + 3,
    );

    expect(handlerSource).toContain("const recordAcceptedAction = () =>");
    expect(subscribeBlock).toContain("observation.userTexts.some");
    expect(subscribeBlock).toContain("recordAcceptedAction()");
  });

  it("publishes coordinator metadata for non-current session tool locks", () => {
    const source = readFileSync(resolve("gui/server/invoke-tool.ts"), "utf-8");
    const acquireStart = source.indexOf('acquireWriterLock(lockScope, "gui"');
    const acquireBlock = source.slice(acquireStart, source.indexOf("});", acquireStart) + 3);

    expect(acquireBlock).toContain("coordinatorEndpoint: localCoordinatorEndpoint");
    expect(acquireBlock).toContain("coordinatorSecret: localCoordinatorSecret");
  });

  it("records tool actions as accepted once the tool transcript starts", () => {
    const source = readFileSync(resolve("gui/server/invoke-tool.ts"), "utf-8");
    const sharedSource = readFileSync(resolve("gui/shared/invoke-tool-from-ui.ts"), "utf-8");
    const invokeIndex = source.indexOf("result = await invokeTool");
    const transcriptIndex = sharedSource.indexOf("sessionManager.appendMessage(assistant);");
    const hookIndex = sharedSource.indexOf("options.onTranscriptStarted?.();", transcriptIndex);

    expect(invokeIndex).toBeGreaterThan(-1);
    expect(source.slice(invokeIndex, source.indexOf("});", invokeIndex))).toContain(
      "onTranscriptStarted: recordAcceptedAction",
    );
    expect(transcriptIndex).toBeGreaterThan(-1);
    expect(hookIndex).toBeGreaterThan(transcriptIndex);
  });
});

function routeBlockBefore(route: string, handler: string): string {
  const source = readFileSync(resolve("gui/server/http-routes.ts"), "utf-8");
  const routeStart = source.indexOf(route);
  const handlerStart = source.indexOf(handler, routeStart);

  expect(routeStart).toBeGreaterThan(-1);
  expect(handlerStart).toBeGreaterThan(routeStart);

  return source.slice(routeStart, handlerStart);
}
