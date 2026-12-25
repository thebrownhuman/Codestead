import { inheritMailWorkerRole, usesMailWorkerRole } from "./mail-worker-role";
import { sql } from "drizzle-orm";

import { db, type Database } from "@/lib/db/client";
import { notification, smartReminderDispatch } from "@/lib/db/schema";
import { enqueueEmailInTransaction } from "@/lib/notifications/outbox";
import { REMINDER_TRANSACTION_LIMITS_SQL } from "@/lib/notifications/reminder-transaction-limits";
import {
  createSmartReminderSourceVariables,
  SMART_REMINDER_POLICY_VERSION,
  requireRevocableSourceVariables,
} from "@/lib/notifications/revocable-source-authority";
import {
  allowlistedOperationalErrorCode,
} from "@/lib/security/operational-code";
import { resolveIanaTimezone } from "@/lib/preferences/timezone";

export type SmartReminderKind = "daily_study" | "revision" | "goal" | "challenge" | "weekly_summary";
export type SmartReminderDatabase = Pick<Database, "execute" | "transaction">;

type SmartReminderEmailTemplate =
  | "daily-study-reminder"
  | "revision-reminder"
  | "goal-reminder"
  | "challenge-reminder"
  | "weekly-summary";

const SMART_REMINDER_SQLSTATE_CODE_MAP = new Map([
  ["40001", "SMART_REMINDER_SERIALIZATION_FAILURE"],
  ["40P01", "SMART_REMINDER_DEADLOCK"],
  ["55P03", "SMART_REMINDER_LOCK_TIMEOUT"],
  ["57014", "SMART_REMINDER_QUERY_CANCELLED"],
] as const);
const SMART_REMINDER_SQLSTATE_CODES = new Set(
  SMART_REMINDER_SQLSTATE_CODE_MAP.keys(),
);

function smartReminderErrorCode(error: unknown) {
  const sqlState = allowlistedOperationalErrorCode(
    error,
    SMART_REMINDER_SQLSTATE_CODES,
  );
  return sqlState === null
    ? "SMART_REMINDER_DISPATCH_FAILED"
    : SMART_REMINDER_SQLSTATE_CODE_MAP.get(sqlState)!;
}


type Candidate = {
  id: string;
  name: string;
  email: string;
  last_meaningful_activity_at: Date | string | null;
  timezone: string;
  daily_study_enabled: boolean;
  revision_enabled: boolean;
  goal_enabled: boolean;
  challenge_enabled: boolean;
  weekly_summary_enabled: boolean;
  learning_email_enabled: boolean;
  daily_study_minute: number;
  revision_minute: number;
  quiet_hours_enabled: boolean;
  quiet_start_minute: number;
  quiet_end_minute: number;
  review_due: boolean;
  active_plan: boolean;
  upcoming_battle: boolean;
};

type LocalClock = {
  dateKey: string;
  weekKey: string;
  weekday: "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";
  minute: number;
};

const copy: Record<SmartReminderKind, {
  title: string;
  body: string;
  actionUrl: string;
  template: SmartReminderEmailTemplate;
}> = {
  daily_study: {
    title: "One small coding step is enough",
    body: "No meaningful learning step is recorded today. Pick one short lesson or practice task when you are ready.",
    actionUrl: "/learn",
    template: "daily-study-reminder",
  },
  revision: {
    title: "A five-question refresh is ready",
    body: "Previous learning is due for retrieval practice. The review queue starts with the most useful concept to recall.",
    actionUrl: "/review",
    template: "revision-reminder",
  },
  goal: {
    title: "Choose this week's useful next step",
    body: "Your active roadmap is ready for a quick weekly check-in. Keep the goal realistic and evidence-based.",
    actionUrl: "/roadmap",
    template: "goal-reminder",
  },
  challenge: {
    title: "Your coding challenge is coming up",
    body: "A challenge you joined has an upcoming server-authoritative start time. Review its rules before it begins.",
    actionUrl: "/community?section=battles",
    template: "challenge-reminder",
  },
  weekly_summary: {
    title: "Your weekly learning summary is ready",
    body: "Review evidence-backed progress, strong concepts, and the next useful step. Missing activity is shown honestly.",
    actionUrl: "/learn",
    template: "weekly-summary",
  },
};

function weekNumber(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return { year: date.getUTCFullYear(), week: Math.ceil((((date.getTime() - start.getTime()) / 86_400_000) + 1) / 7) };
}

