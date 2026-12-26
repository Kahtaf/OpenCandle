import type { Api, AuthEvent, AuthPrompt, Model } from "@earendil-works/pi-ai";
import {
  type ExtensionAPI,
  type ExtensionContext,
  LoginDialogComponent,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { validateModelKey } from "../onboarding/validate-model-key.js";
import type { SessionSetupRunner } from "../runtime/session-coordinator.js";
import { previouslyValidatedModelKeyInteraction } from "./model-key-login-guard.js";
import {
  type FirstClassModelProviderId,
  modelSetupProviders,
  sortModels,
} from "./model-provider-catalog.js";

type SetModel = (model: Model<Api>) => Promise<boolean>;
type SetupRequirement = "ready" | "select_model" | "connect_auth";
type ApiKeyProviderId = FirstClassModelProviderId;
type OAuthProviderChoice = "openai-codex" | "anthropic" | "advanced";
type SetupResult = "ready" | "shutdown" | "cancelled";

/**
 * The model to activate after a fresh sign-in, by auth provider id. The model
 * picker opens only when that model is not available.
 *
 * Models here are intentionally mid-tier (flash/haiku/mini) — the goal is a
 * quick-to-respond first chat, not the flagship. Users can swap models later
 * via Pi's built-in model picker.
 */
const DEFAULT_LLM_MODELS: Record<string, { provider: string; id: string }> = {
  // API-key providers
  ...Object.fromEntries(
    modelSetupProviders.map((provider) => [
      provider.id,
      { provider: provider.id, id: provider.defaultModel },
    ]),
  ),
  // OAuth providers
  "openai-codex": { provider: "openai-codex", id: "gpt-6-luna" },
};

function getAvailableModels(ctx: ExtensionContext, preferredProvider?: string): Model<Api>[] {
  ctx.modelRegistry.refresh();
  return sortModels(
    ctx.modelRegistry.getAvailable().filter((model) => ctx.modelRegistry.hasConfiguredAuth(model)),
    preferredProvider,
  );
}

export function getLlmSetupRequirement(
  ctx: Pick<ExtensionContext, "model" | "modelRegistry">,
): SetupRequirement {
  if (ctx.model && ctx.modelRegistry.hasConfiguredAuth(ctx.model)) {
    return "ready";
  }
  return ctx.modelRegistry
    .getAvailable()
    .some((model) => ctx.modelRegistry.hasConfiguredAuth(model))
    ? "select_model"
    : "connect_auth";
}

async function selectProviderForApiKey(
  ctx: ExtensionContext,
): Promise<ApiKeyProviderId | undefined> {
  const choice = await ctx.ui.select(
    "Connect an AI model",
    modelSetupProviders.map(({ label }) => `${label} API`),
  );
  return modelSetupProviders.find(({ label }) => `${label} API` === choice)?.id;
}

async function selectProviderForLogin(
  ctx: ExtensionContext,
): Promise<OAuthProviderChoice | undefined> {
  const choice = await ctx.ui.select("Connect an AI model", [
    "OpenAI",
    "Anthropic",
    "Advanced setup",
  ]);
  switch (choice) {
    case "OpenAI":
      return "openai-codex";
    case "Anthropic":
      return "anthropic";
    case "Advanced setup":
      return "advanced";
    default:
      return undefined;
  }
}

async function selectAdvancedOAuthProvider(
  ctx: ExtensionContext,
  modelRuntime: ModelRuntime,
): Promise<string | undefined> {
  const providers = modelRuntime.getProviders().filter((provider) => provider.auth.oauth?.login);
  if (providers.length === 0) {
    ctx.ui.notify("No sign-in providers are available.", "warning");
    return undefined;
  }
  const labels = providers.map((provider) => provider.name);
  const choice = await ctx.ui.select("Choose a provider", labels);
  return providers.find((provider) => provider.name === choice)?.id;
}

async function runLoginDialog(
  ctx: ExtensionContext,
  providerId: string,
  modelRuntime: ModelRuntime,
): Promise<boolean> {
  const provider = modelRuntime.getProvider(providerId);
  const providerName = provider?.name ?? providerId;

  const success = await ctx.ui.custom<boolean>((tui, _theme, _keybindings, done) => {
    let finished = false;
    const finish = (value: boolean) => {
      if (finished) return;
      finished = true;
      done(value);
    };

    const dialog = new LoginDialogComponent(tui, providerId, (completed) => {
      finish(completed);
    });

    const prompt = async (request: AuthPrompt): Promise<string> => {
      if (request.type === "select") {
        const options = request.options
          .map((option, index) => `${index + 1}. ${option.label}`)
          .join("\n");
        const answer = await dialog.showPrompt(
          `${request.message}\n\n${options}`,
          "Enter a number",
        );
        const selectedIndex = Number.parseInt(answer.trim(), 10) - 1;
        return request.options[selectedIndex]?.id ?? "";
      }
      return dialog.showPrompt(request.message, request.placeholder);
    };
    const notify = (event: AuthEvent): void => {
      if (event.type === "auth_url") dialog.showAuth(event.url, event.instructions);
      else if (event.type === "device_code") {
        dialog.showDeviceCode({
          userCode: event.userCode,
          verificationUri: event.verificationUri,
        });
        dialog.showWaiting("Waiting for authentication...");
      } else if (event.type === "progress" || event.type === "info")
        dialog.showProgress(event.message);
    };

    void modelRuntime
      .login(providerId, "oauth", {
        prompt,
        notify,
        signal: dialog.signal,
      })
      .then(() => finish(true))
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        // Escape aborts the sign-in; each provider words that error its own way.
        if (!dialog.signal.aborted && message !== "Login cancelled") {
          ctx.ui.notify(`Failed to connect ${providerName}: ${message}`, "error");
        }
        finish(false);
      });

    return dialog;
  });

  if (success) {
    ctx.modelRegistry.refresh();
    ctx.ui.notify(`Connected ${providerName}.`, "info");
    return true;
  }

  return false;
}

