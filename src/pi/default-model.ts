import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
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
    const model = lookup(provider.id, provider.defaultModel);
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
 * 5. Pi's own fallback (returned as undefined here)
 *
 * The saved default is written only by an explicit default choice in the
 * terminal: setup, or Ctrl+S in Pi's `/model`. Enter in `/model` and a GUI pick
 * change only their own session.
 */
export function chooseOpenCandleInitialModel(options: {
  modelRuntime: Pick<ModelRuntime, "getModel" | "hasConfiguredAuth">;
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

  const model = findOpenCandleDefaultModel(lookup);
  if (!model) return undefined;
  return {
    model,
    fallbackMessage: fallbackMessage
      ? `${fallbackMessage}. Using ${model.provider}/${model.id}`
      : undefined,
  };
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
  sessionManager: Pick<SessionManager, "buildSessionContext" | "getBranch"> | undefined,
): ThinkingLevel | undefined {
  if (!sessionManager) return undefined;
  const hasEntry = sessionManager
    .getBranch()
    .some((entry) => entry.type === "thinking_level_change");
  return hasEntry
    ? (sessionManager.buildSessionContext().thinkingLevel as ThinkingLevel)
    : undefined;
}
