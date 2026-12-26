import type Database from "better-sqlite3";
import {
  type AlertRunnerProviders,
  type AlertRunnerResult,
  defaultAlertRunnerProviders,
  isRuleDue,
  runAlertChecks,
} from "./alert-runner.js";
import { nextDailyReportRunAt, recordDailyWatchlistReportRun } from "./daily-report.js";
import { deliverPendingNotifications } from "./notification-delivery.js";
import {
  type AutomationRunnerLeaseResult,
  MarketStateService,
  type ReportRunRecord,
} from "./service.js";

type DailyReportRunRecorder = typeof recordDailyWatchlistReportRun;

export interface LocalAutomationHeartbeatResult {
  lease: AutomationRunnerLeaseResult;
  alertCheck: AlertRunnerResult | null;
  reportRuns: ReportRunRecord[];
}

export async function runLocalAutomationHeartbeat(
  db: Database.Database,
  params: {
    ownerId: string;
    ownerKind: "writer" | "monitor";
    now?: string;
    ttlSeconds?: number;
    checkAlerts?: boolean;
    providers?: AlertRunnerProviders;
    recordDailyReportRun?: DailyReportRunRecorder;
    releaseLeaseOnComplete?: boolean;
  },
): Promise<LocalAutomationHeartbeatResult> {
  const service = new MarketStateService(db);
  const now = params.now ?? new Date().toISOString();
  let acquiredLease = false;
  try {
    service.markStaleAutomationRunsLost({ now, graceSeconds: 300 });
    const previousOwnerId = service.getAutomationRunnerLease(now)?.ownerId;
    const lease = service.acquireAutomationRunnerLease({
      ownerId: params.ownerId,
      ownerKind: params.ownerKind,
      now,
      ttlSeconds: params.ttlSeconds ?? 90,
    });
    acquiredLease = lease.acquired;

    if (!lease.acquired) {
      return { lease, alertCheck: null, reportRuns: [] };
    }

    const reportRuns = await runDueReports(service, {
      ownerId: params.ownerId,
      now,
      recordDailyReportRun: params.recordDailyReportRun ?? recordDailyWatchlistReportRun,
    });
    // Skipping the check when nothing is due avoids recording an empty run on every heartbeat.
    const alertsDue =
      params.checkAlerts !== false && service.listAlertRules().some((rule) => isRuleDue(rule, now));
    const alertCheck = alertsDue
      ? await runAlertChecks(service, {
          ownerId: params.ownerId,
          triggerType: previousOwnerId === params.ownerId ? "heartbeat" : "resume",
          now,
          providers: params.providers ?? defaultAlertRunnerProviders,
        })
      : null;
    await deliverPendingNotifications(service, { now });
    return { lease, alertCheck, reportRuns };
  } finally {
    if (params.releaseLeaseOnComplete && acquiredLease) {
      service.releaseAutomationRunnerLease(params.ownerId);
    }
  }
}

async function runDueReports(
  service: MarketStateService,
  params: { ownerId: string; now: string; recordDailyReportRun: DailyReportRunRecorder },
): Promise<ReportRunRecord[]> {
  const nowMs = new Date(params.now).getTime();
  const dueTemplates = service
    .listReportTemplates()
    .filter(
      (template) =>
        template.enabled &&
        template.reportType === "watchlist_daily" &&
        template.nextRunAt != null &&
        new Date(template.nextRunAt).getTime() <= nowMs,
    );
  const runs: ReportRunRecord[] = [];
  for (const template of dueTemplates) {
    const scheduledFor = template.nextRunAt;
    if (scheduledFor == null) continue;
    const nextRunAt = nextDailyReportRunAt(
      template.timezone,
      template.localTime,
      new Date(params.now),
    );
    // The template stays due until its report is stored, so stopping here loses nothing.
    try {
      const { run } = await params.recordDailyReportRun(service, {
        templateId: template.id,
        triggerType: "scheduled",
        due: { scheduledFor, nextRunAt },
        ownerId: params.ownerId,
      });
      if (run) runs.push(run);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failedRun = service.recordReportOutcome({
        templateId: template.id,
        startedAt: params.now,
        completedAt: new Date().toISOString(),
        status: "failed",
        triggerType: "scheduled",
        scheduledFor,
        ownerId: params.ownerId,
        errors: [message],
        // Still due, so the next heartbeat tries again.
        due: { scheduledFor, nextRunAt: scheduledFor },
        notification: {
          severity: "error",
          title: "Daily watchlist report failed",
          body: message,
          payload: { template_id: template.id, scheduled_for: scheduledFor },
        },
      });
      if (failedRun) runs.push(failedRun);
    }
  }
  return runs;
}
