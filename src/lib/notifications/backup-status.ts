export type BackupOutcome = "succeeded" | "failed" | "unknown";

/**
 * The two summaries `enqueue_backup_status_mail_authority` writes for the
 * nightly backup report. The app role may read the outbox but not the table
 * that holds the outcome itself, so the outcome is read from this fixed text.
 */
const OUTCOME_BY_SUMMARY: ReadonlyMap<string, BackupOutcome> = new Map([
  [
    "The nightly encrypted backup completed and passed local verification. No archive is attached to this email.",
    "succeeded",
  ],
  [
    "The nightly encrypted backup did not complete. Review the protected operations logs; no archive or log is attached to this email.",
    "failed",
  ],
]);

/** "unknown" covers old reports, whose text is removed after delivery. */
export function backupOutcome(summary: string | null): BackupOutcome {
  return (summary !== null && OUTCOME_BY_SUMMARY.get(summary)) || "unknown";
}
