import { CourseCatalog } from "@/components/courses/course-catalog";
import { createContentRepository } from "@/lib/content";
import { listPublishedCourseStages } from "@/lib/curriculum-publication/runtime";

export default async function CoursesPage() {
  const [courses, publishedStages] = await Promise.all([
    createContentRepository().listCourses({ status: ["beta", "verified"] }),
    listPublishedCourseStages().catch(() => new Map<string, "beta" | "verified">()),
  ]);
  return (
    <CourseCatalog
      courses={courses.map((course) => ({
        id: course.id,
        title: course.title,
        summary: course.summary,
        status: publishedStages.get(course.id) ?? course.status,
        level: course.audience.level,
        modules: course.modules.length,
        skills: course.coverage_summary.total_skills,
      }))}
    />
  );
}
