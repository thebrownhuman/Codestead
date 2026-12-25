import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

// The checking half of worker health. The writing half, worker-health.ts,
// shares the record rules below. Import only Node built-ins here: the
// container healthcheck runs this file without TypeScript support.

export const MAX_HEALTH_FILE_BYTES = 4_096;
const FUTURE_CLOCK_SKEW_MS = 5_000;

const RECORD_KEYS = [
  "consecutiveFailures",
  "lastSuccessAt",
  "observedAt",
  "pid",
  "schemaVersion",
  "sequence",
  "startedAt",
  "state",
  "worker",
];

/** @param {string} message @returns {never} */
export function failWorkerHealth(message) {
  throw new Error(`Worker health ${message}.`);
}
const fail = failWorkerHealth;

/** @param {string} worker */
export function assertWorkerId(worker) {
  if (!/^[a-z][a-z0-9-]{2,63}$/.test(worker)) fail("worker identity is invalid");
}

function canonicalTimestamp(value, field) {
  if (typeof value !== "string") fail(`${field} is invalid`);
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    fail(`${field} is invalid`);
  }
  return parsed;
}

function defaultProcessExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function parseRecord(raw) {
  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    fail("file is not valid JSON");
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) fail("schema is invalid");
  if (Object.keys(record).sort().join("\n") !== [...RECORD_KEYS].sort().join("\n")) {
    fail("schema is invalid");
  }
  if (record.schemaVersion !== 1) fail("schema version is invalid");
  if (typeof record.worker !== "string") fail("worker identity is invalid");
  assertWorkerId(record.worker);
  if (!Number.isSafeInteger(record.pid) || record.pid < 1) fail("process id is invalid");
  if (!Number.isSafeInteger(record.sequence) || record.sequence < 0) fail("sequence is invalid");
  if (!["starting", "healthy", "retrying", "failed"].includes(record.state)) fail("state is invalid");
  if (!Number.isSafeInteger(record.consecutiveFailures) || record.consecutiveFailures < 0) {
    fail("failure count is invalid");
  }
  if (record.lastSuccessAt !== null && typeof record.lastSuccessAt !== "string") {
    fail("lastSuccessAt is invalid");
  }
  return record;
}

/** @type {typeof import("./worker-health-check.mjs").checkWorkerHealthFile} */
export async function checkWorkerHealthFile(options) {
  if (!isAbsolute(options.path)) fail("file path must be absolute");
  assertWorkerId(options.expectedWorker);
  if (!Number.isSafeInteger(options.maxAgeMs) || options.maxAgeMs < 1_000) fail("maximum age is invalid");
  if (!Number.isSafeInteger(options.maxConsecutiveFailures) || options.maxConsecutiveFailures < 0) {
    fail("retry budget is invalid");
  }
  const metadata = lstatSync(options.path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) fail("path is not a regular file");
  if (metadata.size < 2 || metadata.size > MAX_HEALTH_FILE_BYTES) fail("file size is invalid");
  if (process.platform !== "win32") {
    if ((metadata.mode & 0o777) !== 0o600) fail("file mode must be 0600");
    if (typeof process.getuid === "function" && metadata.uid !== process.getuid()) fail("file owner is invalid");
  }
  const record = parseRecord(readFileSync(options.path, "utf8"));
  if (record.worker !== options.expectedWorker) fail("worker identity does not match");
  const processExists = options.processExists ?? defaultProcessExists;
  if (!processExists(record.pid)) fail("worker process is not running");
  if (record.state === "failed") fail("record reports terminal failure");
  if (record.state === "starting") fail("worker has not completed a successful cycle");
  if (record.state === "retrying" && record.consecutiveFailures > options.maxConsecutiveFailures) {
    fail("retry budget was exceeded");
  }
  if (!record.lastSuccessAt) fail("worker has no successful cycle");

  const now = options.now ?? new Date();
  if (!Number.isFinite(now.getTime())) fail("check time is invalid");
  const startedAt = canonicalTimestamp(record.startedAt, "startedAt");
  const observedAt = canonicalTimestamp(record.observedAt, "observedAt");
  const lastSuccessAt = canonicalTimestamp(record.lastSuccessAt, "lastSuccessAt");
  if (startedAt > observedAt || lastSuccessAt > observedAt) fail("timestamp order is invalid");
  if (observedAt.getTime() > now.getTime() + FUTURE_CLOCK_SKEW_MS) fail("timestamp is in the future");
  if (now.getTime() - observedAt.getTime() > options.maxAgeMs) fail("heartbeat is stale");
  if (now.getTime() - lastSuccessAt.getTime() > options.maxAgeMs) fail("successful cycle is stale");
  return record;
}
