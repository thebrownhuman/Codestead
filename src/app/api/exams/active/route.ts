import { requireAuth } from "@/lib/http/authz";

import { findActiveExam } from "../_lib/active-exam";
import { examError, examJson } from "../_lib/http";

export async function GET() {
  const authz = await requireAuth();
  if (!authz.session) return authz.response;
  try {
    return examJson({ exam: await findActiveExam(authz.session.user.id) });
  } catch (error) {
    return examError(error);
  }
}
