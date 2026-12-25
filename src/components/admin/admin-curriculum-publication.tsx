"use client";

import { Select } from "@/components/ui/select";

import { AlertTriangle, BookOpenCheck, CheckCircle2, FileSearch, RefreshCw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { PasswordInput } from "@/components/ui/password-input";
import { useConfirm } from "@/components/ui/use-confirm";
import type { CurriculumReviewChecklist } from "@/lib/curriculum-publication/contracts";
import { REVIEW_DIMENSIONS } from "@/lib/curriculum-publication/review-dimensions";
import { approvedLabel } from "@/lib/curriculum-publication/review-approval-labels";
import { errorText } from "@/lib/http/error-text";
import { serverWarning } from "@/lib/http/server-warning";

import { AdminApiError, humanize, requestAdminJson } from "./admin-utils";
import styles from "./admin.module.css";
import { EvidenceDisclosure } from "./evidence-disclosure";
import { StatusPill } from "./status-pill";

type Candidate = {
  id: string; courseId: string; courseSlug: string; title: string; version: string; stage: string;
  publicationRevision: number; contentHash: string; artifactCount: number; aiAssistedCount: number;
  approvedCount: number; unreviewedCount: number; evidenceVersion: number | null;
  pointerVersion: number | null; isCurrent: boolean;
  examAvailability?: { open: boolean; reason: string | null };
  notRunReports?: Array<{ report: string; reason: string }>;
};
type Artifact = {
  id: string; artifactKey: string; artifactType: string; sourcePath: string; publicationStage: string;
  aiAssisted: boolean; reviewStatus: string; rowVersion: number;
};
type ReviewQueueItem = Artifact & {
  courseVersionId: string; courseSlug: string; courseTitle: string; courseVersion: string; courseStage: string;
};
type ReviewQueue = {
  total: number; courseCount: number;
  statusCounts: Array<{ status: string; count: number }>;
  courseCounts: Array<{ courseVersionId: string; courseSlug: string; courseTitle: string; courseVersion: string; count: number }>;
  items: ReviewQueueItem[];
};
type Detail = {
  artifact: Artifact & {
    courseVersionId: string; content: Record<string, unknown>; contentHash: string;
    contentHashValid: boolean; expectedReviewItemIds: string[]; embeddedHumanApproval: boolean;
  };
  timeline: Array<{ id: string; reviewerName: string; decision: string; reason: string }>;
};
type GateIssue = { code: string; artifactKey?: string; message: string };
type Gate = { allowed: boolean; issues: GateIssue[]; warnings?: GateIssue[]; warningsOmitted?: number; reportHash: string };

// Single-owner mode: one state per artifact, driven by the formal approval.
function ApprovalBadge({ approved }: { approved: boolean }) {
  return approved
    ? <span className={styles.inlineSuccess}><CheckCircle2 size={12} aria-hidden="true" /> Approved</span>
    : <span className={styles.mutedText}>Needs approval</span>;
}

const emptyPart = { passed: false, evidenceRef: "", note: "" };
const emptyReviewQueue: ReviewQueue = { total: 0, courseCount: 0, statusCounts: [], courseCounts: [], items: [] };
const REVIEW_QUEUE_PAGE_SIZE = 25;

/*
 * DISABLED ON PURPOSE (owner request, 2026-09-24): per-artifact seven-dimension review UI.
 *
 * Why it is switched off:
 * - Codestead currently has exactly one reviewer (the course owner). Filling seven
 *   dimensions, an evidence reference and a note for each of 964 artifacts made
 *   review impractical, so nothing was being reviewed at all.
 * - The server refuses to approve AI-assisted artifacts unless the authored file
 *   itself carries human-approved publication metadata (see
 *   reviewCurriculumArtifact -> embeddedHumanApproval in
 *   src/lib/curriculum-publication/admin-service.ts). Approving here therefore
 *   always returned HUMAN_APPROVAL_BLOCKED for the current drafts.
 *
 * Nothing was deleted: the checklist state, the review() request, the API route
 * and every server rule are intact and still covered by tests. Only this panel's
 * checklist/decision controls are hidden.
 *
 * To re-enable (e.g. once several admins review each other's work):
 * 1. Set DETAILED_REVIEW_CHECKLIST_ENABLED to true.
 * 2. Make sure the artifacts being reviewed were staged from files whose
 *    `publication` block names a human reviewer with stage "approved", otherwise
 *    the server will still block approval.
 * 3. Consider a lighter checklist (for example one "passed" toggle per dimension
 *    with optional notes) before turning the full form back on.
 *
 * Planned replacement for a single owner: a file-based "Approve" action that
 * stamps the lesson/bank files with the owner as human reviewer, restages them
 * as a new course version, and fills this checklist automatically. See
 * docs/APP_STATUS.md, "Simple review flow".
 */
const DETAILED_REVIEW_CHECKLIST_ENABLED = false;

const RELEASE_CHECK_MESSAGES: Record<string, string> = {
  MANIFEST_CARDINALITY: "the version must contain exactly one course manifest",
  UNKNOWN_ARTIFACT_TYPE: "the version contains an artifact of an unknown type",
  SKILL_COVERAGE_MISSING: "every skill needs exactly one lesson and one assessment bank",
  SOURCE_COVERAGE_MISSING: "a skill's source references are not cited by its lesson or bank",
  ARTIFACT_IDENTITY_MISMATCH: "an artifact's course or skill does not match the manifest",
  EXAM_FORM_INVALID: "an exam form for a module could not be built",
  DAG_MASTERY_INVALID: "the prerequisite graph or mastery policy check failed",
  UNKNOWN: "an authored file failed validation",
};

const CURRICULUM_ERRORS = {
  CONTENT_HASH_MISMATCH: "The version's content changed since it was loaded. Refresh and try again.",
  CURRENT_VERSION_CANNOT_RETIRE: "This is the version learners use now. Publish or roll back to another version before you retire it.",
  FRESH_MFA_REQUIRED: "Enter your six-digit authenticator code once; it stays valid for 24 hours on this session.",
  HUMAN_APPROVAL_BLOCKED: "This cannot be approved yet: every check and every item must be reviewed, no question may be barred from exams, and the content must be unchanged and marked as approved by a person.",
  INVALID_STAGE_TRANSITION: "This version cannot move to that stage from where it is now. Refresh to see its current stage.",
  PUBLICATION_GATE_BLOCKED: "This version did not pass its publication checks. Use Check readiness to see what is missing.",
  ROLLBACK_TARGET_INVALID: "It is not possible to roll back to this version. Choose an earlier published version of the same course.",
};

/** Turns API error codes into text an admin can act on. */
export function describeCurriculumError(cause: unknown, fallback = "The change could not be confirmed. Refresh to check, then try again."): string {
  if (cause instanceof AdminApiError && cause.message === "RELEASE_CHECKS_FAILED") {
    const check = cause.check;
    const detail = check ? RELEASE_CHECK_MESSAGES[check] ?? humanize(check) : null;
    return `Release checks failed${detail ? `: ${detail}` : ""}${check ? ` (${check})` : ""}. Fix the content, restage, and try again.`;
  }
  return errorText(cause, fallback, CURRICULUM_ERRORS);
}

// One gate code often repeats for every artifact; show each code once with a count.
function groupGateIssues(issues: readonly { code: string; message: string }[]) {
  const groups = new Map<string, { code: string; message: string; count: number }>();
  for (const issue of issues) {
    const group = groups.get(issue.code);
    if (group) group.count += 1;
    else groups.set(issue.code, { code: issue.code, message: issue.message, count: 1 });
  }
  return [...groups.values()];
}
function emptyChecklist(): CurriculumReviewChecklist {
  return Object.fromEntries(REVIEW_DIMENSIONS.map((name) => [name, { ...emptyPart }])) as unknown as CurriculumReviewChecklist;
}

export function AdminCurriculumPublication({
  // Tests switch the disabled checklist back on so its code stays exercised.
  detailedReviewChecklist = DETAILED_REVIEW_CHECKLIST_ENABLED,
}: { readonly detailedReviewChecklist?: boolean } = {}) {
  const { confirm, confirmDialog } = useConfirm();
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [reviewQueue, setReviewQueue] = useState<ReviewQueue>(emptyReviewQueue);
  const [queueCourse, setQueueCourse] = useState("");
  const [queueStatus, setQueueStatus] = useState("");
  const [queueSearch, setQueueSearch] = useState("");
  const [queuePage, setQueuePage] = useState(1);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [artifactId, setArtifactId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [artifactsLoading, setArtifactsLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [checklist, setChecklist] = useState<CurriculumReviewChecklist>(emptyChecklist);
  const [reviewedItems, setReviewedItems] = useState<string[]>([]);
  const [decision, setDecision] = useState<"approved" | "changes_requested" | "rejected">("changes_requested");
  const [targetStage, setTargetStage] = useState<"beta" | "verified">("beta");
  const [rollbackTarget, setRollbackTarget] = useState("");
  const [gate, setGate] = useState<Gate | null>(null);
  const [totp, setTotp] = useState("");
  const [reason, setReason] = useState("Course owner review and publication decision.");
  const [acknowledgedVersion, setAcknowledgedVersion] = useState<string | null>(null);
  const [notRunReason, setNotRunReason] = useState("Code execution reports have not run; security, accessibility, and language parity require separate checks that have not run.");
  const evidenceRequestRef = useRef<{ fingerprint: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<{ fingerprint: string; id: string } | null>(null);
  const artifactListRequestRef = useRef(0);
  const detailRequestRef = useRef(0);

  const loadCurriculum = useCallback(async () => {
    const body = await requestAdminJson<{ candidates: Candidate[]; reviewQueue: ReviewQueue }>("/api/admin/curriculum");
    setCandidates(body.candidates);
    setReviewQueue(body.reviewQueue);
    const firstQueued = body.reviewQueue.items[0];
    setVersionId((current) => current ?? firstQueued?.courseVersionId ?? body.candidates[0]?.id ?? null);
    setArtifactId((current) => current ?? firstQueued?.id ?? null);
  }, []);
  async function refreshCurriculum() {
    setError(null);
    try {
      await loadCurriculum();
    } catch (cause) {
      setError(errorText(cause, "The curriculum list could not be loaded."));
    }
  }
  const loadArtifacts = useCallback(async (selectedVersionId: string) => {
    const requestNumber = ++artifactListRequestRef.current;
    await Promise.resolve();
    setArtifactsLoading(true);
    try {
      const body = await requestAdminJson<{ artifacts: Artifact[] }>(`/api/admin/curriculum/versions/${selectedVersionId}/artifacts`);
      if (requestNumber !== artifactListRequestRef.current) return;
      setArtifacts(body.artifacts);
      if (!body.artifacts.length) {
        detailRequestRef.current += 1;
        setDetail(null);
        setDetailLoading(false);
      }
      setArtifactId((current) => current && body.artifacts.some((artifact) => artifact.id === current)
        ? current
        : body.artifacts[0]?.id ?? null);
    } finally {
      if (requestNumber === artifactListRequestRef.current) setArtifactsLoading(false);
    }
  }, []);
  const loadDetail = useCallback(async (selectedArtifactId: string) => {
    const requestNumber = ++detailRequestRef.current;
    await Promise.resolve();
    setDetailLoading(true);
    setDetail(null);
    setChecklist(emptyChecklist());
    setReviewedItems([]);
    try {
      const body = await requestAdminJson<{ detail: Detail }>(`/api/admin/curriculum/artifacts/${selectedArtifactId}`);
      if (requestNumber !== detailRequestRef.current) return;
      setDetail(body.detail);
    } finally {
      if (requestNumber === detailRequestRef.current) setDetailLoading(false);
    }
  }, []);
  const refreshSelection = useCallback(async () => {
    await Promise.all([
      versionId ? loadArtifacts(versionId) : Promise.resolve(),
      artifactId ? loadDetail(artifactId) : Promise.resolve(),
    ]);
  }, [artifactId, loadArtifacts, loadDetail, versionId]);
  useEffect(() => {
    void requestAdminJson<{ candidates: Candidate[]; reviewQueue: ReviewQueue }>("/api/admin/curriculum")
      .then((body) => {
        setCandidates(body.candidates);
        setReviewQueue(body.reviewQueue);
        const firstQueued = body.reviewQueue.items[0];
        setVersionId(firstQueued?.courseVersionId ?? body.candidates[0]?.id ?? null);
        setArtifactId(firstQueued?.id ?? null);
      })
      .catch((cause: unknown) => setError(errorText(cause, "The curriculum list could not be loaded.")));
  }, []);
  useEffect(() => {
    if (!versionId) return;
    void Promise.resolve().then(() => loadArtifacts(versionId))
      .catch((cause: unknown) => setError(errorText(cause, "The parts of this version could not be loaded.")));
  }, [loadArtifacts, versionId]);
  useEffect(() => {
    if (!artifactId) {
      detailRequestRef.current += 1;
      return;
    }
    void Promise.resolve().then(() => loadDetail(artifactId))
      .catch((cause: unknown) => setError(errorText(cause, "The evidence for this part could not be loaded.")));
  }, [artifactId, loadDetail]);
  const candidate = candidates.find((item) => item.id === versionId) ?? null;
  const filteredReviewItems = useMemo(() => {
    const search = queueSearch.trim().toLocaleLowerCase();
    return reviewQueue.items.filter((item) => {
      if (queueCourse && item.courseVersionId !== queueCourse) return false;
      if (queueStatus && item.reviewStatus !== queueStatus) return false;
      if (!search) return true;
      return [
        item.artifactKey,
        item.courseTitle,
        item.courseSlug,
        item.courseVersion,
        item.artifactType,
        item.sourcePath,
        item.reviewStatus,
      ].some((value) => value.toLocaleLowerCase().includes(search));
    });
  }, [queueCourse, queueSearch, queueStatus, reviewQueue.items]);
  const queuePageCount = Math.max(1, Math.ceil(filteredReviewItems.length / REVIEW_QUEUE_PAGE_SIZE));
  const safeQueuePage = Math.min(queuePage, queuePageCount);
  const queuePageStart = (safeQueuePage - 1) * REVIEW_QUEUE_PAGE_SIZE;
  const visibleReviewItems = filteredReviewItems.slice(queuePageStart, queuePageStart + REVIEW_QUEUE_PAGE_SIZE);
  const visibleRangeStart = filteredReviewItems.length ? queuePageStart + 1 : 0;
  const visibleRangeEnd = Math.min(queuePageStart + REVIEW_QUEUE_PAGE_SIZE, filteredReviewItems.length);
  function idFor(fingerprint: string) {
    if (requestRef.current?.fingerprint !== fingerprint) requestRef.current = { fingerprint, id: crypto.randomUUID() };
    return requestRef.current.id;
  }
  // The server accepts a verified code for a few minutes, so only send one when
  // the admin has typed it; otherwise the action runs on the still-fresh session.
  async function mfa() {
    if (!totp) return;
    if (!/^\d{6}$/.test(totp)) throw new Error("Enter the current six-digit authenticator code.");
    await requestAdminJson("/api/security/fresh-mfa", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: totp }) });
  }
  async function mutation(action: () => Promise<unknown>, success: string) {
    setBusy(true); setError(null); setNotice(null);
    try { await mfa(); const result = await action(); requestRef.current = null; setTotp(""); setGate(null); setNotice(`${success}${serverWarning(result)}`); await Promise.all([loadCurriculum(), refreshSelection()]); }
    catch (cause) {
      setError(describeCurriculumError(cause));
      // The error and the code/reason inputs live at the top of a long page.
      document.getElementById("curriculum-auth")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    finally { setBusy(false); }
  }
  async function stage() {
    const fingerprint = `stage:${reason.trim()}`;
    await mutation(() => requestAdminJson("/api/admin/curriculum/stage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: idFor(fingerprint), reason: reason.trim() }) }), "Filesystem content staged as immutable drafts; nothing was approved.");
  }
  async function review() {
    if (!detail || detailLoading || detail.artifact.id !== artifactId) return;
    const payload = { expectedVersion: detail.artifact.rowVersion, decision, checklist, reviewedItemIds: reviewedItems, reason: reason.trim() };
    const fingerprint = JSON.stringify({ artifactId: detail.artifact.id, ...payload });
    await mutation(() => requestAdminJson(`/api/admin/curriculum/artifacts/${detail.artifact.id}/review`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: idFor(fingerprint), ...payload }) }), "Human review evidence appended without rewriting content.");
  }
  async function runGate() {
    if (!candidate) return;
    setBusy(true); setError(null);
    try { setGate((await requestAdminJson<{ gate: Gate }>(`/api/admin/curriculum/versions/${candidate.id}/gate?target=${targetStage}`)).gate); }
    catch (cause) { setError(errorText(cause, "The readiness check could not be completed. Try again.")); }
    finally { setBusy(false); }
  }
  async function approve(ids?: readonly string[]) {
    if (!versionId) return;
    const payload = { artifactIds: ids ? [...ids] : undefined, reason: reason.trim() };
    const fingerprint = JSON.stringify({ versionId, action: "approve", ...payload });
    await mutation(
      () => requestAdminJson(`/api/admin/curriculum/versions/${versionId}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: idFor(fingerprint), ...payload }) }),
      ids?.length === 1 ? "Approved. Any later content change will need a new approval." : "All artifacts in this version are approved.",
    );
  }
  async function approveAndPublish() {
    if (!candidate || acknowledgedVersion !== candidate.id || !notRunReason.trim()) return;
    if (!(await confirm({
      title: `Approve and publish ${candidate.title} v${candidate.version}?`,
      description: `Every artifact will be approved and published as ${targetStage}. Learners will see it immediately.`,
      confirmLabel: "Approve & publish",
      destructive: true,
    }))) return;
    const approvePayload = { reason: reason.trim() };
    const publishPayload = { ...generationPayload(candidate), targetStage };
    await mutation(async () => {
      await requestAdminJson(`/api/admin/curriculum/versions/${candidate.id}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: idFor(JSON.stringify({ versionId: candidate.id, action: "approve-all", ...approvePayload })), ...approvePayload }) });
      await requestAdminJson(`/api/admin/curriculum/versions/${candidate.id}/evidence`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(evidenceRequest(publishPayload)) });
      evidenceRequestRef.current = null;
    }, `Approved and published as ${targetStage}.`);
  }
  function generationPayload(selected: Candidate) {
    return { expectedVersion: selected.publicationRevision, expectedContentHash: selected.contentHash,
      acknowledgeNotRun: true, notRunReason: notRunReason.trim(), reason: reason.trim() };
  }
  function evidenceRequest(payload: ReturnType<typeof generationPayload> & { targetStage?: string }) {
    const fingerprint = JSON.stringify({ versionId: candidate?.id, ...payload });
    if (evidenceRequestRef.current?.fingerprint !== fingerprint) evidenceRequestRef.current = { fingerprint, id: crypto.randomUUID() };
    return { ...payload, requestId: evidenceRequestRef.current.id };
  }
  async function generateEvidence() {
    if (!candidate || acknowledgedVersion !== candidate.id || !notRunReason.trim()) return;
    const payload = evidenceRequest(generationPayload(candidate));
    await mutation(async () => {
      await requestAdminJson(`/api/admin/curriculum/versions/${candidate.id}/evidence`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      evidenceRequestRef.current = null;
    }, "Release evidence generated; deferred checks are recorded as not run.");
  }
  async function rollback() {
    if (!candidate?.pointerVersion || !rollbackTarget) return;
    const target = candidates.find((item) => item.id === rollbackTarget);
    if (!(await confirm({
      title: `Roll back ${candidate.title} to v${target?.version ?? "the selected version"}?`,
      description: "The catalog pointer moves to the selected prior version. Learners will see it immediately.",
      confirmLabel: "Roll back",
      destructive: true,
    }))) return;
    const payload = { targetCourseVersionId: rollbackTarget, expectedPointerVersion: candidate.pointerVersion, reason: reason.trim() };
    const fingerprint = JSON.stringify({ courseId: candidate.courseId, ...payload });
    await mutation(() => requestAdminJson(`/api/admin/curriculum/courses/${candidate.courseId}/rollback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: idFor(fingerprint), ...payload }) }), "Catalog pointer rolled back; history and enrolled evidence were preserved.");
  }
  async function retire() {
    if (!candidate || candidate.isCurrent) return;
    if (!(await confirm({
      title: `Retire ${candidate.title} v${candidate.version}?`,
      description: "Learners stop seeing this version and it can no longer be a rollback target. Its history is kept.",
      confirmLabel: "Retire",
      destructive: true,
    }))) return;
    const payload = { expectedVersion: candidate.publicationRevision, reason: reason.trim() };
    const fingerprint = JSON.stringify({ versionId: candidate.id, action: "retire", ...payload });
    await mutation(() => requestAdminJson(`/api/admin/curriculum/versions/${candidate.id}/retire`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: idFor(fingerprint), ...payload }) }), "Non-current curriculum version retired; its immutable history was preserved.");
  }

  return <><main className={styles.adminPage}>
    <header className={styles.pageHead}><div><span className={styles.eyebrow}>Human editorial control</span><h1>Course <span>review &amp; publication</span></h1><p>{reviewQueue.total} staged artifacts need review across {reviewQueue.courseCount} course versions. Approval remains a human, MFA-protected decision.</p></div><div className={styles.headActions}><button type="button" className="button button-secondary" onClick={() => void refreshCurriculum()}><RefreshCw size={14} /> Refresh</button><button type="button" className="button button-primary" disabled={busy} onClick={() => void stage()}><BookOpenCheck size={14} /> Stage drafts</button></div></header>
    <p className={styles.safeNotice}><ShieldCheck size={14} /> AI-assisted files remain draft and exam-ineligible. Staging never approves, publishes, or rewrites them.</p>
    {error && <p className={styles.inlineError} role="alert">{error}</p>}{notice && <p className={styles.inlineSuccess} role="status">{notice}</p>}
    <div className={styles.curriculumAuth} id="curriculum-auth"><label>Curriculum authenticator code<PasswordInput aria-label="Curriculum authenticator code" inputMode="numeric" maxLength={6} value={totp} onChange={(event) => setTotp(event.target.value.replace(/\D/g, ""))} /></label><label>Recorded reason<textarea value={reason} maxLength={500} onChange={(event) => { setReason(event.target.value); requestRef.current = null; }} /></label></div>
    <section className={styles.panel} aria-labelledby="editorial-review-queue-title">
      <div className={styles.panelHead}><div><FileSearch size={18} /><span><strong id="editorial-review-queue-title">Editorial review queue</strong><small>All staged artifacts without approval, across every active course version</small></span></div><span className="pill">{reviewQueue.total} outstanding across {reviewQueue.courseCount} courses</span></div>
      <div className={styles.curriculumQueueSummary}>{reviewQueue.statusCounts.map((item) => <span className="pill" key={item.status}>{item.count} {humanize(item.status)}</span>)}</div>
      <div className={styles.curriculumQueueControls}>
        <label className={styles.curriculumQueueFilter}>Search<input aria-label="Search editorial queue" type="search" value={queueSearch} onChange={(event) => { setQueueSearch(event.target.value); setQueuePage(1); }} placeholder="Artifact, course, type, or path" /></label>
        <label className={styles.curriculumQueueFilter}>Course<Select aria-label="Filter editorial queue by course" value={queueCourse} onChange={(event) => { setQueueCourse(event.target.value); setQueuePage(1); }}><option value="">All courses</option>{reviewQueue.courseCounts.map((item) => <option key={item.courseVersionId} value={item.courseVersionId}>{item.courseTitle} v{item.courseVersion} ({item.count})</option>)}</Select></label>
        <label className={styles.curriculumQueueFilter}>Status<Select aria-label="Filter editorial queue by status" value={queueStatus} onChange={(event) => { setQueueStatus(event.target.value); setQueuePage(1); }}><option value="">All outstanding statuses</option>{reviewQueue.statusCounts.map((item) => <option key={item.status} value={item.status}>{humanize(item.status)} ({item.count})</option>)}</Select></label>
      </div>
      <div className={styles.curriculumReviewQueue} aria-label="Outstanding curriculum artifacts">
        {visibleReviewItems.map((item) => <button className={`${styles.curriculumArtifact} ${item.id === artifactId ? styles.curriculumArtifactActive : ""}`} key={item.id} onClick={() => { setGate(null); setVersionId(item.courseVersionId); setArtifactId(item.id); }} type="button"><span><strong>{item.artifactKey}</strong><small>{item.courseTitle} v{item.courseVersion} · {humanize(item.artifactType)} · {item.sourcePath}</small></span><span className={styles.reviewBadges}><ApprovalBadge approved={item.reviewStatus === "approved"} /></span></button>)}
        {!visibleReviewItems.length && <p>{reviewQueue.total ? "No artifacts match these filters." : "No staged artifacts need editorial review."}</p>}
      </div>
      <div className={styles.curriculumQueueFooter}>
        <p className={styles.mutedText} role="status" aria-live="polite" aria-atomic="true">Showing {visibleRangeStart}–{visibleRangeEnd} of {filteredReviewItems.length} matching artifacts ({reviewQueue.total} total). Page {safeQueuePage} of {queuePageCount}.</p>
        <nav className={styles.curriculumQueuePagination} aria-label="Editorial review queue pages">
          <button type="button" className="button button-secondary" disabled={safeQueuePage === 1} onClick={() => setQueuePage(Math.max(1, safeQueuePage - 1))}>Previous</button>
          <span aria-hidden="true">{safeQueuePage} / {queuePageCount}</span>
          <button type="button" className="button button-secondary" disabled={safeQueuePage === queuePageCount} onClick={() => setQueuePage(Math.min(queuePageCount, safeQueuePage + 1))}>Next</button>
        </nav>
      </div>
      <small className={styles.mutedText}>Select any artifact to open its immutable evidence and review controls below.</small>
    </section>
    <div className={styles.appealWorkspace}>
      <aside className={`${styles.appealQueue} ${styles.curriculumQueue}`} aria-label="Curriculum candidates">{candidates.length ? candidates.map((item) => <button type="button" className={`${styles.appealQueueItem} ${item.id === versionId ? styles.appealQueueItemActive : ""}`} key={item.id} onClick={() => { setGate(null); setVersionId(item.id); }}><span><strong>{item.title} v{item.version}</strong><small>{approvedLabel(item.approvedCount, item.artifactCount)} · {item.aiAssistedCount} AI-assisted</small></span><StatusPill status={item.stage} /><p>{item.isCurrent ? "Current catalog pointer" : `Publication revision ${item.publicationRevision}`}</p></button>) : <p>No staged candidates.</p>}</aside>
      <section className={styles.appealDetail}>
        {candidate && (() => {
          return <article className={styles.panel}><div className={styles.panelHead}><div><BookOpenCheck size={18} /><span><strong>{candidate.courseSlug} · {candidate.contentHash.slice(0, 12)}…</strong><small>{candidate.id === versionId
                ? approvedLabel(artifacts.filter((item) => item.reviewStatus === "approved").length, artifacts.length)
                : approvedLabel(candidate.approvedCount, candidate.artifactCount)}</small></span></div><StatusPill status={candidate.stage} /></div><p>Exams: {candidate.examAvailability?.open ? "open" : `closed — ${candidate.examAvailability?.reason ?? "missing release evidence or readiness checks"}`}</p>
            {candidate.notRunReports?.length ? <p>Not run: {candidate.notRunReports.map((entry) => ({ codeExecution: "code execution", security: "security", webAccessibility: "accessibility", languageParity: "language parity" }[entry.report] ?? humanize(entry.report))).join(", ")}. {candidate.notRunReports.map((entry) => entry.reason).filter((entry, index, values) => values.indexOf(entry) === index).join(" ")}</p> : null}
            <p>Generation checks content hashes, source/skill coverage, prerequisite DAG and mastery evidence declarations, exam forms, and declared exclusions. Not run: code execution, security, accessibility, language parity.</p>
            <label>Reason checks were not run<input aria-label="Reason checks were not run" value={notRunReason} onChange={(event) => setNotRunReason(event.target.value)} /></label>
            <label><input type="checkbox" checked={acknowledgedVersion === candidate.id} onChange={(event) => setAcknowledgedVersion(event.target.checked ? candidate.id : null)} /> I accept these checks were not run for beta</label>
            {["beta", "verified"].includes(candidate.stage) && <button type="button" className="button button-secondary" disabled={busy || acknowledgedVersion !== candidate.id || !notRunReason.trim()} onClick={() => void generateEvidence()}>Generate release evidence</button>}
            <div className={styles.headActions}><Select aria-label="Publication target" value={targetStage} onChange={(event) => { setGate(null); setTargetStage(event.target.value as typeof targetStage); }}><option value="beta">Beta</option><option value="verified">Verified</option></Select>{targetStage === "beta" && candidate.stage !== "draft"
            ? <span className={styles.inlineSuccess}><CheckCircle2 size={14} /> Already published as {candidate.stage}. Nothing to do here.</span>
            : <><button type="button" className="button button-secondary" disabled={busy} onClick={() => void runGate()}>Check readiness</button><button type="button" className="button button-primary" disabled={busy || acknowledgedVersion !== candidate.id || !notRunReason.trim()} onClick={() => void approveAndPublish()}>Approve &amp; publish {targetStage}</button></>}{!candidate.isCurrent && candidate.stage !== "retired" && <button type="button" className="button button-secondary" disabled={busy} onClick={() => void retire()}>Retire version</button>}</div>{gate && <div className={gate.allowed ? styles.inlineSuccess : styles.inlineError}><strong>{gate.allowed ? "Ready to publish" : `${gate.issues.length} blocker${gate.issues.length === 1 ? "" : "s"} (unapproved artifacts are approved by "Approve & publish")`}</strong>{groupGateIssues(gate.issues).map((group) => <p key={group.code}>{group.code}{group.count > 1 ? ` ×${group.count}` : ""}: {group.message}</p>)}</div>}{gate?.warnings?.length ? <details className={styles.evidenceDisclosure}><summary>{gate.warnings.length + (gate.warningsOmitted ?? 0)} warnings (exam availability is shown above)</summary>{groupGateIssues(gate.warnings).map((group) => <p key={group.code}>{group.code}{group.count > 1 ? ` ×${group.count}` : ""}: {group.message}{group.code === "RUNTIME_LESSON_MISSING" ? ` Skills: ${gate.warnings!.filter((entry) => entry.code === group.code).map((entry) => entry.artifactKey).join(", ")}` : ""}</p>)}{gate.warningsOmitted ? <p>{gate.warningsOmitted} more warnings not shown.</p> : null}</details> : null}{candidate.isCurrent && <div className={styles.headActions}><Select aria-label="Rollback target" value={rollbackTarget} onChange={(event) => setRollbackTarget(event.target.value)}><option value="">Select prior version</option>{candidates.filter((item) => item.courseId === candidate.courseId && item.id !== candidate.id && ["beta", "verified"].includes(item.stage)).map((item) => <option key={item.id} value={item.id}>v{item.version}</option>)}</Select><button type="button" className="button button-secondary" disabled={busy || !rollbackTarget} onClick={() => void rollback()}>Rollback pointer</button></div>}</article>;
        })()}
        {(artifactsLoading || detailLoading) && <p role="status">Loading the selected curriculum evidence…</p>}
        <div className={styles.balancedColumns}><article className={styles.panel}><div className={styles.panelHead}><div><FileSearch size={18} /><span><strong>Artifacts</strong><small>{approvedLabel(artifacts.filter((item) => item.reviewStatus === "approved").length, artifacts.length)}</small></span></div>{artifacts.some((item) => item.reviewStatus !== "approved") && <button className="button button-secondary" disabled={busy} onClick={() => void approve()} type="button"><CheckCircle2 size={14} /> Approve all</button>}</div>{artifacts.map((item) => <button className={styles.curriculumArtifact} key={item.id} onClick={() => setArtifactId(item.id)}><span><strong>{item.artifactKey}</strong><small>{humanize(item.artifactType)} · {item.sourcePath}</small></span><span className={styles.reviewBadges}><ApprovalBadge approved={item.reviewStatus === "approved"} /></span></button>)}</article>
        <article className={styles.panel}>{detail ? <><div className={styles.panelHead}><div><FileSearch size={18} /><span><strong>{detail.artifact.artifactKey}</strong><small>v{detail.artifact.rowVersion} · {detail.artifact.contentHashValid ? "hash verified" : "HASH FAILED"}</small></span></div><StatusPill status={detail.artifact.publicationStage} /></div>{detail.artifact.aiAssisted && <p className={styles.safeNotice}><AlertTriangle size={14} /> AI-assisted draft. Read it before approving; your approval covers this exact content only.</p>}<EvidenceDisclosure summary="Content, provenance, and answer-oracle evidence">{() => <pre>{JSON.stringify(detail.artifact.content, null, 2)}</pre>}</EvidenceDisclosure>{detailedReviewChecklist ? <><fieldset className={styles.curriculumChecklist}><legend>Seven-dimension human checklist</legend>{REVIEW_DIMENSIONS.map((name) => <div key={name}><label><input type="checkbox" checked={checklist[name].passed} onChange={(event) => setChecklist((current) => ({ ...current, [name]: { ...current[name], passed: event.target.checked } }))} /> {humanize(name)}</label><input aria-label={`${name} evidence reference`} placeholder="Evidence reference" value={checklist[name].evidenceRef} onChange={(event) => setChecklist((current) => ({ ...current, [name]: { ...current[name], evidenceRef: event.target.value } }))} /><input aria-label={`${name} review note`} placeholder="Specific review note" value={checklist[name].note} onChange={(event) => setChecklist((current) => ({ ...current, [name]: { ...current[name], note: event.target.value } }))} /></div>)}</fieldset><fieldset className={styles.curriculumItems}><legend>Every item must be reviewed</legend>{detail.artifact.expectedReviewItemIds.map((item) => <label key={item}><input type="checkbox" checked={reviewedItems.includes(item)} onChange={(event) => setReviewedItems((current) => event.target.checked ? [...current, item] : current.filter((value) => value !== item))} /> {item}</label>)}</fieldset><label className={styles.curriculumJson}>Decision<Select value={decision} onChange={(event) => setDecision(event.target.value as typeof decision)}><option value="changes_requested">Changes requested</option><option value="rejected">Rejected</option><option value="approved">Approved</option></Select></label><button className="button button-primary" disabled={busy || !detail.artifact.contentHashValid} onClick={() => void review()}><CheckCircle2 size={14} /> Append review</button></> : <div className={styles.headActions}>{detail.artifact.reviewStatus === "approved"
              ? <ApprovalBadge approved />
              : <button className="button button-primary" disabled={busy || !detail.artifact.contentHashValid} onClick={() => void approve([detail.artifact.id])} type="button"><CheckCircle2 size={14} /> Approve</button>}</div>}{detail.timeline.map((event) => <p className={styles.safeNotice} key={event.id}>{event.reviewerName} · {humanize(event.decision)} · {event.reason}</p>)}</> : <p>Select an artifact.</p>}</article></div>
      </section>
    </div>
  </main>{confirmDialog}</>;
}
