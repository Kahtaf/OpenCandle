import { type ExternalToolCommandResult, runExternalToolCommand } from "./external-tool-command.js";
import { ExternalToolError, ExternalToolNotInstalled } from "./external-tool-error.js";

const COMMAND_TIMEOUT_MS = 20_000;
const MAX_CLI_OUTPUT_CHARS = 2_000_000;

export type CliCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<ExternalToolCommandResult>;

export interface JsonCli {
  /** The executable on PATH. */
  binary: string;
  /** The tool id its errors carry. */
  tool: string;
  /** The name its error messages use. */
  label: string;
  installCmd: string;
}

export function runCliCommand(
  command: string,
  args: readonly string[],
): Promise<ExternalToolCommandResult> {
  return runExternalToolCommand(command, args, {
    timeoutMs: COMMAND_TIMEOUT_MS,
    maxOutputChars: MAX_CLI_OUTPUT_CHARS,
  });
}

/** Runs a CLI that prints an `{ ok, data, error }` JSON envelope and returns its data, unchecked. */
export async function runJsonCli<T>(
  cli: JsonCli,
  run: CliCommandRunner,
  args: readonly string[],
): Promise<T | undefined> {
  let result: ExternalToolCommandResult;
  try {
    result = await run(cli.binary, args);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ExternalToolNotInstalled(cli.tool, cli.installCmd);
    }
    throw new ExternalToolError(
      cli.tool,
      redactSensitiveOutput(err instanceof Error ? err.message : String(err)),
    );
  }

  if (result.code !== 0) {
    const reported = parseCliErrorEnvelope(result.stdout);
    const message =
      reported?.message ?? (result.stderr.trim() || `${cli.label} exited with code ${result.code}`);
    throw new ExternalToolError(cli.tool, redactSensitiveOutput(message), reported?.code);
  }

  let envelope: { ok: boolean; data?: T; error?: Partial<CliErrorEnvelope> };
  try {
    envelope = JSON.parse(result.stdout);
  } catch {
    throw new ExternalToolError(
      cli.tool,
      `${cli.label} returned non-JSON output: ${redactSensitiveOutput(result.stdout).slice(0, 200)}`,
    );
  }
  if (!envelope.ok) {
    throw new ExternalToolError(
      cli.tool,
      redactSensitiveOutput(envelope.error?.message ?? `${cli.label} returned an error`),
      envelope.error?.code,
    );
  }
  return envelope.data;
}

export function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function numberValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export interface CliErrorEnvelope {
  code?: string;
  message: string;
}

export function parseCliErrorEnvelope(stdout: string): CliErrorEnvelope | null {
  try {
    const parsed = JSON.parse(stdout) as {
      ok?: unknown;
      error?: { code?: unknown; message?: unknown };
    };
    if (parsed.ok !== false || typeof parsed.error?.message !== "string") return null;
    return {
      code: typeof parsed.error.code === "string" ? parsed.error.code : undefined,
      message: parsed.error.message,
    };
  } catch {
    return null;
  }
}

export function normalizeExternalTimestamp(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const millis = value > 1_000_000_000_000 ? value : value * 1000;
    return new Date(millis).toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const millis = Date.parse(value);
    if (!Number.isNaN(millis)) return new Date(millis).toISOString();
  }
  return new Date(0).toISOString();
}

/** Diagnostics are short; anything longer is cut before it is redacted. */
const MAX_REDACTED_CHARS = 32_000;

export function redactSensitiveOutput(input: string): string {
  const xCookieNames =
    "auth_token|ct0|twid|kdt|guest_id|guest_id_ads|guest_id_marketing|personalization_id";
  const genericSecretName =
    "[a-z0-9_]*(?:session|token)[a-z0-9_]*|[a-z0-9_]+cookie[a-z0-9_]*|[a-z0-9_]*cookie[a-z0-9_]+";
  const jsonSecret = new RegExp(
    `"([\\w-]*(?:cookie|session|token|${xCookieNames})[\\w-]*)"\\s*:\\s*"(?:[^"\\\\]|\\\\.)*(?:"|\\\\?$)`,
    "gi",
  );
  return input
    .slice(0, MAX_REDACTED_CHARS)
    .replace(jsonSecret, '"$1":"[redacted]"')
    .replace(/\b((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/gi, "$1[redacted]")
    .replace(new RegExp(`\\b(${xCookieNames})\\b\\s*[:=]\\s*[^;\\s,)]+`, "gi"), "$1=[redacted]")
    .replace(new RegExp(`\\b(${xCookieNames})=([^;\\s,)]+)`, "gi"), "$1=[redacted]")
    .replace(
      new RegExp(`\\b(${genericSecretName})\\b\\s*[:=]\\s*[^;\\s,)]+`, "gi"),
      "$1=[redacted]",
    )
    .replace(new RegExp(`\\b(${genericSecretName})=([^;\\s,)]+)`, "gi"), "$1=[redacted]")
    .replace(
      /(?:~|\/Users\/[^/\s]+|\/home\/[^/\s]+)?\/\.config\/rdt-cli\/credential\.json/g,
      "[redacted-credential-path]",
    );
}
