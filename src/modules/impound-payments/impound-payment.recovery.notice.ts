import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { canAccessRequiredYard, resolveEffectiveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import type { CreateNotificationInput } from "../notifications/notification.types.js";
import { PrismaNotificationRepository } from "../notifications/notification-prisma.repository.js";

type Review = { intentId: string; yardId: string; reason: string };
type Candidate = { id: string; status: string; roles: string[] };
const roles = ["finance", "legacy_finance"];

export async function deliverReviews(
  tenantId: string, reviews: Review[], users: Candidate[],
  allowed: (id: string, yard: string) => Promise<boolean>,
  send: (input: CreateNotificationInput) => Promise<void>,
) {
  for (const user of users) {
    if (user.status !== "active" || !user.roles.some(role => roles.includes(role))) continue;
    for (const review of reviews) {
      if (!await allowed(user.id, review.yardId)) continue;
      await send({
        tenantId, recipientUserId: user.id, type: "impound.payment_review",
        title: "Revisão de pagamento pendente",
        message: "O Financeiro precisa conferir uma cobrança do pátio.",
        severity: "warning", sourceType: "impound_payment_ref", sourceId: review.intentId,
        idempotencyKey: `patio_review:${review.intentId}:${review.reason}`,
        metadata: {},
      });
    }
  }
}

export async function notifyReviews(db: PrismaClient, tenantId: string) {

  await withTenantRls(db, tenantId, async tx => {
    const reviews = await tx.$queryRaw<Review[]>`
      SELECT r.intent_id AS "intentId", p.yard_id AS "yardId", r.recovery_review_reason AS reason
      FROM impound_payment_refs r
      JOIN impound_payment_intents i ON i.tenant_id = r.tenant_id AND i.id = r.intent_id
      JOIN impound_processes p ON p.tenant_id = i.tenant_id AND p.id = i.process_id
      WHERE r.tenant_id = ${tenantId}::uuid AND r.recovery_review_reason IS NOT NULL
    `;
    if (!reviews.length) return;
    const notifications = new PrismaNotificationRepository(tx);
    const users = await tx.user.findMany({
      where: { tenant_id: tenantId, status: "active", role_assignments: { some: {
        tenant_id: tenantId, role: { key: { in: roles }, OR: [{ tenant_id: tenantId }, { tenant_id: null }] },
      } } },
      select: { id: true, status: true, role_assignments: { where: { tenant_id: tenantId }, select: { role: { select: { key: true } } } } },
    });
    await deliverReviews(tenantId, reviews, users.map(user => ({
      ...user, roles: user.role_assignments.map(a => a.role.key),
    })), async (userId, yardId) => {
      const scope = await resolveEffectiveActorAccessScope(
        { listByUserForTenant: (id, org) => resolveCanonicalUserAccessScopes(tx, id, org) },
        { tenantId, userId },
      );
      return canAccessRequiredYard(scope, yardId);
    }, async input => {
      await notifications.createManyIfAbsent([input]);
    });
  });
}
