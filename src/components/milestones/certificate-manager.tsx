"use client";

import { Award, BadgeCheck, ExternalLink, RefreshCw, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { buildLinkedInCertificateUrl } from "@/lib/certificates/linkedin";
import { errorText } from "@/lib/http/error-text";
import { readJsonBody } from "@/lib/http/json-body";
import { refreshAfterChange } from "@/lib/http/refresh-after-change";

import styles from "./milestones.module.css";

type Certificate = {
  id: string; verificationId: string; learnerDisplayName: string; courseTitle: string;
  courseVersion: string; issuedAt: string; status: "valid" | "revoked"; revokedAt: string | null;
  revocationReason: string | null; verificationPath: string;
};
type Candidate = {
  enrollmentId: string; courseTitle: string; courseVersion: string; enrollmentStatus: string;
  masteredConcepts: number; totalConcepts: number; eligible: boolean; alreadyIssued: boolean; reason: string;
};

const LOAD_FAILED = "Your certificates could not be loaded. Try again.";

async function fetchEvidence() {
  const response = await fetch("/api/certificates", { cache: "no-store" });
  const body = await readJsonBody<{ certificates: Certificate[]; candidates: Candidate[]; error: string }>(response);
  if (!response.ok || !body) throw new Error(body?.error);
  return { certificates: body.certificates ?? [], candidates: body.candidates ?? [] };
}

export function CertificateManager({ organizationName }: { organizationName: string }) {
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [issuing, setIssuing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const show = useCallback((evidence: Awaited<ReturnType<typeof fetchEvidence>>) => {
    setCertificates(evidence.certificates);
    setCandidates(evidence.candidates);
  }, []);

  useEffect(() => {
    let active = true;
    void fetchEvidence()
      .then((evidence) => { if (active) show(evidence); })
      .catch((cause: unknown) => { if (active) setError(errorText(cause, LOAD_FAILED)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [show]);

  async function refresh() {
    setLoading(true);
    setError(null);
    try { show(await fetchEvidence()); }
    catch (cause) { setError(errorText(cause, LOAD_FAILED)); }
    finally { setLoading(false); }
  }

  async function issue(enrollmentId: string) {
    setIssuing(enrollmentId);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch("/api/certificates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: crypto.randomUUID(), enrollmentId }),
      });
      const body = await readJsonBody<{ error: string }>(response);
      if (!response.ok || !body) throw new Error(body?.error);
      const refreshNote = await refreshAfterChange(async () => show(await fetchEvidence()));
      setMessage(`Verified certificate issued. Its evidence snapshot is now immutable.${refreshNote}`);
    } catch (cause) {
      setError(errorText(cause, "It is not certain that the certificate was issued. Refresh to check before you try again.", {
        NOT_ELIGIBLE: "This course no longer meets every requirement for a certificate. Refresh to see what is missing.",
      }));
    } finally { setIssuing(null); }
  }

  return (
    <div className={styles.page}>
      <header className={styles.hero}>
        <div>
          <span className={styles.eyebrow}>Evidence-backed credentials</span>
          <h1>Proof you earned, not a participation PDF.</h1>
          <p>Certificates can be issued only for the current verified course version after completion and mastery evidence pass every gate.</p>
        </div>
        <div className={styles.heroActions}>
          <button className="button button-secondary" disabled={loading} onClick={() => void refresh()} type="button">
            <RefreshCw aria-hidden="true" size={16} /> Refresh evidence
          </button>
        </div>
      </header>
      <aside className={styles.notice}><ShieldCheck aria-hidden="true" size={19} /><span>The public verifier shows the course, version, issue date, and validity. Your chosen portfolio name appears only while your published portfolio links the certificate. Scores and mastery details remain private.</span></aside>
      <div aria-live="polite">{error ? <p className={styles.error}>{error}</p> : null}{message ? <p className={styles.success}>{message}</p> : null}</div>

      <section className={`${styles.panel} card`}>
        <div className={styles.panelHead}><div><h2>Certificate checkpoints</h2><p>Each row explains exactly why issuance is available or blocked.</p></div></div>
        {loading ? <p>Checking authoritative evidence…</p> : candidates.length ? (
          <ul className={styles.collection}>
            {candidates.map((candidate) => (
              <li className={styles.collectionItem} key={candidate.enrollmentId}>
                <div>
                  <strong>{candidate.courseTitle} · {candidate.courseVersion}</strong>
                  <p>{candidate.reason}</p>
                  <small>{candidate.masteredConcepts}/{candidate.totalConcepts} covered concepts mastered with valid evidence</small>
                </div>
                <button className="button button-primary" disabled={!candidate.eligible || candidate.alreadyIssued || issuing === candidate.enrollmentId} onClick={() => void issue(candidate.enrollmentId)} type="button">
                  <Award aria-hidden="true" size={16} /> {candidate.alreadyIssued ? "Already issued" : issuing === candidate.enrollmentId ? "Issuing…" : "Issue certificate"}
                </button>
              </li>
            ))}
          </ul>
        ) : <p>No enrolled course is currently certificate-eligible.</p>}
      </section>

      <section aria-labelledby="issued-certificates-title" className={styles.certificateList}>
        <div className={styles.panelHead}><div><h2 id="issued-certificates-title">Issued certificates</h2><p>Verification IDs are opaque bearer links. Share them only when you want someone to verify the credential.</p></div></div>
        {!loading && !certificates.length ? (
          <div className={`${styles.empty} card`}><div><span><BadgeCheck aria-hidden="true" size={28} /></span><h2>No certificates yet.</h2><p>Finish a current verified course and its mastery gates first.</p></div></div>
        ) : certificates.map((certificate) => (
          <article className={`${styles.certificateCard} card`} key={certificate.id}>
            <span className={styles.seal}><BadgeCheck aria-hidden="true" size={25} /></span>
            <div>
              <h3>{certificate.courseTitle} · {certificate.courseVersion}</h3>
              <p>{certificate.learnerDisplayName} · issued {new Date(certificate.issuedAt).toLocaleDateString()} · {certificate.status}</p>
              <small className={styles.verificationId}>{certificate.verificationId}</small>
              {certificate.revocationReason ? <small>Private revocation reason: {certificate.revocationReason}</small> : null}
            </div>
            <div>
              <Link className="button button-secondary" href={certificate.verificationPath} target="_blank">
                Verify <ExternalLink aria-hidden="true" size={15} />
              </Link>
              <a className="button button-secondary" href={`/api/certificates/${certificate.id}/pdf`} download>Download PDF</a>
              {certificate.status === "valid" ? (
                <a className="button button-secondary" href={buildLinkedInCertificateUrl(certificate, organizationName)} target="_blank" rel="noopener noreferrer">
                  Add to LinkedIn <ExternalLink aria-hidden="true" size={15} />
                </a>
              ) : null}
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}
