import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";

import {
  allowlistedOperationalErrorCode,
} from "../../src/lib/security/operational-code";
import { reportWorkerTerminalFailure } from "./worker-error-monitoring";
import {
  assertWorkerId,
  failWorkerHealth as fail,
  MAX_HEALTH_FILE_BYTES,
  type WorkerHealthRecord,
  type WorkerHealthState,
} from "./worker-health-check.mjs";

const HEALTH_FILE_NAME = "status.json";
const WORKER_HEALTH_ERROR_CODES = new Set([
  "WORKER_CYCLE_FAILED",
  "WORKER_OPERATION_FAILED",
] as const);

function workerHealthErrorCode(error: unknown) {
  return allowlistedOperationalErrorCode(
    error,
    WORKER_HEALTH_ERROR_CODES,
  ) ?? "WORKER_OPERATION_FAILED";
}

interface ReporterOptions {
  worker: string;
  directory?: string;
  pid?: number;
  now?: () => Date;
  log?: (message: string) => void;
}

function assertSafeDirectory(directory: string) {
  if (!isAbsolute(directory)) fail("directory must be absolute");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const metadata = lstatSync(directory);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) fail("directory is not a real directory");
  if (process.platform !== "win32") {
    if ((metadata.mode & 0o777) !== 0o700) fail("directory mode must be 0700");
    if (typeof process.getuid === "function" && metadata.uid !== process.getuid()) {
      fail("directory owner is invalid");
    }
  }
}

function fsyncDirectory(directory: string) {
  if (process.platform === "win32") return;
  const descriptor = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function writeAtomic(path: string, directory: string, record: WorkerHealthRecord) {
  const payload = `${JSON.stringify(record)}\n`;
  if (Buffer.byteLength(payload) > MAX_HEALTH_FILE_BYTES) fail("record exceeded its size limit");
  const temporary = join(directory, `.${HEALTH_FILE_NAME}.${record.pid}.${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  let renamed = false;
  try {
    descriptor = openSync(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    writeFileSync(descriptor, payload, { encoding: "utf8" });
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, path);
    renamed = true;
    fsyncDirectory(directory);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    if (!renamed) {
      try {
        unlinkSync(temporary);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    }
  }
}

export function createWorkerHealthReporter(options: ReporterOptions) {
  assertWorkerId(options.worker);
  const directory = options.directory ?? "/tmp/codestead-worker-health";
  const pid = options.pid ?? process.pid;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string) => console.info(message));
  if (!Number.isSafeInteger(pid) || pid < 1) fail("process id is invalid");
  assertSafeDirectory(directory);
  const path = join(directory, HEALTH_FILE_NAME);
  const startedAt = now().toISOString();
  let sequence = 0;
  let lastSuccessAt: string | null = null;
  let consecutiveFailures = 0;
  let healthyLogged = false;

  const publish = (state: WorkerHealthState, observedAt: string) => {
    const record: WorkerHealthRecord = {
      schemaVersion: 1,
      worker: options.worker,
      pid,
      sequence,
      state,
      startedAt,
      observedAt,
      lastSuccessAt,
      consecutiveFailures,
    };
    writeAtomic(path, directory, record);
    return record;
  };

  publish("starting", startedAt);
  log(JSON.stringify({ event: "worker.startup", worker: options.worker, pid, sequence }));

  return {
    path,
    get consecutiveFailures() {
      return consecutiveFailures;
    },
    success() {
      const observedAt = now().toISOString();
      sequence += 1;
      lastSuccessAt = observedAt;
      consecutiveFailures = 0;
      const record = publish("healthy", observedAt);
      // The record carries every heartbeat; the log only says when health changed.
      if (!healthyLogged) {
        log(JSON.stringify({ event: "worker.success", worker: options.worker, pid, sequence }));
      }
      healthyLogged = true;
      return record;
    },
    retry(error: unknown) {
      const observedAt = now().toISOString();
      sequence += 1;
      consecutiveFailures += 1;
      healthyLogged = false;
      const record = publish("retrying", observedAt);
      log(JSON.stringify({
        event: "worker.retry",
        worker: options.worker,
        pid,
        sequence,
        consecutiveFailures,
        code: workerHealthErrorCode(error),
      }));
      return record;
    },
    terminalFailure(error: unknown) {
      const observedAt = now().toISOString();
      sequence += 1;
      const record = publish("failed", observedAt);
      log(JSON.stringify({
        event: "worker.terminal_failure",
        worker: options.worker,
        pid,
        sequence,
        consecutiveFailures,
        code: workerHealthErrorCode(error),
      }));
      void reportWorkerTerminalFailure(options.worker, workerHealthErrorCode(error), error);
      return record;
    },
  };
}
