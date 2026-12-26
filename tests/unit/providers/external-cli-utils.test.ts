import { describe, expect, it } from "vitest";
import {
  normalizeExternalTimestamp,
  parseCliErrorEnvelope,
  redactSensitiveOutput,
  runJsonCli,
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

describe("runJsonCli", () => {
  const secret = 'login failed {"session_id":"abc123"}';
  it.each([
    ["a run that rejects", () => Promise.reject(new Error(secret))],
    ["stderr", async () => ({ code: 1, stdout: "", stderr: secret })],
    ["output that is not JSON", async () => ({ code: 0, stdout: secret, stderr: "" })],
    [
      "a reported error",
      async () => ({
        code: 0,
        stdout: JSON.stringify({ ok: false, error: { message: secret } }),
        stderr: "",
      }),
    ],
  ])("hides JSON secrets in the error from %s", async (_route, run) => {
    const cli = { binary: "x", tool: "x", label: "x-cli", installCmd: "install x" };

    await expect(runJsonCli(cli, run, [])).rejects.toThrow(
      'login failed {"session_id":"[redacted]"}',
    );
  });

  it("hides a JSON secret that the 200-character error limit cuts in half", async () => {
    const cli = { binary: "x", tool: "x", label: "x-cli", installCmd: "install x" };
    const stdout = `${"-".repeat(170)}{"session_id":"sekret-value-that-runs-past-the-limit"} trailing`;

    const failure = runJsonCli(cli, async () => ({ code: 0, stdout, stderr: "" }), []);

    await expect(failure).rejects.toThrow("returned non-JSON output");
    await expect(failure).rejects.not.toThrow("sekret");
  });

  it("hides a JSON secret whose closing quote is missing", () => {
    expect(redactSensitiveOutput('{"session_id":"sekret')).toBe('{"session_id":"[redacted]"');
  });
});
