"use client";

import { ClipboardCheck, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useBrowserDurabilityNamespace } from "@/lib/browser-durability/context";
import { openBrowserOutbox } from "@/lib/browser-durability/indexed-db";
import {
  purgeBrowserRecoveryData,
  purgeDraftRecoveryData,
  withBrowserRecoveryRepository,
} from "@/lib/browser-durability/lifecycle";
import { isSessionDenial } from "@/lib/browser-durability/session-denial";

import { ModalDialog } from "@/components/ui/modal-dialog";

import styles from "./app-shell.module.css";

type ActiveExam = {
  sessionId: string;
  courseTitle: string;
  moduleTitle: string;
};

type LockState =
  | { kind: "checking" }
  | { kind: "unavailable" }
  | { kind: "unlocked" }
  | {
      kind: "locked";
      exam: ActiveExam;
      cleanup: "pending" | "ready" | "error";
    };

type ExamCheckResult =
  | { kind: "available"; exam: ActiveExam | null }
  | { kind: "auth-denied" }
  | { kind: "unavailable" };

function navigateWindow(destination: string) {
  window.location.assign(destination);
}

/** The active exam, null when there is none, or undefined when the answer is not usable. */
function activeExamFromBody(body: unknown): ActiveExam | null | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const { exam } = body as { exam?: unknown };
  if (exam === null) return null;
  if (typeof exam !== "object") return undefined;
  const { sessionId, courseTitle, moduleTitle } = exam as Record<string, unknown>;
  return typeof sessionId === "string" && sessionId !== ""
    && typeof courseTitle === "string" && typeof moduleTitle === "string"
    ? { sessionId, courseTitle, moduleTitle }
    : undefined;
}

