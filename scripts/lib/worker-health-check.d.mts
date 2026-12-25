export type WorkerHealthState = "starting" | "healthy" | "retrying" | "failed";

export interface WorkerHealthRecord {
  schemaVersion: 1;
  worker: string;
  pid: number;
  sequence: number;
  state: WorkerHealthState;
  startedAt: string;
  observedAt: string;
  lastSuccessAt: string | null;
  consecutiveFailures: number;
}

export const MAX_HEALTH_FILE_BYTES: number;

export function failWorkerHealth(message: string): never;

export function assertWorkerId(worker: string): void;

export function checkWorkerHealthFile(options: {
  path: string;
  expectedWorker: string;
  now?: Date;
  maxAgeMs: number;
  maxConsecutiveFailures: number;
  processExists?: (pid: number) => boolean;
}): Promise<WorkerHealthRecord>;
