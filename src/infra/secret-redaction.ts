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
 * Wraps a tool's `execute` so that what it returns, throws (in any form, and
 * synchronously too) or streams through `onUpdate` is redacted. Every path
 * that hands tool output to the model, a Pi session file or the GUI goes
 * through this.
 */
export function redactToolExecute<P, S, U, R extends ToolOutput, Rest extends unknown[]>(
  execute: (toolCallId: string, params: P, signal: S, onUpdate: U, ...rest: Rest) => Promise<R>,
): (toolCallId: string, params: P, signal: S, onUpdate: U, ...rest: Rest) => Promise<R> {
  return (toolCallId, params, signal, onUpdate, ...rest) =>
    redactToolExecution(() =>
      execute(toolCallId, params, signal, redactUpdates(onUpdate), ...rest),
    );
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
async function redactToolExecution<T extends ToolOutput>(run: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    result = await run();
  } catch (error) {
    throw redactThrownValue(error);
  }
  return redactToolResult(result);
}

/**
 * Redacts a thrown value in any form. A string is redacted as error text. An
 * Error stays the same object, so its class, name and fields stay for callers
 * that check them: its message, stack, name, `cause` chain, AggregateError
 * members and other own fields are redacted in place. Any other value becomes
 * its redacted copy, as tool output does.
 */
export function redactThrownValue(thrown: unknown, secrets = configuredSecrets()): unknown {
  return redactThrown(thrown, secrets, new Map());
}

/** `done` maps each Error and array already visited to its redacted form, for cycles. */
function redactThrown(thrown: unknown, secrets: string[], done: Map<object, unknown>): unknown {
  if (typeof thrown === "string") return redactSecretText(thrown, secrets);
  if (thrown === null || typeof thrown !== "object") return thrown;
  if (done.has(thrown)) return done.get(thrown);
  // AggregateError members: an Error among them stays an Error.
  if (Array.isArray(thrown)) {
    const items: unknown[] = [];
    done.set(thrown, items);
    for (const item of thrown) items.push(redactThrown(item, secrets, done));
    return items;
  }
  if (!(thrown instanceof Error)) return redactValue(thrown, secrets, new Set(), redactSecretText);
  // A frozen or otherwise locked Error becomes a new object of its class.
  const inPlace = canRedefineFields(thrown);
  const target = inPlace ? thrown : (Object.create(Object.getPrototypeOf(thrown)) as Error);
  done.set(thrown, target);
  for (const field of new Set([...Object.getOwnPropertyNames(thrown), "name", "message"])) {
    // Read through getters: V8 keeps `stack` behind an own accessor.
    const value: unknown = Reflect.get(thrown, field);
    const clean = redactThrown(value, secrets, done);
    if (inPlace && clean === value) continue;
    // An own data property, because `message` is a read-only getter on DOMException.
    Object.defineProperty(target, field, {
      value: clean,
      writable: true,
      configurable: true,
      enumerable: Object.getOwnPropertyDescriptor(thrown, field)?.enumerable ?? false,
    });
  }
  return target;
}

function canRedefineFields(error: Error): boolean {
  return (
    Object.isExtensible(error) &&
    Object.values(Object.getOwnPropertyDescriptors(error)).every((field) => field.configurable)
  );
}

/**
 * Copies a tool result with every string inside it redacted. Objects that are
 * not plain become the data JSON would keep of them, so no key passes through
 * because of its type: an Error keeps its name and message, a Map becomes its
 * entries, a Set its members, and anything else its `toJSON()` value or own
 * enumerable fields. Dates hold no text and stay as they are.
 */
export function redactToolResult<T>(result: T, secrets = configuredSecrets()): T {
  return redactValue(result, secrets, new Set(), redactSecretValues) as T;
}

/** `redactText` masks each string: whole keys in tool data, fragments in error text. */
function redactValue(
  value: unknown,
  secrets: string[],
  ancestors: Set<object>,
  redactText: (text: string, secrets: string[]) => string,
): unknown {
  if (typeof value === "string") return redactText(value, secrets);
  if (value === null || typeof value !== "object" || value instanceof Date) return value;
  if (ancestors.has(value)) return "[Circular]";
  ancestors.add(value);
  try {
    const redact = (item: unknown) => redactValue(item, secrets, ancestors, redactText);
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
