import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildInputPaths, prepareDownloads, validateDownload } from "./prepare.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
test("reject traversal, missing hashes, non-HTTPS and duplicate downloads before fetching", async () => {
  const good = { name: "sources/ok.tar.gz", sha256: "a".repeat(64), url: "https://example.com/file" };
  for (const bad of [{ ...good, name: "sources/.." }, { ...good, name: "sources/../../file" },
    { ...good, sha256: "" }, { ...good, url: "http://example.com/file" }]) assert.throws(() => validateDownload(bad));
  await assert.rejects(prepareDownloads([good, good], "unused", () => { throw new Error("unexpected fetch"); }), /Duplicate/);
});
test("only verified downloads reach the cache; corrupt cache is replaced", async () => {
  const target = await mkdtemp(path.join(os.tmpdir(), "piston-download-test-"));
  try {
    const record = { name: "sources/test.tar.gz", sha256: sha256("verified"), url: "https://example.com/file" };
    await assert.rejects(prepareDownloads([record], target, async () => new Response("wrong")), /SHA-256 mismatch/);
    await assert.rejects(readFile(path.join(target, record.name)), { code: "ENOENT" });
    await mkdir(path.join(target, "sources"));
    await writeFile(path.join(target, record.name), "corrupt");
    await prepareDownloads([record], target, async () => new Response("verified"));
    assert.equal(await readFile(path.join(target, record.name), "utf8"), "verified");
    await prepareDownloads([record], target, () => { throw new Error("verified cache must not fetch"); });
  } finally {
    assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
    assert.ok(path.basename(target).startsWith("piston-download-test-"));
    await rm(target, { recursive: true, force: true });
  }
});
test("offline npm lock and Debian snapshot archives are all SHA-256 locked", async () => {
  const lock = JSON.parse(await readFile(new URL("./image-inputs.lock.json", import.meta.url)));
  const npm = JSON.parse(await readFile(new URL("./api-package-lock.json", import.meta.url)));
  const sums = await readFile(new URL("./downloads.sha256", import.meta.url), "utf8");
  for (const record of lock.downloads) {
    validateDownload(record);
    assert.ok(sums.includes(`${record.sha256}  ${record.name}\n`));
    if (record.name.startsWith("debs/")) assert.ok(record.url.includes(`/archive/`) && record.url.includes(`/${lock.debianSnapshot}/`));
  }
  for (const [key, pkg] of Object.entries(npm.packages)) {
    if (!key) continue;
    assert.ok(pkg.resolved?.startsWith("file:/downloads/npm/"), key);
    assert.ok(lock.downloads.some((record) => `file:/downloads/${record.name}` === pkg.resolved), key);
    assert.ok(pkg.integrity?.startsWith("sha512-"), key);
  }
});

test("PR4b handoff matches the committed build and validation inputs", async () => {
  const handoff = JSON.parse(await readFile(new URL("./pr4b-runtime-handoff.json", import.meta.url)));
  const lock = JSON.parse(await readFile(new URL("./image-inputs.lock.json", import.meta.url)));
  assert.deepEqual(handoff.runtimeLabels, lock.runtimes);
  assert.match(handoff.imageReference, /@sha256:[a-f0-9]{64}$/);
  assert.match(handoff.imageConfigDigest, /^sha256:[a-f0-9]{64}$/);
  assert.notEqual(handoff.imageReference.split("@")[1], handoff.imageConfigDigest);
  assert.deepEqual(Object.keys(handoff.buildInputSha256), buildInputPaths);
  assert.deepEqual(Object.keys(handoff.testInputSha256), ["src/lib/runner/client.ts", "src/lib/runner/piston-client.ts",
    "src/lib/runner/__tests__/piston-client.integration.test.ts", "infra/piston/test-image.mjs"]);
  for (const [file, hash] of Object.entries(handoff.buildInputSha256)) {
    assert.equal(sha256(await readFile(new URL(`./${file}`, import.meta.url))), hash, file);
  }
  for (const [file, hash] of Object.entries(handoff.testInputSha256)) {
    assert.equal(sha256(await readFile(file)), hash, file);
  }
  assert.equal(handoff.validation.passed, true);
  assert.equal(handoff.validation.liveTests, 20);
});

