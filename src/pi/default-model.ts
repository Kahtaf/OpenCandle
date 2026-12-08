import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
  type Api,
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type Model,
} from "@earendil-works/pi-ai";
import type {
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { modelSetupProviders } from "./model-provider-metadata.js";

/** Returns the model only when it exists and its provider has usable auth. */
export type AuthenticatedModelLookup = (
  provider: string,
  modelId: string,
) => Model<Api> | undefined;

/**
 * OpenCandle's per-provider default model for the first first-class provider
 * with configured auth. Providers are tried in `modelSetupProviders` order
 * (Google, OpenAI, Anthropic), so several keys resolve deterministically.
 */
export function findOpenCandleDefaultModel(
  lookup: AuthenticatedModelLookup,
): Model<Api> | undefined {
  for (const provider of modelSetupProviders) {
    const model = lookup(provider.defaultProvider, provider.defaultModel);
    if (model) return model;
  }
  return undefined;
}

export function authenticatedRuntimeLookup(
  modelRuntime: Pick<ModelRuntime, "getModel" | "hasConfiguredAuth">,
): AuthenticatedModelLookup {
  return (provider, modelId) => {
    const model = modelRuntime.getModel(provider, modelId);
    return model && modelRuntime.hasConfiguredAuth(model.provider) ? model : undefined;
  };
}

export interface InitialModelChoice {
  model: Model<Api>;
  /** Pi's restore warning when a resumed session's model could not be used. */
  fallbackMessage?: string;
}

type InitialModelRuntime = Pick<
  ModelRuntime,
  "getModel" | "hasConfiguredAuth" | "getAvailableSnapshot"
>;
type SessionModelSource = Pick<SessionManager, "buildSessionContext" | "getBranch">;
type DefaultModelSettings = Pick<SettingsManager, "getDefaultProvider" | "getDefaultModel">;

/**
 * Chooses the model a session starts on. Model and thinking level are
 * per-session: a session keeps what it recorded (issue #217). Precedence,
 * highest first:
 * 1. a model passed by the caller (handled by the caller, not here)
 * 2. the model the session itself recorded (its last `model_change` or
 *    assistant turn), when it resolves with auth; this covers a model picked
 *    before the session's first message, which Pi alone would not restore
 * 3. the saved settings default, when it resolves with auth (Pi applies it)
 * 4. OpenCandle's provider default (see findOpenCandleDefaultModel)
 * 5. Pi's last resort (see findPiFallbackModel), chosen here rather than
 *    left to Pi so a stored chat's picker shows the model its next run uses
 *
 * The saved default is written only by an explicit default choice, such as
 * Pi's `/model` in the terminal. A GUI pick changes only its own session.
 */
export function chooseOpenCandleInitialModel(options: {
  modelRuntime: InitialModelRuntime;
  settingsManager: DefaultModelSettings;
  sessionManager?: Pick<SessionManager, "buildSessionContext">;
}): InitialModelChoice | undefined {
  const lookup = authenticatedRuntimeLookup(options.modelRuntime);

  let fallbackMessage: string | undefined;
  const existing = options.sessionManager?.buildSessionContext();
  if (existing?.model) {
    const { provider, modelId } = existing.model;
    const own = lookup(provider, modelId);
    if (own) return { model: own };
    if (existing.messages.length > 0) {
      fallbackMessage = `Could not restore model ${provider}/${modelId}`;
    }
  }

  if (savedDefaultModel(lookup, options.settingsManager)) return undefined;

  const model =
    findOpenCandleDefaultModel(lookup) ??
    findPiFallbackModel(options.modelRuntime.getAvailableSnapshot());
  if (!model) return undefined;
  return {
    model,
    fallbackMessage: fallbackMessage
      ? `${fallbackMessage}. Using ${model.provider}/${model.id}`
      : undefined,
  };
}

/**
 * Pi's per-provider default model ids. Pi's model resolver module exports
 * them, but the package index does not, so they are read from the module
 * itself. The hosted runtime bundles Pi without that module and gets none,
 * so it falls back to the first available model. default-model.test.ts
 * compares findPiFallbackModel with Pi's own findInitialModel to catch drift.
 */
const piDefaultModelPerProvider = await loadPiDefaultModelPerProvider();

async function loadPiDefaultModelPerProvider(): Promise<Readonly<Record<string, string>>> {
  try {
    const resolver = new URL(
      "./core/model-resolver.js",
      import.meta.resolve("@earendil-works/pi-coding-agent"),
    );
    const module = (await import(resolver.href)) as {
      defaultModelPerProvider?: Record<string, string>;
    };
    return module.defaultModelPerProvider ?? {};
  } catch {
    return {};
  }
}

/**
 * The last step of Pi's `findInitialModel` (pi-coding-agent
 * dist/core/model-resolver.js, "Try first available model with valid API
 * key"): the first of Pi's provider defaults that is available, else the
 * first available model with configured auth, such as a custom model.
 */
function findPiFallbackModel(available: readonly Model<Api>[]): Model<Api> | undefined {
  for (const [provider, modelId] of Object.entries(piDefaultModelPerProvider)) {
    const match = available.find((model) => model.provider === provider && model.id === modelId);
    if (match) return match;
  }
  return available[0];
}

function savedDefaultModel(
  lookup: AuthenticatedModelLookup,
  settingsManager: DefaultModelSettings,
): Model<Api> | undefined {
  const provider = settingsManager.getDefaultProvider();
  const modelId = settingsManager.getDefaultModel();
  return provider && modelId ? lookup(provider, modelId) : undefined;
}

/** The thinking level a session recorded itself, if it has one. */
export function recordedSessionThinkingLevel(
  sessionManager: SessionModelSource | undefined,
): ThinkingLevel | undefined {
  if (!sessionManager) return undefined;
  const hasEntry = sessionManager
    .getBranch()
    .some((entry) => entry.type === "thinking_level_change");
  return hasEntry
    ? (sessionManager.buildSessionContext().thinkingLevel as ThinkingLevel)
    : undefined;
}

export interface SessionModelSelection {
  model?: Model<Api>;
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: ThinkingLevel[];
}

/**
 * The model and thinking level a stored session will run on when it is next
 * opened, without creating an AgentSession. Mirrors the precedence above and
 * Pi's thinking-level restore (recorded level; then, for a session without
 * messages, the per-model setting; then the saved default), clamped to what
 * the model supports.
 */
export function resolveSessionModelSelection(options: {
  modelRuntime: InitialModelRuntime;
  settingsManager: DefaultModelSettings &
    Pick<SettingsManager, "getDefaultThinkingLevel" | "getModelThinkingLevel">;
  sessionManager: SessionModelSource;
}): SessionModelSelection {
  const lookup = authenticatedRuntimeLookup(options.modelRuntime);
  const model =
    chooseOpenCandleInitialModel(options)?.model ??
    savedDefaultModel(lookup, options.settingsManager);
  if (!model) return { thinkingLevel: "off", availableThinkingLevels: [] };
  const settings = options.settingsManager;
  const hasMessages = options.sessionManager.buildSessionContext().messages.length > 0;
  // Same order as Pi's createAgentSession: a session with messages but no
  // recorded level restores the saved default, not the per-model setting.
  const requested =
    recordedSessionThinkingLevel(options.sessionManager) ??
    (hasMessages ? undefined : settings.getModelThinkingLevel(model.provider, model.id)) ??
    settings.getDefaultThinkingLevel() ??
    DEFAULT_THINKING_LEVEL;
  return {
    model,
    thinkingLevel: clampThinkingLevel(model, requested),
    availableThinkingLevels: getSupportedThinkingLevels(model),
  };
}

/** Pi's built-in thinking default when neither the session nor settings set one. */
const DEFAULT_THINKING_LEVEL: ThinkingLevel = "medium";
