import { NextResponse } from "next/server";

import { requireAuth } from "@/lib/http/authz";
import { withRateLimit } from "@/lib/security/rate-limit";
import { loadCohortLeaderboards } from "@/lib/social/leaderboard-service";
import { loadVisibleCohortProfiles } from "@/lib/social/profile-service";

export async function GET() {
  const authz = await requireAuth({ closedBookCapability: "community_read" });
  if (!authz.session) return authz.response;
  return withRateLimit(
    { policy: "social_read_user", identity: { kind: "user", value: authz.session.user.id } },
    async () => {
      const [profiles, leaderboards] = await Promise.all([
        loadVisibleCohortProfiles(),
        loadCohortLeaderboards(),
      ]);
      return NextResponse.json(
        {
          profiles,
          leaderboards,
          privacy: "Only explicitly published alias projections with current cohort consent appear. Private learning evidence never leaves the scoring snapshot store.",
        },
        { headers: { "Cache-Control": "private, no-store, max-age=0", "X-Robots-Tag": "noindex, nofollow" } },
      );
    },
  );
}
