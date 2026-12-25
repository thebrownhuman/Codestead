/**
 * First statement of every reminder transaction. These transactions run one
 * learner at a time inside the mail worker, so a row that stays locked must
 * fail that learner (55P03 or 57014) instead of stopping all outgoing mail.
 * The settings are transaction-local: the pooled connection keeps its own.
 */
export const REMINDER_TRANSACTION_LIMITS_SQL =
  "select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '15s', true)";
