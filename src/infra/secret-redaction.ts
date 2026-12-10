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
 * Wraps a tool's `execute` so that what it returns, throws or streams through
 * `onUpdate` is redacted. Every path that hands tool output to the model, a Pi
 * session file or the GUI goes through this.
 */
export function redactToolExecute<P, S, U, R extends ToolOutput, Rest extends unknown[]>(
  execute: (toolCallId: string, params: P, signal: S, onUpdate: U, ...rest: Rest) => Promise<R>,
): (toolCallId: string, params: P, signal: S, onUpdate: U, ...rest: Rest) => Promise<R> {
  return (toolCallId, params, signal, onUpdate, ...rest) =>
    redactToolExecution(execute(toolCallId, params, signal, redactUpdates(onUpdate), ...rest));
}

interface ToolOutput {
  content: unknown[];
  details: unknown;
}

function redactUpdates<U>(onUpdate: U): U {
  if (typeof onUpdate !== "function") return onUpdate;
  return ((partial: unknown) => onUpdate(redactToolResult(partial))) as U;
}

/** Redacts what a tool execution returns or throws. */
async function redactToolExecution<T extends ToolOutput>(execution: Promise<T>): Promise<T> {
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
  return redactToolResult(result);
}

/**
 * Copies a tool result with every string inside it redacted. Objects that are
 * not plain become the data JSON would keep of them, so no key passes through
 * because of its type: an Error keeps its name and message, a Map becomes its
 * entries, a Set its members, and anything else its `toJSON()` value or own
 * enumerable fields. Dates hold no text and stay as they are.
 */
export function redactToolResult<T>(result: T, secrets = configuredSecrets()): T {
  return redactValue(result, secrets, new Set()) as T;
}

function redactValue(value: unknown, secrets: string[], ancestors: Set<object>): unknown {
  if (typeof value === "string") return redactSecretValues(value, secrets);
  if (value === null || typeof value !== "object" || value instanceof Date) return value;
  if (ancestors.has(value)) return "[Circular]";
  ancestors.add(value);
  try {
    const redact = (item: unknown) => redactValue(item, secrets, ancestors);
    if (Array.isArray(value)) return value.map(redact);
    if (value instanceof Map)
      return Array.from(value, ([key, item]) => [redact(key), redact(item)]);
    if (value instanceof Set) return Array.from(value, redact);
    if (value instanceof Error) {
      return {
        ...redactFields(value, redact),
        name: redactSecretText(value.name, secrets),
        message: redactSecretText(value.message, secrets),
        ...(value.cause === undefined ? {} : { cause: redact(value.cause) }),
      };
    }
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function") return redact(toJSON.call(value));
    return redactFields(value, redact);
  } finally {
    ancestors.delete(value);
  }
}

function redactFields(value: object, redact: (item: unknown) => unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [redact(key) as string, redact(item)]),
  );
}

function maskKeyQueryParams(text: string): string {
  return text.replace(KEY_QUERY_PARAM, (_match, param: string) => `${param}=${REDACTED}`);
}
