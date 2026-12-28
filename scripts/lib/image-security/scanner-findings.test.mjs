import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { describeTrivyFindings } from "./scanner-findings.mjs";

const finding = (id, severity, overrides = {}) => ({
  VulnerabilityID: id,
  Severity: severity,
  PkgName: "stdlib",
  InstalledVersion: "v1.23.12",
  ...overrides,
});

test("findings are grouped by file and package, worst first", () => {
  const report = JSON.stringify({
    Results: [
      { Target: "alpine 3.23", Type: "alpine" },
      {
        Target: "app/node_modules/drizzle-kit/bin/esbuild",
        Vulnerabilities: [
          ...["1", "2", "3", "4", "5"].map((n) => finding(`CVE-2026-000${n}`, "HIGH")),
          finding("CVE-2025-68121", "CRITICAL"),
          finding("CVE-2026-0009", "HIGH", { PkgName: "golang.org/x/net", InstalledVersion: "v0.1.0" }),
        ],
      },
    ],
  });

  assert.equal(describeTrivyFindings(report), [
    "app/node_modules/drizzle-kit/bin/esbuild: stdlib v1.23.12, 1 critical, 5 high (CVE-2025-68121, CVE-2026-0001, CVE-2026-0002, and 3 more)",
    "app/node_modules/drizzle-kit/bin/esbuild: golang.org/x/net v0.1.0, 1 high (CVE-2026-0009)",
  ].join("\n"));
});

test("a report without findings, or an unreadable one, gives no text", () => {
  for (const text of [undefined, "", "{broken", "null", "[]", "{}", '{"Results":{}}', '{"Results":[null,{"Vulnerabilities":{}}]}']) {
    assert.equal(describeTrivyFindings(text), "", String(text));
  }
});

test("both image managers put the findings in the scan error", () => {
  for (const file of [
    "../../app-images/manage-application-images.mjs",
    "../../../services/runner/runtime/manage-images.mjs",
  ]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(source, /function runScannerStep[\s\S]{0,900}describeTrivyFindings\(/, file);
  }
});
