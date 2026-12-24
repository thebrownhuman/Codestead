import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

// Runs the four DSA parity kernels on inputs where they used to disagree or
// hang (#148, #149). Each language runs with a normal local toolchain; a
// language whose toolchain is missing is skipped. Set DSA_KERNEL_DOCKER_IMAGE
// to an image with bash, gcc, g++, javac and python3 to run all four there.

type Language = "c" | "cpp" | "java" | "python";
type KernelCase = readonly [task: number, stdin: string, expected: string];

const kernelRoot = path.resolve(process.cwd(), "scripts", "content-seeds", "dsa-parity-kernels");
const dockerImage = process.env.DSA_KERNEL_DOCKER_IMAGE;

const cases: readonly KernelCase[] = [
  // Linear probing (task 17): capacity below 1 or more keys than slots is -1, never a hang or a division by zero.
  [17, "5 3 1 6 11\n", "3"],
  [17, "3 3 1 4 7\n", "3"],
  [17, "4 2 -1 3\n", "1"],
  [17, "0 0\n", "-1"],
  [17, "0 2 1 2\n", "-1"],
  [17, "-3 1 4\n", "-1"],
  [17, "2 3 1 2 3\n", "-1"],
  // Resize (task 18): capacity below 1 is -1, never an endless doubling loop.
  [18, "4 4\n", "8"],
  [18, "1 0\n", "1"],
  [18, "0 3\n", "-1"],
  [18, "0 0\n", "-1"],
  [18, "-2 1\n", "-1"],
  // Fibonacci (tasks 26 and 50) up to the stated bound of 90, inside the time limit in every language.
  [26, "50\n", "12586269025"],
  [26, "90\n", "2880067194370816120"],
  [50, "90\n", "2880067194370816120"],
  // Leading digits (task 31): a decimal text prefix, so prefix 0 and negative values agree.
  [31, "4 12 123 129 45 1200\n", "3"],
  [31, "3 0 0 5 10\n", "1"],
  [31, "3 -1 -12 5 -1\n", "2"],
  [31, "2 1 -1 10\n", "1"],
  // Subset sum (task 49) and coin change (task 51) up to the stated target bound of 10000.
  [49, "2 3000 1000 2000\n", "1"],
  [49, "1 10000 9999\n", "0"],
  [49, "2 0 4 5\n", "1"],
  [49, "1 -1 1\n", "0"],
  [51, "1 3000 1000\n", "3"],
  [51, "1 10000 1\n", "10000"],
  [51, "2 0 3 4\n", "0"],
  [51, "1 -1 1\n", "-1"],
];

const commands: Readonly<Record<Language, { file: string; compile?: string; run: string; tools: readonly string[] }>> = {
  c: { file: "main.c", compile: "gcc -std=c2x -O2 -o prog main.c", run: "./prog", tools: ["gcc"] },
  cpp: { file: "main.cpp", compile: "g++ -std=c++20 -O2 -o prog main.cpp", run: "./prog", tools: ["g++"] },
  java: { file: "Main.java", compile: "javac Main.java", run: "java -Xss16m -cp . Main", tools: ["javac", "java"] },
  python: { file: "main.py", run: "python3 main.py", tools: ["python3"] },
};

function kernelSource(language: Language, task: number): string {
  const cKernel = readFileSync(path.join(kernelRoot, "c.txt"), "utf8");
  const source = language === "c"
    ? cKernel
    : language === "cpp"
      ? readFileSync(path.join(kernelRoot, "cpp.txt"), "utf8").replace("__C_KERNEL__", cKernel)
      : readFileSync(path.join(kernelRoot, `${language}.txt`), "utf8");
  return source.replaceAll("__TASK__", String(task));
}

function toolchainAvailable(language: Language): boolean {
  if (dockerImage) return true;
  return commands[language].tools.every((tool) => {
    const probe = spawnSync("bash", ["-c", `command -v ${tool} && ${tool} ${tool.startsWith("java") ? "-version" : "--version"}`], { stdio: "ignore" });
    return probe.status === 0;
  });
}

function runLanguage(language: Language): Map<string, string> {
  const work = mkdtempSync(path.join(os.tmpdir(), `dsa-kernels-${language}-`));
  try {
    const tasks = [...new Set(cases.map(([task]) => task))];
    const lines = ["set -u"];
    for (const task of tasks) {
      const dir = path.join(work, `task${task}`);
      mkdirSync(dir);
      writeFileSync(path.join(dir, commands[language].file), kernelSource(language, task));
      lines.push(`cd "$WORK/task${task}"`);
      if (commands[language].compile) lines.push(`${commands[language].compile} > compile.log 2>&1 || echo compile-failed > compile.status`);
      cases.forEach(([caseTask, stdin], index) => {
        if (caseTask !== task) return;
        writeFileSync(path.join(dir, `in${index}`), stdin);
        lines.push(`[ -f compile.status ] || timeout 5 ${commands[language].run} < in${index} > out${index} 2>/dev/null || true`);
      });
    }
    writeFileSync(path.join(work, "run.sh"), `${lines.join("\n")}\n`);
    const result = dockerImage
      ? spawnSync("docker", ["run", "--rm", "--network", "none", "-e", "WORK=/work", "-v", `${work}:/work`, "-w", "/work", dockerImage, "bash", "/work/run.sh"], { encoding: "utf8", timeout: 240_000 })
      : spawnSync("bash", [path.join(work, "run.sh")], { encoding: "utf8", timeout: 240_000, env: { ...process.env, WORK: work } });
    if (result.status !== 0) throw new Error(`${language} kernel run failed: ${result.stderr}`);
    const outputs = new Map<string, string>();
    cases.forEach(([task], index) => {
      const dir = path.join(work, `task${task}`);
      if (existsSync(path.join(dir, "compile.status"))) {
        outputs.set(String(index), `compile failed: ${readFileSync(path.join(dir, "compile.log"), "utf8").slice(0, 400)}`);
        return;
      }
      const file = path.join(dir, `out${index}`);
      outputs.set(String(index), existsSync(file) ? readFileSync(file, "utf8").trim() : "<no output>");
    });
    return outputs;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

describe("DSA parity kernels agree on bound and edge inputs", () => {
  for (const language of ["c", "cpp", "java", "python"] as const) {
    it.skipIf(!toolchainAvailable(language))(`${language} kernel`, () => {
      const outputs = runLanguage(language);
      const actual = cases.map(([task, stdin], index) => `${task} ${stdin.trim()} => ${outputs.get(String(index))}`);
      const expected = cases.map(([task, stdin, output]) => `${task} ${stdin.trim()} => ${output}`);
      expect(actual).toEqual(expected);
    }, 300_000);
  }
});
