"use client";

import { type ReactNode, useState } from "react";
import styles from "./admin.module.css";

/**
 * A closed evidence panel. The body is a function because stored evidence and
 * source files are large: it only runs once the panel has been opened.
 */
export function EvidenceDisclosure({ summary, children }: Readonly<{ summary: ReactNode; children: () => ReactNode }>) {
  const [opened, setOpened] = useState(false);
  return <details className={styles.evidenceDisclosure} onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
    <summary>{summary}</summary>
    {opened && children()}
  </details>;
}
