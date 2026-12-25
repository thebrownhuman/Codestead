import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AdminCareerGuidance } from "@/components/admin/admin-career-guidance";
import { AdminCertificateManager } from "@/components/admin/admin-certificate-manager";
import { CertificateManager } from "@/components/milestones/certificate-manager";
import { PortfolioEditor } from "@/components/milestones/portfolio-editor";

const CODE = /\b[A-Z]+(?:_[A-Z]+)+\b/u;
const certificate = {
  id: "00000000-0000-4000-8000-000000000001", verificationId: "v1", learnerDisplayName: "Ada", learnerEmail: "ada@example.test",
  courseTitle: "Python", courseVersion: "1.0.0", policyVersion: "1", issuedAt: "2026-01-01T00:00:00.000Z",
  status: "valid", revokedAt: null, revocationReason: null, verificationPath: "/verify/v1",
};
const candidate = {
  enrollmentId: "enrollment-1", courseTitle: "Python", courseVersion: "1.0.0", enrollmentStatus: "completed",
  masteredConcepts: 3, totalConcepts: 3, eligible: true, alreadyIssued: false, reason: "All gates passed.",
};
const card = {
  id: "card-1", slug: "web", path: "Web", technology: "TypeScript", title: "Web developer", summary: "Builds pages.", futureScope: "Wide.",
  status: "draft", rowVersion: 2, market: null, prerequisites: [],
};

/** Reads work until `failReads` is set; every change is answered with `change`. */
function server(reads: object, change: () => Response) {
  const state = { failReads: false };
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method) return change();
    return state.failReads ? Response.json({ error: "Database is restarting." }, { status: 503 }) : Response.json(reads);
  }));
  return state;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("errors a person can read", () => {
  it.each<[string, ReactElement, string]>([
    ["certificates", <CertificateManager key="c" organizationName="Codestead" />, "Your certificates could not be loaded. Try again."],
    ["portfolio", <PortfolioEditor key="p" />, "Your portfolio could not be loaded. Try again."],
    ["issued certificates (admin)", <AdminCertificateManager key="a" />, "The certificates could not be loaded. Try again."],
    ["career guidance", <AdminCareerGuidance key="g" />, "The career cards could not be loaded. Try again."],
  ])("shows no code or browser text when %s cannot be read", async (_label, element, text) => {
    for (const answer of [
      async () => Response.json({ error: "SOMETHING_FAILED" }, { status: 500 }),
      async () => { throw new TypeError("Failed to fetch"); },
    ]) {
      vi.stubGlobal("fetch", vi.fn(answer));
      render(element);
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(CODE);
      expect(document.body.textContent).not.toContain("Failed to fetch");
      cleanup();
    }
  });

  it("explains why a certificate was not issued", async () => {
    server({ certificates: [], candidates: [candidate] }, () => Response.json({ error: "NOT_ELIGIBLE" }, { status: 409 }));
    render(<CertificateManager organizationName="Codestead" />);
    await userEvent.click(await screen.findByRole("button", { name: "Issue certificate" }));
    expect(await screen.findByText(/no longer meets every requirement/u)).toBeInTheDocument();
  });

  it("says that a certificate was issued when only the list cannot be read again", async () => {
    const state = server({ certificates: [], candidates: [candidate] }, () => { state.failReads = true; return Response.json({ certificate }); });
    render(<CertificateManager organizationName="Codestead" />);
    await userEvent.click(await screen.findByRole("button", { name: "Issue certificate" }));
    expect(await screen.findByText(/^Verified certificate issued\..*could not be refreshed/u)).toBeInTheDocument();
    expect(screen.queryByText("Database is restarting.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh evidence" })).toBeEnabled();
  });

  it("explains why a certificate was not revoked, and a refresh clears it", async () => {
    server({ certificates: [certificate] }, () => Response.json({ error: "ALREADY_REVOKED" }, { status: 409 }));
    render(<AdminCertificateManager />);
    await userEvent.click(await screen.findByRole("button", { name: "Review revocation" }));
    await userEvent.type(screen.getByLabelText("Private administrative reason"), "Issued on wrong evidence");
    await userEvent.click(screen.getByRole("button", { name: "Confirm permanent revocation" }));
    expect(await screen.findByText(/already revoked/u)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await vi.waitFor(() => expect(screen.queryByText(/already revoked/u)).not.toBeInTheDocument());
  });

  it("explains why a career card was not saved", async () => {
    server({ cards: [card], courses: [] }, () => Response.json({ error: "VERSION_CONFLICT" }, { status: 409 }));
    render(<AdminCareerGuidance />);
    await userEvent.click(await screen.findByRole("button", { name: /Web developer/u }));
    await userEvent.click(screen.getByRole("button", { name: /save/iu }));
    expect(await screen.findByText(/changed since you opened it/u)).toBeInTheDocument();
  });

  // The server refuses the other actions, so offering them only ends in an error.
  it.each([
    ["draft", ["Save draft", "Publish reviewed card"]],
    ["published", ["Publish reviewed card", "Retire"]],
    ["retired", []],
  ])("offers only the actions that a %s career card allows", async (status, allowed) => {
    server({ cards: [{ ...card, status }], courses: [] }, () => Response.json({}));
    render(<AdminCareerGuidance />);
    await userEvent.click(await screen.findByRole("button", { name: /Web developer/u }));
    const actions = ["Save draft", "Publish reviewed card", "Retire"].map((name) => screen.getByRole("button", { name }));
    expect(actions.filter((button) => !(button as HTMLButtonElement).disabled).map((button) => button.textContent?.trim())).toEqual(allowed);
  });
});