export async function runApiKeySetup(
  ctx: ExtensionContext,
  provider: ApiKeyProviderId,
  modelRuntime: ModelRuntime,
): Promise<boolean> {
  const label = modelSetupProviders.find(({ id }) => id === provider)?.label ?? provider;
  ctx.ui.notify(
    `OpenCandle stores your ${label} API key locally. After saving it, OpenCandle will select a fast default model when one is available.`,
    "info",
  );
  const key = await ctx.ui.input(`Paste your ${label} API key`, "API key");
  const trimmed = key?.trim();
  if (!trimmed) {
    ctx.ui.notify("No API key entered.", "warning");
    return false;
  }
  const validation = await validateModelKey(provider, trimmed);
  if (validation.status === "invalid") {
    ctx.ui.notify(
      `Key was rejected by ${validation.providerLabel}. Paste a different key.`,
      "error",
    );
    return false;
  }
  if (validation.status !== "valid") {
    ctx.ui.notify(
      `Couldn't verify the ${validation.providerLabel} key (${validation.reason}). The key was not saved. Try again when the provider is reachable.`,
      "error",
    );
    return false;
  }
  await modelRuntime.login(
    provider,
    "api_key",
    previouslyValidatedModelKeyInteraction({
      prompt: async () => trimmed,
      notify: () => {},
    }),
  );
  await ctx.modelRegistry.refresh();
  ctx.ui.notify(`${label} API key saved to OpenCandle.`, "info");
  return true;
}

/**
 * Attempt to activate the registered default model for `authProviderId`.
 * Returns `true` on success, `false` if no default is registered, the default
 * isn't currently available in `getAvailable()`, or `setModel` fails (in
 * which case the caller should fall through to the model picker).
 */
async function activateDefaultModel(
  setModel: SetModel,
  ctx: ExtensionContext,
  authProviderId: string,
): Promise<boolean> {
  const defaultModel = DEFAULT_LLM_MODELS[authProviderId];
  if (!defaultModel) {
    return false;
  }

  const match = ctx.modelRegistry
    .getAvailable()
    .find(
      (candidate) =>
        candidate.provider === defaultModel.provider && candidate.id === defaultModel.id,
    );
  if (!match) {
    return false;
  }

  const ok = await setModel(match);
  if (!ok) {
    return false;
  }

  ctx.ui.notify(`Model selected: ${match.provider}/${match.id}`, "info");
  return true;
}

