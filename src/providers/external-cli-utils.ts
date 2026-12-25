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
    `"([\\w-]*(?:cookie|session|token|${xCookieNames})[\\w-]*)"\\s*:\\s*"(?:[^"\\\\]|\\\\.)*"`,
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
