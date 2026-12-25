import { describe, expect, it } from "vitest";
import {
  normalizeExternalTimestamp,
  parseCliErrorEnvelope,
  redactSensitiveOutput,
} from "../../../src/providers/external-cli-utils.js";

describe("external CLI normalization", () => {
  it("parses structured CLI errors without accepting unrelated JSON", () => {
    expect(
      parseCliErrorEnvelope(
        JSON.stringify({
          ok: false,
          error: { code: "session_missing", message: "Sign in again" },
        }),
      ),
    ).toEqual({ code: "session_missing", message: "Sign in again" });
    expect(parseCliErrorEnvelope(JSON.stringify({ ok: true, error: { message: "ignored" } }))).toBe(
      null,
    );
    expect(parseCliErrorEnvelope("not-json")).toBe(null);
  });

  it("normalizes seconds, milliseconds, and date strings to ISO timestamps", () => {
    expect(normalizeExternalTimestamp(1_700_000_000)).toBe("2023-11-14T22:13:20.000Z");
    expect(normalizeExternalTimestamp(1_700_000_000_000)).toBe("2023-11-14T22:13:20.000Z");
    expect(normalizeExternalTimestamp("2024-01-02T03:04:05Z")).toBe("2024-01-02T03:04:05.000Z");
    expect(normalizeExternalTimestamp(Number.NaN)).toBe("1970-01-01T00:00:00.000Z");
    expect(normalizeExternalTimestamp("invalid")).toBe("1970-01-01T00:00:00.000Z");
  });
});

describe("redactSensitiveOutput", () => {
  it.each([
    ['{"cookie":"abc123","code":401}', '{"cookie":"[redacted]","code":401}'],
    ['{"auth_token": "abc123"}', '{"auth_token":"[redacted]"}'],
    ["failed: cookies=abc123 retry", "failed: cookies=[redacted] retry"],
    ["failed: x_cookie=abc123 retry", "failed: x_cookie=[redacted] retry"],
    ["Cookie: a=abc123; b=abc123\nretry", "Cookie: [redacted]\nretry"],
  ])("hides the secret in %j", (input, expected) => {
    expect(redactSensitiveOutput(input)).toBe(expected);
  });
});