async function selectModel(
  setModel: SetModel,
  ctx: ExtensionContext,
  preferredProvider?: string,
): Promise<boolean> {
  const models = getAvailableModels(ctx, preferredProvider);
  if (models.length === 0) {
    ctx.ui.notify("No available models found yet. Connect a provider first.", "warning");
    return false;
  }

  const labels = models.map((model) => `${model.provider}/${model.id}`);
  const choice = await ctx.ui.select("Choose a model", labels);
  if (!choice) {
    return false;
  }

  const model = models.find((candidate) => `${candidate.provider}/${candidate.id}` === choice);
  if (!model) {
    return false;
  }

  const ok = await setModel(model);
  if (!ok) {
    ctx.ui.notify("Unable to activate the selected model.", "error");
    return false;
  }

  ctx.ui.notify(`Model selected: ${model.provider}/${model.id}`, "info");
  return true;
}

export async function runOpenCandleSetup(
  api: ExtensionAPI,
  ctx: ExtensionContext,
  { mode, saveDefaultModel }: Parameters<SessionSetupRunner>[2] = { mode: "startup" },
  modelRuntime?: ModelRuntime,
): Promise<SetupResult> {
  const exitSetup = (): SetupResult => {
    if (mode === "manual") {
      ctx.ui.notify("Setup cancelled.", "info");
      return "cancelled";
    }
    ctx.ui.notify("OpenCandle needs an AI model before chat can start.", "warning");
    ctx.shutdown();
    return "shutdown";
  };
  // Without a saved default, the next chat could start on another connected provider.
  const setModel: SetModel = async (model) => {
    const ok = await api.setModel(model);
    if (ok) saveDefaultModel?.(model);
    return ok;
  };
  // The provider's default model avoids the picker entirely when it is available.
  const chooseModel = async (providerId: string): Promise<boolean> =>
    (await activateDefaultModel(setModel, ctx, providerId)) ||
    selectModel(setModel, ctx, providerId);

  while (true) {
    const requirement = getLlmSetupRequirement(ctx);
    // /setup reconfigures a working model, so only startup stops here.
    if (requirement === "ready" && mode === "startup") {
      return "ready";
    }

    if (requirement === "select_model") {
      const selected = await selectModel(setModel, ctx);
      if (selected) {
        return "ready";
      }
      const retry = await ctx.ui.select("Model setup", ["Try again", "Exit setup"]);
      if (retry !== "Try again") return exitSetup();
      continue;
    }

    const choice = await ctx.ui.select(
      requirement === "ready"
        ? "Change the OpenCandle AI model connection"
        : "Welcome to OpenCandle — connect one AI model to start chatting",
      ["Sign in with browser", "Paste API key", "Exit setup"],
    );

    if (choice !== "Sign in with browser" && choice !== "Paste API key") {
      return exitSetup();
    }

    if (choice === "Sign in with browser") {
      if (!modelRuntime) {
        ctx.ui.notify("Model authentication is unavailable in this session.", "error");
        return "cancelled";
      }
      const providerChoice = await selectProviderForLogin(ctx);
      if (!providerChoice) {
        continue;
      }

      const providerId =
        providerChoice === "advanced"
          ? await selectAdvancedOAuthProvider(ctx, modelRuntime)
          : providerChoice;
      if (!providerId) {
        continue;
      }

      const loggedIn = await runLoginDialog(ctx, providerId, modelRuntime);
      if (!loggedIn) {
        continue;
      }

      if (await chooseModel(providerId)) return "ready";
      continue;
    }

    const provider = await selectProviderForApiKey(ctx);
    if (!provider) {
      continue;
    }

    if (!modelRuntime) {
      ctx.ui.notify("Model authentication is unavailable in this session.", "error");
      return "cancelled";
    }
    const saved = await runApiKeySetup(ctx, provider, modelRuntime);
    if (!saved) {
      continue;
    }

    if (await chooseModel(provider)) return "ready";
  }
}
