import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SOURCE_ROOT = path.resolve(__dirname, "../../../..", "src");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(target);
    return /\.tsx?$/u.test(entry.name) ? [target] : [];
  });
}

/** The text that follows the closing bracket of each `writeAuditEvent(...)` call. */
function callTails(source: string) {
  return [...source.matchAll(/(?<![\w.])writeAuditEvent\(/gu)].map((match) => {
    let index = match.index + match[0].length;
    for (let depth = 1; depth > 0 && index < source.length; index += 1) {
      if (source[index] === "(") depth += 1;
      else if (source[index] === ")") depth -= 1;
    }
    return { line: source.slice(0, match.index).split("\n").length, tail: source.slice(index) };
  });
}

describe("audit write failures", () => {
  it("are never swallowed without a log line", () => {
    const silent = sourceFiles(SOURCE_ROOT).flatMap((file) => callTails(readFileSync(file, "utf8"))
      // A handler with a body may log by itself; one that only returns a value cannot.
      .filter(({ tail }) => /^\s*(?:\.then\([^\n]*?\)\s*)?\.catch\(\(\w*\) => [^{\s]/u.test(tail))
      .map(({ line }) => `${path.relative(SOURCE_ROOT, file).replaceAll("\\", "/")}:${line}`));

    // Use writeAuditEventSafely: it logs the action whose audit entry is missing.
    expect(silent).toEqual([]);
  });
});