export function localClock(now: Date, requestedTimezone: string): LocalClock {
  const timezone = resolveIanaTimezone(requestedTimezone);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  const year = Number(value("year"));
  const month = Number(value("month"));
  const day = Number(value("day"));
  const week = weekNumber(year, month, day);
  return {
    dateKey: `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`,
    weekKey: `${week.year}-W${week.week.toString().padStart(2, "0")}`,
    weekday: value("weekday") as LocalClock["weekday"],
    minute: Number(value("hour")) * 60 + Number(value("minute")),
  };
}

function localDateKey(value: Candidate["last_meaningful_activity_at"], timezone: string) {
  if (value === null) return null;
  // Drizzle's raw SQL boundary returns PostgreSQL timestamptz columns as
  // strings, while schema-mapped queries return Date instances. Normalize
  // both representations before applying the same local-day policy.
  const timestamp = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(timestamp.getTime())) {
    throw new RangeError("Persisted meaningful-activity timestamp is invalid.");
  }
  return localClock(timestamp, timezone).dateKey;
}

export function insideQuietHours(minute: number, start: number, end: number) {
  if (start === end) return true;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function dueKinds(candidate: Candidate, now: Date): Array<{ kind: SmartReminderKind; periodKey: string }> {
  const clock = localClock(now, candidate.timezone);
  if (candidate.quiet_hours_enabled && insideQuietHours(clock.minute, candidate.quiet_start_minute, candidate.quiet_end_minute)) return [];
  const due: Array<{ kind: SmartReminderKind; periodKey: string }> = [];
  if (candidate.revision_enabled && candidate.review_due && clock.minute >= candidate.revision_minute) {
    due.push({ kind: "revision", periodKey: clock.dateKey });
  } else if (
    candidate.daily_study_enabled
    && clock.minute >= candidate.daily_study_minute
    && localDateKey(candidate.last_meaningful_activity_at, candidate.timezone) !== clock.dateKey
  ) {
    due.push({ kind: "daily_study", periodKey: clock.dateKey });
  }
  if (candidate.challenge_enabled && candidate.upcoming_battle) {
    due.push({ kind: "challenge", periodKey: clock.dateKey });
  }
  if (candidate.goal_enabled && candidate.active_plan && clock.weekday === "Mon" && clock.minute >= candidate.daily_study_minute) {
    due.push({ kind: "goal", periodKey: clock.weekKey });
  }
  if (candidate.weekly_summary_enabled && clock.weekday === "Sun" && clock.minute >= candidate.daily_study_minute) {
    due.push({ kind: "weekly_summary", periodKey: clock.weekKey });
  }
  return due;
}

async function loadCandidates(
  database: SmartReminderDatabase,
  now: Date,
  limit: number,
  afterId: string | null,
): Promise<Candidate[]> {
  const result = await database.execute(sql<Candidate>`
      select u.id,u.name,u.email,u.last_meaningful_activity_at,
            p.timezone,p.daily_study_enabled,p.revision_enabled,p.goal_enabled,
            p.challenge_enabled,p.weekly_summary_enabled,p.learning_email_enabled,
            p.daily_study_minute,p.revision_minute,p.quiet_hours_enabled,
            p.quiet_start_minute,p.quiet_end_minute,
            p.revision_enabled and exists(
              select 1 from review_schedule rs
              join enrollment e on e.id = rs.enrollment_id and e.user_id = u.id
              where rs.due_at <= cast(${now} as timestamptz)
                and rs.status='scheduled' and e.status in ('active','completed')
            ) as review_due,
            p.goal_enabled and exists(
              select 1 from enrollment e where e.user_id=u.id and e.status='active'
            ) as active_plan,
            p.challenge_enabled and exists(
              select 1 from coding_battle_participant bp
              join coding_battle b on b.id=bp.battle_id
              where bp.user_id=u.id and b.status='active'
                and b.starts_at > cast(${now} as timestamptz)
                and b.starts_at <= cast(${now} as timestamptz) + interval '48 hours'
            ) as upcoming_battle
       from "user" u
       join notification_preference p on p.user_id=u.id
      where u.role='learner' and u.status='active' and u.banned=false
        and (p.daily_study_enabled or p.revision_enabled or p.goal_enabled
          or p.challenge_enabled or p.weekly_summary_enabled)
        ${afterId === null ? sql`` : sql`and u.id > ${afterId}`}
      order by u.id
      limit ${limit}
  `);
  return result.rows as Candidate[];
}

type DueReminder = ReturnType<typeof dueKinds>[number];

/** Longer than any period key lasts (a week), in every timezone. */
const RECEIPT_LOOKBACK_MS = 9 * 24 * 60 * 60 * 1_000;

function receiptKey(userId: string, reminder: DueReminder) {
  return `${userId}\n${reminder.kind}\n${reminder.periodKey}`;
}

/**
 * Reminders already sent in the current periods. A reminder stays due for the
 * rest of its day or week, so without this every run would lock and re-read
 * each learner again only to hit the unique receipt. It is a hint: `dispatch`
 * and the unique index still decide.
 */
async function loadSentReceipts(
  database: SmartReminderDatabase,
  userIds: readonly string[],
  now: Date,
): Promise<Set<string>> {
  const since = new Date(now.getTime() - RECEIPT_LOOKBACK_MS);
  const result = await database.execute(sql<{ user_id: string; kind: SmartReminderKind; local_period_key: string }>`
      select user_id,kind,local_period_key
        from smart_reminder_dispatch
       where user_id in (${sql.join(userIds.map((id) => sql`${id}`), sql`, `)})
         and dispatched_at >= cast(${since} as timestamptz)
  `);
  const rows = result.rows as Array<{ user_id: string; kind: SmartReminderKind; local_period_key: string }>;
  return new Set(rows.map((row) => receiptKey(row.user_id, { kind: row.kind, periodKey: row.local_period_key })));
}

async function dispatch(database: SmartReminderDatabase, candidate: Candidate, kind: SmartReminderKind, periodKey: string, now: Date) {
  return database.transaction(async (tx) => {
    inheritMailWorkerRole(database, tx);
    await tx.execute(sql.raw(REMINDER_TRANSACTION_LIMITS_SQL));
    // The scan is only a hint. Lock account and preference in canonical order,
    // then re-read the complete due decision. Account/preference writers using
    // the same order serialize here; source evidence is re-evaluated at this
    // boundary. Keep each relation in its own statement so PostgreSQL's planner
    // cannot choose a different tuple-lock order for a joined query.
    const userLock = await tx.execute(usesMailWorkerRole(tx)
      ? sql<{ id: string }>`select ${candidate.id}::text as id
          where public.mail_worker_lock_source_v1('user',${candidate.id},'update')`
      : sql<{ id: string }>`
      select u.id
        from "user" u
       where u.id=${candidate.id}
       for update of u
    `);
    if (!userLock.rows[0]) return false;
    const preferenceLock = await tx.execute(usesMailWorkerRole(tx)
      ? sql<{ user_id: string }>`select ${candidate.id}::text as user_id
          where public.mail_worker_lock_source_v1('notification_preference',${candidate.id},'update')`
      : sql<{ user_id: string }>`
      select p.user_id
        from notification_preference p
       where p.user_id=${candidate.id}
       for update of p
    `);
    if (!preferenceLock.rows[0]) return false;

    const revalidated = await tx.execute(sql<Candidate>`
      select u.id,u.name,u.email,u.last_meaningful_activity_at,
             p.timezone,p.daily_study_enabled,p.revision_enabled,p.goal_enabled,
             p.challenge_enabled,p.weekly_summary_enabled,p.learning_email_enabled,
             p.daily_study_minute,p.revision_minute,p.quiet_hours_enabled,
             p.quiet_start_minute,p.quiet_end_minute,
             exists(
               select 1 from review_schedule rs
               join enrollment e on e.id = rs.enrollment_id and e.user_id = u.id
               where rs.due_at <= cast(${now} as timestamptz) and rs.status='scheduled'
                 and e.status in ('active','completed')
             ) as review_due,
             exists(
               select 1 from enrollment e
                where e.user_id=u.id and e.status='active'
             ) as active_plan,
             exists(
               select 1 from coding_battle_participant bp
               join coding_battle b on b.id=bp.battle_id
                where bp.user_id=u.id and b.status='active'
                  and b.starts_at > cast(${now} as timestamptz)
                  and b.starts_at <= cast(${now} as timestamptz) + interval '48 hours'
             ) as upcoming_battle
        from "user" u
        join notification_preference p on p.user_id=u.id
       where u.id=${candidate.id} and u.role='learner' and u.status='active' and u.banned=false
    `);
    const current = revalidated.rows[0] as Candidate | undefined;
    if (!current) return false;
    const stillDue = dueKinds(current, now).some(
      (item) => item.kind === kind && item.periodKey === periodKey,
    );
    if (!stillDue) return false;
    const evidence = {
      policyVersion: SMART_REMINDER_POLICY_VERSION,
      reviewDue: kind === "revision",
      activePlan: kind === "goal",
      upcomingBattle: kind === "challenge",
      noMeaningfulActivityToday: kind === "daily_study",
    };
    // Drizzle's insert builder includes DEFAULT columns in the target list.
    // The dedicated role can insert only these seven inventoried columns;
    // omit the generated primary key so PostgreSQL supplies its default.
    const [receipt] = usesMailWorkerRole(tx)
      ? (await tx.execute<{ id: string }>(sql`
          insert into public.smart_reminder_dispatch
            (user_id,kind,local_period_key,timezone,evidence,scheduled_for,dispatched_at)
          values (${current.id},${kind},${periodKey},${current.timezone},
            ${JSON.stringify(evidence)}::jsonb,${now},${now})
          on conflict do nothing returning id
        `)).rows
      : await tx
      .insert(smartReminderDispatch)
      .values({
        userId: current.id,
        kind,
        localPeriodKey: periodKey,
        timezone: current.timezone,
        evidence,
        scheduledFor: now,
        dispatchedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: smartReminderDispatch.id });
    if (!receipt) return false;
    const item = copy[kind];
    if (usesMailWorkerRole(tx)) {
      // Leave id/read_at to their defaults without requesting INSERT on them.
      await tx.execute(sql`insert into public.notification
        (user_id,type,title,body,action_url,created_at)
        values (${current.id},${`smart_reminder.${kind}`},${item.title},
          ${item.body},${item.actionUrl},${now})`);
    } else await tx.insert(notification).values({
      userId: current.id,
      type: `smart_reminder.${kind}`,
      title: item.title,
      body: item.body,
      actionUrl: item.actionUrl,
      createdAt: now,
    });
    if (current.learning_email_enabled) {
      const appUrl = process.env.APP_URL ?? "http://localhost:3000";
      await enqueueEmailInTransaction(tx, {
        userId: current.id,
        to: current.email,
        template: item.template,
        variables: requireRevocableSourceVariables(
          createSmartReminderSourceVariables({
            applicationUrl: appUrl,
            dispatchId: receipt.id,
            kind,
            name: current.name,
            periodKey,
            template: item.template,
            url: new URL(item.actionUrl, appUrl).toString(),
          }),
        ),
        idempotencySeed: `smart-reminder:${receipt.id}`,
      });
    }
    return true;
  });
}

/** Upper bound on pages per run (with the default limit, 100,000 accounts). */
const MAX_CANDIDATE_PAGES = 1_000;

export async function scheduleSmartRemindersWithDatabase(
  database: SmartReminderDatabase,
  now = new Date(),
  limit = 100,
) {
  if (!Number.isFinite(now.getTime())) throw new Error("Smart-reminder clock is invalid.");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("Smart-reminder batch limit is invalid.");
  let dispatched = 0;
  let failed = 0;
  let scanned = 0;
  // Keyset paging by account id: every eligible account is visited once per
  // run, instead of the same first page on every run.
  let afterId: string | null = null;
  for (let page = 0; page < MAX_CANDIDATE_PAGES; page += 1) {
    const candidates = await loadCandidates(database, now, limit, afterId);
    scanned += candidates.length;
    const due = candidates
      .map((candidate) => ({ candidate, reminders: dueKinds(candidate, now) }))
      .filter(({ reminders }) => reminders.length > 0);
    const sent = due.length
      ? await loadSentReceipts(database, due.map(({ candidate }) => candidate.id), now)
      : new Set<string>();
    for (const { candidate, reminders } of due) {
      let dispatchedForCandidate = 0;
      for (const reminder of reminders) {
        if (dispatchedForCandidate >= 2) break;
        if (sent.has(receiptKey(candidate.id, reminder))) continue;
        try {
          if (await dispatch(database, candidate, reminder.kind, reminder.periodKey, now)) {
            dispatched += 1;
            dispatchedForCandidate += 1;
          }
        } catch (error) {
          failed += 1;
          console.error(JSON.stringify({
            event: "smart_reminder.dispatch_failed",
            kind: reminder.kind,
            code: smartReminderErrorCode(error),
          }));
        }
      }
    }
    if (candidates.length < limit) break;
    afterId = candidates[candidates.length - 1]!.id;
  }
  return { candidates: scanned, dispatched, failed };
}

export async function scheduleSmartReminders(now = new Date(), limit = 100) {
  return scheduleSmartRemindersWithDatabase(db, now, limit);
}
