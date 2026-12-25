import { describe, expect, it, vi } from "vitest";

import { dynamicExecutionLines } from "../execution-analysis";
import { reviewPublicRepository } from "../reviewer";

// The largest file the reviewer accepts. The review runs on the web server's
// only thread, so one crafted file must never hold it for seconds.
const FILE = 256 * 1024;
const fill = (unit: string, before = "", after = "") =>
  before + unit.repeat(Math.floor((FILE - before.length - after.length) / unit.length)) + after;
const numbered = (line: (index: number) => string, before = "", after = "") => {
  const parts = [before];
  let length = before.length + after.length;
  for (let index = 1; ; index++) {
    const next = line(index);
    if ((length += next.length) > FILE) return parts.join("") + after;
    parts.push(next);
  }
};

const nestedOptions = (depth: number) =>
  `import {spawn} from "child_process";spawn("x",[],${"{shell:".repeat(depth)}true${"}".repeat(depth)});`;

function timed(path: string, source: string) {
  const started = performance.now();
  const lines = dynamicExecutionLines(path, source);
  return { lines, elapsed: performance.now() - started };
}

describe("static review of crafted files", () => {
  it.each([
    ["call per line", "a.js", fill("eval()\n")],
    ["call chain", "a.js", fill(".b()", "a")],
    ["member chain", "a.js", fill(".b", "a", "()")],
    ["alias chain", "a.js", numbered((i) => `const a${i}=a${i - 1};a${i}();`, "const a0=eval;")],
    ["reversed alias chain", "a.js", numbered((i) => `const a${i - 1}=a${i};`, "", "a0();")],
    ["doubling spreads", "a.js", numbered((i) => `const o${i}={...o${i - 1},...o${i - 1}};`, 'import {spawn} from "child_process";const o0={shell:false};', 'spawn("x",[],o9);spawn("x",[],o4000);')],
    ["cyclic doubling spreads", "a.js", numbered((i) => `var o${i}={...o${i - 1},...o${i - 1}};`, 'import {spawn} from "child_process";var o0={...o4000};', 'spawn("x",[],o4000);')],
    ["nested options", "a.js", nestedOptions(30_000)],
    ["open templates", "a.js", fill("`${")],
    ["open declarations", "a.js", fill("const a=b ")],
    ["open calls", "a.js", fill("const a=(")],
    ["open imports", "a.js", fill("import a ")],
    ["deep scopes", "a.js", fill("a()", "{".repeat(FILE / 2))],
    ["open parentheses", "a.js", fill("(")],
    ["closed parentheses", "a.js", "(".repeat(FILE / 2 - 2) + "a" + ")".repeat(FILE / 2 - 2) + "()"],
    ["Python call per line", "a.py", fill("eval(\n")],
    ["open Python subprocesses", "a.py", fill("subprocess(")],
    ["spaced Python subprocess", "a.py", fill(" ", "subprocess")],
    ["open Python string", "a.py", fill('\\"', '"')],
    ["open Python docstring", "a.py", fill('\\"""', '"""')],
    ["Java call per line", "a.java", fill("Runtime.getRuntime().exec(\n")],
    ["open Java string", "a.java", fill('\\"', '"')],
  ])("answers quickly for %s", (_name, path, source) => {
    expect(timed(path, source).elapsed).toBeLessThan(1_500);
  }, 20_000);

  it("still finds every call in a large ordinary file", () => {
    const { lines } = timed("a.js", 'const cp = require("child_process");\n' + "cp.exec(input);\n".repeat(5_000));
    expect(lines).toHaveLength(5_000);
    expect(lines?.at(-1)).toBe(5_001);
    expect(timed("a.py", "subprocess.run(a, shell=True)\n".repeat(5_000)).lines).toHaveLength(5_000);
    expect(timed("a.py", "subprocess.run(subprocess.run(a, shell=True), shell=True)").lines).toEqual([1]);
  });

  it("reads options through shared, repeated and cyclic spreads", () => {
    const spawn = (options: string) => dynamicExecutionLines("a.js", `import { spawn } from "child_process";\n${options}`);
    expect(spawn('const a={shell:true};const b={...a};spawn("x",[],b);\nspawn("x",[],{...a,...b});')).toEqual([2, 3]);
    expect(spawn('var a={...b,shell:true};var b={...a};\nspawn("x",[],a);\nspawn("x",[],b);')).toEqual([3, 4]);
    expect(spawn('var a={...b};var b={...a};\nspawn("x",[],a);')).toEqual([]);
  });

  it("does not lose its place after an apostrophe in JSX text", () => {
    expect(dynamicExecutionLines("a.tsx", "const a = <p>Don't</p>;\neval(input);")).toEqual([2]);
    expect(dynamicExecutionLines("a.py", "print('open)\nos.system(value)")).toEqual([2]);
    expect(dynamicExecutionLines("a.py", 'text = "one \\\r\n os.system(value)"')).toEqual([]);
  });

  it("says so when a file is too complex to check, and still reviews the rest", async () => {
    const files: Record<string, string> = {
      "deep.js": nestedOptions(30_000),
      "plain.js": "eval(input);",
      "catch.js": fill("catch("),
      "except.py": fill("except:#", "", "\u2028x"),
    };
    const names = Object.keys(files);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/repos/octo/repo")) return Response.json({ private: false, default_branch: "main" });
      if (url.includes("/commits/")) return Response.json({ sha: "a".repeat(40), commit: { tree: { sha: "b".repeat(40) } } });
      if (url.includes("/git/trees/")) return Response.json({ truncated: false, tree: names.map((path) => ({ path, type: "blob", size: Buffer.byteLength(files[path]!), sha: path })) });
      const source = files[url.split("/").at(-1)!]!;
      return Response.json({ content: Buffer.from(source).toString("base64"), encoding: "base64", size: Buffer.byteLength(source) });
    });
    const started = performance.now();
    const result = await reviewPublicRepository("https://github.com/octo/repo", fetchMock as typeof fetch);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(result.filesReviewed).toBe(4);
    expect(result.limitations).toContain("deep.js is too complex to check for dynamic code execution; its other checks ran.");
    expect(result.limitations?.filter((entry) => entry.includes("too complex"))).toHaveLength(1);
    expect(result.findings.filter((entry) => entry.ruleId === "security.dynamic-code-evaluation").map((entry) => entry.path)).toEqual(["plain.js"]);
  }, 20_000);

  it("keeps only as many findings as a review can show", async () => {
    const source = "HACK\n".repeat(50_000);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/repos/octo/repo")) return Response.json({ private: false, default_branch: "main" });
      if (url.includes("/commits/")) return Response.json({ sha: "a".repeat(40), commit: { tree: { sha: "b".repeat(40) } } });
      if (url.includes("/git/trees/")) return Response.json({ truncated: false, tree: ["a.js", "b.js"].map((path) => ({ path, type: "blob", size: source.length, sha: path })) });
      return Response.json({ content: Buffer.from(source).toString("base64"), encoding: "base64", size: source.length });
    });
    const result = await reviewPublicRepository("https://github.com/octo/repo", fetchMock as typeof fetch);
    expect(result.findings).toHaveLength(250);
    expect(result.qualityAssessment).toMatchObject({ findingsCapped: true, filesReviewed: 2 });
  });
});
