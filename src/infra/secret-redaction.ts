import { getConfig } from "../config.js";

/**
 * Keeps configured provider API keys out of text that reaches the model, Pi
 * session files and the GUI. Some providers quote the key, or part of it, in
 * their error text (Alpha Vantage's rate-limit message does), and a failed
 * fetch can quote the request URL that carries it.
 */

/** The shortest run of a key's characters that counts as recognisable. */
const MIN_FRAGMENT_LENGTH = 6;
const REDACTED = "[REDACTED]";
const KEY_QUERY_PARAM = /\b(api[_-]?key|access[_-]?token|token|key)=[^&\s"'#<>]+/gi;

/** Every configured provider key (each `*ApiKey` field of the config). */
export function configuredSecrets(): string[] {
  return Object.entries(getConfig()).flatMap(([field, value]) =>
    field.endsWith("ApiKey") &&
    typeof value === "string" &&
    value.trim().length >= MIN_FRAGMENT_LENGTH
      ? [value.trim()]
      : [],
  );
}

/**
 * For provider error text: masks key query parameters and every run of 6 or
 * more characters, in any case, that a configured key contains.
 */
export function redactSecretText(text: string, secrets = configuredSecrets()): string {
  const masked = maskKeyQueryParams(text);
  const lower = masked.toLowerCase();
  const hidden = new Array<boolean>(masked.length).fill(false);
  for (const secret of secrets) {
    if (secret.length < MIN_FRAGMENT_LENGTH) continue;
    const lowerSecret = secret.toLowerCase();
    for (let start = 0; start + MIN_FRAGMENT_LENGTH <= lower.length; start++) {
      let end = start + MIN_FRAGMENT_LENGTH;
      if (!lowerSecret.includes(lower.slice(start, end))) continue;
      while (end < lower.length && lowerSecret.includes(lower.slice(start, end + 1))) end++;
      hidden.fill(true, start, end);
    }
  }
  let result = "";
  for (let index = 0; index < masked.length; index++) {
    if (!hidden[index]) result += masked[index];
    else if (index === 0 || !hidden[index - 1]) result += REDACTED;
  }
  return result;
}

/**
 * For tool output data: masks whole configured keys only, so market data that
 * shares a run of digits with a key, and links with their own `key=` or
 * `token=` parameters, are never altered.
 */
export function redactSecretValues(text: string, secrets = configuredSecrets()): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= MIN_FRAGMENT_LENGTH) result = result.replaceAll(secret, REDACTED);
  }
  return result;
}

/**
 * Redacts what a tool execution returns or throws. Every path that hands tool
 * output to the model, a Pi session file or the GUI goes through this.
 */
export async function redactToolExecution<T extends { content: unknown[]; details: unknown }>(
  execution: Promise<T>,
): Promise<T> {
  let result: T;
  try {
    result = await execution;
  } catch (error) {
    if (error instanceof Error) {
      // An own property, because `message` is a read-only getter on DOMException.
      for (const field of ["message", "stack"] as const) {
        const text = error[field];
        const redacted = text && redactSecretText(text);
        if (redacted !== text) Object.defineProperty(error, field, { value: redacted });
      }
    }
    throw error;
  }
  return redactStrings(result) as T;
}

/** Copies plain objects and arrays, redacting every string inside them. */
function redactStrings(value: unknown): unknown {
  if (typeof value === "string") return redactSecretValues(value);
  if (Array.isArray(value)) return value.map(redactStrings);
  if (value === null || typeof value !== "object") return value;
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, redactStrings(entry)]),
  );
}

function maskKeyQueryParams(text: string): string {
  return text.replace(KEY_QUERY_PARAM, (_match, param: string) => `${param}=${REDACTED}`);
}
