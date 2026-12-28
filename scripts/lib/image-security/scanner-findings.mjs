const MAX_PRINTED_IDS = 3;

/**
 * Turns a Trivy JSON report into one line per file and package, so a failed scan
 * names what it found. Gives "" when there is nothing to name: this text only
 * adds to an error, so it must never replace that error with its own.
 */
export function describeTrivyFindings(reportText) {
  let report;
  try {
    report = JSON.parse(reportText);
  } catch {
    return "";
  }
  if (!Array.isArray(report?.Results)) return "";
  const packages = new Map();
  for (const result of report.Results) {
    if (!Array.isArray(result?.Vulnerabilities)) continue;
    for (const { VulnerabilityID, Severity, PkgName, InstalledVersion } of result.Vulnerabilities) {
      const name = `${result.Target}: ${PkgName} ${InstalledVersion}`;
      const found = packages.get(name) ?? { CRITICAL: [], HIGH: [] };
      found[Severity]?.push(VulnerabilityID);
      packages.set(name, found);
    }
  }
  return [...packages].map(([name, { CRITICAL, HIGH }]) => {
    const ids = [...CRITICAL, ...HIGH];
    const counts = [
      CRITICAL.length ? `${CRITICAL.length} critical` : "",
      HIGH.length ? `${HIGH.length} high` : "",
    ].filter(Boolean).join(", ");
    const more = ids.length > MAX_PRINTED_IDS ? `, and ${ids.length - MAX_PRINTED_IDS} more` : "";
    return `${name}, ${counts} (${ids.slice(0, MAX_PRINTED_IDS).join(", ")}${more})`;
  }).join("\n");
}