test("the build is pinned to a reproducible epoch, timestamp rewrite and offline network", async () => {
  const { buildArgs, sourceDateEpoch } = await import("./build.mjs");
  const lock = JSON.parse(await readFile(new URL("./image-inputs.lock.json", import.meta.url)));
  assert.equal(sourceDateEpoch(lock), Date.UTC(2026, 9, 1) / 1000);
  assert.throws(() => sourceDateEpoch({ ...lock, sourceDateEpoch: lock.sourceDateEpoch + 1 }), /snapshot/);
  assert.throws(() => sourceDateEpoch({ ...lock, sourceDateEpoch: undefined }), /snapshot/);
  const args = buildArgs({ epoch: 1790812800, tag: "t", archive: "/tmp/i.tar", metadataFile: "m.json", context: "ctx" });
  assert.ok(args.includes("--network=none") && args.includes("--provenance=false"));
  assert.ok(args.includes("SOURCE_DATE_EPOCH=1790812800"));
  assert.ok(args.includes("type=docker,name=t,dest=/tmp/i.tar,rewrite-timestamp=true"));
  assert.ok(!args.includes("--load"), "--load unpacks and conflicts with rewrite-timestamp");
});

test("isolate embeds the locked snapshot date, not the day of the build", async () => {
  // The isolate Makefile compiles `date +%Y-%m-%d` into the binary, so without an
  // override the image digest changes every UTC day.
  const dockerfile = await readFile(new URL("./Dockerfile", import.meta.url), "utf8");
  const buildStage = dockerfile.split(/^FROM /m)[1];
  assert.match(buildStage, /^ARG SOURCE_DATE_EPOCH\nRUN make .*BUILD_DATE="\$\(date -u -d "@\$\{SOURCE_DATE_EPOCH:\?\}" \+%F\)" install$/m);
});

test("AppCDS uses a deterministic static dump, never a dynamic archive", async () => {
  const script = await readFile(new URL("./build-cds.sh", import.meta.url), "utf8");
  assert.ok(!script.includes("ArchiveClassesAtExit"));
  assert.match(script, /-Xshare:dump -XX:SharedClassListFile=/);
  assert.match(script, /LC_ALL=C sort -u/);
});

test("CI builds twice and rejects differing digests; the exam pin is never a committed digest", async () => {
  const { verifyReproducible } = await import("./verify-digest.mjs");
  const digest = (c) => `sha256:${c.repeat(64)}`;
  const ok = { "containerimage.digest": digest("a"), "containerimage.config.digest": digest("b") };
  assert.equal(verifyReproducible(ok, { ...ok }), digest("a"));
  assert.throws(() => verifyReproducible(ok, { ...ok, "containerimage.digest": digest("c") }), /not reproducible/);
  assert.throws(() => verifyReproducible(ok, { ...ok, "containerimage.config.digest": digest("c") }), /not reproducible/);
  assert.throws(() => verifyReproducible({}, {}), /not reproducible/);
  const workflow = await readFile(new URL("../../.github/workflows/piston-image.yml", import.meta.url), "utf8");
  assert.ok(workflow.includes("node infra/piston/build.mjs codestead-piston:ci "));
  assert.ok(workflow.includes("node infra/piston/build.mjs --no-cache codestead-piston:ci "));
  assert.ok(workflow.includes("node infra/piston/verify-digest.mjs first-build-metadata.json infra/piston/build-metadata.json"));
  assert.ok(workflow.includes('.features["containerd-snapshotter"] = true'), "CI must build in the containerd store like the NUC");
  const { buildArgs } = await import("./build.mjs");
  assert.equal(buildArgs({ epoch: 1, tag: "t", archive: "a", metadataFile: "m", context: "c", noCache: true })[2], "--no-cache");
  const shipped = JSON.parse(await readFile(new URL("../../src/lib/exams/piston-runtime-pins.json", import.meta.url)));
  assert.equal(JSON.stringify(shipped).includes("imageReference"), false);
  const pins = JSON.parse(await readFile(new URL("./pr4b-publication-pins.json", import.meta.url)));
  assert.equal(pins.imageReference, undefined);
});

test("every build-context COPY fixes file modes so Windows and Linux contexts build the same image", async () => {
  const dockerfile = await readFile(new URL("./Dockerfile", import.meta.url), "utf8");
  const copies = dockerfile.split("\n").filter((line) => line.startsWith("COPY ") && !line.startsWith("COPY --from="));
  for (const line of copies) {
    if (line.startsWith("COPY .downloads/ ")) continue; // build stage only; archives are re-checked by sha256
    assert.match(line, /^COPY --chmod=0[45]{3} /, line);
  }
});

test("no COPY re-adds a path already copied from the build stage (its diff layer is not reproducible)", async () => {
  const dockerfile = await readFile(new URL("./Dockerfile", import.meta.url), "utf8");
  const sources = [...dockerfile.matchAll(/^COPY --from=build (\S+) /gm)].map((match) => match[1].replace(/\/$/, ""));
  for (const source of sources) {
    assert.ok(!sources.some((other) => other !== source && source.startsWith(`${other}/`)), source);
  }
});
