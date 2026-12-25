import { createHash } from "node:crypto";

import {
  parseAssessmentBank,
  parseCourseManifest,
  type AssessmentBank,
  type CourseManifest,
  type CourseModule,
} from "@/lib/content";
import { pool } from "@/lib/db/client";

import { aggregateArtifactHash, hashCurriculumValue } from "./hash";
import { artifactHumanReviewIssue, hasApprovedArtifactStage, type LatestArtifactReview } from "./review";

interface PublicationStateRow {
  readonly pointer_course_id: string;
  readonly version_course_id: string;
  readonly course_slug: string;
  readonly course_version_id: string;
  readonly course_version: string;
  readonly course_stage: string;
  readonly version_content_hash: string;
  readonly approved_by: string | null;
  readonly published_at: Date | null;
  readonly publication_event_exists: boolean;
  readonly release_evidence_exists: boolean;
  readonly artifact_key: string | null;
  readonly artifact_type: "course_manifest" | "authored_lesson" | "assessment_bank" | null;
  readonly skill_key: string | null;
  readonly content_hash: string | null;
  readonly publication_stage: string | null;
  readonly review_status: string | null;
  readonly latest_review: LatestArtifactReview | null;
}

interface RuntimeArtifactRow extends PublicationStateRow {
  readonly content: Record<string, unknown> | null;
}

export interface PublishedExamCourse {
  readonly courseVersionId: string;
  readonly course: CourseManifest;
  readonly assessmentBanks: readonly AssessmentBank[];
}

export interface PublishedExamModule extends PublishedExamCourse {
  readonly module: CourseModule;
}

/**
 * Raised when the current publication pointer resolves to content that no
 * longer reproduces its immutable publication record. Formal assessment must
 * fail closed rather than silently fall back to a draft filesystem bank.
 */
export class PublishedCurriculumRuntimeError extends Error {
  constructor(readonly code: string) {
    super("The current reviewed curriculum publication could not be verified.");
    this.name = "PublishedCurriculumRuntimeError";
  }
}

function invalid(code: string): never {
  throw new PublishedCurriculumRuntimeError(code);
}

function materializePublishedCourse(rows: readonly RuntimeArtifactRow[]): PublishedExamCourse {
  const first = rows[0];
  if (!first) invalid("PUBLICATION_EMPTY");
  if (
    first.pointer_course_id !== first.version_course_id ||
    !["beta", "verified"].includes(first.course_stage) ||
    first.approved_by === null ||
    first.published_at === null ||
    !first.publication_event_exists ||
    !first.release_evidence_exists ||
    rows.some((row) =>
      row.artifact_key === null ||
      row.artifact_type === null ||
      row.content === null ||
      row.content_hash === null
    )
  ) invalid("PUBLICATION_POINTER_INVALID");
  if (!rows.every((row) =>
    row.course_version_id === first.course_version_id &&
    row.course_stage === first.course_stage &&
    row.version_content_hash === first.version_content_hash
  )) invalid("PUBLICATION_VERSION_MIXED");
  if (!rows.every((row) =>
    artifactHumanReviewIssue(row, row.latest_review) === null &&
    hasApprovedArtifactStage(row, row.latest_review) &&
    hashCurriculumValue(row.content!) === row.content_hash
  )) invalid("PUBLICATION_ARTIFACT_UNVERIFIED");

  const aggregateHash = aggregateArtifactHash(rows.map((row) => ({
    artifactKey: row.artifact_key!,
    artifactType: row.artifact_type!,
    contentHash: row.content_hash!,
  })));
  if (aggregateHash !== first.version_content_hash) invalid("PUBLICATION_HASH_MISMATCH");

  const manifests = rows.filter((row) => row.artifact_type === "course_manifest");
  if (manifests.length !== 1) invalid("PUBLICATION_MANIFEST_CARDINALITY");
  let course: CourseManifest;
  try {
    course = parseCourseManifest(
      manifests[0]!.content!,
      `curriculum_artifact:${manifests[0]!.artifact_key}`,
    );
  } catch {
    invalid("PUBLICATION_MANIFEST_INVALID");
  }
  if (
    course.id !== first.course_slug ||
    course.version !== first.course_version ||
    !["beta", "verified"].includes(course.status)
  ) invalid("PUBLICATION_MANIFEST_IDENTITY_MISMATCH");

  const assessmentBanks: AssessmentBank[] = [];
  for (const row of rows.filter((candidate) => candidate.artifact_type === "assessment_bank")) {
    let bank: AssessmentBank;
    try {
      bank = parseAssessmentBank(row.content!, `curriculum_artifact:${row.artifact_key}`);
    } catch {
      invalid("PUBLICATION_BANK_INVALID");
    }
    if (
      bank.courseId !== course.id ||
      bank.courseVersion !== course.version ||
      row.skill_key !== bank.skillId ||
      bank.publication.stage !== "approved" ||
      bank.publication.reviewer?.kind !== "human" ||
      bank.items.some((item) => !item.examEligibility.eligible)
    ) invalid("PUBLICATION_BANK_UNREVIEWED");
    assessmentBanks.push(bank);
  }

  const promisedSkills = course.modules.flatMap((courseModule) =>
    courseModule.skills.map((skill) => skill.id)
  );
  if (promisedSkills.some((skillId) =>
    assessmentBanks.filter((bank) => bank.skillId === skillId).length !== 1
  )) invalid("PUBLICATION_BANK_COVERAGE_MISMATCH");

  return {
    courseVersionId: first.course_version_id,
    course,
    assessmentBanks,
  };
}

