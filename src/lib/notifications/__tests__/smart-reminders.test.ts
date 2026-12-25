import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { afterEach, beforeEach, vi } from "vitest";

import { dueKinds, insideQuietHours, localClock } from "../smart-reminders";
import { scheduleSmartReminders, scheduleSmartRemindersWithDatabase } from "../smart-reminders";

const mocks = vi.hoisted(() => ({
  databaseExecute: vi.fn(),
  transaction: vi.fn(),
}));
const UUID_LOG_CANARY = "f1c32bb5-98bf-45c8-978f-7ee80b0406e1";
const BASE64URL_LOG_CANARY = "ZXlKMWMyVnlTV1FpT2lKbU1XTXpNbUppTlMwNU9HSm1MVFExWXpndE9UYzRaUzAzWldVNE1HSTBOREEyWlRFaWZR";
const RECIPIENT_LOG_CANARY = "smart-private@recipient.example";
const RAW_MIME_LOG_CANARY =
  "RnJvbTogc21hcnQtcHJpdmF0ZUBleGFtcGxlLnRlc3QNClRvOiBzbWFydC1wcml2YXRlQHJlY2lwaWVudC5leGFtcGxl";

vi.mock("@/lib/db/client", () => ({
  db: {
    execute: mocks.databaseExecute,
    transaction: mocks.transaction,
  },
}));

const base = {
  id: "learner-1",
  name: "Learner",
  email: "learner@example.test",
  last_meaningful_activity_at: null,
  timezone: "Asia/Kolkata",
  daily_study_enabled: true,
  revision_enabled: true,
  goal_enabled: true,
  challenge_enabled: true,
  weekly_summary_enabled: true,
  learning_email_enabled: true,
  daily_study_minute: 1_080,
  revision_minute: 1_140,
  quiet_hours_enabled: true,
  quiet_start_minute: 1_320,
  quiet_end_minute: 480,
  review_due: false,
  active_plan: true,
  upcoming_battle: false,
};

