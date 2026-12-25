/**
 * Reloads a list after a change that already went through. A failed reload must
 * not read as a failed change, or the person repeats it; the returned text is
 * added to the success message instead.
 */
export async function refreshAfterChange(load: () => Promise<unknown>): Promise<string> {
  try {
    await load();
    return "";
  } catch {
    return " This list could not be refreshed; reload the page to see the change.";
  }
}
