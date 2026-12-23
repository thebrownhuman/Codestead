import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const script = join(root, "scripts/ci/install-playwright-deps.sh");
const azureMirror = "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n";

// `install` is the body of the fake Playwright CLI; $CALLS counts its runs.
function run(t, { install, browsers = ["chromium"] }) {
  const directory = mkdtempSync(join(tmpdir(), "playwright-deps-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  const write = (name, body) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const calls = join(directory, "calls");
  const mirrors = join(directory, "mirrors.txt");
  writeFileSync(calls, "");
  writeFileSync(mirrors, azureMirror);
  write("sudo", 'exec "$@"');
  write("dpkg", 'echo "dpkg $*" >> "$CALLS"');
  write("node", `echo "node $*" >> "$CALLS"\nruns="$(grep -c '^node' "$CALLS")"\n${install}`);
  const result = spawnSync("bash", [script, ...browsers], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      CALLS: calls,
      APT_MIRROR_LIST: mirrors,
      PLAYWRIGHT_DEPS_ATTEMPT_SECONDS: "2",
    },
  });
  return {
    status: result.status,
    calls: readFileSync(calls, "utf8").trim().split("\n").filter(Boolean),
    mirrors: readFileSync(mirrors, "utf8"),
  };
}

test("one good attempt installs the requested browsers and keeps the mirror", (t) => {
  const result = run(t, { install: "exit 0", browsers: ["chromium", "firefox"] });
  assert.equal(result.status, 0);
  assert.deepEqual(result.calls, ["node node_modules/playwright/cli.js install-deps chromium firefox"]);
  assert.equal(result.mirrors, azureMirror);
});

test("a stalled mirror is cut off and the retry uses the primary archive", (t) => {
  const result = run(t, { install: '(( runs > 1 )) || sleep 30' });
  assert.equal(result.status, 0);
  assert.equal(result.calls.filter((call) => call.startsWith("node")).length, 2);
  assert.ok(result.calls.includes("dpkg --configure -a"));
  assert.equal(result.mirrors, azureMirror.replace("azure.archive", "archive"));
});

test("three failed attempts fail the step", (t) => {
  const result = run(t, { install: "exit 100" });
  assert.equal(result.status, 1);
  assert.equal(result.calls.filter((call) => call.startsWith("node")).length, 3);
});

test("a browser name is required", () => {
  assert.equal(spawnSync("bash", [script]).status, 64);
});