describe("smart reminder policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Candidate paging asks for the next page after a full one; default to empty.
    mocks.databaseExecute.mockResolvedValue({ rows: [] });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("locks the user and preference in separate deterministic order before revalidation", () => {
    const sourcePath = "../smart-reminders.ts";
    const source = readFileSync(
      new URL(sourcePath, import.meta.url),
      "utf8",
    );
    const dispatch = source.slice(
      source.indexOf("async function dispatch"),
      source.indexOf("export async function scheduleSmartReminders"),
    );
    const normalized = dispatch.replace(/\s+/gu, " ").toLowerCase();
    const userLock = normalized.indexOf(
      'select u.id from "user" u where u.id=${candidate.id} for update of u',
    );
    const preferenceLock = normalized.indexOf(
      "select p.user_id from notification_preference p where p.user_id=${candidate.id} for update of p",
    );
    const revalidation = normalized.indexOf(
      "select u.id,u.name,u.email,u.last_meaningful_activity_at, p.timezone",
    );

    expect(userLock).toBeGreaterThan(-1);
    expect(preferenceLock).toBeGreaterThan(userLock);
    expect(revalidation).toBeGreaterThan(preferenceLock);
    expect(normalized).not.toMatch(/for update of\s+u\s*,\s*p/u);
  });

  it("binds the live race to restricted exact backends and an adversarial waiter", () => {
    const integrationPath = "../../../../integration/community-battles.integration.test.ts";
    const integrationSource = readFileSync(
      new URL(integrationPath, import.meta.url),
      "utf8",
    );
    const schedulerPath = "../smart-reminders.ts";
    const schedulerSource = readFileSync(
      new URL(schedulerPath, import.meta.url),
      "utf8",
    );
    const normalized = integrationSource.replace(/\s+/gu, " ").toLowerCase();

    expect(schedulerSource).toContain("export async function scheduleSmartRemindersWithDatabase");
    expect(integrationSource).toContain("process.env.DATABASE_APP_URL");
    expect(integrationSource).not.toContain("process.env.DATABASE_MIGRATOR_URL");
    expect(integrationSource).toContain("(client as PoolClientWithProcessId).processID");
    expect(integrationSource).toContain('current_database()::text "databaseName"');
    expect(integrationSource).toContain('session_user::text "sessionUser"');
    expect(integrationSource).toContain('current_user::text "currentUser"');
    expect(integrationSource).toContain("drizzle(schedulerClient");
    expect(integrationSource).toContain("competingWaiter");
    expect(integrationSource).toContain("expect(schedulerPid).not.toBe(competingIdentity.pid)");
    expect(normalized).toContain("activity.pid=$1");
    expect(normalized).toContain("activity.datname=$2");
    expect(normalized).toContain("activity.usename=$3");
    expect(normalized).toContain("activity.application_name=$4");
    expect(normalized).toContain("activity.query ilike $5");
    expect(normalized).toContain("activity.query ilike $6");
    expect(normalized).toContain("activity.query ilike $7");
    expect(normalized).toContain("$8::integer = any(pg_blocking_pids(activity.pid))");
    expect(normalized).not.toContain("where waiting.pid <> pg_backend_pid() and not waiting.granted");
  });

  it.each([
    "../smart-reminders.ts",
    "../smart-preferences.ts",
    "../inactivity.ts",
    "../preferences.ts",
    "../../auth.ts",
    "../../security/lost-device-recovery.ts",
    "../../../app/api/session-revocation-requests/route.ts",
    "../../../app/api/admin/session-revocation-requests/[id]/decision/route.ts",
  ])("avoids multi-alias update locks in revocable path %s", (relativePath) => {
    const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
    expect(source).not.toMatch(
      /for\s+update\s+of\s+[a-z_][a-z0-9_]*\s*,/iu,
    );
  });

  it("uses the learner's IANA time zone and a stable ISO week", () => {
    const clock = localClock(new Date("2026-07-13T13:30:00.000Z"), "Asia/Kolkata");
    expect(clock).toEqual({ dateKey: "2026-07-13", weekKey: "2026-W29", weekday: "Mon", minute: 1_140 });
  });

  it("falls back to UTC for a corrupt persisted time zone", () => {
    expect(localClock(new Date("2026-07-13T13:30:00.000Z"), "Not/AZone").minute).toBe(810);
    expect(localClock(new Date("2026-07-13T13:30:00.000Z"), "+05:30").minute).toBe(810);
  });

  it.each([
    [1_319, 1_320, 480, false],
    [1_320, 1_320, 480, true],
    [30, 1_320, 480, true],
    [480, 1_320, 480, false],
    [600, 600, 600, true],
  ])("evaluates wrapping quiet hours (%s, %s, %s)", (minute, start, end, expected) => {
    expect(insideQuietHours(minute, start, end)).toBe(expected);
  });

  it("prioritizes a due review over a generic daily nudge", () => {
    const result = dueKinds(
      { ...base, review_due: true, quiet_hours_enabled: false },
      new Date("2026-07-14T14:00:00.000Z"),
    );
    expect(result).toEqual([{ kind: "revision", periodKey: "2026-07-14" }]);
  });

  it("does not call opening the app learning and suppresses a nudge after meaningful activity", () => {
    const now = new Date("2026-07-14T14:00:00.000Z");
    expect(dueKinds({ ...base, quiet_hours_enabled: false }, now)).toEqual([
      { kind: "daily_study", periodKey: "2026-07-14" },
    ]);
    expect(dueKinds({
      ...base,
      quiet_hours_enabled: false,
      last_meaningful_activity_at: new Date("2026-07-14T04:00:00.000Z"),
    }, now)).toEqual([]);
    expect(dueKinds({
      ...base,
      quiet_hours_enabled: false,
      // Drizzle raw SQL returns PostgreSQL timestamptz values as strings.
      last_meaningful_activity_at: "2026-07-14 13:59:00+00",
    }, now)).toEqual([]);
  });

  it("keeps every evidence-backed due kind available so prior receipts cannot starve lower-priority reminders", () => {
    const result = dueKinds({
      ...base,
      review_due: true,
      upcoming_battle: true,
      quiet_hours_enabled: false,
    }, new Date("2026-07-13T14:00:00.000Z"));
    expect(result).toEqual([
      { kind: "revision", periodKey: "2026-07-13" },
      { kind: "challenge", periodKey: "2026-07-13" },
      { kind: "goal", periodKey: "2026-W29" },
    ]);
  });

  it("rejects UUID and base64url-shaped error fields from smart-reminder logs", async () => {
    vi.stubEnv("INTEGRATION_TEST", "1");
    const cause = Object.assign(new Error(
      `raw=${RAW_MIME_LOG_CANARY}; recipient=${RECIPIENT_LOG_CANARY}`,
    ), {
      code: BASE64URL_LOG_CANARY,
    });
    const failure = Object.assign(new Error(
      `operation=${UUID_LOG_CANARY}; recipient=${RECIPIENT_LOG_CANARY}`,
    ), {
      name: UUID_LOG_CANARY,
      code: BASE64URL_LOG_CANARY,
      cause,
      stack: `provider=${BASE64URL_LOG_CANARY}; outbox=${UUID_LOG_CANARY}`,
    });
    mocks.databaseExecute.mockResolvedValueOnce({
      rows: [{ ...base, quiet_hours_enabled: false }],
    });
    mocks.transaction.mockRejectedValueOnce(failure);
    const logEntry = vi.spyOn(console, "error")
      .mockImplementation(() => undefined);

    await expect(scheduleSmartReminders(
      new Date("2026-07-14T14:00:00.000Z"),
      1,
    )).resolves.toEqual({
      candidates: 1,
      dispatched: 0,
      failed: 1,
    });

    const entries = logEntry.mock.calls
      .map(([entry]) => String(entry))
      .filter((entry) => entry.includes('"event":"smart_reminder.dispatch_failed"'));
    expect(entries).toHaveLength(1);
    expect(JSON.parse(entries[0]!)).toEqual({
      event: "smart_reminder.dispatch_failed",
      kind: "daily_study",
      code: "SMART_REMINDER_DISPATCH_FAILED",
    });
    for (const canary of [
      UUID_LOG_CANARY,
      BASE64URL_LOG_CANARY,
      RECIPIENT_LOG_CANARY,
      RAW_MIME_LOG_CANARY,
    ]) {
      expect(entries[0]).not.toContain(canary);
    }
  });

  it.each([
    ["40001", "SMART_REMINDER_SERIALIZATION_FAILURE"],
    ["40P01", "SMART_REMINDER_DEADLOCK"],
    ["55P03", "SMART_REMINDER_LOCK_TIMEOUT"],
    ["57014", "SMART_REMINDER_QUERY_CANCELLED"],
  ] as const)("maps SQLSTATE %s to fixed smart-reminder code %s", async (
    databaseCode,
    expectedCode,
  ) => {
    mocks.databaseExecute.mockResolvedValueOnce({
      rows: [{ ...base, quiet_hours_enabled: false }],
    });
    mocks.transaction.mockRejectedValueOnce(Object.assign(
      new Error("database detail must stay private"),
      { code: databaseCode },
    ));
    const logEntry = vi.spyOn(console, "error")
      .mockImplementation(() => undefined);

    await scheduleSmartReminders(
      new Date("2026-07-14T14:00:00.000Z"),
      1,
    );

    expect(logEntry).toHaveBeenCalledWith(JSON.stringify({
      event: "smart_reminder.dispatch_failed",
      kind: "daily_study",
      code: expectedCode,
    }));
  });

  it("opens no transaction for reminders already sent in this period", async () => {
    // Monday 19:30 in Kolkata: the daily nudge and the weekly goal are both due.
    const now = new Date("2026-07-13T14:00:00.000Z");
    const learners = ["learner-1", "learner-2"].map((id) => ({ ...base, id, quiet_hours_enabled: false }));
    mocks.databaseExecute
      .mockResolvedValueOnce({ rows: learners })
      .mockResolvedValueOnce({
        rows: [
          { user_id: "learner-1", kind: "daily_study", local_period_key: "2026-07-13" },
          { user_id: "learner-1", kind: "goal", local_period_key: "2026-W29" },
          { user_id: "learner-2", kind: "daily_study", local_period_key: "2026-07-13" },
          // Last week's goal reminder does not cover this week.
          { user_id: "learner-2", kind: "goal", local_period_key: "2026-W28" },
        ],
      });
    mocks.transaction.mockResolvedValue(true);

    await expect(scheduleSmartReminders(now)).resolves.toEqual({
      candidates: 2,
      dispatched: 1,
      failed: 0,
    });
    expect(mocks.transaction).toHaveBeenCalledOnce();
  });

  it("waits through quiet hours", () => {
    expect(dueKinds(base, new Date("2026-07-14T20:00:00.000Z"))).toEqual([]);
  });
});

