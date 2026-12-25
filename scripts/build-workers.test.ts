import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const source = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

const WORKERS = [
  "process-outbox",
  "process-rewards",
  "process-assessment-regrades",
  "process-exam-finalizations",
  "process-practice-runner-recoveries",
  "process-project-review-corrections",
  "process-file-erasures",
  "scan-uploads",
] as const;

describe("bundled production workers", () => {
  let output = "";

  beforeAll(() => {
    // Inside node_modules so the bundles resolve their external packages the
    // same way /app/dist/workers does in the image.
    const cache = join(ROOT, "node_modules", ".cache");
    mkdirSync(cache, { recursive: true });
    output = mkdtempSync(join(cache, "worker-bundles-"));
    const result = spawnSync(process.execPath, ["scripts/build-workers.mjs", output], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  }, 60_000);

  afterAll(() => {
    if (output) rmSync(output, { recursive: true, force: true });
  });

  it("writes one file per worker and the watchdog child the mail worker starts", () => {
    expect(readdirSync(output).filter((name) => name.endsWith(".mjs")).sort()).toEqual(
      [...WORKERS.map((name) => `${name}.mjs`), "mail-dispatch-hard-watchdog-child.mjs"].sort(),
    );
    const child = "mail-dispatch-hard-watchdog-child.mjs";
    expect(readFileSync(join(output, child), "utf8")).toBe(source(`src/lib/notifications/${child}`));
    expect(readFileSync(join(output, "process-outbox.mjs"), "utf8")).toContain(`"./${child}"`);
  });

  it.each(WORKERS)("%s needs only Node and packages the image installs", (name) => {
    const production = Object.keys(
      (JSON.parse(source("package.json")) as { dependencies: Record<string, string> }).dependencies,
    );
    const code = readFileSync(join(output, `${name}.mjs`), "utf8");
    const specifiers = [...code.matchAll(/^import\b[^"]*"([^"]+)";$|\bimport\("([^"]+)"\)/gmu)]
      .map((match) => match[1] ?? match[2]!);
    expect(specifiers).toContain("@sentry/node");
    for (const specifier of specifiers) {
      if (specifier.startsWith("node:") || builtinModules.includes(specifier)) continue;
      const parts = specifier.split("/");
      expect(production).toContain(specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
    }
  });

  it("keeps stack traces pointing at the source files without shipping the source again", () => {
    for (const name of WORKERS) {
      expect(readFileSync(join(output, `${name}.mjs`), "utf8")).toContain(`//# sourceMappingURL=${name}.mjs.map`);
      const map = JSON.parse(readFileSync(join(output, `${name}.mjs.map`), "utf8")) as {
        sources: string[];
        sourcesContent?: unknown;
      };
      expect(map.sources.some((path) => path.endsWith(`scripts/${name}.ts`))).toBe(true);
      expect(map.sourcesContent).toBeUndefined();
    }
  });

  it("loads every bundle in plain Node", { timeout: 60_000 }, () => {
    for (const name of WORKERS) {
      // Without configuration a worker must stop by itself. What matters here is
      // that it got that far: a broken bundle fails while Node links its imports.
      const result = spawnSync(process.execPath, [join(output, `${name}.mjs`), "--once"], {
        cwd: ROOT,
        encoding: "utf8",
        env: { NODE_ENV: "production", PATH: process.env.PATH ?? "", SYSTEMROOT: process.env.SYSTEMROOT ?? "" },
        timeout: 20_000,
      });
      expect(result.signal, name).toBeNull();
      expect(result.status, name).toBe(1);
      expect(result.stderr, name).not.toMatch(/ERR_MODULE_NOT_FOUND|SyntaxError|ERR_REQUIRE|is not defined|does not provide an export/u);
    }
  });
});

describe("worker images", () => {
  const dockerfile = source("Dockerfile");
  const stage = (from: string, name: string) =>
    dockerfile.split(`FROM ${from} AS ${name}\n`)[1]?.split(/\nFROM /u)[0] ?? "";

  it("builds the bundles from the full source, where the bundler is installed", () => {
    expect(stage("source", "worker-build")).toContain("RUN node scripts/build-workers.mjs");
  });

  it.each([
    ["final-base", "worker", "process-outbox", ["process-outbox", "process-rewards", "process-file-erasures"]],
    ["worker", "regrade-worker", "process-assessment-regrades", [
      "process-assessment-regrades",
      "process-exam-finalizations",
      "process-practice-runner-recoveries",
    ]],
    ["worker", "project-review-correction-worker", "process-project-review-corrections", ["process-project-review-corrections"]],
    ["worker", "scanner-worker", "scan-uploads", ["scan-uploads"]],
  ] as const)("%s/%s ships its own bundles and starts one on plain Node", (from, name, command, bundles) => {
    const block = stage(from, name);
    const shipped = [...block.matchAll(/\/app\/dist\/workers\/([a-z-]+)\.mjs(?=[ \n])/gu)].map((match) => match[1]!);
    expect(shipped.filter((entry) => entry !== "mail-dispatch-hard-watchdog-child").sort()).toEqual([...bundles].sort());
    for (const bundle of bundles) expect(block).toContain(`/app/dist/workers/${bundle}.mjs.map`);
    expect(block).toContain(`CMD ["node", "--enable-source-maps", "/app/dist/workers/${command}.mjs"]`);
  });

  it("ships the watchdog child next to the mail worker", () => {
    expect(stage("final-base", "worker")).toContain("/app/dist/workers/mail-dispatch-hard-watchdog-child.mjs");
  });

  it("starts every always-on worker from its bundle, never through a TypeScript loader", () => {
    const compose = source("compose.yaml");
    for (const name of ["process-rewards", "process-exam-finalizations", "process-practice-runner-recoveries", "process-file-erasures"]) {
      expect(compose).toContain(`command: ["node", "--enable-source-maps", "/app/dist/workers/${name}.mjs"]`);
    }
    for (const name of WORKERS) {
      expect(existsSync(resolve(ROOT, `scripts/${name}.ts`))).toBe(true);
      expect(compose).not.toContain(`${name}.ts`);
      expect(dockerfile).not.toContain(`scripts/${name}.ts`);
    }
  });
});
