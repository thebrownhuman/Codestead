"use client";

import { BriefcaseBusiness, ExternalLink, Plus, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";

import { errorText } from "@/lib/http/error-text";
import { readJsonBody } from "@/lib/http/json-body";
import { refreshAfterChange } from "@/lib/http/refresh-after-change";
import { serverWarning } from "@/lib/http/server-warning";
import styles from "@/components/milestones/milestones.module.css";
import { withStepUp } from "./step-up-request";

type Course = { id: string; slug: string; title: string; currentVersion: string | null; currentStage: string | null; eligibleForPublishedPrerequisite: boolean };
type Card = {
  id: string; slug: string; path: string; technology: string; title: string; summary: string; futureScope: string;
  status: string; rowVersion: number; market: { claim: string; sourceUrl: string; region: string; observedAt: string; reviewedAt: string; expiresAt: string } | null;
  prerequisites: Array<{ courseId: string; rationale: string }>;
};
type Payload = { cards: Card[]; courses: Course[] };
type FormState = {
  cardId: string | null; expectedVersion: number; slug: string; path: string; technology: string;
  title: string; summary: string; futureScope: string; reason: string; prerequisiteRationales: Record<string,string>;
  marketEnabled: boolean; marketClaim: string; marketSourceUrl: string; marketRegion: string;
  marketObservedAt: string; marketReviewedAt: string; marketExpiresAt: string;
};

const LOAD_FAILED = "The career cards could not be loaded. Try again.";
const SAVE_ERRORS = {
  INVALID_STAGE_TRANSITION: "The card's current status does not allow this. Refresh, then select it again.",
  PREREQUISITE_NOT_VERIFIED: "Every prerequisite needs a course version that is currently verified.",
  SLUG_TAKEN: "Another card already uses this slug. Choose a different one.",
  VERSION_CONFLICT: "This card changed since you opened it. Refresh, then select it again before saving.",
};

async function fetchCareer(): Promise<Payload> {
  const response = await fetch("/api/admin/career", { cache: "no-store" });
  const body = await readJsonBody<Payload & { error: string }>(response);
  if (!response.ok || !body?.cards || !body.courses) throw new Error(body?.error);
  return { cards: body.cards, courses: body.courses };
}

const blank = (): FormState => ({ cardId: null, expectedVersion: 0, slug: "", path: "", technology: "", title: "", summary: "", futureScope: "", reason: "Administrator authored and reviewed this career guidance.", prerequisiteRationales: {}, marketEnabled: false, marketClaim: "", marketSourceUrl: "", marketRegion: "", marketObservedAt: "", marketReviewedAt: "", marketExpiresAt: "" });
function localDateTime(iso: string) { const date = new Date(iso); const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000); return local.toISOString().slice(0,16); }
function isoDateTime(value: string) { const date = new Date(value); if (!Number.isFinite(date.getTime())) throw new Error("Enter valid market dates."); return date.toISOString(); }

