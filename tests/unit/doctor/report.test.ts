import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "../../../src/config.js";
import { renderDoctorReport } from "../../../src/doctor/render.js";
import {
  buildDoctorReport,
  type DoctorCheck,
  deriveDoctorStatus,
} from "../../../src/doctor/report.js";
import { getUsage, lseCredentialId } from "../../../src/infra/lse-byte-budget.js";
import { rateLimiter } from "../../../src/infra/rate-limiter.js";
import { initDatabase } from "../../../src/memory/sqlite.js";
import {
  type ApiKeyProviderStatus,
  type CommandRunner,
  clearProviderStatusCache,
  type ExternalToolProviderStatus,
  type PublicHttpProviderStatus,
} from "../../../src/onboarding/provider-status.js";
import {
  markProviderCompleted,
  markProviderNeverAsk,
  saveOnboardingState,
} from "../../../src/onboarding/state.js";
import { withInstantTimers } from "../../support/instant-timers.js";

const tempHomes: string[] = [];

afterEach(() => {
  for (const home of tempHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
  clearProviderStatusCache();
  resetConfigCache();
  vi.unstubAllEnvs();
});

function useTempOpenCandleHome(): string {
  const home = mkdtempSync(join(tmpdir(), "opencandle-doctor-"));
  tempHomes.push(home);
  vi.stubEnv("OPENCANDLE_HOME", home);
  return home;
}

function check(overrides: Partial<DoctorCheck>): DoctorCheck {
  return {
    id: "check",
    label: "Check",
    status: "pass",
    capability: "core",
    summary: "ok",
    ...overrides,
  };
}

describe("doctor report", () => {
  it("checks LSE statement access instead of treating a configured key as proof of readiness", async () => {
    useTempOpenCandleHome();
    vi.stubEnv("LSE_API_KEY", "private-lse-key");
    resetConfigCache();
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json(
        { code: "account-required", message: "Attach key private-lse-key to an account" },
        { status: 403 },
      ),
    );
    const report = await buildDoctorReport({
      providerStatuses: [],
      fetchImpl,
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });
    const checks = report.sections.flatMap((section) => section.checks);
    expect(checks.find((check) => check.id === "provider.lse.readiness")).toMatchObject({
      status: "warn",
      summary: expect.stringContaining("account-required"),
    });
    expect(JSON.stringify(report)).not.toContain("private-lse-key");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each([
    { status: 200, expected: "pass", text: "accepted the key" },
    { status: 503, expected: "warn", text: "could not be verified" },
  ])("reports LSE data access readiness for HTTP $status", async ({ status, expected, text }) => {
    useTempOpenCandleHome();
    vi.stubEnv("LSE_API_KEY", "lse-test-key");
    resetConfigCache();
    rateLimiter.configure("lse", 1, 1);
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json(
        status === 200
          ? { rows: 1, estimated_bytes: 100, mode: "stream" }
          : { code: "exports-busy", message: "try again later" },
        { status },
      ),
    );
    const report = await withInstantTimers(() =>
      buildDoctorReport({
        providerStatuses: [],
        fetchImpl,
        modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
      }),
    );
    expect(
      report.sections
        .flatMap((section) => section.checks)
        .find((check) => check.id === "provider.lse.readiness"),
    ).toMatchObject({ status: expected, summary: expect.stringContaining(text) });
  });

  it("reports server byte exhaustion without presenting low local usage as the provider total", async () => {
    const home = useTempOpenCandleHome();
    vi.stubEnv("LSE_API_KEY", "lse-test-key");
    resetConfigCache();
    writeFileSync(
      join(home, "lse-v3-usage.json"),
      JSON.stringify({
        weekStart: getUsage().weekStart,
        credentialId: lseCredentialId(),
        allowanceBytes: 13_421_772_800,
        bytesUsed: 0,
        blockedUntil: Date.now() + 60_000,
        blockReason: "allowance-exhausted",
      }),
    );
    const report = await buildDoctorReport({
      providerStatuses: [],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });
    expect(
      report.sections
        .flatMap((section) => section.checks)
        .find((check) => check.id === "provider.lse.byte_budget"),
    ).toMatchObject({
      status: "warn",
      summary: expect.stringContaining("reported weekly data allowance exhaustion"),
    });
  });

  it("distinguishes a daily LSE row block from the weekly byte budget", async () => {
    const home = useTempOpenCandleHome();
    vi.stubEnv("LSE_API_KEY", "lse-test-key");
    resetConfigCache();
    writeFileSync(
      join(home, "lse-v3-usage.json"),
      JSON.stringify({
        weekStart: getUsage().weekStart,
        credentialId: lseCredentialId(),
        allowanceBytes: 13_421_772_800,
        bytesUsed: 100,
        blockedUntil: Date.now() + 60_000,
        blockReason: "rows-exhausted",
      }),
    );
    const report = await buildDoctorReport({
      providerStatuses: [],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });
    expect(
      report.sections
        .flatMap((section) => section.checks)
        .find((check) => check.id === "provider.lse.byte_budget"),
    ).toMatchObject({ status: "warn", summary: expect.stringContaining("daily row allowance") });
  });

  it("warns when London Strategic Edge reaches its weekly soft threshold", async () => {
    const home = useTempOpenCandleHome();
    vi.stubEnv("LSE_API_KEY", "lse-test-key");
    resetConfigCache();
    writeFileSync(
      join(home, "lse-v3-usage.json"),
      JSON.stringify({
        weekStart: getUsage().weekStart,
        credentialId: lseCredentialId(),
        allowanceBytes: 13_421_772_800,
        bytesUsed: 10_737_418_240,
      }),
    );
    const lseStatus: ApiKeyProviderStatus = {
      providerId: "lse",
      kind: "api-key",
      state: "configured",
      credentialSource: "env",
      checkedAt: new Date().toISOString(),
      cacheHit: false,
    };

    const report = await buildDoctorReport({
      providerStatuses: [lseStatus],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });
    const budgetChecks = report.sections
      .find((section) => section.id === "providers")
      ?.checks.filter((candidate) => candidate.id === "provider.lse.byte_budget");

    expect(budgetChecks).toHaveLength(1);
    expect(budgetChecks?.[0]).toMatchObject({
      label: "London Strategic Edge",
      status: "warn",
      capability: "optional",
      summary:
        "London Strategic Edge weekly data allowance is 80% used; answers use Yahoo/Alpha Vantage until the allowance resets.",
      remediation: expect.any(String),
    });
    expect(renderDoctorReport(report)).toContain(`Fix: ${budgetChecks?.[0]?.remediation}`);
  });

  it("does not warn about the London Strategic Edge budget without a configured key", async () => {
    const home = useTempOpenCandleHome();
    vi.stubEnv("LSE_API_KEY", "");
    resetConfigCache();
    writeFileSync(
      join(home, "lse-v3-usage.json"),
      JSON.stringify({
        weekStart: getUsage().weekStart,
        credentialId: lseCredentialId(),
        allowanceBytes: 13_421_772_800,
        bytesUsed: 13_421_772_800,
      }),
    );

    const report = await buildDoctorReport({
      providerStatuses: [],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    expect(
      report.sections
        .find((section) => section.id === "providers")
        ?.checks.some((candidate) => candidate.id === "provider.lse.byte_budget"),
    ).toBe(false);
  });

  it("does not warn about the London Strategic Edge budget below the soft threshold", async () => {
    const home = useTempOpenCandleHome();
    vi.stubEnv("LSE_API_KEY", "lse-test-key");
    resetConfigCache();
    writeFileSync(
      join(home, "lse-v3-usage.json"),
      JSON.stringify({
        weekStart: getUsage().weekStart,
        credentialId: lseCredentialId(),
        allowanceBytes: 13_421_772_800,
        bytesUsed: 10_737_418_239,
      }),
    );

    const report = await buildDoctorReport({
      providerStatuses: [],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    expect(
      report.sections
        .find((section) => section.id === "providers")
        ?.checks.some((candidate) => candidate.id === "provider.lse.byte_budget"),
    ).toBe(false);
  });

  it("derives blocked only from core failures", () => {
    expect(deriveDoctorStatus([check({ status: "fail", capability: "core" })])).toBe("blocked");
    expect(deriveDoctorStatus([check({ status: "fail", capability: "optional" })])).toBe(
      "degraded",
    );
    expect(deriveDoctorStatus([check({ status: "warn", capability: "core" })])).toBe("degraded");
    expect(deriveDoctorStatus([check({ status: "unknown", capability: "optional" })])).toBe(
      "ready",
    );
    // Unverified CORE setup must never read as ready — only unchecked
    // optional capabilities do.
    expect(deriveDoctorStatus([check({ status: "unknown", capability: "core" })])).toBe("degraded");
    expect(deriveDoctorStatus([check({ status: "skip", capability: "optional" })])).toBe("ready");
  });

  it("reports whether notification webhook delivery is configured without exposing the URL", async () => {
    useTempOpenCandleHome();

    const offlineOptions = {
      cwd: process.cwd(),
      commandRunner: (async () => ({ code: 1, stdout: "", stderr: "" })) as CommandRunner,
      fetchImpl: async () => new Response("ok", { status: 200 }),
      modelSetup: { requirement: "ready" as const, currentModel: "google/gemini-2.5-flash" },
    };

    vi.stubEnv("OPENCANDLE_NOTIFICATION_WEBHOOK_URL", "");
    const unset = await buildDoctorReport(offlineOptions);
    expect(unset.metadata.notificationWebhookConfigured).toBe(false);

    vi.stubEnv("OPENCANDLE_NOTIFICATION_WEBHOOK_URL", "https://hooks.example.com/opencandle");
    const configured = await buildDoctorReport(offlineOptions);
    expect(configured.metadata.notificationWebhookConfigured).toBe(true);
    expect(JSON.stringify(configured)).not.toContain("hooks.example.com");
  });

  it("does not run browser-session probes unless sessions are requested", async () => {
    useTempOpenCandleHome();
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const commandRunner: CommandRunner = async (command, args) => {
      calls.push({ command, args });
      return { code: 0, stdout: "ok", stderr: "" };
    };

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: "/tmp/opencandle-agent",
      now: new Date("2026-06-22T12:00:00.000Z"),
      commandRunner,
      fetchImpl: async () => new Response("ok", { status: 200 }),
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    expect(report.schemaVersion).toBe(1);
    expect(report.metadata.agentDir).toBe("/tmp/opencandle-agent");
    expect(
      report.sections
        .flatMap((section) => section.checks)
        .find((candidate) => candidate.id === "state.pi_agent_dir"),
    ).toMatchObject({
      summary: "/tmp/opencandle-agent",
    });
    expect(calls).toEqual([
      { command: "twitter", args: ["--version"] },
      { command: "rdt", args: ["--version"] },
    ]);
    expect(
      report.sections
        .flatMap((section) => section.checks)
        .filter((candidate) => candidate.id.endsWith(".session"))
        .map((candidate) => candidate.status),
    ).toEqual(["unknown", "unknown"]);
  });

  it("reports ready core health while naming unchecked optional sessions", async () => {
    const home = useTempOpenCandleHome();
    const installed = (providerId: "twitter" | "reddit"): ExternalToolProviderStatus => ({
      providerId,
      kind: "external-tool",
      mode: "install",
      state: "installed",
      installCmd: providerId === "twitter" ? "uv tool install twitter-cli" : "uv tool install rdt",
      checkedAt: "2026-06-22T12:00:00.000Z",
      cacheHit: false,
    });

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: home,
      providerStatuses: [installed("twitter"), installed("reddit")],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    expect(report.status).toBe("ready");
    expect(report.summary).toContain("2 optional capabilities unchecked");
  });

  it("warns when state directory paths point at files", async () => {
    const homeFile = join(tmpdir(), `opencandle-home-file-${Date.now()}`);
    const agentFile = join(tmpdir(), `opencandle-agent-file-${Date.now()}`);
    writeFileSync(homeFile, "not a directory");
    writeFileSync(agentFile, "not a directory");
    tempHomes.push(homeFile, agentFile);
    vi.stubEnv("OPENCANDLE_HOME", homeFile);

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: agentFile,
      now: new Date("2026-06-22T12:00:00.000Z"),
      providerStatuses: [],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    const checks = report.sections.flatMap((section) => section.checks);
    expect(checks.find((candidate) => candidate.id === "state.opencandle_home")).toMatchObject({
      status: "warn",
    });
    expect(checks.find((candidate) => candidate.id === "state.pi_agent_dir")).toMatchObject({
      status: "warn",
    });
  });

  it("reports the OS-home default when OPENCANDLE_HOME is absent", async () => {
    // OPENCANDLE_HOME empty + OS home redirected to a temp root proves the
    // default ~/.opencandle path is chosen without ever touching the real home.
    const osHomeRoot = mkdtempSync(join(tmpdir(), "opencandle-doctor-os-home-"));
    tempHomes.push(osHomeRoot);
    vi.stubEnv("OPENCANDLE_HOME", "");
    vi.stubEnv("HOME", osHomeRoot);
    vi.stubEnv("USERPROFILE", osHomeRoot);
    vi.stubEnv("LSE_API_KEY", "");
    resetConfigCache();

    const expectedHome = join(osHomeRoot, ".opencandle");
    const report = await buildDoctorReport({
      cwd: process.cwd(),
      now: new Date("2026-06-22T12:00:00.000Z"),
      providerStatuses: [],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    expect(report.metadata.opencandleHome).toBe(expectedHome);
    expect(report.metadata.opencandleHomeSource).toBe("default");

    const homeCheck = report.sections
      .flatMap((section) => section.checks)
      .find((candidate) => candidate.id === "state.opencandle_home");
    expect(homeCheck).toMatchObject({
      summary: `${expectedHome} (default)`,
      metadata: { path: expectedHome, source: "default" },
    });
  });

  it("runs explicit session probes and keeps optional session failures non-blocking", async () => {
    useTempOpenCandleHome();
    const installed = (providerId: "twitter" | "reddit"): ExternalToolProviderStatus => ({
      providerId,
      kind: "external-tool",
      mode: "install",
      state: "installed",
      installCmd: providerId === "twitter" ? "uv tool install twitter-cli" : "uv tool install rdt",
      checkedAt: "2026-06-22T12:00:00.000Z",
      cacheHit: false,
    });
    const commandRunner: CommandRunner = async (command, args) => {
      if (args.includes("--version")) return { code: 0, stdout: "ok", stderr: "" };
      if (command === "rdt") {
        return {
          code: 0,
          stdout: '{"ok":true,"schema_version":"1","data":{"authenticated":false}}',
          stderr: "",
        };
      }
      return { code: 0, stdout: '{"ok":true,"schema_version":"1","data":[]}', stderr: "" };
    };

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: "/tmp/opencandle-agent",
      now: new Date("2026-06-22T12:00:00.000Z"),
      includeSessions: true,
      commandRunner,
      fetchImpl: async () => new Response("ok", { status: 200 }),
      providerStatuses: [installed("twitter"), installed("reddit")],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    const redditSession = report.sections
      .flatMap((section) => section.checks)
      .find((candidate) => candidate.id === "provider.reddit.session");

    expect(redditSession).toMatchObject({
      status: "warn",
      capability: "optional",
    });
    expect(report.status).toBe("degraded");
  });

  it("honors skipped external-tool provider preferences", async () => {
    useTempOpenCandleHome();
    saveOnboardingState(markProviderNeverAsk({ version: 2, providers: {} }, "reddit"));
    const commandRunner = vi.fn<CommandRunner>(async () => ({
      code: 0,
      stdout: "ok",
      stderr: "",
    }));

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: "/tmp/opencandle-agent",
      now: new Date("2026-06-22T12:00:00.000Z"),
      commandRunner,
      fetchImpl: async () => new Response("ok", { status: 200 }),
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    const redditCli = report.sections
      .flatMap((section) => section.checks)
      .find((candidate) => candidate.id === "provider.reddit.binary");

    expect(redditCli).toMatchObject({
      status: "skip",
      capability: "optional",
      summary: expect.stringContaining("Skipped by user preference"),
      remediation: "Run `opencandle doctor --enable reddit` to re-enable this provider.",
    });
    expect(commandRunner).not.toHaveBeenCalledWith("rdt", expect.anything(), expect.anything());
  });

  it("does not add session checks when the external CLI is missing", async () => {
    useTempOpenCandleHome();
    const missing = (providerId: "twitter" | "reddit"): ExternalToolProviderStatus => ({
      providerId,
      kind: "external-tool",
      mode: "install",
      state: "missing",
      installCmd: providerId === "twitter" ? "uv tool install twitter-cli" : "uv tool install rdt",
      checkedAt: "2026-06-22T12:00:00.000Z",
      cacheHit: false,
    });

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: "/tmp/opencandle-agent",
      includeSessions: true,
      providerStatuses: [missing("twitter"), missing("reddit")],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    const checkIds = report.sections.flatMap((section) => section.checks.map((check) => check.id));

    expect(checkIds).toContain("provider.twitter.binary");
    expect(checkIds).toContain("provider.reddit.binary");
    expect(checkIds).not.toContain("provider.twitter.session");
    expect(checkIds).not.toContain("provider.reddit.session");
    expect(report.status).toBe("ready");
    expect(
      report.sections
        .flatMap((section) => section.checks)
        .filter((check) => check.id.endsWith(".binary"))
        .map((check) => check.status),
    ).toEqual(["skip", "skip"]);
  });

  it("skips never-connected keyed providers without degrading their section", async () => {
    useTempOpenCandleHome();
    const missingKey = (providerId: "alpha_vantage" | "fred"): ApiKeyProviderStatus => ({
      providerId,
      kind: "api-key",
      state: "missing",
      credentialSource: "absent",
      checkedAt: "2026-06-22T12:00:00.000Z",
      cacheHit: false,
    });
    const yahooReachable: PublicHttpProviderStatus = {
      providerId: "yahoo",
      kind: "public-http",
      state: "reachable",
      statusCode: 200,
      checkedAt: "2026-06-22T12:00:00.000Z",
      cacheHit: false,
    };

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: "/tmp/opencandle-agent",
      providerStatuses: [missingKey("alpha_vantage"), missingKey("fred"), yahooReachable],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    expect(report.status).toBe("ready");
    expect(report.sections.find((section) => section.id === "providers")?.status).toBe("ready");
    expect(
      report.sections
        .flatMap((section) => section.checks)
        .filter((check) => check.id.endsWith(".credential"))
        .map((check) => check.status),
    ).toEqual(["skip", "skip"]);
  });

  it("warns when a previously configured provider credential is now missing", async () => {
    const home = useTempOpenCandleHome();
    saveOnboardingState(markProviderCompleted({ version: 2, providers: {} }, "alpha_vantage"));
    const missingKey: ApiKeyProviderStatus = {
      providerId: "alpha_vantage",
      kind: "api-key",
      state: "missing",
      credentialSource: "absent",
      checkedAt: "2026-06-22T12:00:00.000Z",
      cacheHit: false,
    };

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: home,
      providerStatuses: [missingKey],
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    expect(report.status).toBe("degraded");
    expect(report.sections.find((section) => section.id === "providers")?.status).toBe("degraded");
    expect(report.sections.flatMap((section) => section.checks)).toContainEqual(
      expect.objectContaining({
        id: "provider.alpha_vantage.credential",
        status: "warn",
        summary: "Credential is missing",
      }),
    );
  });

  it("forces fresh provider probes for each doctor report", async () => {
    useTempOpenCandleHome();
    const commandRunner = vi.fn<CommandRunner>(async () => ({
      code: 0,
      stdout: "ok",
      stderr: "",
    }));
    const options = {
      cwd: process.cwd(),
      agentDir: "/tmp/opencandle-agent",
      commandRunner,
      fetchImpl: async () => new Response("ok", { status: 200 }),
      modelSetup: { requirement: "ready" as const, currentModel: "google/gemini-2.5-flash" },
    };

    await buildDoctorReport(options);
    await buildDoctorReport(options);

    expect(commandRunner.mock.calls.filter(([command]) => command === "twitter")).toHaveLength(2);
    expect(commandRunner.mock.calls.filter(([command]) => command === "rdt")).toHaveLength(2);
  });

  it("does not pass GUI health for unverified 200 responses", async () => {
    useTempOpenCandleHome();

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: "/tmp/opencandle-agent",
      includeGui: true,
      providerStatuses: [],
      fetchImpl: async () =>
        new Response("<html>not opencandle</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      modelSetup: { requirement: "ready", currentModel: "google/gemini-2.5-flash" },
    });

    const gui = report.sections
      .flatMap((section) => section.checks)
      .find((candidate) => candidate.id === "gui.server");

    expect(gui).toMatchObject({
      status: "warn",
      summary: "OpenCandle GUI health payload was not verified",
    });
  });

  it.each([
    ["garbage", (path: string) => writeFileSync(path, "not a database ".repeat(400)), "damaged"],
    [
      "truncated",
      (path: string) => {
        initDatabase(path).close();
        writeFileSync(path, readFileSync(path).subarray(0, 40_000));
      },
      "damaged",
    ],
    [
      "newer",
      (path: string) => {
        const db = initDatabase(path);
        db.exec("UPDATE schema_version SET version = 999");
        db.close();
      },
      "newer OpenCandle schema version 999",
    ],
  ])(
    "fails for a %s state database, names the file, and leaves it alone",
    async (_kind, write, problem) => {
      const path = join(useTempOpenCandleHome(), "state.db");
      write(path);
      const before = readFileSync(path);

      const report = await buildDoctorReport({
        providerStatuses: [],
        modelSetup: { requirement: "ready" },
      });

      const check = report.sections
        .flatMap((section) => section.checks)
        .find((candidate) => candidate.id === "state.sqlite");
      expect(check).toMatchObject({
        status: "fail",
        summary: expect.stringContaining(problem),
        remediation: expect.stringMatching(/Restore a backup|Update OpenCandle/),
      });
      expect(check?.summary.startsWith(path)).toBe(true);
      expect(report.status).toBe("blocked");
      expect(readFileSync(path).equals(before)).toBe(true);
    },
  );

  it("gives no fix for a check that passes", async () => {
    const home = useTempOpenCandleHome();
    initDatabase(join(home, "state.db")).close();

    const report = await buildDoctorReport({
      agentDir: home,
      providerStatuses: [],
      modelSetup: { requirement: "ready" },
    });

    const passing = report.sections
      .flatMap((section) => section.checks)
      .filter((candidate) => candidate.status === "pass");
    expect(passing.map((candidate) => candidate.id)).toEqual(
      expect.arrayContaining(["state.opencandle_home", "state.pi_agent_dir", "state.sqlite"]),
    );
    expect(passing.filter((candidate) => candidate.remediation)).toEqual([]);
  });

  it("reports an invalid config file as a blocking core failure", async () => {
    const home = useTempOpenCandleHome();
    writeFileSync(join(home, "config.json"), "{nope");
    const commandRunner = vi.fn<CommandRunner>();

    const report = await buildDoctorReport({
      cwd: process.cwd(),
      agentDir: "/tmp/opencandle-agent",
      now: new Date("2026-06-22T12:00:00.000Z"),
      commandRunner,
      modelSetup: { requirement: "ready" },
    });

    const config = report.sections
      .flatMap((section) => section.checks)
      .find((candidate) => candidate.id === "state.config");

    expect(config).toMatchObject({
      status: "fail",
      capability: "core",
    });
    expect(config?.remediation).toContain("Repair");
    expect(report.status).toBe("blocked");
    expect(commandRunner).not.toHaveBeenCalled();
  });
});
