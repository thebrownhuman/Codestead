import path from "node:path";

import { describe, expect, it } from "vitest";

import { buildEquivalentExamForm } from "@/app/api/exams/_lib/blueprint";
import {
  WEB_BROWSER_TASKS,
  WEB_NEW_NODE_TASKS,
  WEB_NON_CODE_FACETS,
  WEB_RETAINED_NODE_SKILLS,
} from "../../../../scripts/content-seeds/web-executable-tranche";
import type { AssessmentBank, CodeAssessmentItem } from "../authored-types";
import { ContentRepository } from "../repository";

const contentRoot = path.resolve(process.cwd(), "content");
const webCourseIds = ["html", "css", "javascript", "react"] as const;

describe("web executable tranche structure", () => {
  it("classifies every declared web skill exactly once", async () => {
    const repository = new ContentRepository({ contentRoot });
    const courses = await Promise.all(webCourseIds.map((courseId) => repository.getCourse(courseId)));
    const declared = courses.flatMap((course) => course!.modules.flatMap((courseModule) =>
      courseModule.skills.map((skill) => skill.id),
    )).sort();
    const classified = [
      ...Object.keys(WEB_BROWSER_TASKS),
      ...Object.keys(WEB_NEW_NODE_TASKS),
      ...WEB_RETAINED_NODE_SKILLS,
      ...Object.keys(WEB_NON_CODE_FACETS),
    ];

    expect(declared).toHaveLength(144);
    expect(classified).toHaveLength(144);
    expect(new Set(classified).size).toBe(144);
    expect([...classified].sort()).toEqual(declared);
    expect(Object.keys(WEB_BROWSER_TASKS)).toHaveLength(104);
    expect(Object.keys(WEB_NEW_NODE_TASKS)).toHaveLength(15);
    expect(WEB_RETAINED_NODE_SKILLS).toHaveLength(6);
    expect(Object.keys(WEB_NON_CODE_FACETS)).toHaveLength(19);
  });

  it("keeps all executable items draft, critical, visible/hidden, and runtime-pinned", async () => {
    const repository = new ContentRepository({ contentRoot });
    const authored = await repository.getAuthoredContentSet();
    const webBanks = authored.assessmentBanks.filter((bank) =>
      webCourseIds.includes(bank.courseId as typeof webCourseIds[number]),
    );
    const items = webBanks.flatMap((bank) => bank.items)
      .filter((item): item is CodeAssessmentItem => item.kind === "code");
    const javascriptDigests = new Set(items
      .filter((item) => item.runtime.engine === "isolated-runner")
      .map((item) => item.runtime.imageDigest));
    expect(javascriptDigests.size).toBe(1);
    const javascriptDigest = [...javascriptDigests][0];
    expect(javascriptDigest).toMatch(/^sha256:[a-f0-9]{64}$/);

    expect(items).toHaveLength(125);
    for (const bank of webBanks) {
      expect(bank.publication).toMatchObject({ stage: "draft", aiAssisted: true, reviewer: null });
      expect(bank.items.every((item) => item.examEligibility.eligible === false)).toBe(true);
    }
    for (const item of items) {
      expect(item.tests.some((test) => test.visibility === "visible")).toBe(true);
      expect(item.tests.some((test) => test.visibility === "hidden")).toBe(true);
      expect(item.tests.every((test) => test.critical)).toBe(true);
      if (item.runtime.engine === "isolated-runner") {
        expect(item.runtime).toMatchObject({
          language: "javascript",
          version: "Node.js 22.23.1 (ECMAScript 2025)",
          imageDigest: javascriptDigest,
        });
      } else {
        expect(item.runtime.browser).toEqual({
          name: "chromium",
          revision: "1228",
          version: "149.0.7827.55",
          playwrightVersion: "1.61.1",
        });
        for (const test of item.tests) {
          const contract = JSON.parse(test.stdin) as { assertions?: unknown[] };
          expect(contract.assertions?.length).toBeGreaterThan(0);
          expect(test.expectedStdout).toBe("pass\n");
          expect(test.comparison).toBe("exact");
        }
      }
    }

    const portfolioItem = items.find((item) => item.skillId === "react.project.spa")!;
    const project = JSON.parse(portfolioItem.answer.referenceSolution) as {
      format: string;
      entrypoints: { app: string; test: string };
      files: Record<string, string>;
    };
    expect(project.format).toBe("browser-project-v1");
    expect(project.entrypoints).toEqual({ app: "src/main.tsx", test: "src/portfolio.browser.tsx" });
    expect(Object.keys(project.files).sort()).toEqual([
      "index.html", "package.json", "src/App.tsx", "src/data.ts", "src/main.tsx",
      "src/portfolio.browser.tsx", "src/portfolio.checks.tsx", "src/portfolio.test.tsx", "src/styles.css",
      "tsconfig.json", "vitest.config.ts",
    ]);
    expect(project.files["src/App.tsx"]).toContain('from "react-router"');
    expect(project.files["src/portfolio.checks.tsx"]).toContain('from "@testing-library/react"');
    expect(project.files["src/portfolio.checks.tsx"]).toContain('from "@testing-library/user-event"');
  });

  it("gives the portfolio template a real vitest suite and a separate browser-harness entry", () => {
    const project = JSON.parse(WEB_BROWSER_TASKS["react.project.spa"]!.referenceSolution) as {
      files: Record<string, string>;
    };
    const manifest = JSON.parse(project.files["package.json"]!) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(manifest.scripts.test).toBe("vitest run");
    expect(manifest.devDependencies.jsdom).toBe("30.1.3");
    // vitest 4.1 crashes `npm install` in npm 10, the npm that Node 22 ships.
    expect(manifest.devDependencies.vitest).toBe("5.1.2");
    expect(project.files["vitest.config.ts"]).toMatch(/environment: "jsdom"/);
    // npm test: vitest needs at least one test() or it() in the file, or it reports "No test suite found".
    const vitestFile = project.files["src/portfolio.test.tsx"]!;
    expect(vitestFile).toContain('from "vitest"');
    expect(vitestFile).toMatch(/\bit\(/);
    expect(vitestFile).toContain("runPortfolioChecks");
    // The custom browser harness bundles its own entry, which must not import vitest.
    const browserEntry = project.files["src/portfolio.browser.tsx"]!;
    expect(browserEntry).not.toContain("vitest");
    expect(browserEntry).toContain("__testResults");
    expect(browserEntry).toContain("runPortfolioChecks");
    expect(project.files["src/portfolio.checks.tsx"]).toContain("export async function runPortfolioChecks");
  });

  it("keeps the shared portfolio project free of a real person's name", () => {
    const portfolioSkills = Object.entries(WEB_BROWSER_TASKS)
      .filter(([, spec]) => spec.referenceSolution.includes('"browser-project-v1"'));
    expect(portfolioSkills.map(([skillId]) => skillId).sort()).toEqual([
      "react.project.spa", "react.routing.focus", "react.routing.params", "react.routing.routes",
      "react.testing.async", "react.testing.queries", "react.testing.routes",
    ]);
    for (const [, spec] of portfolioSkills) {
      const project = JSON.parse(spec.referenceSolution) as { files: Record<string, string> };
      expect(project.files["src/App.tsx"]).toContain('<h2 id="welcome">My learning portfolio</h2>');
      expect(project.files["src/App.tsx"]).not.toMatch(/<h2 id="welcome">[^<]*'s learning portfolio/);
    }
  });

  it("has no browser assertion that is constant or only runs a side effect", () => {
    // Review item #147: "true" and "(sideEffect(),true)" passed for any answer.
    // scripts/lib/web-grading-checks.live.test.ts proves the replacements fail wrong answers.
    const constant: string[] = [];
    for (const [skillId, task] of Object.entries(WEB_BROWSER_TASKS)) {
      for (const visibility of ["visible", "hidden"] as const) {
        for (const check of task[visibility].assertions) {
          const expression = check.expression.trim();
          if (/^(?:true|false|\d+|(['"]).*\1)$/.test(expression) || /,\s*true\s*\)$/.test(expression)) {
            constant.push(`${skillId} ${visibility}: ${check.description}`);
          }
        }
      }
    }
    expect(constant).toEqual([]);
  });

  it("fails closed if an authoring-only browser item is forced into an official exam", async () => {
    const repository = new ContentRepository({ contentRoot });
    const course = (await repository.getCourse("html"))!;
    const courseModule = course.modules[0]!;
    const bank = (await repository.listAssessmentBanks({ moduleId: courseModule.id }))
      .find((candidate) => candidate.items.some((item) => item.kind === "code"))!;
    const browserItem = bank.items.find((item): item is CodeAssessmentItem => item.kind === "code")!;
    const forced = {
      ...bank,
      publication: {
        ...bank.publication,
        stage: "approved" as const,
        reviewer: {
          id: "negative-test-reviewer",
          displayName: "Negative test reviewer",
          kind: "human" as const,
          reviewedAt: "2026-07-12T00:00:00.000Z",
          reviewVersion: "0.1.0",
        },
      },
      items: bank.items.map((item) => item.id === browserItem.id
        ? { ...item, examEligibility: { eligible: true, rationale: "Deliberate negative test: this item must be rejected by official exam construction." } }
        : item),
    } as AssessmentBank;

    expect(() => buildEquivalentExamForm({
      course,
      module: courseModule,
      catalogVersion: "negative-test",
      seed: "browser-item-must-fail-closed",
      assessmentBanks: [forced],
    })).toThrow(/authoring-only browser item/i);
  });
});
