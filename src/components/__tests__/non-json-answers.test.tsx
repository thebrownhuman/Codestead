import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { AdminCareerGuidance } from "@/components/admin/admin-career-guidance";
import { AdminCertificateManager } from "@/components/admin/admin-certificate-manager";
import { ExamCatalog } from "@/components/exams/exam-catalog";
import { CertificateManager } from "@/components/milestones/certificate-manager";
import { PortfolioEditor } from "@/components/milestones/portfolio-editor";
import { TrophyCabinet } from "@/components/milestones/trophy-cabinet";
import { FileLibrary } from "@/components/product/file-library";
import { ModuleProjectStudio } from "@/components/projects/module-project-studio";

const PROXY_PAGE = "<html><body><h1>502 Bad Gateway</h1></body></html>";
const PARSER_TEXT = /unexpected token|not valid json|unexpected end|undefined \(reading/iu;

function htmlAnswer(status: number) {
  return new Response(PROXY_PAGE, { status, headers: { "content-type": "text/html" } });
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("a proxy page instead of the API's JSON", () => {
  it.each<[string, ReactElement, string | RegExp]>([
    ["career guidance", <AdminCareerGuidance key="career" />, "The career cards could not be loaded. Try again."],
    ["issued certificates (admin)", <AdminCertificateManager key="admin" />, "The certificates could not be loaded. Try again."],
    ["exam catalog", <ExamCatalog key="exams" />, "Could not load exams."],
    ["certificates", <CertificateManager key="certificates" organizationName="Codestead" />, "Your certificates could not be loaded. Try again."],
    ["portfolio", <PortfolioEditor key="portfolio" />, "Your portfolio could not be loaded. Try again."],
    ["trophies", <TrophyCabinet key="trophies" />, "Trophies could not be loaded."],
    ["files", <FileLibrary key="files" />, "Stored files are temporarily unavailable."],
    ["module projects", <ModuleProjectStudio key="projects" />, "Module projects could not be loaded."],
  ])("shows a readable error for %s, whatever the status", async (_label, element, message) => {
    for (const status of [502, 200]) {
      vi.stubGlobal("fetch", vi.fn(async () => htmlAnswer(status)));
      render(element);
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(PARSER_TEXT);
      cleanup();
    }
  });

  it("does not report a certificate as revoked", async () => {
    const certificate = {
      id: "00000000-0000-4000-8000-000000000001", verificationId: "v1", learnerDisplayName: "Ada", learnerEmail: "ada@example.test",
      courseTitle: "Python", courseVersion: "1.0.0", policyVersion: "1", issuedAt: "2026-01-01T00:00:00.000Z",
      status: "valid", revokedAt: null, revocationReason: null, verificationPath: "/verify/v1",
    };
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => (
      init?.method === "POST" ? htmlAnswer(200) : Response.json({ certificates: [certificate] })
    )));
    const user = userEvent.setup();
    render(<AdminCertificateManager />);

    await user.click(await screen.findByRole("button", { name: "Review revocation" }));
    await user.type(screen.getByLabelText("Private administrative reason"), "Issued on wrong evidence");
    await user.click(screen.getByRole("button", { name: "Confirm permanent revocation" }));

    await waitFor(() => expect(screen.getByText(/^It is not certain that the certificate was revoked\./u)).toBeInTheDocument());
    expect(screen.queryByText(/^Certificate revoked\./u)).not.toBeInTheDocument();
  });
});
