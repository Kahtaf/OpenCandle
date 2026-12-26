import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type {
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { modelSetupProviders } from "./model-provider-metadata.js";

/** The models a chat can run on now: listed, with usable auth for their provider. */
export interface UsableModels {
  find(provider: string, modelId: string): Model<Api> | undefined;
  list(provider: string): readonly Model<Api>[];
}

type ModelSource = Pick<ModelRuntime, "getModel" | "getModels" | "hasConfiguredAuth">;

function usableRuntimeModels(modelRuntime: ModelSource): UsableModels {
  return {
    find: (provider, modelId) => {
      const model = modelRuntime.getModel(provider, modelId);
      return model && modelRuntime.hasConfiguredAuth(model.provider) ? model : undefined;
    },
    list: (provider) =>
      modelRuntime.hasConfiguredAuth(provider) ? modelRuntime.getModels(provider) : [],
  };
}

/**
 * OpenCandle's default model when nothing usable was chosen. A missing
 * model's own provider comes first, so its chat does not move to another
 * company while that provider still has a usable model. The first-class
 * providers follow in `modelSetupProviders` order (Google, OpenAI, Anthropic),
 * so several keys resolve deterministically.
 */
export function findOpenCandleDefaultModel(
  models: UsableModels,
  missing?: { provider: string; modelId: string },
): Model<Api> | undefined {
  const sameProvider = missing && replacementFromProvider(models, missing);
  if (sameProvider) return sameProvider;
  for (const provider of modelSetupProviders) {
    const model = models.find(provider.id, provider.defaultModel);
    if (model) return model;
  }
  return undefined;
}

function replacementFromProvider(
  models: UsableModels,
  missing: { provider: string; modelId: string },
): Model<Api> | undefined {
  const preferred = modelSetupProviders.find((provider) => provider.id === missing.provider);
  const model = preferred && models.find(preferred.id, preferred.defaultModel);
  if (model) return model;
  // The closest id keeps the model family, and on an aggregator the vendor.
  let closest: Model<Api> | undefined;
  for (const candidate of models.list(missing.provider)) {
    if (
      !closest ||
      sharedPrefixLength(candidate.id, missing.modelId) >
        sharedPrefixLength(closest.id, missing.modelId)
    ) {
      closest = candidate;
    }
  }
  return closest;
}

function sharedPrefixLength(a: string, b: string): number {
  let length = 0;
  while (length < a.length && a[length] === b[length]) length += 1;
  return length;
}

type DefaultModelSettings = Pick<SettingsManager, "getDefaultProvider" | "getDefaultModel">;

interface SessionModelSources {
  modelRuntime: ModelSource;
  settingsManager: DefaultModelSettings;
  sessionManager?: Pick<SessionManager, "buildSessionContext" | "getBranch">;
}

/**
 * Chooses the model a session starts on. Model and thinking level are
 * per-session: a session keeps what it recorded (issue #217). Precedence,
 * highest first:
 * 1. a model passed by the caller (handled by the caller, not here)
 * 2. the model the session itself recorded (its last `model_change` or
 *    assistant turn), when it resolves with auth; this covers a model picked
 *    before the session's first message, which Pi alone would not restore
 * 3. another model of the recorded model's provider, when that one is missing
 * 4. the saved settings default, when it resolves with auth
 * 5. OpenCandle's provider default, the missing saved default's provider first
 *    (see findOpenCandleDefaultModel)
 * 6. Pi's own fallback (returned as undefined here)
 *
 * The saved default is written only by an explicit setup choice: `/setup`,
 * Ctrl+S in Pi's `/model`, or the GUI's setup dialog and Settings. Enter in
 * `/model` and a pick in the GUI composer change only their own session.
 */
export function chooseOpenCandleInitialModel(options: SessionModelSources): Model<Api> | undefined {
  const models = usableRuntimeModels(options.modelRuntime);
  const saved = savedDefaultModel(options.settingsManager);
  const savedModel = saved && models.find(saved.provider, saved.modelId);

  const recorded = options.sessionManager?.buildSessionContext().model;
  if (recorded) {
    const own = models.find(recorded.provider, recorded.modelId);
    if (own) return own;
    if (savedModel?.provider !== recorded.provider) {
      const sameProvider = replacementFromProvider(models, recorded);
      if (sameProvider) return sameProvider;
    }
  }

  return savedModel ?? findOpenCandleDefaultModel(models, saved);
}

export function savedDefaultModel(
  settingsManager: DefaultModelSettings,
): { provider: string; modelId: string } | undefined {
  const provider = settingsManager.getDefaultProvider();
  const modelId = settingsManager.getDefaultModel();
  return provider && modelId ? { provider, modelId } : undefined;
}

/** A chosen model that cannot be used, so another one answers in its place. */
export interface MissingModel {
  /** Whose choice it was: this chat's own, or the saved default a new chat starts on. */
  source: "chat" | "default";
  provider: string;
  modelId: string;
  /** Pi still lists the model, but its provider has no key or sign-in. */
  listed: boolean;
}

/**
 * The chosen model a session cannot run on, if any. A new chat stands on the
 * saved default until the user picks a model there: Pi records the starting
 * model as the first `model_change`, and a pick adds another.
 */
export function findMissingModel(options: SessionModelSources): MissingModel | undefined {
  const { modelRuntime, sessionManager } = options;
  const models = usableRuntimeModels(modelRuntime);
  const missing = (
    source: MissingModel["source"],
    model: { provider: string; modelId: string },
  ): MissingModel | undefined =>
    models.find(model.provider, model.modelId)
      ? undefined
      : {
          source,
          provider: model.provider,
          modelId: model.modelId,
          listed: modelRuntime.getModel(model.provider, model.modelId) !== undefined,
        };

  const context = sessionManager?.buildSessionContext();
  const own = context?.model && missing("chat", context.model);
  if (own) return own;
  const modelChanges =
    sessionManager?.getBranch().filter((entry) => entry.type === "model_change").length ?? 0;
  if ((context?.messages.length ?? 0) > 0 || modelChanges > 1) return undefined;
  const saved = savedDefaultModel(options.settingsManager);
  return saved && missing("default", saved);
}

/** Tells the user which model is missing and which one answers instead. */
export function describeMissingModel(
  missing: MissingModel,
  used: Pick<Model<Api>, "provider" | "id">,
): string {
  const chosen = `${missing.provider}/${missing.modelId}`;
  const why = missing.listed ? "has no API key or sign-in" : "is no longer available";
  const provider =
    used.provider === missing.provider
      ? ""
      : ` This is a different provider: messages go to ${used.provider}, not ${missing.provider}.`;
  const subject =
    missing.source === "chat" ? `This chat's model ${chosen}` : `Your default model ${chosen}`;
  return `${subject} ${why}. Using ${used.provider}/${used.id} instead.${provider}`;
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
