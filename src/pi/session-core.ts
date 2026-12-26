import { join } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  type CreateAgentSessionResult,
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { loadEnv } from "../config.js";
import { assertSupportedNodeVersion } from "../infra/node-version.js";
import type {
  SessionCoordinator,
  SessionCoordinatorOptions,
} from "../runtime/session-coordinator.js";
import type { AskUserHandler } from "../types/index.js";
import { guardModelRuntimeAssistantResponses } from "./assistant-response-guard.js";
import {
  chooseOpenCandleInitialModel,
  describeMissingModel,
  findMissingModel,
  recordedSessionThinkingLevel,
} from "./default-model.js";
import { guardModelRuntimeApiKeyLogins } from "./model-key-login-guard.js";
import openCandleExtensionCore, {
  type OpenCandleExtensionOptions,
} from "./opencandle-extension-core.js";
import {
  attachSessionCancellationState,
  createSessionCancellationState,
} from "./session-cancellation.js";

export interface CreateOpenCandleSessionOptions {
  cwd?: string;
  agentDir?: string;
  modelRuntime?: ModelRuntime;
  model?: Model<Api>;
  thinkingLevel?: ThinkingLevel;
  settingsManager?: SettingsManager;
  sessionManager?: SessionManager;
  useInlineExtension?: boolean;
  bindExtensions?: boolean;
  askUserHandler?: AskUserHandler;
  stateDatabaseFactory?: SessionCoordinatorOptions["stateDatabaseFactory"];
  addonToolDescriptionsFactory?: SessionCoordinatorOptions["addonToolDescriptionsFactory"];
  toolDefaultsFactory?: SessionCoordinatorOptions["toolDefaultsFactory"];
  toolDefinitions?: OpenCandleExtensionOptions["toolDefinitions"];
  routerLlmClient?: OpenCandleExtensionOptions["routerLlmClient"];
  setupRunner?: OpenCandleExtensionOptions["setupRunner"];
  sessionSwitchRefusal?: OpenCandleExtensionOptions["sessionSwitchRefusal"];
  onCoordinatorCreated?: OpenCandleExtensionOptions["onCoordinatorCreated"];
  titleCompletion?: OpenCandleExtensionOptions["titleCompletion"];
}

export interface CreateOpenCandleSessionResult extends CreateAgentSessionResult {
  coordinator?: SessionCoordinator;
  waitForSettled(): Promise<void>;
}

// Session-bound coordinator lookup for host code (local GUI) that holds the
// AgentSession but not the coordinator created inside the extension factory.
const sessionCoordinators = new WeakMap<object, SessionCoordinator>();

export function getSessionCoordinator(
  session: object | null | undefined,
): SessionCoordinator | undefined {
  if (!session || typeof session !== "object") return undefined;
  return sessionCoordinators.get(session);
}

