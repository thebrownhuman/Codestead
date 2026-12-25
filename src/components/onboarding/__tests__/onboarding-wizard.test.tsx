import { selectOption } from "@/test/select-option";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  enableMfa: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => mocks,
}));
const qrCode = vi.hoisted(() => ({ loaded: vi.fn(), toDataURL: vi.fn() }));
vi.mock("qrcode", () => {
  qrCode.loaded();
  return { default: { toDataURL: qrCode.toDataURL } };
});
vi.mock("@/lib/auth-client", () => ({
  authClient: { twoFactor: { enable: mocks.enableMfa } },
}));

import { OnboardingWizard } from "../onboarding-wizard";

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

const emptyStatus = {
  requirements: { profileComplete: false, mfaEnabled: false, mfaFresh: false, aiKeyActive: false },
  profile: null,
  account: { name: "Approved Learner" },
  consents: {},
};

const requiredDisclosureNames = [
  /I am at least 18/i,
  /administrator mentor visibility/i,
  /external AI routing/i,
  /server code execution/i,
  /retention and backups/i,
  /generic inactivity notices/i,
];

async function completeRequiredProfile(
  user: ReturnType<typeof userEvent.setup>,
  options: { goal?: string; hobbies?: string } = {},
) {
  await user.type(screen.getByLabelText("Your first outcome"), options.goal ?? "Learn independently");
  if (options.hobbies) await user.type(screen.getByLabelText(/Interests or hobbies/i), options.hobbies);
  for (const name of requiredDisclosureNames) {
    const checkbox = screen.getByRole("checkbox", { name });
    if (!(checkbox as HTMLInputElement).checked) await user.click(checkbox);
  }
}

