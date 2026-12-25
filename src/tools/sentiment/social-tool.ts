import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ProviderId } from "../../onboarding/providers.js";
import { buildSkippedTag } from "../../onboarding/tool-tags.js";
import type { TrendResult } from "../../sentiment/types.js";
import type { AskUserHandler } from "../../types/index.js";

export interface SocialSentimentToolOptions {
  askUserHandler?: AskUserHandler;
}

export function resolveAskUserHandler(
  options: SocialSentimentToolOptions,
  ctx: ExtensionContext | undefined,
): AskUserHandler | undefined {
  return options.askUserHandler ?? (ctx as SocialSentimentToolOptions | undefined)?.askUserHandler;
}

export function skippedSourceResult(
  provider: ProviderId,
  message: string,
  remediation: string,
  silenced: boolean,
) {
  const tag = buildSkippedTag({
    provider,
    reason: "credential_not_provided",
    remediation,
    silenced,
  });
  return { content: [{ type: "text" as const, text: `${tag}\n\n${message}` }], details: null };
}

export function trendLine(trend: TrendResult): string {
  return `Trend: ${trend.sparkline} ${trend.direction} (${trend.delta >= 0 ? "+" : ""}${trend.delta.toFixed(2)}, ${trend.count} records)`;
}