export function AdminCareerGuidance() {
  const [data, setData] = useState<Payload | null>(null);
  const [form, setForm] = useState<FormState>(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetchCareer()
      .then((next) => { if (active) setData(next); })
      .catch((cause: unknown) => { if (active) setError(errorText(cause, LOAD_FAILED)); });
    return () => { active = false; };
  }, []);

  async function refresh() {
    setError(null);
    try { setData(await fetchCareer()); }
    catch (cause) { setError(errorText(cause, LOAD_FAILED)); }
  }

  function choose(card: Card) {
    setError(null); setMessage(null);
    setForm({ cardId: card.id, expectedVersion: card.rowVersion, slug: card.slug, path: card.path, technology: card.technology, title: card.title, summary: card.summary, futureScope: card.futureScope, reason: "Administrator reviewed this career guidance and its prerequisites.", prerequisiteRationales: Object.fromEntries(card.prerequisites.map((item) => [item.courseId,item.rationale])), marketEnabled: Boolean(card.market), marketClaim: card.market?.claim ?? "", marketSourceUrl: card.market?.sourceUrl ?? "", marketRegion: card.market?.region ?? "", marketObservedAt: card.market ? localDateTime(card.market.observedAt) : "", marketReviewedAt: card.market ? localDateTime(card.market.reviewedAt) : "", marketExpiresAt: card.market ? localDateTime(card.market.expiresAt) : "" });
  }
  function field<K extends keyof FormState>(key: K, value: FormState[K]) { setForm((current) => ({ ...current, [key]: value })); }
  function toggleCourse(courseId: string) { setForm((current) => { const next={...current.prerequisiteRationales}; if(courseId in next) delete next[courseId]; else next[courseId]="Complete this verified foundation before starting the path."; return {...current,prerequisiteRationales:next}; }); }

  async function submit(action: "save"|"publish"|"retire") {
    setBusy(true); setError(null); setMessage(null);
    try {
      const market = form.marketEnabled ? { claim: form.marketClaim, sourceUrl: form.marketSourceUrl, region: form.marketRegion, observedAt: isoDateTime(form.marketObservedAt), reviewedAt: isoDateTime(form.marketReviewedAt), expiresAt: isoDateTime(form.marketExpiresAt) } : null;
      const response = await withStepUp(() => fetch("/api/admin/career", { method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ requestId:crypto.randomUUID(),cardId:form.cardId,expectedVersion:form.expectedVersion,action,slug:form.slug,path:form.path,technology:form.technology,title:form.title,summary:form.summary,futureScope:form.futureScope,reason:form.reason,market,prerequisites:Object.entries(form.prerequisiteRationales).map(([courseId,rationale])=>({courseId,rationale})) }) }));
      const body = await readJsonBody<{ cards: Card[]; result: { cardId:string }; error: string }>(response);
      if(!response.ok || !body?.result) throw new Error(body?.error);
      const cardId=body.result.cardId;
      const refreshNote = await refreshAfterChange(async () => setData(await fetchCareer()));
      const updated=(body.cards??[]).find((card)=>card.id===cardId);
      if(updated) choose(updated); else setForm(blank());
      setMessage(`${action==="publish"?"Career card published from administrator-reviewed content.":action==="retire"?"Career card retired.":"Draft saved. Publishing remains a separate action."}${serverWarning(body)}${refreshNote}`);
    } catch(cause) { setError(errorText(cause, "It is not certain that the change went through. Refresh to check before you try again.", SAVE_ERRORS)); }
    finally { setBusy(false); }
  }

  const status = data?.cards.find((card) => card.id === form.cardId)?.status;
  return <div className={styles.page}>
    <header className={styles.hero}><div><span className={styles.eyebrow}>Career editorial desk</span><h1>Publish paths, not predictions.</h1><p>Author prerequisites and future scope. Market-demand language is optional, sourced, regional, dated, expiring, and attributable to the administrator.</p></div><div className={styles.heroActions}><button className="button button-secondary" onClick={()=>setForm(blank())} type="button"><Plus size={15}/> New draft</button><button className="button button-secondary" onClick={()=>void refresh()} type="button"><RefreshCw size={15}/> Refresh</button></div></header>
    <aside className={styles.notice}><ShieldCheck size={19}/><span>A card cannot publish when any prerequisite lacks a current verified course version, or when a market claim lacks a source URL, region, observation/review/expiry dates, and administrator identity.</span></aside>
    <div className={styles.adminLayout}>
      <section className={`${styles.panel} card ${styles.adminList}`}><div className={styles.panelHead}><div><h2>Editorial queue</h2><p>{data?.cards.length??0} cards</p></div></div><div className={styles.collection}>{data?.cards.map(card=><button aria-current={form.cardId===card.id} key={card.id} onClick={()=>choose(card)} type="button"><strong>{card.title}</strong><br/><small>{card.technology} · {card.status} · v{card.rowVersion}</small></button>)}</div></section>
      <section className={`${styles.panel} card`}><div className={styles.panelHead}><div><h2>{form.cardId?"Edit career card":"New career draft"}</h2><p>A published card stays public until you retire it; publish it again to show your changes. A retired card can no longer be changed.</p></div></div>
        <div className={styles.form}>
          <div className={styles.fieldGrid}><label>Slug<input value={form.slug} onChange={event=>field("slug",event.target.value.toLowerCase())}/></label><label>Path<input value={form.path} onChange={event=>field("path",event.target.value)}/></label></div>
          <div className={styles.fieldGrid}><label>Technology<input value={form.technology} onChange={event=>field("technology",event.target.value)}/></label><label>Title<input value={form.title} onChange={event=>field("title",event.target.value)}/></label></div>
          <label>Summary<textarea value={form.summary} onChange={event=>field("summary",event.target.value)}/></label>
          <label>Future scope<textarea value={form.futureScope} onChange={event=>field("futureScope",event.target.value)}/></label>
          <fieldset className={styles.checkList}><legend>Verified course prerequisites</legend>{data?.courses.map(course=><label className={styles.checkRow} key={course.id}><input checked={course.id in form.prerequisiteRationales} onChange={()=>toggleCourse(course.id)} type="checkbox"/><span><strong>{course.title} · {course.currentVersion??"no current version"}</strong><small>{course.currentStage??"unpublished"}{course.eligibleForPublishedPrerequisite?" · publishable":" · blocks publication"}</small>{course.id in form.prerequisiteRationales?<input aria-label={`Rationale for ${course.title}`} value={form.prerequisiteRationales[course.id]} onChange={event=>field("prerequisiteRationales",{...form.prerequisiteRationales,[course.id]:event.target.value})}/>:null}</span></label>)}</fieldset>
          <label className={styles.disclosure}><input checked={form.marketEnabled} onChange={event=>field("marketEnabled",event.target.checked)} type="checkbox"/><span><strong>Include a time-sensitive market claim</strong><small>Optional. The claim disappears from learner guidance after expiry until reviewed again.</small></span></label>
          {form.marketEnabled?<><label>Claim<textarea value={form.marketClaim} onChange={event=>field("marketClaim",event.target.value)}/></label><div className={styles.fieldGrid}><label>HTTPS source URL<input type="url" value={form.marketSourceUrl} onChange={event=>field("marketSourceUrl",event.target.value)}/></label><label>Region<input value={form.marketRegion} onChange={event=>field("marketRegion",event.target.value)}/></label></div><div className={styles.fieldGrid}><label>Observed<input type="datetime-local" value={form.marketObservedAt} onChange={event=>field("marketObservedAt",event.target.value)}/></label><label>Reviewed<input type="datetime-local" value={form.marketReviewedAt} onChange={event=>field("marketReviewedAt",event.target.value)}/></label></div><label>Expires<input type="datetime-local" value={form.marketExpiresAt} onChange={event=>field("marketExpiresAt",event.target.value)}/></label>{form.marketSourceUrl?<a className={styles.marketSource} href={form.marketSourceUrl} rel="noreferrer" target="_blank">Open source <ExternalLink size={14}/></a>:null}</>:null}
          <label>Editorial reason<input value={form.reason} onChange={event=>field("reason",event.target.value)}/></label>
          <div className={styles.actions}>{error?<p className={styles.error} role="alert">{error}</p>:null}{message?<p className={styles.success} role="status">{message}</p>:null}<button className="button button-secondary" disabled={busy||status==="published"||status==="retired"} onClick={()=>void submit("save")} type="button">Save draft</button><button className="button button-primary" disabled={busy||!form.cardId||status==="retired"} onClick={()=>void submit("publish")} type="button"><Send size={15}/> Publish reviewed card</button>{form.cardId?<button className="button button-secondary" disabled={busy||status!=="published"} onClick={()=>void submit("retire")} type="button"><BriefcaseBusiness size={15}/> Retire</button>:null}</div>
        </div>
      </section>
    </div>
  </div>;
}
