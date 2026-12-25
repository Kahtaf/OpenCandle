import { loadEnv } from "../config.js";
import { nativeServices } from "./opencandle-extension.js";
import {
  type CreateOpenCandleSessionOptions,
  type CreateOpenCandleSessionResult,
  createOpenCandleSessionCore,
} from "./session-core.js";
import { getOpenCandleToolDefinitions } from "./tool-adapter.js";

export type { CreateOpenCandleSessionOptions } from "./session-core.js";

/** Native local TUI and web composition. */
export async function createOpenCandleSession(
  options: CreateOpenCandleSessionOptions = {},
): Promise<CreateOpenCandleSessionResult> {
  // Tool composition reads provider configuration, so hydrate .env before
  // constructing definitions. The core repeats this defensively for callers
  // that supply their own browser-safe composition.
  loadEnv();
  const toolDefinitions =
    options.toolDefinitions ??
    (options.useInlineExtension === false
      ? undefined
      : getOpenCandleToolDefinitions({
          askUserHandler: options.askUserHandler,
        }));
  return createOpenCandleSessionCore({
    ...options,
    ...nativeServices(options),
    toolDefinitions,
  });
}
