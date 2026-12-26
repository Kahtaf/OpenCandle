import { existsSync } from "node:fs";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type Api, clampThinkingLevel, type Model } from "@earendil-works/pi-ai";
import {
  ModelRegistry,
  type ModelRuntime,
  SessionManager,
  type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { persistProviderCredential } from "../../src/onboarding/connect.js";
import {
  getCredentialSource,
  isApiKeyProvider,
  PROVIDERS,
} from "../../src/onboarding/providers.js";
import {
  type ModelKeyProviderId,
  validateModelKey,
} from "../../src/onboarding/validate-model-key.js";
import { validateCredential } from "../../src/onboarding/validation.js";
import {
  chooseOpenCandleInitialModel,
  describeMissingModel,
  findMissingModel,
  savedDefaultModel,
} from "../../src/pi/default-model.js";
import { previouslyValidatedModelKeyInteraction } from "../../src/pi/model-key-login-guard.js";
import {
  findPreferredModel,
  type ModelSetupProvider,
  modelSetupProviders,
  sortModels,
} from "../../src/pi/model-provider-catalog.js";
import { previewSessionModel } from "../../src/pi/session-core.js";
import { acquireWriterLock, releaseWriterLock, writerLockScopeForSession } from "./writer-lock.js";

export type ModelSetupRequirement = "ready" | "select_model" | "connect_auth";

export interface ModelSetupState {
  requirement: ModelSetupRequirement;
  currentModel?: string;
  /** The model new chats start on. */
  defaultModel?: string;
  /** Says that the saved default cannot be used and what new chats start on instead. */
  defaultModelNotice?: string;
  providers: ModelSetupProvider[];
  availableModels: Array<{ provider: string; id: string; label: string }>;
  currentThinkingLevel?: ThinkingLevel;
  availableThinkingLevels?: ThinkingLevel[];
}

export interface ModelSetupRegistry {
  refresh(): void;
  getAvailable(): Model<Api>[];
  hasConfiguredAuth(model: Model<Api>): boolean;
}

interface ModelSetupSession {
  modelRuntime: ModelRuntime;
  model?: Model<Api>;
  setModel(model: Model<Api>): Promise<void>;
  thinkingLevel?: ThinkingLevel;
  getAvailableThinkingLevels?(): ThinkingLevel[];
  setThinkingLevel?(level: ThinkingLevel): void;
  settingsManager: {
    flush(): Promise<void>;
  };
}

interface ModelSetupSessionManager {
  getSessionId?(): string;
  appendCustomMessageEntry(
    customType: string,
    content: string,
    isActive: boolean,
    data: Record<string, unknown>,
  ): void;
}

/**
 * The per-session part of the model setup state: the model and thinking level
 * one session runs on. Snapshots carry it so the picker shows the visible
 * session's model, not the server's current session's (issue #217).
 */
export interface SessionModelState {
  currentModel?: string;
  /** The model a queued change is switching a stored chat to. */
  pendingModel?: string;
  /** Says that the chat's chosen model cannot be used and which one answers instead. */
  modelNotice?: string;
  currentThinkingLevel?: ThinkingLevel;
  availableThinkingLevels?: ThinkingLevel[];
}

/** Which session a model or thinking change landed on. */
export interface ModelSetupTarget {
  current: boolean;
  sessionManager?: SessionManager;
  /** Why a saved key did not change the chat's model, for the user to read. */
  notice?: string;
}

export interface ModelSetupController {
  buildCurrentModelSetupState(): ModelSetupState;
  buildModelSetupStateForSession?(sessionManager: SessionManager): Promise<ModelSetupState>;
  buildCurrentSessionModelState?(): SessionModelState;
  buildSessionModelState?(sessionManager: SessionManager): Promise<SessionModelState>;
  /** Resolves once a stored chat's queued model and thinking changes have settled. */
  waitForStoredChanges?(sessionId: string): Promise<StoredChangesOutcome>;
  /** Saves a key (global) and selects its preferred model in the addressed session. */
  handleSaveModelApiKey(
    providerId: string,
    apiKey: string,
    sessionId?: string,
  ): Promise<ModelSetupTarget | undefined | void>;
  handleSaveProviderApiKey(providerId: string, apiKey: string): Promise<void>;
  /**
   * Picks the model for one session. A pick in the composer is session-scoped;
   * `saveDefault` (setup and Settings) also makes it the default that new
   * sessions start on, as `/setup` does in the terminal.
   */
  handleSelectModel(
    provider: string,
    modelId: string,
    sessionId?: string,
    options?: { saveDefault?: boolean },
  ): Promise<ModelSetupTarget | undefined | void>;
  handleSetThinkingLevel?(
    level: string,
    sessionId?: string,
  ): Promise<ModelSetupTarget | undefined | void>;
}

export interface ModelSetupControllerOptions {
  role: string;
  getSession: () => ModelSetupSession;
  getSessionManager: () => ModelSetupSessionManager;
  broadcastState: () => void;
  /** Settings used to resolve a stored session's model; required for session-addressed changes. */
  settingsManager?: SettingsManager;
  /** Opens a stored session by id; required for session-addressed changes. */
  resolveSessionManager?: (sessionId: string) => Promise<SessionManager | null>;
  /**
   * True from the moment this process admits a chat run for the session
   * until the run releases it, including the setup before the run holds the
   * session's writer lock.
   */
  hasActiveRun?: (sessionId: string) => boolean;
  /** A stored chat's queue of model or thinking changes gained or lost one. */
  onStoredChangesChanged?: (sessionId: string) => void;
}

/** How a stored chat's queued changes ended: the last one's failure, if it failed. */
export interface StoredChangesOutcome {
  failure?: string;
}

/**
 * `reply-running`: a chat run in this process is answering in the session.
 * `transcript-held`: a tool invoke or another live process (such as a TUI)
 * holds the session's transcript, possibly while idle.
 * `transcript-moved`: another writer appended to the chat while this change
 * waited for it, so the change no longer continues from what the user saw.
 */
type SessionBusyReason = "reply-running" | "transcript-held" | "transcript-moved";

export function buildModelSetupState(
  registry: ModelSetupRegistry,
  currentModel: Model<Api> | undefined,
  thinking?: { current: ThinkingLevel; available: ThinkingLevel[] },
): ModelSetupState {
  registry.refresh();
  const availableModels = sortModels(
    registry.getAvailable().filter((model) => registry.hasConfiguredAuth(model)),
  ).map((model) => ({
    provider: model.provider,
    id: model.id,
    label: `${model.provider}/${model.id}`,
  }));
  const requirement =
    currentModel && registry.hasConfiguredAuth(currentModel)
      ? "ready"
      : availableModels.length > 0
        ? "select_model"
        : "connect_auth";

  return {
    requirement,
    // A fresh session still carries a placeholder model with no usable
    // credentials; reporting it would render its raw id as the composer label.
    currentModel:
      currentModel && registry.hasConfiguredAuth(currentModel)
        ? `${currentModel.provider}/${currentModel.id}`
        : undefined,
    providers: modelSetupProviders,
    availableModels,
    ...(thinking
      ? {
          currentThinkingLevel: thinking.current,
          availableThinkingLevels: thinking.available,
        }
      : {}),
  };
}

const SESSION_BUSY_MESSAGES: Record<SessionBusyReason, string> = {
  "reply-running": "Wait for this chat's reply to finish before changing its model.",
  "transcript-held":
    "This chat is open in another OpenCandle window or a running tool. Close it there, then change its model.",
  "transcript-moved":
    "This chat changed while its model was being changed. Check the chat, then pick its model again.",
};

/**
 * What a saved key's model change says when the chat keeps its model. The
 * user may be on Settings, so `chat` names the chat rather than "this chat".
 */
const KEY_SAVED_BUSY_NOTICES: Record<SessionBusyReason, (chat: string, model: string) => string> = {
  "reply-running": (chat, model) =>
    `${chat} keeps its model while its reply runs; pick ${model} there when it finishes.`,
  "transcript-held": (chat, model) =>
    `${chat} keeps its model while another OpenCandle window or a running tool has it open; pick ${model} there after closing it.`,
  "transcript-moved": (chat, model) =>
    `${chat} changed while its model was being changed, so it keeps its model; pick ${model} there to use it.`,
};

function chatForNotice(sessionManager: Pick<SessionManager, "getSessionName"> | undefined): string {
  const name = sessionManager?.getSessionName?.()?.trim();
  return name ? `The chat "${name}"` : "The open chat";
}

/** True when another writer appended to the chat's file after `target` read it. */
function transcriptMovedSince(target: SessionManager): boolean {
  const file = target.getSessionFile();
  // Pi writes a new chat's file with its first reply; until then the chat
  // exists only in this process's SessionManager.
  if (!file || !existsSync(file)) return false;
  const onDisk = SessionManager.open(file, target.getSessionDir(), target.getCwd());
  return onDisk.getLeafId() !== target.getLeafId();
}

class SessionBusyForModelChange extends Error {
  readonly reason: SessionBusyReason;
  /** The stored session that was busy; absent for the current session. */
  readonly sessionManager?: SessionManager;

  constructor(reason: SessionBusyReason, sessionManager?: SessionManager) {
    super(SESSION_BUSY_MESSAGES[reason]);
    this.reason = reason;
    this.sessionManager = sessionManager;
  }
}

export function createModelSetupController({
  role,
  getSession,
  getSessionManager,
  broadcastState,
  settingsManager,
  resolveSessionManager,
  hasActiveRun = () => false,
  onStoredChangesChanged,
}: ModelSetupControllerOptions): ModelSetupController {
  function ensureWriter(): void {
    if (role !== "writer") throw new Error("Read-only follower mode");
  }

  function isCurrentSessionId(sessionId: string | undefined): boolean {
    if (!sessionId) return true;
    return getSessionManager().getSessionId?.() === sessionId;
  }

  /** The notice for a session whose chosen model is missing, if it is. */
  function missingModelNotice(
    model: Model<Api> | undefined,
    sessionManager?: SessionManager,
  ): string | undefined {
    const { modelRuntime } = getSession();
    if (!settingsManager || !model || !modelRuntime.hasConfiguredAuth(model.provider)) {
      return undefined;
    }
    const missing = findMissingModel({ modelRuntime, settingsManager, sessionManager });
    return missing && describeMissingModel(missing, model);
  }

  /** What new chats start on, for Settings. */
  function defaultModelState(): Pick<ModelSetupState, "defaultModel" | "defaultModelNotice"> {
    const { modelRuntime } = getSession();
    if (!settingsManager) return {};
    const model = chooseOpenCandleInitialModel({ modelRuntime, settingsManager });
    if (!model) return {};
    const defaultModelNotice = missingModelNotice(model);
    return {
      defaultModel: `${model.provider}/${model.id}`,
      ...(defaultModelNotice ? { defaultModelNotice } : {}),
    };
  }

  async function saveDefaultModel(model: Pick<Model<Api>, "provider" | "id">): Promise<void> {
    settingsManager?.setDefaultModelAndProvider(model.provider, model.id);
    await settingsManager?.flush();
  }

  /** What Pi will run a stored session on when its next reply starts. */
  function storedSessionSelection(sessionManager: SessionManager) {
    if (!settingsManager) throw new Error("Session-addressed model changes are unavailable.");
    return previewSessionModel({
      modelRuntime: getSession().modelRuntime,
      settingsManager,
      sessionManager,
    });
  }

  function buildCurrentSessionModelState(): SessionModelState {
    const session = getSession();
    const model = session.model;
    const modelNotice = missingModelNotice(model, getSessionManager() as SessionManager);
    return {
      currentModel:
        model && session.modelRuntime.hasConfiguredAuth(model.provider)
          ? `${model.provider}/${model.id}`
          : undefined,
      ...(modelNotice ? { modelNotice } : {}),
      currentThinkingLevel: session.thinkingLevel,
      availableThinkingLevels: session.getAvailableThinkingLevels?.(),
    };
  }

  async function buildSessionModelState(
    sessionManager: SessionManager,
  ): Promise<SessionModelState> {
    if (isCurrentSessionId(sessionManager.getSessionId())) return buildCurrentSessionModelState();
    // Without settings a stored session's model cannot be resolved; report
    // nothing rather than another session's model.
    if (!settingsManager) return {};
    const selection = await storedSessionSelection(sessionManager);
    const pendingModel = storedChangeQueues.get(sessionManager.getSessionId())?.model;
    const modelNotice = missingModelNotice(selection.model, sessionManager);
    return {
      currentModel: selection.model
        ? `${selection.model.provider}/${selection.model.id}`
        : undefined,
      ...(pendingModel ? { pendingModel } : {}),
      ...(modelNotice ? { modelNotice } : {}),
      currentThinkingLevel: selection.thinkingLevel,
      availableThinkingLevels: selection.availableThinkingLevels,
    };
  }

  async function buildModelSetupStateForSession(
    sessionManager: SessionManager,
  ): Promise<ModelSetupState> {
    if (!settingsManager || isCurrentSessionId(sessionManager.getSessionId())) {
      return buildCurrentModelSetupState();
    }
    const selection = await storedSessionSelection(sessionManager);
    return {
      ...buildModelSetupState(
        new ModelRegistry(getSession().modelRuntime),
        selection.model,
        selection.model
          ? { current: selection.thinkingLevel, available: selection.availableThinkingLevels }
          : undefined,
      ),
      ...defaultModelState(),
    };
  }

  /**
   * The last change queued for each stored chat: when it settles, every
   * change queued before it has too. `model` is the model it switches to.
   */
  const storedChangeQueues = new Map<
    string,
    { settled: Promise<StoredChangesOutcome>; model?: string }
  >();

  /**
   * Runs one stored chat's transcript changes one at a time, in the order the
   * user made them. Each change reads the chat after the one before it wrote,
   * so a pick made while an earlier one waits out a crashed process's lock
   * lands after it instead of being refused (issue #386). `describe` names the
   * change for a message the change's failure holds back.
   */
  function queueStoredChange<T>(
    sessionId: string,
    describe: string,
    change: () => Promise<T>,
    model?: string,
  ): Promise<T> {
    const last = storedChangeQueues.get(sessionId);
    const previous = last?.settled ?? Promise.resolve({});
    const result = previous.then(change, change);
    // A reasoning change queued after a pick still waits for that pick.
    const pendingModel = model ?? last?.model;
    // A model pick that lands clears an earlier failure. A reasoning change
    // does not: a message waiting behind a failed pick stays unsent.
    const settled = result.then(
      (): StoredChangesOutcome | Promise<StoredChangesOutcome> => (model ? {} : previous),
      (error: unknown): StoredChangesOutcome => ({
        failure: `Not sent: ${describe} did not apply. ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
    const entry = { settled, ...(pendingModel ? { model: pendingModel } : {}) };
    storedChangeQueues.set(sessionId, entry);
    onStoredChangesChanged?.(sessionId);
    void settled.then(() => {
      if (storedChangeQueues.get(sessionId) !== entry) return;
      storedChangeQueues.delete(sessionId);
      onStoredChangesChanged?.(sessionId);
    });
    return result;
  }

  /**
   * Resolves once the chat's change queue is empty, with the outcome of its
   * last change, including changes queued during the wait. A message sent
   * meanwhile runs on the model the user picked last, never on one picked
   * away from.
   */
  async function waitForStoredChanges(sessionId: string): Promise<StoredChangesOutcome> {
    let outcome: StoredChangesOutcome = {};
    let entry = storedChangeQueues.get(sessionId);
    while (entry) {
      outcome = await entry.settled;
      const latest = storedChangeQueues.get(sessionId);
      if (latest === entry) break;
      entry = latest;
    }
    return outcome;
  }

  /** Opens a stored, non-current session for a model or thinking change. */
  async function resolveStoredTarget(sessionId: string): Promise<SessionManager> {
    if (!resolveSessionManager || !settingsManager) {
      throw new Error("Session-addressed model changes are unavailable.");
    }
    const target = await resolveSessionManager(sessionId);
    if (!target) throw new Error("Unknown saved session");
    return target;
  }

  /**
   * Writes a stored chat's transcript as its only writer, so the write
   * continues from the leaf the chat's next run reads. Refuses while this
   * process has a run admitted for the chat, while any live writer holds the
   * chat's writer lock, or when another writer appended after `target` was
   * read. The checks and `write` run under the lock with no await between.
   */
  async function writeStoredTranscript(
    sessionId: string,
    target: SessionManager,
    write: () => void,
  ): Promise<void> {
    // A chat kept only in memory has no file, lock, or other writer.
    if (!target.isPersisted()) {
      if (hasActiveRun(sessionId)) throw new SessionBusyForModelChange("reply-running", target);
      write();
      return;
    }
    const scope = writerLockScopeForSession(target);
    const lock = await acquireWriterLock(scope, "gui");
    if (lock.role !== "writer") {
      const reason = hasActiveRun(sessionId) ? "reply-running" : "transcript-held";
      throw new SessionBusyForModelChange(reason, target);
    }
    try {
      if (hasActiveRun(sessionId)) throw new SessionBusyForModelChange("reply-running", target);
      if (transcriptMovedSince(target)) {
        throw new SessionBusyForModelChange("transcript-moved", target);
      }
      write();
    } finally {
      releaseWriterLock(scope);
    }
  }

  /** A model switch mid-reply would split one answer across two models. */
  function assertCurrentSessionIdle(): void {
    const currentId = getSessionManager().getSessionId?.();
    if (currentId && hasActiveRun(currentId)) {
      throw new SessionBusyForModelChange("reply-running");
    }
  }

  function buildCurrentModelSetupState(): ModelSetupState {
    const session = getSession();
    return {
      ...buildModelSetupState(
        new ModelRegistry(session.modelRuntime),
        session.model,
        session.thinkingLevel && session.getAvailableThinkingLevels
          ? {
              current: session.thinkingLevel,
              available: session.getAvailableThinkingLevels(),
            }
          : undefined,
      ),
      ...defaultModelState(),
    };
  }

  async function handleSaveModelApiKey(
    providerId: string,
    apiKey: string,
    sessionId?: string,
  ): Promise<ModelSetupTarget> {
    ensureWriter();

    const provider = modelSetupProviders.find((candidate) => candidate.id === providerId);
    if (!provider) throw new Error(`Unknown model provider: ${providerId}`);

    const trimmed = apiKey.trim();
    if (!trimmed) throw new Error(`Paste a ${provider.label} API key first.`);

    const validation = await validateModelKey(provider.id as ModelKeyProviderId, trimmed);
    if (validation.status === "invalid") {
      throw new Error(
        `Key was rejected by ${validation.providerLabel}. The existing configuration was not changed.`,
      );
    }
    if (validation.status !== "valid") {
      throw new Error(
        `Couldn't verify the ${validation.providerLabel} key (${validation.reason}). The existing configuration was not changed.`,
      );
    }

    const session = getSession();
    await session.modelRuntime.login(
      provider.id,
      "api_key",
      previouslyValidatedModelKeyInteraction({
        prompt: async () => trimmed,
        notify: () => {},
      }),
    );
    const modelRegistry = new ModelRegistry(session.modelRuntime);

    const model = findPreferredModel(modelRegistry.getAvailable(), provider);
    if (!model) {
      throw new Error(
        `Saved the ${provider.label} key, but no ${provider.label} models are available yet.`,
      );
    }

    // New chats start on this model too, unless the user's default still works:
    // a second provider's key must not move them to that provider.
    const saved = settingsManager && savedDefaultModel(settingsManager);
    if (
      !saved ||
      !session.modelRuntime.getModel(saved.provider, saved.modelId) ||
      !session.modelRuntime.hasConfiguredAuth(saved.provider)
    ) {
      await saveDefaultModel(model);
    }

    // The key is global; the model it selects belongs to the session on
    // screen. A session busy with a reply keeps its model; the key is saved.
    let target: ModelSetupTarget;
    try {
      target = await applyModelToSession(model, sessionId, (sessionManager) =>
        sessionManager.appendCustomMessageEntry(
          "opencandle-model-setup",
          `Connected ${provider.label} and selected ${model.provider}/${model.id}.`,
          true,
          { source: "gui", provider: provider.id, model: `${model.provider}/${model.id}` },
        ),
      );
    } catch (error) {
      const kept = chatKeptItsModel(error, `Saved the ${provider.label} key.`, model);
      if (kept.current) broadcastState();
      return kept;
    }
    await session.settingsManager.flush();
    // A stored session reaches browsers as its own snapshot (see the hub);
    // rebroadcasting the current session here would move a browser's
    // Settings context onto it.
    if (target.current) broadcastState();
    return target;
  }

  /** The outcome of a saved key or default whose chat was too busy to change model. */
  function chatKeptItsModel(
    error: unknown,
    saved: string,
    model: Pick<Model<Api>, "provider" | "id">,
  ): ModelSetupTarget {
    if (!(error instanceof SessionBusyForModelChange)) throw error;
    const chat = chatForNotice(error.sessionManager ?? getSessionManager());
    const notice = `${saved} ${KEY_SAVED_BUSY_NOTICES[error.reason](chat, `${model.provider}/${model.id}`)}`;
    // Still name the addressed chat so responses bootstrap it, not the
    // server's current session.
    return error.sessionManager
      ? { current: false, sessionManager: error.sessionManager, notice }
      : { current: true, notice };
  }

  async function handleSaveProviderApiKey(providerId: string, apiKey: string): Promise<void> {
    ensureWriter();

    const descriptor = PROVIDERS.find((candidate) => candidate.id === providerId);
    if (!descriptor) throw new Error(`Unknown provider: ${providerId}`);
    if (!isApiKeyProvider(descriptor)) {
      throw new Error(`${descriptor.displayName} is not configured with an API key.`);
    }

    if (getCredentialSource(descriptor.id) === "env") {
      throw new Error(
        `${descriptor.displayName} is set via the ${descriptor.envVar} environment variable. Unset it to override here.`,
      );
    }

    const trimmed = apiKey.trim();
    if (!trimmed) throw new Error(`Paste a ${descriptor.displayName} API key first.`);

    const validation = await validateCredential(descriptor.id, trimmed);
    if (validation.status === "invalid") {
      const statusHint =
        validation.httpStatus !== undefined ? ` (HTTP ${validation.httpStatus})` : "";
      const messageHint = validation.message ? ` — ${validation.message}` : "";
      throw new Error(
        `${descriptor.displayName} rejected the key${statusHint}${messageHint}. The existing configuration was not changed.`,
      );
    }
    if (validation.status !== "valid") {
      throw new Error(
        `Couldn't verify the ${descriptor.displayName} key (${validation.reason}). The existing configuration was not changed.`,
      );
    }

    persistProviderCredential(descriptor.id, trimmed);

    const verifiedNote = `Connected ${descriptor.displayName}. Key saved to ~/.opencandle/config.json.`;

    getSessionManager().appendCustomMessageEntry("opencandle-provider-setup", verifiedNote, true, {
      source: "gui",
      provider: descriptor.id,
      status: validation.status,
    });
    broadcastState();
  }

  async function handleSelectModel(
    provider: string,
    modelId: string,
    sessionId?: string,
    options: { saveDefault?: boolean } = {},
  ): Promise<ModelSetupTarget> {
    ensureWriter();
    if (options.saveDefault) return selectDefaultModel(provider, modelId, sessionId);
    const session = getSession();
    const findModel = async () => {
      await session.modelRuntime.refresh();
      const model = session.modelRuntime.getModel(provider, modelId);
      if (!model) throw new Error(`Unknown model: ${provider}/${modelId}`);
      return model;
    };
    // A stored chat's pick joins its queue at once, before any await, so a
    // message sent while an earlier pick waits also waits for this one.
    if (!isCurrentSessionId(sessionId)) {
      return queueStoredModelChange(String(sessionId), `${provider}/${modelId}`, findModel);
    }
    const target = await applyModelToSession(await findModel(), sessionId);
    if (target.current) await session.settingsManager.flush();
    return target;
  }

  /** Setup's pick: the default for new chats, and the model of the chat on screen. */
  async function selectDefaultModel(
    provider: string,
    modelId: string,
    sessionId?: string,
  ): Promise<ModelSetupTarget> {
    const { modelRuntime } = getSession();
    await modelRuntime.refresh();
    const model = modelRuntime.getModel(provider, modelId);
    if (!model) throw new Error(`Unknown model: ${provider}/${modelId}`);
    if (!modelRuntime.hasConfiguredAuth(provider)) {
      throw new Error(`No API key for ${provider}/${modelId}`);
    }
    await saveDefaultModel(model);
    try {
      return await applyModelToSession(model, sessionId);
    } catch (error) {
      return chatKeptItsModel(error, `New chats start on ${provider}/${modelId}.`, model);
    }
  }

  /**
   * Puts one session on `model`; never changes the saved default.
   * `appendNote` writes to the same transcript in the same turn as the change.
   */
  async function applyModelToSession(
    model: Model<Api>,
    sessionId: string | undefined,
    appendNote?: (sessionManager: ModelSetupSessionManager) => void,
  ): Promise<ModelSetupTarget> {
    if (isCurrentSessionId(sessionId)) {
      assertCurrentSessionIdle();
      // No `persist`: the pick belongs to this session, not the saved default.
      await getSession().setModel(model);
      appendNote?.(getSessionManager());
      return { current: true };
    }

    return queueStoredModelChange(
      String(sessionId),
      `${model.provider}/${model.id}`,
      async () => model,
      appendNote,
    );
  }

  /**
   * Queues a stored chat's switch to the model `findModel` resolves to, as
   * the queued change's first step.
   */
  function queueStoredModelChange(
    storedSessionId: string,
    modelId: string,
    findModel: () => Promise<Model<Api>>,
    appendNote?: (sessionManager: ModelSetupSessionManager) => void,
  ): Promise<ModelSetupTarget> {
    return queueStoredChange(
      storedSessionId,
      `the switch to ${modelId}`,
      async () => {
        const model = await findModel();
        if (!getSession().modelRuntime.hasConfiguredAuth(model.provider)) {
          throw new Error(`No API key for ${model.provider}/${model.id}`);
        }
        const target = await resolveStoredTarget(storedSessionId);
        const before = await storedSessionSelection(target);
        // Mirror Pi's setModel: the new model's per-model level, then the saved
        // default, then the session's level, clamped to what the model supports.
        const nextLevel = clampThinkingLevel(
          model,
          settingsManager?.getModelThinkingLevel(model.provider, model.id) ??
            settingsManager?.getDefaultThinkingLevel() ??
            before.thinkingLevel,
        );
        await writeStoredTranscript(storedSessionId, target, () => {
          target.appendModelChange(model.provider, model.id);
          if (nextLevel !== before.thinkingLevel) target.appendThinkingLevelChange(nextLevel);
          appendNote?.(target);
        });
        return { current: false, sessionManager: target };
      },
      modelId,
    );
  }

  async function handleSetThinkingLevel(
    level: string,
    sessionId?: string,
  ): Promise<ModelSetupTarget> {
    ensureWriter();
    if (isCurrentSessionId(sessionId)) {
      assertCurrentSessionIdle();
      const session = getSession();
      const available = session.getAvailableThinkingLevels?.() ?? [];
      if (!available.includes(level as ThinkingLevel) || !session.setThinkingLevel) {
        throw new Error(`Unsupported thinking level: ${level}`);
      }
      session.setThinkingLevel(level as ThinkingLevel);
      await session.settingsManager.flush();
      broadcastState();
      return { current: true };
    }

    const storedSessionId = String(sessionId);
    return queueStoredChange(storedSessionId, `the reasoning change to ${level}`, async () => {
      const target = await resolveStoredTarget(storedSessionId);
      const selection = await storedSessionSelection(target);
      if (!selection.model || !selection.availableThinkingLevels.includes(level as ThinkingLevel)) {
        throw new Error(`Unsupported thinking level: ${level}`);
      }
      if (level !== selection.thinkingLevel) {
        await writeStoredTranscript(storedSessionId, target, () =>
          target.appendThinkingLevelChange(level as ThinkingLevel),
        );
      }
      return { current: false, sessionManager: target };
    });
  }

  return {
    buildCurrentModelSetupState,
    buildModelSetupStateForSession,
    buildCurrentSessionModelState,
    buildSessionModelState,
    waitForStoredChanges,
    handleSaveModelApiKey,
    handleSaveProviderApiKey,
    handleSelectModel,
    handleSetThinkingLevel,
  };
}
