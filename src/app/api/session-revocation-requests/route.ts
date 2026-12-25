import { readBoundedJson } from "@/lib/http/bounded-json";
import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";

import { db } from "@/lib/db/client";
import { notification, user } from "@/lib/db/schema";
import { requireAuth } from "@/lib/http/authz";
import { enqueueEmailInTransaction } from "@/lib/notifications/outbox";
import {
  createSessionRevocationSourceVariables,
  requireRevocableSourceVariables,
} from "@/lib/notifications/revocable-source-authority";
import { writeAuditEventInTransaction } from "@/lib/security/audit-writer";
import { withRateLimit } from "@/lib/security/rate-limit";
import {
  createRevocationRequest,
  listSessionControls,
} from "@/lib/session-controls";

import {
  secureSessionResponse,
  sessionJson,
} from "../sessions/_http";

const bodySchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    reason: z.string().trim().min(12).max(500),
  })
  .strict();

export async function GET() {
  const authz = await requireAuth();
  if (!authz.session) return secureSessionResponse(authz.response);
  const result = await listSessionControls(
    authz.session.user.id,
    authz.session.session.id,
  );
  return sessionJson({ revocationRequests: result.revocationRequests });
}

export async function POST(request: NextRequest) {
  const authz = await requireAuth();
  if (!authz.session) return secureSessionResponse(authz.response);
  return withRateLimit(
    { policy: "session_revocation_user", identity: { kind: "user", value: authz.session.user.id } },
    async () => {
  if (authz.account.role !== "learner") {
    return sessionJson({ error: "This request flow is for learner devices." }, 403);
  }
  const jsonBody = await readBoundedJson(request);
  if (jsonBody.response?.status === 413) return jsonBody.response;
  const body = bodySchema.safeParse(jsonBody.value);
  if (!body.success) {
    return sessionJson(
      { error: "Select your device and provide a clear reason (12–500 characters)." },
      400,
    );
  }
  const learner = authz.session.user;
  // One transaction: a request that administrators never heard about would
  // stay pending, and the learner could not send another one.
  const requestId = await db.transaction(async (tx) => {
    const revocation = await createRevocationRequest(tx, {
      userId: learner.id,
      sessionId: body.data.sessionId,
      reason: body.data.reason,
    });
    if (!revocation) return null;
    if (revocation.created) {
      const admins = await tx
        .select({ id: user.id, email: user.email, name: user.name })
        .from(user)
        .where(and(
          eq(user.role, "admin"),
          eq(user.status, "active"),
          eq(user.banned, false),
        ));
      const applicationUrl = process.env.APP_URL ?? "http://localhost:3000";
      const actionUrl = new URL(`/admin/learners/${learner.id}`, applicationUrl).toString();
      if (admins.length > 0) {
        await tx.insert(notification).values(admins.map((admin) => ({
          userId: admin.id,
          type: "session-revocation-requested",
          title: "Device revocation needs review",
          body: `${learner.name} requested revocation of ${revocation.deviceLabel}. Confirm identity before deciding.`,
          actionUrl: `/admin/learners/${learner.id}`,
        })));
      }
      for (const admin of admins) {
        await enqueueEmailInTransaction(tx, {
          to: admin.email,
          userId: admin.id,
          template: "session-revocation-requested",
          variables: requireRevocableSourceVariables(
            createSessionRevocationSourceVariables({
              applicationUrl,
              name: admin.name,
              requestId: revocation.id,
              url: actionUrl,
            }),
          ),
          idempotencySeed: revocation.id,
        });
      }
    }
    await writeAuditEventInTransaction(tx, {
      actorUserId: learner.id,
      subjectUserId: learner.id,
      action: "session.revocation_requested",
      resourceType: "session_revocation_request",
      resourceId: revocation.id,
      outcome: "success",
      metadata: {
        sessionId: body.data.sessionId,
        ...(revocation.created ? {} : { replayed: true }),
      },
    });
    return revocation.id;
  });
  if (!requestId) return sessionJson({ error: "Active session not found." }, 404);
  return sessionJson({ ok: true, requestId }, 201);
    },
  );
}
