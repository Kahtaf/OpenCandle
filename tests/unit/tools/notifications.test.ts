import { beforeEach, describe, expect, it } from "vitest";
import { MarketStateService } from "../../../src/market-state/service.js";
import { initDefaultDatabase } from "../../../src/memory/sqlite.js";
import { notificationsTool } from "../../../src/tools/portfolio/notifications.js";
import { tempHome } from "../../support/temp-dir.js";

describe("notificationsTool", () => {
  beforeEach(() => {
    tempHome();
  });

  it("lists and acknowledges durable notification events", async () => {
    const db = initDefaultDatabase();
    const service = new MarketStateService(db);
    const notification = service.recordNotificationEvent({
      sourceType: "alert_event",
      severity: "warning",
      title: "AAPL alert triggered",
      body: "AAPL crossed 250.",
      createdAt: "2026-06-01T12:00:00.000Z",
    });
    db.close();

    const listed = await notificationsTool.execute("test", { action: "list" });
    expect(listed.content[0].text).toContain("AAPL alert triggered");
    expect(listed.details).toEqual([
      expect.objectContaining({ id: notification.id, status: "unread" }),
    ]);

    const acknowledged = await notificationsTool.execute("test", {
      action: "acknowledge",
      id: notification.id,
    });

    expect(acknowledged.content[0].text).toContain(`Acknowledged notification #${notification.id}`);
    expect(acknowledged.details).toMatchObject({
      id: notification.id,
      status: "acknowledged",
      acknowledgedAt: expect.any(String),
    });
  });
});
