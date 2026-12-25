import { readBoundedJson } from "@/lib/http/bounded-json";
import { and, eq, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/lib/db/client";
import { accessRequest, session } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/http/authz";
import { isUuid } from "@/lib/http/uuid";
import { enqueueEmailInTransaction } from "@/lib/notifications/outbox";
import { writeAuditEventSafely } from "@/lib/security/audit-safe";
import { authorizePrivilegedAction } from "@/lib/security/privileged-access";
import { lockAccessRequestSourceAuthority } from "@/lib/security/user-authority-lock";

const bodySchema = z.object({ reason: z.string().trim().min(8).max(500) });

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const authz = await requireAdmin();
  if (!authz.session) return authz.response;
  const jsonBody = await readBoundedJson(request);
  if (jsonBody.response?.status === 413) return jsonBody.response;
  const body = bodySchema.safeParse(jsonBody.value);
  if (!body.success) {
    return NextResponse.json(
      { error: "A review reason is required." },
      { status: 400 },
    );
  }

  const [authSession] = await db
    .select({ mfaVerifiedAt: session.mfaVerifiedAt })
    .from(session)
    .where(eq(session.id, authz.session.session.id))
    .limit(1);
  const authorization = authorizePrivilegedAction({
    actorRole: authz.session.user.role,
    mfaVerifiedAt: authSession?.mfaVerifiedAt,
    reason: body.data.reason,
    action: "role.change",
  });
  if (!authorization.allowed) {
    return NextResponse.json({ error: authorization.code }, { status: 403 });
  }

  const { id } = await context.params;
  if (!isUuid(id)) {
    return NextResponse.json(
      { error: "Pending request not found." },
      { status: 404 },
    );
  }
  const [candidateEmail] = await db
    .select({ email: accessRequest.email })
    .from(accessRequest)
    .where(and(eq(accessRequest.id, id), eq(accessRequest.status, "pending")))
    .limit(1);
  if (!candidateEmail) {
    return NextResponse.json(
      { error: "Pending request not found." },
      { status: 404 },
    );
  }
  const authorityEmail = candidateEmail.email.trim().toLowerCase();
  const candidate = await db.transaction(async (tx) => {
    const sourceAuthorized =
      await lockAccessRequestSourceAuthority(tx, candidateEmail.email);
    if (!sourceAuthorized) return null;
    const [pending] = await tx
      .select()
      .from(accessRequest)
      .where(
        and(
          eq(accessRequest.id, id),
          eq(accessRequest.status, "pending"),
          sql`lower(btrim(${accessRequest.email})) = ${authorityEmail}`,
        ),
      )
      .limit(1)
      .for("update");
    if (!pending) return null;
    await tx
      .update(accessRequest)
      .set({
        status: "rejected",
        decidedBy: authz.session.user.id,
        decisionReason: body.data.reason,
        decidedAt: new Date(),
      })
      .where(
        and(
          eq(accessRequest.id, pending.id),
          eq(accessRequest.status, "pending"),
        ),
      );
    await enqueueEmailInTransaction(tx, {
      to: pending.email,
      template: "access-rejected",
      variables: { name: pending.name },
      systemProducer: "access-request-rejected",
      audienceId: pending.id,
      sourceId: pending.id,
      idempotencySeed: pending.id,
    });
    return pending;
  });
  if (!candidate) {
    return NextResponse.json(
      { error: "Pending request not found." },
      { status: 404 },
    );
  }

  await writeAuditEventSafely({
    actorUserId: authz.session.user.id,
    action: "access_request.reject",
    resourceType: "access_request",
    resourceId: candidate.id,
    reason: body.data.reason,
    outcome: "success",
    metadata: {},
  });
  return NextResponse.json({ ok: true });
}