export function ExamLockdownOverlay({
  enabled = true,
  navigate = navigateWindow,
}: {
  enabled?: boolean;
  navigate?: (destination: string) => void;
} = {}) {
  const pathname = usePathname();
  const namespace = useBrowserDurabilityNamespace();
  const [lockState, setLockState] = useState<LockState>({ kind: "checking" });
  const [sessionBoundaryPending, setSessionBoundaryPending] = useState(false);
  const [refreshAttempt, setRefreshAttempt] = useState(0);
  const generationRef = useRef(0);
  const refreshRequestRef = useRef(0);
  const latestNamespaceRef = useRef(namespace);
  const observedKeyRef = useRef<string | null>(null);
  const sessionBoundaryRef = useRef(false);
  const checkNowRef = useRef<(() => void) | null>(null);
  const wasInExamRef = useRef(false);
  const resumeRef = useRef<HTMLAnchorElement>(null);

  useLayoutEffect(() => {
    if (latestNamespaceRef.current === namespace) return;
    latestNamespaceRef.current = namespace;
    generationRef.current += 1;
    refreshRequestRef.current += 1;
    observedKeyRef.current = null;
    sessionBoundaryRef.current = false;
    setSessionBoundaryPending(false);
    setLockState({ kind: "checking" });
  }, [namespace]);

  const refresh = useCallback(async (signal?: AbortSignal): Promise<ExamCheckResult> => {
    const response = await fetch("/api/exams/active", { cache: "no-store", signal });
    if (isSessionDenial(response)) return { kind: "auth-denied" };
    if (!response.ok) return { kind: "unavailable" };
    const exam = activeExamFromBody(await response.json().catch(() => undefined));
    return exam === undefined
      ? { kind: "unavailable" }
      : { kind: "available", exam };
  }, []);

  const handleSessionDenial = useCallback(async () => {
    if (sessionBoundaryRef.current) return;
    sessionBoundaryRef.current = true;
    const generation = ++generationRef.current;
    setSessionBoundaryPending(true);
    try {
      await withBrowserRecoveryRepository(openBrowserOutbox, (repository) => (
        purgeBrowserRecoveryData({
          ...(namespace ? { namespace } : {}),
          repository,
          sessionStorage: window.sessionStorage,
          localStorage: window.localStorage,
        })
      ));
    } catch {
      // The anonymous login gate retries cleanup before exposing credentials.
    }
    if (generationRef.current === generation) navigate("/login");
  }, [namespace, navigate]);

  const prepareClosedBookEntry = useCallback(async (exam: ActiveExam) => {
    const generation = ++generationRef.current;
    setLockState({ kind: "locked", exam, cleanup: "pending" });
    if (!namespace) {
      if (generationRef.current === generation) {
        setLockState({ kind: "locked", exam, cleanup: "error" });
      }
      return;
    }

    try {
      await withBrowserRecoveryRepository(openBrowserOutbox, (repository) => (
        purgeDraftRecoveryData({
          namespace,
          repository,
          sessionStorage: window.sessionStorage,
        })
      ));
      if (generationRef.current === generation) {
        setLockState({ kind: "locked", exam, cleanup: "ready" });
      }
    } catch {
      if (generationRef.current === generation) {
        setLockState({ kind: "locked", exam, cleanup: "error" });
      }
    }
  }, [namespace]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let cancelled = false;
    const check = () => {
      const requestId = ++refreshRequestRef.current;
      // Keep the last confirmed state during background rechecks so the page does not
      // flash a blocking dialog every poll; a new result still locks or unlocks it.
      setLockState((current) => (
        current.kind === "locked" || current.kind === "unlocked" ? current : { kind: "checking" }
      ));
      void refresh(controller.signal)
        .then((result) => {
          if (cancelled || refreshRequestRef.current !== requestId) return;
          if (result.kind === "unavailable") {
            setLockState((current) => (current.kind === "checking" ? { kind: "unavailable" } : current));
            return;
          }
          if (result.kind === "auth-denied") {
            void handleSessionDenial();
            return;
          }
          if (!result.exam) {
            observedKeyRef.current = null;
            generationRef.current += 1;
            setLockState({ kind: "unlocked" });
            return;
          }
          const observedKey = `${namespace ?? "missing"}:${result.exam.sessionId}`;
          if (observedKeyRef.current === observedKey) return;
          observedKeyRef.current = observedKey;
          void prepareClosedBookEntry(result.exam);
        })
        .catch(() => {
          if (cancelled || refreshRequestRef.current !== requestId) return;
          setLockState((current) => (current.kind === "checking" ? { kind: "unavailable" } : current));
        });
    };
    check();
    checkNowRef.current = check;
    const interval = window.setInterval(check, 15_000);
    return () => {
      cancelled = true;
      checkNowRef.current = null;
      generationRef.current += 1;
      refreshRequestRef.current += 1;
      controller.abort();
      window.clearInterval(interval);
    };
  }, [
    enabled,
    handleSessionDenial,
    namespace,
    prepareClosedBookEntry,
    refresh,
    refreshAttempt,
  ]);

  const active = lockState.kind === "locked" ? lockState.exam : null;
  const alreadyInExam = Boolean(active && pathname === `/exams/${active.sessionId}`);
  // Leaving the exam page usually means the exam was just handed in. Ask now
  // rather than telling the learner to return to it until the next poll.
  useEffect(() => {
    if (wasInExamRef.current && !alreadyInExam) checkNowRef.current?.();
    wasInExamRef.current = alreadyInExam;
  }, [alreadyInExam]);
  useEffect(() => {
    if (active && !alreadyInExam) resumeRef.current?.focus();
  }, [active, alreadyInExam]);

  useLayoutEffect(() => {
    const locked = enabled && (
      sessionBoundaryPending
      || lockState.kind === "checking"
      || lockState.kind === "unavailable"
      || Boolean(active && !alreadyInExam)
    );
    const regions = [
      document.getElementById("app-sidebar"),
      document.getElementById("app-content-column"),
    ].filter((region): region is HTMLElement => Boolean(region));
    for (const region of regions) {
      if (locked) {
        region.setAttribute("inert", "");
        region.setAttribute("aria-hidden", "true");
      } else {
        region.removeAttribute("inert");
        region.removeAttribute("aria-hidden");
      }
    }
    return () => {
      for (const region of regions) {
        region.removeAttribute("inert");
        region.removeAttribute("aria-hidden");
      }
    };
  }, [active, alreadyInExam, enabled, lockState.kind, sessionBoundaryPending]);

  if (sessionBoundaryPending) {
    return (
      <ModalDialog backdropClassName={styles.examLockBackdrop} dialogClassName={styles.examLockDialog} describedBy="session-boundary-description" labelledBy="session-boundary-title" role="alertdialog" dismissible={false} onClose={() => undefined}>
          <span className={styles.examLockIcon}><ShieldAlert aria-hidden="true" size={28} /></span>
          <span className={styles.navLabel}>SESSION BOUNDARY</span>
          <h1 id="session-boundary-title">Session ended</h1>
          <p id="session-boundary-description">
            Codestead is clearing private browser recovery before returning to sign in.
          </p>
          <small>Redirecting to sign in...</small>
        </ModalDialog>
    );
  }

  if (!enabled) return null;

  if (lockState.kind === "checking") {
    return (
      <div className={styles.examLockCheckingLayer} role="presentation">
        <p aria-live="polite" className={styles.examLockChecking}>Checking exam status…</p>
      </div>
    );
  }

  if (lockState.kind === "unavailable") {
    return (
      <ModalDialog backdropClassName={styles.examLockBackdrop} dialogClassName={styles.examLockDialog} describedBy="exam-status-check-description" labelledBy="exam-status-check-title" role="alertdialog" dismissible={false} onClose={() => undefined}>
          <span className={styles.examLockIcon}><ShieldAlert aria-hidden="true" size={28} /></span>
          <span className={styles.navLabel}>EXAM STATUS UNVERIFIED</span>
          <h1 id="exam-status-check-title">Cannot verify exam status</h1>
          <p id="exam-status-check-description">
            Ordinary learning remains locked until Codestead confirms that no closed-book exam is active. Your locally saved work is preserved.
          </p>
          <button
            className="button button-primary"
            onClick={() => setRefreshAttempt((attempt) => attempt + 1)}
            type="button"
          >
            Check exam status again
          </button>
          <small>Reconnect or reload this page if status checks remain unavailable.</small>
        </ModalDialog>
    );
  }

  if (lockState.kind === "unlocked" || alreadyInExam) return null;

  if (lockState.cleanup !== "ready") {
    const failed = lockState.cleanup === "error";
    return (
      <ModalDialog backdropClassName={styles.examLockBackdrop} dialogClassName={styles.examLockDialog} describedBy="active-exam-cleanup-description" labelledBy="active-exam-cleanup-title" role="alertdialog" dismissible={false} onClose={() => undefined}>
          <span className={styles.examLockIcon}><ShieldAlert aria-hidden="true" size={28} /></span>
          <span className={styles.navLabel}>CLOSED-BOOK EXAM ACTIVE</span>
          <h1 id="active-exam-cleanup-title">
            {failed ? "Private browser cleanup needs retry" : "Preparing private exam recovery"}
          </h1>
          <p id="active-exam-cleanup-description">
            Ordinary learning remains locked while Codestead removes lesson drafts from this browser. Exam recovery is preserved.
          </p>
          {failed ? (
            <button
              className="button button-primary"
              onClick={() => { void prepareClosedBookEntry(lockState.exam); }}
              type="button"
            >
              Retry browser storage cleanup
            </button>
          ) : <small>Preparing private browser storage...</small>}
        </ModalDialog>
    );
  }

  return (
    <ModalDialog backdropClassName={styles.examLockBackdrop} dialogClassName={styles.examLockDialog} describedBy="active-exam-lock-description" labelledBy="active-exam-lock-title" role="alertdialog" dismissible={false} onClose={() => undefined}>
        <span className={styles.examLockIcon}><ShieldAlert aria-hidden="true" size={28} /></span>
        <span className={styles.navLabel}>CLOSED-BOOK EXAM ACTIVE</span>
        <h1 id="active-exam-lock-title">Return to your exam workspace</h1>
        <p id="active-exam-lock-description">
          {lockState.exam.courseTitle} - {lockState.exam.moduleTitle} is still timed. Lessons, Codestead, practice games, general code runs, files, and project work remain server-locked until it is submitted or finalized.
        </p>
        <Link className="button button-primary" data-dialog-initial-focus href={`/exams/${lockState.exam.sessionId}`} ref={resumeRef}>
          <ClipboardCheck size={16} /> Resume timed exam
        </Link>
        <small>The server timer continues. This screen does not decide misconduct; navigation and focus evidence remains available for human review.</small>
      </ModalDialog>
  );
}
