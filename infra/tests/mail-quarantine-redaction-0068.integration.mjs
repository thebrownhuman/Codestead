#!/usr/bin/env node

const HARNESS_FAILURE =
  "mail_quarantine_redaction_0068_error=HARNESS_FAILED\n";
const STAGE_PREFIX = "mail_quarantine_redaction_0068_stage=";
// The only stage names this wrapper prints; any other report is "unknown".
const HARNESS_STAGES = Object.freeze([
  "import",
  "preflight",
  "allocate_port",
  "initdb",
  "start_cluster",
  "bootstrap_roles",
  "apply_0000_0066",
  "seed_fixtures",
  "apply_0067",
  "claim_fixtures",
  "apply_0068",
  "catalog_acl",
  "tamper_rollback_retry",
  "report_apply_replay",
  "cleanup_stop",
  "cleanup_process_exit",
  "cleanup_listener",
  "cleanup_postmaster",
  "cleanup_remove",
  "unknown",
]);

let harness;
try {
  harness = await import("./mail-quarantine-redaction-0068.impl.mjs");
  await harness.main();
} catch {
  process.exitCode = 1;
  const stage = failedStage(harness);
  try {
    process.stderr.write(`${HARNESS_FAILURE}${STAGE_PREFIX}${stage}\n`);
  } catch {
    // The process is already failed; no secondary diagnostic is safe.
  }
}

function failedStage(loaded) {
  if (loaded === undefined) return "import";
  try {
    const reported = loaded.harnessFailureStage();
    return HARNESS_STAGES.find((stage) => stage === reported) ?? "unknown";
  } catch {
    return "unknown";
  }
}