export async function createOpenCandleSessionCore(
  options: CreateOpenCandleSessionOptions = {},
): Promise<CreateOpenCandleSessionResult> {
  assertSupportedNodeVersion();
  loadEnv();

  const cwd = options.cwd ?? process.cwd();
  const agentDir = options.agentDir ?? getAgentDir();
  const useInlineExtension = options.useInlineExtension ?? true;
  if (options.modelRuntime) guardModelRuntimeApiKeyLogins(options.modelRuntime);
  const { setupRunner } = options;
  let coordinator: SessionCoordinator | undefined;
  let modelNotice: string | undefined;
  // One cancellation state per created session. It is passed to the extension
  // so input-hook routing can abandon a cancelled turn, then attached to the
  // session object so the owning GUI can reach the current run token.
  const cancellation = createSessionCancellationState();
  const settingsManager = options.settingsManager ?? SettingsManager.create(cwd, agentDir);
  const resourceLoader = useInlineExtension
    ? new DefaultResourceLoader({
        cwd,
        agentDir,
        settingsManager,
        extensionFactories: [
          (pi) =>
            openCandleExtensionCore(pi, {
              askUserHandler: options.askUserHandler,
              modelRuntime: options.modelRuntime,
              cancellation,
              stateDatabaseFactory: options.stateDatabaseFactory,
              toolDefinitions: options.toolDefinitions,
              routerLlmClient: options.routerLlmClient,
              setupRunner:
                setupRunner &&
                ((api, ctx, setup, runtime) =>
                  setupRunner(
                    api,
                    ctx,
                    {
                      ...setup,
                      saveDefaultModel: (model) =>
                        settingsManager.setDefaultModelAndProvider(model.provider, model.id),
                    },
                    runtime,
                  )),
              sessionSwitchRefusal: options.sessionSwitchRefusal,
              getModelNotice: () => modelNotice,
              addonToolDescriptionsFactory: options.addonToolDescriptionsFactory,
              toolDefaultsFactory: options.toolDefaultsFactory,
              onCoordinatorCreated: (value) => {
                coordinator = value;
                options.onCoordinatorCreated?.(value);
              },
              titleCompletion: options.titleCompletion,
            }),
        ],
      })
    : undefined;

  if (resourceLoader) {
    await resourceLoader.reload();
  }

  // Create the runtime the same way Pi would, so OpenCandle can pick its
  // provider default before Pi falls back to its own (see default-model.ts).
  const modelRuntime =
    options.modelRuntime ??
    (await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
    }));
  guardModelRuntimeAssistantResponses(modelRuntime);
  const modelInputs = {
    modelRuntime,
    settingsManager,
    sessionManager: options.sessionManager,
    model: options.model,
    thinkingLevel: options.thinkingLevel,
  };
  // Read before Pi records the model a new chat starts on.
  const missingModel = options.model ? undefined : findMissingModel(modelInputs);

  const result = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    ...chooseSessionModelOptions(modelInputs),
    sessionManager: options.sessionManager,
    settingsManager,
    resourceLoader,
    noTools: "builtin",
  });
  guardModelRuntimeApiKeyLogins(result.session.modelRuntime);
  const activeModel = result.session.model;
  if (missingModel && activeModel && modelRuntime.hasConfiguredAuth(activeModel.provider)) {
    modelNotice = describeMissingModel(missingModel, activeModel);
    result.modelFallbackMessage = modelNotice;
  }

  attachSessionCancellationState(result.session, cancellation);
  if (coordinator) sessionCoordinators.set(result.session, coordinator);

  if (options.bindExtensions !== false) {
    await result.session.bindExtensions({});
  }

  return {
    ...result,
    coordinator,
    async waitForSettled() {
      await coordinator?.waitForActiveWorkflow();
      await result.session.waitForIdle();
    },
  };
}

interface SessionModelInputs {
  modelRuntime: ModelRuntime;
  settingsManager: SettingsManager;
  sessionManager?: SessionManager;
  model?: Model<Api>;
  thinkingLevel?: ThinkingLevel;
}

/**
 * The model and thinking level OpenCandle passes to Pi's createAgentSession.
 * Pi chooses whatever is left undefined.
 */
function chooseSessionModelOptions(options: SessionModelInputs) {
  return {
    model: options.model ?? chooseOpenCandleInitialModel(options),
    // Pi restores a session's thinking level only once it has messages; a
    // level picked before the first message is the session's too.
    thinkingLevel: options.thinkingLevel ?? recordedSessionThinkingLevel(options.sessionManager),
  };
}

export interface SessionModelSelection {
  model?: Model<Api>;
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: ThinkingLevel[];
}

/**
 * The model and thinking level a stored session runs on when it is next
 * opened. Pi's createAgentSession decides, from the options
 * createOpenCandleSessionCore passes it, on an in-memory copy of the session
 * so the stored transcript is not written. The resource loader is never
 * reloaded, so no extension, skill or context file is read.
 */
export async function previewSessionModel(options: {
  modelRuntime: ModelRuntime;
  settingsManager: SettingsManager;
  sessionManager: SessionManager;
}): Promise<SessionModelSelection> {
  const cwd = options.sessionManager.getCwd();
  const sessionManager = SessionManager.inMemory(
    cwd,
    undefined,
    options.sessionManager.getEntries(),
  );
  const { model, thinkingLevel } = chooseSessionModelOptions({ ...options, sessionManager });
  const { session } = await createAgentSession({
    modelRuntime: options.modelRuntime,
    settingsManager: options.settingsManager,
    sessionManager,
    model,
    thinkingLevel,
    resourceLoader: new DefaultResourceLoader({
      cwd,
      agentDir: getAgentDir(),
      settingsManager: options.settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    }),
    noTools: "all",
  });
  try {
    // With no usable model, Pi still sets an unauthenticated placeholder.
    if (!session.model || !options.modelRuntime.hasConfiguredAuth(session.model.provider)) {
      return { thinkingLevel: "off", availableThinkingLevels: [] };
    }
    return {
      model: session.model,
      thinkingLevel: session.thinkingLevel,
      availableThinkingLevels: session.getAvailableThinkingLevels(),
    };
  } finally {
    session.dispose();
  }
}
