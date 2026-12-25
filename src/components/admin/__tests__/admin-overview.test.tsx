import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AdminOverview } from "../admin-overview";
import type { AdminDashboardData } from "../types";

function dashboard(backup: AdminDashboardData["operations"]["backup"]): AdminDashboardData {
  return {
    generatedAt: new Date().toISOString(),
    summary: { learners: 0, activeLearners: 0, activeLast7Days: 0, pendingAccessRequests: 0, openAppeals: 0, runnerBacklog: 0 },
    learners: [],
    learning: {
      masteryRecords: 0, averageMastery: 0, masteredSkills: 0, reviewDue: 0, attempts: 0, passedAttempts: 0,
      passRate: 0, activeSessions: 0, sessionMinutes: 0, chatThreads: 0, chatMessages: 0, projects: 0,
    },
    providers: { credentials: [], credentialStatusCounts: [], policies: [] },
    content: {
      authored: { courses: 0, modules: 0, skills: 0, covered: 0, partial: 0, planned: 0, statuses: [] },
      publications: [],
    },
    operations: {
      runner: { statuses: [], oldestQueuedAt: null, recentFailures: [] },
      backgroundJobs: { statuses: [], recentFailures: [] },
      storage: { objects: 0, bytes: 0, pendingScans: 0, quotaBytes: null, quotaPercent: null, ledgerBytes30Days: 0 },
      email: { statuses: [], oldestPendingAt: null, recentFailures: [] },
      backup,
    },
    appeals: [],
    audit: [],
  };
}

async function backupCard(status: string, ageHours: number | null) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(dashboard({
    recorded: ageHours !== null,
    status,
    reportedAt: ageHours === null ? null : new Date(Date.now() - ageHours * 3_600_000).toISOString(),
    ageSeconds: ageHours === null ? null : ageHours * 3_600,
  }))));
  render(<AdminOverview />);
  return within((await screen.findByText("Backup health")).closest("article")!);
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the backup card on the administrator overview", () => {
  it("shows last night's successful backup without a warning", async () => {
    const card = await backupCard("succeeded", 5);
    expect(card.getByText("Reported 5 hours ago")).toBeInTheDocument();
  });

  it.each([["failed", 5, "5 hours ago"], ["succeeded", 72, "3 days ago"]])(
    "points to the logs when the last report is %s and %i hours old", async (status, age, when) => {
      const card = await backupCard(status, age);
      expect(card.getByText(`Reported ${when}. Check the backup logs on the server.`)).toBeInTheDocument();
    });

  it("says when no report has ever arrived", async () => {
    const card = await backupCard("not_recorded", null);
    expect(card.getByText(/^No backup report has arrived\./u)).toBeInTheDocument();
  });
});
