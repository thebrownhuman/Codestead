import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { publicPageMetadata } from "@/lib/seo/metadata";
import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";
import { requireAuth } from "@/lib/http/authz";
import { isApplicationAuthRequired } from "@/lib/security/runtime-policy";

export const metadata: Metadata = publicPageMetadata({
  pathname: "/onboarding",
  title: "Set up your learning profile",
  description: "Complete your approved Codestead account setup, learning preferences, and security requirements.",
});

export default async function OnboardingPage() {
  if (isApplicationAuthRequired()) {
    // Same gate as the learner layout, so a signed-out visitor never downloads
    // the wizard bundle. A temporary-password session still renders the
    // wizard: its status request gets PASSWORD_CHANGE_REQUIRED and shows the
    // password-change step.
    const authz = await requireAuth({ allowPending: true });
    if (!authz.session) {
      const denial = (await authz.response.json().catch(() => ({}))) as { code?: string };
      if (authz.response.status === 401) redirect("/login");
      if (denial.code === "MFA_CHALLENGE_REQUIRED") redirect("/two-factor");
      if (denial.code !== "PASSWORD_CHANGE_REQUIRED") redirect("/login?error=account-inactive");
    }
  }
  return <OnboardingWizard />;
}
