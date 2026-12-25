import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const script = join(root, "scripts/ci/use-containerd-image-store.sh");
const containerdStatus = '[["driver-type","io.containerd.snapshotter.v1"]]';

// Fake sudo, systemctl and docker, so no real daemon is touched.
function run(t, { config, driverStatus = containerdStatus }) {
  const directory = mkdtempSync(join(tmpdir(), "containerd-store-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  const write = (name, body) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const calls = join(directory, "calls");
  const daemonConfig = join(directory, "docker", "daemon.json");
  writeFileSync(calls, "");
  if (config !== undefined) {
    mkdirSync(dirname(daemonConfig));
    writeFileSync(daemonConfig, config);
  }
  write("sudo", 'exec "$@"');
  write("systemctl", 'echo "systemctl $*" >> "$CALLS"');
  write("docker", '[[ "$1" == info ]] && echo "$DRIVER_STATUS" || echo "Docker 0.0.0"');
  const result = spawnSync("bash", [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      CALLS: calls,
      DOCKER_DAEMON_CONFIG: daemonConfig,
      DRIVER_STATUS: driverStatus,
    },
  });
  return {
    status: result.status,
    stderr: result.stderr,
    calls: readFileSync(calls, "utf8").trim().split("\n").filter(Boolean),
    config: existsSync(daemonConfig) ? readFileSync(daemonConfig, "utf8") : null,
  };
}

test("turns the store on and keeps the runner's other Docker settings", (t) => {
  const result = run(t, { config: '{"exec-opts":["a=b"],"features":{"buildkit":true}}' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.config), {
    "exec-opts": ["a=b"],
    features: { buildkit: true, "containerd-snapshotter": true },
  });
  assert.deepEqual(result.calls, ["systemctl restart docker"]);
});

test("writes a new file when the runner has none", (t) => {
  const result = run(t, {});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.config), { features: { "containerd-snapshotter": true } });
});

test("a malformed file is left alone and Docker is not restarted", (t) => {
  const result = run(t, { config: "{not json" });
  assert.notEqual(result.status, 0);
  assert.equal(result.config, "{not json");
  assert.deepEqual(result.calls, []);
});

test("fails when Docker still uses another image store", (t) => {
  const result = run(t, { config: "{}", driverStatus: '[["Backing Filesystem","extfs"]]' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Docker still reports/u);
});
