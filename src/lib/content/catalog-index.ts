import { createContentRepository } from "@/lib/content";

/** What the search box needs of a course: ids for the links, titles to match. */
export interface CatalogCourse {
  readonly id: string;
  readonly title: string;
  readonly skills: readonly { readonly id: string; readonly title: string }[];
}

export async function loadCatalogIndex(): Promise<CatalogCourse[]> {
  const courses = await createContentRepository().listCourses({ status: ["beta", "verified"] });
  return courses.map((course) => ({
    id: course.id,
    title: course.title,
    skills: course.modules.flatMap((module) => module.skills.map((skill) => ({ id: skill.id, title: skill.title }))),
  }));
}
