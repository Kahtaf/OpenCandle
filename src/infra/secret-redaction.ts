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
 * For tool output data: masks key query parameters and whole key values only,
 * so a short run of digits that a key shares with market data is never altered.
 */
export function redactSecretValues(text: string, secrets = configuredSecrets()): string {
  let result = maskKeyQueryParams(text);
  for (const secret of secrets) {
    if (secret.length >= MIN_FRAGMENT_LENGTH) result = result.replaceAll(secret, REDACTED);
  }
  return result;
}

function maskKeyQueryParams(text: string): string {
  return text.replace(KEY_QUERY_PARAM, (_match, param: string) => `${param}=${REDACTED}`);
}
