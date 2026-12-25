import { notFound, redirect } from "next/navigation";

import { DsaLanguageRequired, LessonWorkspace } from "@/components/lesson/lesson-workspace";
import { listPublishedCourseStages } from "@/lib/curriculum-publication/runtime";
import {
  createContentRepository,
  toLearnerAssessmentBank,
  toLearnerLessonPayload,
} from "@/lib/content";
import { requireAuth } from "@/lib/http/authz";
import { dsaRunnerLanguage } from "@/lib/learning-service/planner";
import { learningService } from "@/lib/learning-service/runtime";
import type { DsaLanguage } from "@/lib/learning-service/types";
import { configuredRunnerPresentation } from "@/lib/runner/presentation";
import { isApplicationAuthRequired } from "@/lib/security/runtime-policy";

export default async function SkillPage({ params }: { params: Promise<{ courseId: string; skillId: string }> }) {
  const { courseId, skillId } = await params;
  const repository = createContentRepository();
  let decodedSkillId: string;
  try {
    decodedSkillId = decodeURIComponent(skillId);
  } catch {
    notFound();
  }
  const [course, location] = await Promise.all([
    repository.getCourse(courseId),
    repository.getSkillLocation(decodedSkillId),
  ]);
  if (!course || !location || location.course.id !== course.id) notFound();

  let selectedDsaLanguage: DsaLanguage | undefined;
  if (course.id === "dsa") {
    if (isApplicationAuthRequired()) {
      const authz = await requireAuth();
      if (!authz.session) redirect("/login");
      selectedDsaLanguage = await learningService.getDsaImplementationLanguage(authz.session.user.id) ?? undefined;
      if (!selectedDsaLanguage) return <DsaLanguageRequired />;
    } else {
      // The unauthenticated catalog preview is the only place with a fixed DSA language.
      selectedDsaLanguage = "C++";
    }
  }

  const [authoredEntry, authoredBanks, publishedStages] = await Promise.all([
    repository.getAuthoredLesson(location.skill.id),
    repository.listAssessmentBanks({ skillId: location.skill.id }),
    listPublishedCourseStages().catch(() => new Map<string, "beta" | "verified">()),
  ]);
  // The generated lesson is only a fallback: with an authored one it is neither
  // compiled nor sent to the browser.
  const lesson = authoredEntry
    ? { authoredLesson: toLearnerLessonPayload(authoredEntry, { allowUnpublishedPreview: true }) }
    : { blueprint: await repository.compileLessonBlueprint(location.skill.id, { selectedLanguage: selectedDsaLanguage }) };
  const assessmentBank = authoredBanks[0]
    ? toLearnerAssessmentBank(authoredBanks[0], { allowUnpublishedPreview: true })
    : undefined;
  const allSkills = course.modules.flatMap((module) => module.skills);
  const index = allSkills.findIndex((skill) => skill.id === location.skill.id);
  const previous = allSkills[index - 1];
  const next = allSkills[index + 1];
  return <LessonWorkspace runnerLabel={configuredRunnerPresentation().runnerLabel} courseId={course.id} {...lesson} assessmentBank={assessmentBank} skill={location.skill} courseTitle={course.title} moduleTitle={location.module.title} dsaRunnerLanguage={selectedDsaLanguage ? dsaRunnerLanguage(selectedDsaLanguage) : undefined} previousHref={previous ? `/courses/${course.id}/skills/${encodeURIComponent(previous.id)}` : undefined} nextHref={next ? `/courses/${course.id}/skills/${encodeURIComponent(next.id)}` : undefined} publishedStage={publishedStages.get(course.id)} />;
}