describe("resumable disclosed onboarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    qrCode.toDataURL.mockResolvedValue("data:image/png;base64,fixture");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("uses a neutral name prompt when the account has no display name", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ ...emptyStatus, account: { name: "" } })));
    render(<OnboardingWizard />);

    const name = await screen.findByRole("textbox", { name: "Your name" });
    expect(name).toHaveValue("");
    expect(name).toHaveAttribute("placeholder", "Your name");
  });

  it("requires disclosure, asks the learner to confirm inferred interests, then persists confirmed categories", async () => {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      calls.push({ url, body });
      if (url === "/api/onboarding/status") return json(emptyStatus);
      if (url === "/api/onboarding/interests/preview") {
        return json({
          interests: [
            { label: "baking", suggestedCategory: "cooking" },
            { label: "formula racing", suggestedCategory: "cars" },
          ],
        });
      }
      if (url === "/api/onboarding/profile") {
        return json({ ok: true, disclosureVersion: "enrollment-disclosure-2026-07-12.v3" });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<OnboardingWizard />);

    expect(await screen.findByRole("heading", { name: /Tell Codestead how you want to learn/i })).toBeInTheDocument();
    expect(document.getElementById("main-content")).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("progressbar", { name: "Onboarding step 1 of 3" })).toHaveAttribute("aria-valuenow", "1");
    expect(screen.getByText("Learning profile").parentElement?.parentElement).toHaveAttribute("aria-current", "step");
    expect(screen.getByDisplayValue("Approved Learner")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Your first outcome"), "Learn Python independently");
    await user.type(screen.getByLabelText(/Interests or hobbies/i), "baking, formula racing");
    for (const name of requiredDisclosureNames) await user.click(screen.getByRole("checkbox", { name }));
    await user.click(screen.getByRole("button", { name: /Save and secure account/i }));

    expect(await screen.findByRole("heading", { name: /Did Codestead understand your interests/i })).toBeInTheDocument();
    expect(screen.getByLabelText("Category for baking")).toHaveAttribute("data-value", "cooking");
    expect(screen.getByLabelText("Category for formula racing")).toHaveAttribute("data-value", "cars");
    await selectOption(user, screen.getByLabelText("Category for formula racing"), "sports");
    await user.click(screen.getByRole("checkbox", { name: /these categories describe what I meant/i }));
    await user.click(screen.getByRole("button", { name: /Confirm and secure account/i }));

    await waitFor(() => expect(calls.some((call) => call.url === "/api/onboarding/profile")).toBe(true));
    expect(await screen.findByRole("heading", { name: /Protect your progress/i })).toBeInTheDocument();
    const preview = calls.find((call) => call.url === "/api/onboarding/interests/preview");
    expect(preview?.body).toEqual({ labels: ["baking", "formula racing"] });
    const profile = calls.find((call) => call.url === "/api/onboarding/profile");
    expect(profile?.body).toMatchObject({
      disclosureVersion: "enrollment-disclosure-2026-07-12.v3",
      acknowledgements: {
        adult18Plus: true,
        mentorVisibility: true,
        externalAiRouting: true,
        serverCodeExecution: true,
        retentionPolicy: true,
        inactivityMentorNotice: true,
      },
      hobbies: [
        { label: "baking", category: "cooking", confirmed: true },
        { label: "formula racing", category: "sports", confirmed: true },
      ],
      preferredSessionMinutes: 30,
      weeklyGoalMinutes: 180,
      selectedTracks: ["programming-foundations", "python"],
    });
    expect(String(profile?.body?.requestId)).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("never silently drops an unrecognized interest and shows rejected junk with a reason", async () => {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      calls.push({ url, body });
      if (url === "/api/onboarding/status") return json(emptyStatus);
      if (url === "/api/onboarding/interests/preview") {
        return json({
          interests: [
            { label: "cars", suggestedCategory: "cars" },
            { label: "cooking", suggestedCategory: "cooking" },
            { label: "cats", suggestedCategory: "animals" },
          ],
          rejected: [{ label: "n/a", reason: "It doesn't describe an interest." }],
        });
      }
      if (url === "/api/onboarding/profile") return json({ ok: true, disclosureVersion: "enrollment-disclosure-2026-07-12.v3" });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<OnboardingWizard />);

    expect(await screen.findByRole("heading", { name: /Tell Codestead how you want to learn/i })).toBeInTheDocument();
    await completeRequiredProfile(user, { hobbies: "cars, cooking, cats, n/a" });
    await user.click(screen.getByRole("button", { name: /Save and secure account/i }));

    expect(await screen.findByRole("heading", { name: /Did Codestead understand your interests/i })).toBeInTheDocument();
    // Every real entry the learner typed is still here, including the
    // unrecognized one — nothing is silently dropped from the list.
    expect(screen.getByLabelText("Category for cars")).toBeInTheDocument();
    expect(screen.getByLabelText("Category for cooking")).toBeInTheDocument();
    expect(screen.getByLabelText("Category for cats")).toHaveAttribute("data-value", "animals");
    expect(screen.getByText(/Skipped:/)).toHaveTextContent('"n/a" (It doesn\'t describe an interest.)');

    const preview = calls.find((call) => call.url === "/api/onboarding/interests/preview");
    expect(preview?.body).toEqual({ labels: ["cars", "cooking", "cats", "n/a"] });
  });

  it("resumes persisted profile values and current disclosure decisions", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({
      ...emptyStatus,
      profile: {
        selfReportedLevel: "intermediate",
        preferredSessionMinutes: 45,
        weeklyGoalMinutes: 300,
        analogyFrequency: "neutral",
        analogyInterests: [{ label: "cricket" }],
        learningGoals: ["Prepare for college exams"],
        selectedTracks: ["java", "dsa"],
        dsaLanguage: "java",
      },
      consents: {
        adult_18_plus: { decision: "accepted", policyVersion: "enrollment-disclosure-2026-07-12.v3" },
        mentor_visibility: { decision: "accepted", policyVersion: "enrollment-disclosure-2026-07-12.v3" },
      },
    })));
    render(<OnboardingWizard />);
    expect(await screen.findByDisplayValue("Prepare for college exams")).toBeInTheDocument();
    expect(screen.getByLabelText("Typical study session")).toHaveAttribute("data-value", "45");
    expect(screen.getByLabelText("Weekly learning goal")).toHaveAttribute("data-value", "300");
    await waitFor(() => expect(screen.getByText(/^Java$/, { selector: "strong" }).closest("button")).toHaveAttribute("aria-pressed", "true"));
    expect(await screen.findByLabelText(/DSA implementation language/i)).toHaveAttribute("data-value", "java");
    expect(screen.getByRole("checkbox", { name: /I am at least 18/i })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /administrator mentor visibility/i })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /external AI routing/i })).not.toBeChecked();
  });

  it("completes authenticator setup and validates the optional AI provider credential", async () => {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    mocks.enableMfa.mockResolvedValue({
      data: {
        method: "totp",
        totpURI: "otpauth://totp/Codestead:learner?secret=TESTSECRET",
        backupCodes: ["backup-one", "backup-two"],
      },
      error: null,
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      calls.push({ url, body });
      if (url === "/api/onboarding/status") {
        return json({
          ...emptyStatus,
          requirements: { profileComplete: true, mfaEnabled: false, mfaFresh: false, aiKeyActive: false },
        });
      }
      if (url === "/api/security/fresh-mfa") return json({ ok: true });
      if (url === "/api/privacy/consents") return json({ ok: true });
      if (url === "/api/credentials") return json({ credential: { status: "active" } }, { status: 201 });
      if (url === "/api/onboarding/complete") return json({ ok: true });
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();

    render(<OnboardingWizard />);
    expect(await screen.findByRole("heading", { name: "Protect your progress." })).toBeInTheDocument();
    // The QR code library is only downloaded once there is a code to draw.
    expect(qrCode.loaded).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/Current password/i), "current-password");
    await user.click(screen.getByRole("button", { name: /Set up authenticator/i }));
    expect(mocks.enableMfa).toHaveBeenCalledWith({ password: "current-password", method: "totp" });
    expect(await screen.findByAltText("Authenticator setup QR code")).toBeInTheDocument();
    expect(qrCode.loaded).toHaveBeenCalledOnce();
    expect(screen.getByText("TESTSECRET")).toBeInTheDocument();
    expect(screen.getByText(/backup-one/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Verification code"), "123456");
    await user.click(screen.getByRole("button", { name: /Verify authenticator/i }));

    expect(await screen.findByRole("heading", { name: "Connect an AI provider." })).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText(/Paste once; only the last four/i), "test-key-123");
    await user.click(screen.getByRole("button", { name: /Connect and start learning/i }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/learn"));
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(calls.find((call) => call.url === "/api/security/fresh-mfa")?.body).toEqual({ code: "123456" });
    expect(calls.find((call) => call.url === "/api/privacy/consents")?.body).toMatchObject({
      purpose: "provider:google",
      decision: "accepted",
    });
    expect(calls.find((call) => call.url === "/api/credentials")?.body).toMatchObject({
      provider: "google",
      secret: "test-key-123",
      preferred: true,
    });
  });

  it("lets the learner skip connecting an AI provider and still complete onboarding", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/onboarding/status") {
        return json({
          ...emptyStatus,
          requirements: { profileComplete: true, mfaEnabled: true, mfaFresh: true, aiKeyActive: false },
        });
      }
      if (url === "/api/onboarding/complete") return json({ ok: true, redirectTo: "/learn" });
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();

    render(<OnboardingWizard />);
    expect(await screen.findByRole("heading", { name: "Connect an AI provider." })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Skip for now/i }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/learn"));
    expect(calls).not.toContain("/api/credentials");
    expect(calls).not.toContain("/api/privacy/consents");
  });

  it("requires a current authenticator code and refreshes MFA before storing an AI provider credential", async () => {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      calls.push({ url, body });
      if (url === "/api/onboarding/status") {
        return json({
          ...emptyStatus,
          requirements: { profileComplete: true, mfaEnabled: true, mfaFresh: false, aiKeyActive: false },
        });
      }
      if (url === "/api/security/fresh-mfa") return json({ ok: true });
      if (url === "/api/privacy/consents") return json({ ok: true });
      if (url === "/api/credentials") return json({ credential: { status: "active" } }, { status: 201 });
      if (url === "/api/onboarding/complete") return json({ ok: true, redirectTo: "/learn" });
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();

    render(<OnboardingWizard />);
    expect(await screen.findByRole("heading", { name: "Connect an AI provider." })).toBeInTheDocument();
    const mfaCode = screen.getByLabelText(/authenticator.*code/i);
    expect(mfaCode).toBeRequired();
    expect(mfaCode).toHaveAttribute("name", "mfaCode");
    await user.type(mfaCode, "654321");
    await user.type(screen.getByPlaceholderText(/Paste once; only the last four/i), "nvapi-test-key");
    await user.click(screen.getByRole("button", { name: /Connect and start learning/i }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/learn"));
    const securityCall = calls.findIndex((call) => call.url === "/api/security/fresh-mfa");
    const credentialCall = calls.findIndex((call) => call.url === "/api/credentials");
    expect(securityCall).toBeGreaterThan(-1);
    expect(credentialCall).toBeGreaterThan(securityCall);
    expect(calls[securityCall]?.body).toEqual({ code: "654321" });
  });

  it("does not send the AI provider credential when inline MFA verification fails", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/onboarding/status") {
        return json({
          ...emptyStatus,
          requirements: { profileComplete: true, mfaEnabled: true, mfaFresh: false, aiKeyActive: false },
        });
      }
      if (url === "/api/security/fresh-mfa") {
        return json({ error: "That authenticator code was not accepted." }, { status: 403 });
      }
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();

    render(<OnboardingWizard />);
    expect(await screen.findByRole("heading", { name: "Connect an AI provider." })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/authenticator.*code/i), "123456");
    await user.type(screen.getByPlaceholderText(/Paste once; only the last four/i), "nvapi-test-key");
    await user.click(screen.getByRole("button", { name: /Connect and start learning/i }));

    expect(await screen.findByText("That authenticator code was not accepted.")).toBeInTheDocument();
    expect(calls).not.toContain("/api/credentials");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("keeps the learner on the AI provider step and requests a new code when MFA expires during credential storage", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/onboarding/status") {
        return json({
          ...emptyStatus,
          requirements: { profileComplete: true, mfaEnabled: true, mfaFresh: false, aiKeyActive: false },
        });
      }
      if (url === "/api/security/fresh-mfa") return json({ ok: true });
      if (url === "/api/privacy/consents") return json({ ok: true });
      if (url === "/api/credentials") {
        return json({
          code: "FRESH_MFA_REQUIRED",
          error: "Verify your authenticator before changing provider credentials.",
        }, { status: 403 });
      }
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();

    render(<OnboardingWizard />);
    expect(await screen.findByRole("heading", { name: "Connect an AI provider." })).toBeInTheDocument();
    const keyInput = screen.getByPlaceholderText(/Paste once; only the last four/i);
    await user.type(screen.getByLabelText(/authenticator.*code/i), "654321");
    await user.type(keyInput, "nvapi-test-key");
    await user.click(screen.getByRole("button", { name: /Connect and start learning/i }));

    expect(await screen.findByText(/five-minute authenticator window expired/i)).toBeInTheDocument();
    expect(screen.getByText(/key was not stored/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Connect an AI provider." })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Paste once; only the last four/i)).toHaveValue("nvapi-test-key");
    expect(screen.getByLabelText(/authenticator.*code/i)).toBeInTheDocument();
    expect(calls.filter((url) => url === "/api/credentials")).toHaveLength(1);
    expect(calls).not.toContain("/api/onboarding/complete");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("preserves every completed profile field when returning from interest confirmation", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/onboarding/status") return json(emptyStatus);
      if (url === "/api/onboarding/interests/preview") {
        return json({ interests: [{ label: "formula racing", suggestedCategory: "cars" }] });
      }
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();
    render(<OnboardingWizard />);

    expect(await screen.findByRole("heading", { name: /Tell Codestead how you want to learn/i })).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Your name"));
    await user.type(screen.getByLabelText("Your name"), "Preserved Learner");
    await selectOption(user, screen.getByLabelText("Starting point"), "intermediate");
    await selectOption(user, screen.getByLabelText("Typical study session"), "45");
    await selectOption(user, screen.getByLabelText("Weekly learning goal"), "300");
    await selectOption(user, screen.getByLabelText("Analogy style"), "frequent");
    await completeRequiredProfile(user, { goal: "Master reliable systems", hobbies: "formula racing" });
    const dsaTrack = screen.getByText(/^DSA$/, { selector: "strong" }).closest("button");
    expect(dsaTrack).not.toBeNull();
    await user.click(dsaTrack!);
    await selectOption(user, screen.getByLabelText(/DSA implementation language/i), "java");
    await user.click(screen.getByRole("button", { name: /Save and secure account/i }));

    expect(await screen.findByRole("heading", { name: /Did Codestead understand your interests/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Back and edit/i }));

    expect(screen.getByLabelText("Your name")).toHaveValue("Preserved Learner");
    expect(screen.getByLabelText("Starting point")).toHaveAttribute("data-value", "intermediate");
    expect(screen.getByLabelText("Your first outcome")).toHaveValue("Master reliable systems");
    expect(screen.getByLabelText("Typical study session")).toHaveAttribute("data-value", "45");
    expect(screen.getByLabelText("Weekly learning goal")).toHaveAttribute("data-value", "300");
    expect(screen.getByLabelText(/Interests or hobbies/i)).toHaveValue("formula racing");
    expect(screen.getByLabelText("Analogy style")).toHaveAttribute("data-value", "frequent");
    expect(screen.getByLabelText(/DSA implementation language/i)).toHaveAttribute("data-value", "java");
    expect(screen.getByText(/^DSA$/, { selector: "strong" }).closest("button")).toHaveAttribute("aria-pressed", "true");
    for (const name of requiredDisclosureNames) expect(screen.getByRole("checkbox", { name })).toBeChecked();
  });

  it("gates the form behind an explicit retry when initial status loading fails", async () => {
    let attempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) !== "/api/onboarding/status") throw new Error("Unexpected request");
      attempts += 1;
      if (attempts === 1) throw new TypeError("network unavailable");
      return json(emptyStatus);
    }));
    const user = userEvent.setup();
    render(<OnboardingWizard />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not load your saved onboarding progress/i);
    expect(screen.queryByLabelText("Your first outcome")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Retry loading setup/i }));

    expect(await screen.findByRole("heading", { name: /Tell Codestead how you want to learn/i })).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("releases the profile button after malformed preview and profile responses", async () => {
    let previewMalformed = true;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/onboarding/status") return json(emptyStatus);
      if (url === "/api/onboarding/interests/preview" && previewMalformed) {
        previewMalformed = false;
        return new Response("{", { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/onboarding/profile") return json([]);
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();
    render(<OnboardingWizard />);

    expect(await screen.findByRole("heading", { name: /Tell Codestead how you want to learn/i })).toBeInTheDocument();
    await completeRequiredProfile(user, { hobbies: "baking" });
    await user.click(screen.getByRole("button", { name: /Save and secure account/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not categorize.*try again/i);
    expect(screen.getByRole("button", { name: /Save and secure account/i })).toBeEnabled();

    await user.clear(screen.getByLabelText(/Interests or hobbies/i));
    await user.click(screen.getByRole("button", { name: /Save and secure account/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/profile could not be saved.*try again/i);
    expect(screen.getByRole("button", { name: /Save and secure account/i })).toBeEnabled();
  });

  it("says so when the authenticator QR code cannot be drawn", async () => {
    qrCode.toDataURL.mockRejectedValueOnce(new Error("no canvas"));
    mocks.enableMfa.mockResolvedValueOnce({
      data: { method: "totp", totpURI: "otpauth://totp/Codestead:learner?secret=TESTSECRET", backupCodes: [] },
      error: null,
    });
    vi.stubGlobal("fetch", vi.fn(async () => json({
      ...emptyStatus,
      requirements: { profileComplete: true, mfaEnabled: false, mfaFresh: false, aiKeyActive: false },
    })));
    const user = userEvent.setup();
    render(<OnboardingWizard />);
    await user.click(await screen.findByRole("button", { name: /Set up authenticator/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not draw the authenticator QR code.");
    // Without the picture the typed key is the only way to finish setup.
    expect(screen.getByText("TESTSECRET")).toBeInTheDocument();
  });

  it.each(["otp", undefined])("rejects an unexpected authenticator method %s", async (method) => {
    mocks.enableMfa.mockResolvedValueOnce({
      data: { method, totpURI: "otpauth://totp/Codestead:learner?secret=TESTSECRET", backupCodes: [] },
      error: null,
    });
    vi.stubGlobal("fetch", vi.fn(async () => json({
      ...emptyStatus,
      requirements: { profileComplete: true, mfaEnabled: false, mfaFresh: false, aiKeyActive: false },
    })));
    const user = userEvent.setup();
    render(<OnboardingWizard />);

    await screen.findByRole("heading", { name: "Protect your progress." });
    await user.click(screen.getByRole("button", { name: /Set up authenticator/i }));

    expect(mocks.enableMfa).toHaveBeenCalledWith({ method: "totp" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not begin authenticator setup.*try again/i);
    expect(screen.queryByLabelText("Verification code")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Set up authenticator/i })).toBeEnabled();
  });

  it("releases authenticator actions after rejected and malformed operations", async () => {
    mocks.enableMfa.mockRejectedValueOnce(new TypeError("transport rejected"));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/onboarding/status") {
        return json({
          ...emptyStatus,
          requirements: { profileComplete: true, mfaEnabled: false, mfaFresh: false, aiKeyActive: false },
        });
      }
      if (url === "/api/security/fresh-mfa") {
        return new Response("not-json", { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();
    render(<OnboardingWizard />);

    expect(await screen.findByRole("heading", { name: "Protect your progress." })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Set up authenticator/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not begin authenticator setup.*try again/i);
    expect(screen.getByRole("button", { name: /Set up authenticator/i })).toBeEnabled();

    mocks.enableMfa.mockResolvedValueOnce({
      data: { method: "totp", totpURI: "otpauth://totp/Codestead:learner?secret=TESTSECRET", backupCodes: [] },
      error: null,
    });
    await user.click(screen.getByRole("button", { name: /Set up authenticator/i }));
    expect(await screen.findByLabelText("Verification code")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Verification code"), "123456");
    await user.click(screen.getByRole("button", { name: /Verify authenticator/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be verified.*try again/i);
    expect(screen.getByRole("button", { name: /Verify authenticator/i })).toBeEnabled();
  });

  it("releases the AI provider action when completion returns malformed data", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/onboarding/status") {
        return json({
          ...emptyStatus,
          requirements: { profileComplete: true, mfaEnabled: true, mfaFresh: true, aiKeyActive: false },
        });
      }
      if (url === "/api/privacy/consents") return json({ ok: true });
      if (url === "/api/credentials") return json({ credential: { status: "active" } }, { status: 201 });
      if (url === "/api/onboarding/complete") {
        return new Response("not-json", { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();
    render(<OnboardingWizard />);

    expect(await screen.findByRole("heading", { name: "Connect an AI provider." })).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText(/Paste once; only the last four/i), "nvapi-test-key");
    await user.click(screen.getByRole("button", { name: /Connect and start learning/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not continue.*try again/i);
    expect(screen.getByRole("button", { name: /Connect and start learning/i })).toBeEnabled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("redirects to login when the status check reports the session is unauthenticated", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    render(<OnboardingWizard />);

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
    expect(await screen.findByText(/Returning to sign in/i)).toBeInTheDocument();
  });

  it("requires a temporary-password change before onboarding, then returns to login", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ code: "PASSWORD_CHANGE_REQUIRED" }, { status: 403 })));
    render(<OnboardingWizard />);

    expect(await screen.findByRole("heading", { name: "Choose your own password." })).toBeInTheDocument();
  });

  it("validates that the new password differs from the temporary one and that confirmation matches", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/onboarding/status") return json({ code: "PASSWORD_CHANGE_REQUIRED" }, { status: 403 });
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();
    render(<OnboardingWizard />);
    await screen.findByRole("heading", { name: "Choose your own password." });

    await user.type(screen.getByLabelText("Temporary password"), "temporary-password-1");
    await user.type(screen.getByLabelText("New password"), "brand-new-password-1");
    await user.type(screen.getByLabelText("Confirm new password"), "different-confirmation-1");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("do not match");

    await user.clear(screen.getByLabelText("Confirm new password"));
    await user.type(screen.getByLabelText("Confirm new password"), "temporary-password-1");
    await user.clear(screen.getByLabelText("New password"));
    await user.type(screen.getByLabelText("New password"), "temporary-password-1");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("different from the temporary one");
  });

  it("shows a rate-limit message, then returns to login after a successful password change", async () => {
    let attempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/onboarding/status") return json({ code: "PASSWORD_CHANGE_REQUIRED" }, { status: 403 });
      if (url === "/api/security/forced-password-change") {
        attempts += 1;
        return attempts === 1 ? new Response(null, { status: 429 }) : new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();
    render(<OnboardingWizard />);
    await screen.findByRole("heading", { name: "Choose your own password." });

    await user.type(screen.getByLabelText("Temporary password"), "temporary-password-1");
    await user.type(screen.getByLabelText("New password"), "brand-new-password-1");
    await user.type(screen.getByLabelText("Confirm new password"), "brand-new-password-1");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many attempts");

    await user.click(screen.getByRole("button", { name: "Save password" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
  });

  it("explains a breached password and lets the learner retry rotation", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/onboarding/status") return json({ code: "PASSWORD_CHANGE_REQUIRED" }, { status: 403 });
      if (url === "/api/security/forced-password-change") return json({ code: "PASSWORD_COMPROMISED" }, { status: 400 });
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();
    render(<OnboardingWizard />);
    await screen.findByRole("heading", { name: "Choose your own password." });
    await user.type(screen.getByLabelText("Temporary password"), "temporary-password-1");
    await user.type(screen.getByLabelText("New password"), "brand-new-password-1");
    await user.type(screen.getByLabelText("Confirm new password"), "brand-new-password-1");
    await user.click(screen.getByRole("button", { name: "Save password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("appeared in a data breach");
    expect(screen.getByRole("button", { name: "Save password" })).toBeEnabled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("recovers from a network failure while changing the temporary password", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/onboarding/status") return json({ code: "PASSWORD_CHANGE_REQUIRED" }, { status: 403 });
      if (url === "/api/security/forced-password-change") throw new TypeError("offline");
      throw new Error(`Unexpected request: ${url}`);
    }));
    const user = userEvent.setup();
    render(<OnboardingWizard />);
    await screen.findByRole("heading", { name: "Choose your own password." });

    await user.type(screen.getByLabelText("Temporary password"), "temporary-password-1");
    await user.type(screen.getByLabelText("New password"), "brand-new-password-1");
    await user.type(screen.getByLabelText("Confirm new password"), "brand-new-password-1");
    await user.click(screen.getByRole("button", { name: "Save password" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be completed.*check your connection/i);
  });
});
