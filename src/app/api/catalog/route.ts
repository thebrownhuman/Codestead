import { NextResponse } from "next/server";

import { loadCatalogIndex } from "@/lib/content/catalog-index";
import { requireAuth } from "@/lib/http/authz";

// The search box asks for this when it is first used, so pages do not have to
// carry the full list of courses and skills.
export async function GET() {
  const authz = await requireAuth();
  if (!authz.session) return authz.response;
  return NextResponse.json(
    { courses: await loadCatalogIndex() },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