describe("smart reminder candidate paging", () => {
  it("reaches every eligible account in one run instead of only the first page", async () => {
    // Flattens a drizzle `sql` template into text with $n placeholders.
    type Chunk = { value?: unknown; queryChunks?: unknown[] } | string | number | boolean | null | Date;
    function render(query: unknown) {
      const params: unknown[] = [];
      const walk = (chunk: Chunk): string => {
        if (chunk && typeof chunk === "object" && !(chunk instanceof Date)) {
          if (Array.isArray(chunk.queryChunks)) return chunk.queryChunks.map((part) => walk(part as Chunk)).join("");
          if (Array.isArray(chunk.value)) return chunk.value.join("");
        }
        params.push(chunk);
        return `$${params.length}`;
      };
      return { text: walk(query as Chunk), params };
    }
    // Eligible accounts with nothing due right now (weekly-only, not Sunday),
    // so the run only has to page through them without dispatching.
    const accounts = Array.from({ length: 250 }, (_, index) => ({
      ...base,
      id: `learner-${String(index).padStart(4, "0")}`,
      daily_study_enabled: false,
      revision_enabled: false,
      goal_enabled: false,
      challenge_enabled: false,
      weekly_summary_enabled: true,
    }));
    const seen: string[] = [];
    const scans: string[] = [];
    const database = {
      execute: vi.fn(async (query: unknown) => {
        const { text, params } = render(query);
        scans.push(text);
        const limit = Number(params.at(-1));
        const cursorMatch = /u\.id > \$(\d+)/u.exec(text);
        const after = cursorMatch ? String(params[Number(cursorMatch[1]) - 1]) : null;
        const rows = accounts.filter((account) => after === null || account.id > after).slice(0, limit);
        seen.push(...rows.map((row) => row.id));
        return { rows };
      }),
      transaction: vi.fn(),
    };

    const result = await scheduleSmartRemindersWithDatabase(
      database as never,
      new Date("2026-07-15T12:00:00.000Z"),
      100,
    );

    expect(result.candidates).toBe(250);
    expect(new Set(seen).size).toBe(250);
    expect(seen).toHaveLength(250);
    // A switched-off reminder must not cost a lookup for every account.
    for (const flag of ["revision_enabled", "goal_enabled", "challenge_enabled"]) {
      expect(scans[0]).toMatch(new RegExp(`p\\.${flag} and exists\\(`, "u"));
    }
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it("bounds lock and statement waits before it locks a learner", async () => {
    const statements: string[] = [];
    const flatten = (chunk: unknown): string => {
      if (!chunk || typeof chunk !== "object") return "$";
      const part = chunk as { value?: unknown; queryChunks?: unknown[] };
      if (Array.isArray(part.queryChunks)) return part.queryChunks.map(flatten).join("");
      return Array.isArray(part.value) ? part.value.join("") : "$";
    };
    const tx = {
      execute: vi.fn(async (query: unknown) => {
        statements.push(flatten(query).replace(/\s+/gu, " ").trim());
        return { rows: [] };
      }),
    };
    const database = {
      execute: vi.fn(async () => ({ rows: [{ ...base, quiet_hours_enabled: false }] })),
      transaction: vi.fn(async (work: (value: typeof tx) => Promise<unknown>) => work(tx)),
    };

    await scheduleSmartRemindersWithDatabase(
      database as never,
      new Date("2026-07-14T14:00:00.000Z"),
      100,
    );

    expect(database.transaction).toHaveBeenCalled();
    expect(statements[0]).toBe(
      "select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '15s', true)",
    );
    expect(statements[1]).toContain("for update of u");
  });
});
