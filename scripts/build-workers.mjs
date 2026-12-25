// Bundles the always-on workers so production starts them on plain Node.
// Compiling TypeScript inside every running worker cost about 20 MB of memory
// each, for eight workers, plus a second of CPU at every start.
//
// Usage: node scripts/build-workers.mjs [output directory]   (default dist/workers)
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild-authoring";

const WORKERS = [
  "scripts/process-outbox.ts",
  "scripts/process-rewards.ts",
  "scripts/process-assessment-regrades.ts",
  "scripts/process-exam-finalizations.ts",
  "scripts/process-practice-runner-recoveries.ts",
  "scripts/process-project-review-corrections.ts",
  "scripts/process-file-erasures.ts",
  "scripts/scan-uploads.ts",
];
// Started by the mail worker as a separate process, from the file beside it.
const WATCHDOG_CHILD = "src/lib/notifications/mail-dispatch-hard-watchdog-child.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.resolve(process.argv[2] ?? path.join(root, "dist", "workers"));

await mkdir(output, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: WORKERS,
  outdir: output,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  // Installed packages stay outside: the image already has them.
  packages: "external",
  platform: "node",
  target: "node22",
  format: "esm",
  // Error reports keep naming the source file and line.
  sourcemap: "linked",
  sourcesContent: false,
  logLevel: "warning",
});
await copyFile(path.join(root, WATCHDOG_CHILD), path.join(output, path.basename(WATCHDOG_CHILD)));
