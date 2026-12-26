/**
 * The model setup the picker shows for one session: the shared parts (keys,
 * available models) from the server, and the model and thinking level that
 * session runs on from its snapshot (issue #217). Without a per-session model
 * (the hosted runtime) the shared state is shown unchanged.
 */
export function resolveVisibleModelSetup(modelSetup, sessionModel) {
  if (!sessionModel || typeof sessionModel !== "object") return modelSetup;
  // The server could not read this session's model (issue #398). It is
  // unknown, not missing: show no other session's model, and do not open
  // model setup as if no model were connected.
  if (sessionModel.unavailable === true) {
    return {
      ...modelSetup,
      requirement: "unknown",
      currentModel: undefined,
      currentModelUnavailable: true,
      availableThinkingLevels: [],
    };
  }
  const availableModels = modelSetup?.availableModels || [];
  return {
    ...modelSetup,
    currentModel: sessionModel.currentModel,
    // A stored chat's queued pick (issue #386), from the server: it survives a
    // reload and shows in every window until the pick settles.
    pendingModel: sessionModel.pendingModel || undefined,
    // Why the chat does not run on the model chosen for it, from the server.
    modelNotice: sessionModel.modelNotice || undefined,
    requirement: sessionModel.currentModel
      ? "ready"
      : availableModels.length > 0
        ? "select_model"
        : "connect_auth",
    ...(sessionModel.currentThinkingLevel
      ? { currentThinkingLevel: sessionModel.currentThinkingLevel }
      : {}),
    ...(Array.isArray(sessionModel.availableThinkingLevels)
      ? { availableThinkingLevels: sessionModel.availableThinkingLevels }
      : {}),
  };
}

/** Identifies which models have keys, so a change can be detected. */
export function modelAvailabilitySignature(modelSetup) {
  const models = Array.isArray(modelSetup?.availableModels) ? modelSetup.availableModels : [];
  return models
    .map((model) => `${model.provider}/${model.id}`)
    .sort()
    .join("|");
}

/**
 * A session's model depends on which providers have keys, so cached per-session
 * models go stale when keys change. Marked snapshots are reloaded from the
 * server when shown; snapshots without a per-session model are left alone.
 */
export function markSessionModelsStale(sessionSnapshots) {
  let changed = false;
  const next = {};
  for (const [sessionId, snapshot] of Object.entries(sessionSnapshots)) {
    if (snapshot?.sessionModel && !snapshot.sessionModelStale) {
      next[sessionId] = { ...snapshot, sessionModelStale: true };
      changed = true;
    } else {
      next[sessionId] = snapshot;
    }
  }
  return changed ? next : sessionSnapshots;
}

// Model commands that apply to one session. A key save is global, but the
// model it selects belongs to the session on screen.
const SESSION_MODEL_COMMANDS = new Set([
  "model.setup.save_api_key",
  "model.setup.select_model",
  "model.setup.set_thinking",
]);

/** Addresses a model command to the visible session unless it names one. */
export function addressModelCommand(type, payload, visibleSessionId) {
  const body = payload || {};
  if (!SESSION_MODEL_COMMANDS.has(type) || !visibleSessionId || body.sessionId) return body;
  return { ...body, sessionId: visibleSessionId };
}

/** The session id to reload when its cached model went stale, else "". */
export function staleSessionModelToReload(snapshot, sessionId) {
  return snapshot?.sessionModelStale === true && sessionId ? sessionId : "";
}

/**
 * Records the models with keys from a model setup payload and reports whether
 * they changed since the last one seen. The first payload sets the baseline.
 */
export function trackModelAvailability(ref, modelSetup) {
  if (!modelSetup || !Array.isArray(modelSetup.availableModels)) return false;
  const next = modelAvailabilitySignature(modelSetup);
  const changed = ref.current !== null && ref.current !== next;
  ref.current = next;
  return changed;
}
