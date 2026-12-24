// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "playwright";

import type { CodeAssessmentItem } from "../../src/lib/content";
import { WEB_BROWSER_TASKS, type BrowserVerificationCase, type WebCourseId } from "../content-seeds/web-executable-tranche";
import { executeBrowser, type BundledReactArtifact } from "../verify-web-executable-tranche";

// Runs the six grading checks fixed in review item #147 in real Chromium. Each
// reference must pass, and each plausible wrong answer must fail the same case.
// Wrong answers run with axe off, so the failure comes from the assertion itself.
// Opt in with WEB_BROWSER_LIVE=1 (needs the Playwright Chromium build).
const live = process.env.WEB_BROWSER_LIVE === "1";

type SkillId = keyof typeof WEB_BROWSER_TASKS;

function mutate(source: string, from: string, to: string): string {
  expect(source).toContain(from);
  return source.replace(from, to);
}

function mutatePortfolioChecks(source: string, from: string, to: string): string {
  const artifact = JSON.parse(source) as { files: Record<string, string> };
  artifact.files["src/portfolio.checks.tsx"] = mutate(artifact.files["src/portfolio.checks.tsx"]!, from, to);
  return JSON.stringify(artifact, null, 2);
}

interface Scenario {
  readonly skillId: SkillId;
  readonly visibility: "visible" | "hidden";
  readonly wrong: readonly { readonly name: string; readonly source: (reference: string) => string }[];
}

const scenarios: readonly Scenario[] = [
  {
    skillId: "html.document.comments-entities",
    visibility: "hidden",
    wrong: [
      { name: "maintainer note moved out of a comment", source: (ref) => mutate(ref, "<!-- Maintainer note: public source, never a secret. -->", "<p hidden>Maintainer note: public source, never a secret.</p>") },
      { name: "commented-out secret left in the source", source: (ref) => mutate(ref, "<!-- Maintainer note: public source, never a secret. -->", "<!-- Maintainer note: api_key = sk_live_123 -->") },
    ],
  },
  {
    skillId: "css.cascade.rules",
    visibility: "hidden",
    wrong: [
      { name: "final rule block left unclosed", source: (ref) => ref.replace(/\}\s*$/, "") },
    ],
  },
  {
    skillId: "css.color.contrast",
    visibility: "hidden",
    wrong: [
      { name: "low-contrast button text", source: (ref) => mutate(ref, ".action { color: white;", ".action { color: rgb(90 120 200);") },
      { name: "low-contrast body copy", source: (ref) => mutate(ref, "color: rgb(25 25 30);", "color: rgb(170 170 170);") },
    ],
  },
  {
    skillId: "react.effects.cleanup",
    visibility: "visible",
    wrong: [
      { name: "effect without cleanup", source: (ref) => mutate(ref, ";return()=>window.removeEventListener(\"course-refresh\",handle)}", "}") },
      { name: "listener never subscribed", source: (ref) => mutate(ref, "window.addEventListener(\"course-refresh\",handle);", "") },
    ],
  },
  {
    skillId: "react.robustness.semantics",
    visibility: "hidden",
    wrong: [
      { name: "focus outline removed from the buttons", source: (ref) => mutate(ref, "<button onClick={()=>setCount", "<button style={{outline:\"none\"}} onClick={()=>setCount") },
    ],
  },
  {
    skillId: "react.testing.queries",
    visibility: "hidden",
    wrong: [
      { name: "suite leaves its last render mounted", source: (ref) => mutatePortfolioChecks(ref, "  cleanup();\n  return checks;", "  return checks;") },
    ],
  },
];

function itemFor(skillId: SkillId, referenceSolution: string): CodeAssessmentItem {
  return {
    id: `${skillId}.live-check`,
    skillId,
    runtime: { engine: "browser-verifier", language: skillId.split(".")[0] as WebCourseId },
    answer: { referenceSolution },
  } as unknown as CodeAssessmentItem;
}

describe.skipIf(!live)("web grading checks in Chromium (#147)", () => {
  let browser: Browser;
  const bundles = new Map<string, BundledReactArtifact>();

  beforeAll(async () => {
    const { chromium } = await import("playwright");
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  for (const scenario of scenarios) {
    const task = WEB_BROWSER_TASKS[scenario.skillId];
    const testCase = task[scenario.visibility] as BrowserVerificationCase;

    it(`${scenario.skillId} ${scenario.visibility}: reference passes`, async () => {
      const result = await executeBrowser({ browser, item: itemFor(scenario.skillId, task.referenceSolution), testCase, reactBundles: bundles });
      expect(result.stdout).toBe("pass\n");
    }, 30_000);

    for (const wrong of scenario.wrong) {
      it(`${scenario.skillId} ${scenario.visibility}: fails for ${wrong.name}`, async () => {
        const source = wrong.source(task.referenceSolution);
        expect(source).not.toBe(task.referenceSolution);
        await expect(executeBrowser({
          browser,
          item: itemFor(scenario.skillId, source),
          testCase: { ...testCase, axe: false },
          reactBundles: bundles,
        })).rejects.toThrow(testCase.assertions[0]!.description);
      }, 30_000);
    }
  }
});
