"use client";

import Link from "next/link";
import { Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { CatalogCourse } from "@/lib/content/catalog-index";
import styles from "./app-shell.module.css";

const CATALOG_TIMEOUT_MS = 15_000;

async function fetchCatalog(): Promise<readonly CatalogCourse[]> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), CATALOG_TIMEOUT_MS);
  try {
    const response = await fetch("/api/catalog", { headers: { accept: "application/json" }, signal: controller.signal });
    const body = await response.json() as { courses?: unknown };
    if (!response.ok || !Array.isArray(body.courses)) throw new Error("The course list could not be read.");
    return body.courses as CatalogCourse[];
  } finally {
    window.clearTimeout(timeout);
  }
}

/** Without `catalog`, the list is requested when the search box is first used. */
export function CatalogSearch({ catalog, onNavigate, onShortcut }: {
  catalog?: readonly CatalogCourse[];
  onNavigate: () => void;
  onShortcut?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [courses, setCourses] = useState(catalog);
  const [failed, setFailed] = useState(false);
  const loading = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    if (courses || loading.current) return;
    loading.current = true;
    setFailed(false);
    try {
      setCourses(await fetchCatalog());
    } catch {
      setFailed(true);
    } finally {
      loading.current = false;
    }
  }, [courses]);
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        const target = event.target;
        if (target instanceof Element && (
          target.closest('.monaco-editor, textarea, [contenteditable]:not([contenteditable="false"])')
          || (target.closest("input") && target !== inputRef.current)
        )) return;
        event.preventDefault();
        onShortcut?.();
        // Let the shell open its mobile drawer before focusing an inert input.
        queueMicrotask(() => inputRef.current?.focus());
      }
    }
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, [onShortcut]);
  const items = useMemo(() => (courses ?? []).flatMap((course) => {
    const href = `/courses/${encodeURIComponent(course.id)}`;
    return [
      { id: course.id, title: course.title, courseTitle: course.title, href },
      ...course.skills.map((skill) => ({
        id: skill.id, title: skill.title, courseTitle: course.title, href: `${href}/skills/${encodeURIComponent(skill.id)}`,
      })),
    ];
  }), [courses]);
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const results = tokens.length ? items.filter((item) => {
    const text = `${item.title} ${item.courseTitle} ${item.id}`.toLocaleLowerCase();
    return tokens.every((token) => text.includes(token));
  }) : [];
  const status = failed ? "Search is not available right now."
    : !courses ? "Loading courses and skills…"
      : results.length > 20 ? `Showing 20 of ${results.length}`
        : results.length ? `${results.length} results` : "No courses or skills found. Try another search.";
  return <div className={styles.catalogSearch} onKeyDown={(event) => {
    if (event.key === "Escape") { event.stopPropagation(); setQuery(""); inputRef.current?.focus(); }
  }}>
    <label className={styles.searchBox}>
      <Search size={16} aria-hidden="true" />
      <input ref={inputRef} type="search" aria-label="Search courses and skills" aria-controls={tokens.length ? "catalog-search-results" : undefined} aria-keyshortcuts="Control+k Meta+k" placeholder="Search courses and skills" value={query} onChange={(event) => setQuery(event.target.value)} onFocus={() => void load()} />
    </label>
    {tokens.length > 0 && <div id="catalog-search-results" className={styles.searchResults}>
      <p role="status">{status}</p>
      {failed && <button className="button button-secondary" onClick={() => { void load(); inputRef.current?.focus(); }} type="button">Try again</button>}
      {results.length > 0 && <ul>{results.slice(0, 20).map((item) => <li key={item.href}><Link href={item.href} onClick={() => { setQuery(""); onNavigate(); }}>{item.title} · {item.courseTitle}</Link></li>)}</ul>}
    </div>}
  </div>;
}
