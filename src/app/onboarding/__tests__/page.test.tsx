import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireAuth: vi.fn(), authRequired: vi.fn() }));
vi.mock("@/lib/http/authz", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/security/runtime-policy", () => ({ isApplicationAuthRequired: mocks.authRequired }));
vi.mock("@/components/onboarding/onboarding-wizard", () => ({ OnboardingWizard: function OnboardingWizard() { return null; } }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));
import OnboardingPage from "../page";

const pending = {
  session: { user: { id: "learner", name: "Learner" }, session: { id: "session" } },
  account: { status: "pending", role: "learner" },
  response: null,
};
const denied = (status: number, body: Record<string, unknown>) => ({
  session: null,
  response: new Response(JSON.stringify(body), { status }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authRequired.mockReturnValue(true);
  mocks.requireAuth.mockResolvedValue(pending);
});

it.each([
  ["a signed-out visitor", denied(401, { error: "Authentication required." }), "/login"],
  ["a session waiting for its MFA challenge", denied(403, { code: "MFA_CHALLENGE_REQUIRED" }), "/two-factor"],
  ["an inactive account", denied(403, { code: "ACCOUNT_NOT_ACTIVE" }), "/login?error=account-inactive"],
])("redirects %s on the server before rendering the wizard", async (_label, authz, destination) => {
  mocks.requireAuth.mockResolvedValue(authz);
  await expect(OnboardingPage()).rejects.toThrow(`redirect:${destination}`);
  expect(mocks.requireAuth).toHaveBeenCalledWith({ allowPending: true });
});

it("renders the wizard for a pending account", async () => {
  const page = await OnboardingPage();
  expect(page.type.name).toBe("OnboardingWizard");
  expect(mocks.requireAuth).toHaveBeenCalledWith({ allowPending: true });
});

it("lets a temporary-password session reach the wizard's password-change step", async () => {
  mocks.requireAuth.mockResolvedValue(denied(403, { code: "PASSWORD_CHANGE_REQUIRED" }));
  const page = await OnboardingPage();
  expect(page.type.name).toBe("OnboardingWizard");
});

it("renders the wizard without an auth lookup in demo mode", async () => {
  mocks.authRequired.mockReturnValue(false);
  const page = await OnboardingPage();
  expect(page.type.name).toBe("OnboardingWizard");
  expect(mocks.requireAuth).not.toHaveBeenCalled();
});