/**
 * Courses that passed every check, by version. All of a publication's content
 * is megabytes to read, hash and parse, while its state is a small query, so
 * the state is read every time and the content only when the state is new.
 *
 * The key covers everything the checks look at except the content itself, which
 * a database trigger keeps immutable and which the covered content hashes pin.
 * Failures are never kept. Kept courses are frozen, because requests share them.
 */
const verifiedPublications = new Map<string, { stateHash: string; publication: PublishedExamCourse }>();

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

function publicationStateHash(rows: readonly PublicationStateRow[]): string {
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

function artifactIdentity(row: { readonly course_version_id: string; readonly artifact_key: string | null }): string {
  return JSON.stringify([row.course_version_id, row.artifact_key]);
}

async function readArtifactContents(
  courseVersionIds: readonly string[],
): Promise<ReadonlyMap<string, Record<string, unknown>>> {
  if (courseVersionIds.length === 0) return new Map();
  const result = await pool.query<{
    course_version_id: string; artifact_key: string; content: Record<string, unknown>;
  }>(`
    select course_version_id, artifact_key, content
      from curriculum_artifact
     where course_version_id = any($1::uuid[])
  `, [courseVersionIds]);
  return new Map(result.rows.map((row) => [artifactIdentity(row), row.content]));
}

/** Returns only immutable, pointer-selected, independently reviewed courses. */
export async function listPublishedExamCourseAvailability(): Promise<readonly {
  courseVersionId: string; open: boolean; reason: string | null; publication?: PublishedExamCourse;
}[]> {
  const result = await pool.query<PublicationStateRow>(`
    select cpp.course_id as pointer_course_id,
           cv.course_id as version_course_id,
           c.slug as course_slug,
           cv.id as course_version_id,
           cv.version as course_version,
           cv.stage as course_stage,
           cv.content_hash as version_content_hash,
           cv.approved_by,
           cv.published_at,
           exists (
             select 1 from curriculum_publication_event cpe
              where cpe.course_version_id = cv.id
                and cpe.event in ('published_beta', 'promoted_verified')
           ) as publication_event_exists,
           exists (
             select 1 from curriculum_release_evidence cre
              where cre.course_version_id = cv.id
                and cre.content_hash = cv.content_hash
           ) as release_evidence_exists,
           ca.artifact_key,
           ca.artifact_type,
           ca.skill_key,
           ca.content_hash,
           ca.publication_stage,
           ca.review_status,
           to_jsonb(latest_review) as latest_review
      from curriculum_publication_pointer cpp
      join course c on c.id = cpp.course_id
      join course_version cv on cv.id = cpp.current_course_version_id
      left join curriculum_artifact ca on ca.course_version_id = cv.id
      left join lateral (
         select reviewer_kind, decision, content_hash, checklist, reviewed_item_ids
           from curriculum_review_event
          where artifact_id = ca.id
          order by resulting_version desc, id desc
          limit 1
      ) latest_review on true
     order by c.slug, ca.artifact_key
  `);
  const byVersion = new Map<string, PublicationStateRow[]>();
  for (const row of result.rows) {
    const rows = byVersion.get(row.course_version_id) ?? [];
    rows.push(row);
    byVersion.set(row.course_version_id, rows);
  }
  for (const courseVersionId of verifiedPublications.keys()) {
    if (!byVersion.has(courseVersionId)) verifiedPublications.delete(courseVersionId);
  }
  const versions = [...byVersion.values()].map((rows) => {
    const stateHash = publicationStateHash(rows);
    const known = verifiedPublications.get(rows[0]!.course_version_id);
    return { rows, stateHash, verified: known?.stateHash === stateHash ? known.publication : null };
  });
  const contents = await readArtifactContents(versions
    .filter(({ rows, verified }) => verified === null && rows[0]!.release_evidence_exists)
    .map(({ rows }) => rows[0]!.course_version_id));
  // Local development may publish unreviewed drafts as beta (see
  // unreviewedCurriculumWaived in ./gate). Such courses can never offer exams, so
  // leave them out of the exam catalog instead of failing every learner page.
  // Single-owner mode publishes without release evidence (gate.ts
  // OWNER_MODE_WARNING_CODES); exams still require it, in every environment.
  const availability: { courseVersionId: string; open: boolean; reason: string | null; publication?: PublishedExamCourse }[] = [];
  for (const { rows, stateHash, verified } of versions) {
    const courseVersionId = rows[0]!.course_version_id;
    if (!rows[0]!.release_evidence_exists) {
      availability.push({ courseVersionId, open: false, reason: "missing release evidence" });
      continue;
    }
    try {
      const publication = verified ?? deepFreeze(materializePublishedCourse(rows.map((row) => ({
        ...row,
        content: contents.get(artifactIdentity(row)) ?? null,
      }))));
      verifiedPublications.set(courseVersionId, { stateHash, publication });
      availability.push({ courseVersionId, open: true, reason: null, publication });
    } catch (error) {
      if (!(error instanceof PublishedCurriculumRuntimeError)) throw error;
      availability.push({ courseVersionId, open: false, reason: error.code });
      // Keep a faulty pointer visible in operator logs without exposing any
      // artifact contents, answer oracles or learner data. Other courses load.
      console.error("Curriculum publication excluded from exams", {
        courseId: rows[0]!.pointer_course_id,
        courseVersionId,
        code: error.code,
      });
    }
  }
  return availability;
}

export async function listPublishedExamCourses(): Promise<readonly PublishedExamCourse[]> {
  return (await listPublishedExamCourseAvailability()).flatMap((entry) => entry.publication ? [entry.publication] : []);
}

export async function loadPublishedExamModule(
  moduleId: string,
): Promise<PublishedExamModule | null> {
  for (const publication of await listPublishedExamCourses()) {
    const courseModule = publication.course.modules.find((candidate) => candidate.id === moduleId);
    if (courseModule) return { ...publication, module: courseModule };
  }
  return null;
}

// Every course a publication pointer selects, at any stage and whether or not it
// is exam-ready. listPublishedExamCourses() drops ineligible publications (for
// example owner-mode ones without release evidence); callers that would fall
// back to filesystem content must use this set so such a course stays closed.
export async function listPointerSelectedCourseSlugs(): Promise<ReadonlySet<string>> {
  const result = await pool.query<{ slug: string }>(`
    select c.slug
      from curriculum_publication_pointer cpp
      join course c on c.id = cpp.course_id
  `);
  return new Set(result.rows.map((row) => row.slug));
}

// Stage of the version each course's catalog pointer currently publishes. Course
// manifests on disk carry the authored status; this is what was actually published.
export async function listPublishedCourseStages(): Promise<ReadonlyMap<string, "beta" | "verified">> {
  const result = await pool.query<{ slug: string; stage: string }>(`
    select c.slug, cv.stage
      from curriculum_publication_pointer cpp
      join course c on c.id = cpp.course_id
      join course_version cv on cv.id = cpp.current_course_version_id
     where cv.stage in ('beta', 'verified')
  `);
  return new Map(result.rows.map((row) => [row.slug, row.stage as "beta" | "verified"]));
}
