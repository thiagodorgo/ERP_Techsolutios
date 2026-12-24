import type { Prisma, PrismaClient } from "@prisma/client";

import { deriveBusinessDate } from "../../config/business-time.js";
import { withTenantRls } from "../../database/rls.js";
import { createLogger } from "../../infra/logging/logger.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import type { NotificationService } from "../notifications/notification.service.js";

const MANAGE_CREDENTIALS = "authority_credentials:manage";
const logger = createLogger();

const TEXTS: Record<RemovalRefusalReason, { readonly title: string; readonly next: string }> = {
  yard_unavailable: { title: "Pedido de remoção recusado: unidade sem pátio", next: "Fale com o órgão e defina o pátio da unidade." },
  service_unavailable: {
    title: "Pedido de remoção recusado: falta o serviço de remoção",
    next: "Fale com o órgão. A empresa não tem um único serviço de remoção ligado à custódia; avise o suporte.",
  },
};

export type RemovalRefusalReason = "yard_unavailable" | "service_unavailable";

export type RemovalRefusal = {
  readonly reason: RemovalRefusalReason;
  readonly tenantId: string;
  readonly credentialId: string;
  readonly plate: string;
  readonly address?: string;
  readonly refusedAt: Date;
};

export type RemovalRefusalNotice = (refusal: RemovalRefusal) => Promise<void>;

type RefusalAudience = {
  readonly authorityName: string | null;
  readonly unitName: string | null;
  readonly recipientUserIds: readonly string[];
};

/**
 * J1154-G1 — avisa quem cuida das credenciais que um órgão pediu guincho e foi recusado. Leva a placa e o
 * endereço, para a empresa socorrer; não leva o fundamento legal. Nunca lança: falhando, a resposta ao órgão é a mesma.
 */
export function createRemovalRefusalNotice(deps: {
  readonly readAudience: (refusal: RemovalRefusal) => Promise<RefusalAudience>;
  readonly notifications: () => Promise<Pick<NotificationService, "createManyNotifications">>;
}): RemovalRefusalNotice {
  return async (refusal) => {
    try {
      const { authorityName, unitName, recipientUserIds } = await deps.readAudience(refusal);
      if (recipientUserIds.length === 0) {
        logger.warn({ tenantId: refusal.tenantId, reason: refusal.reason }, "Pedido de remoção recusado sem ninguém na empresa que possa receber o aviso.");
        return;
      }
      const notifications = await deps.notifications();
      await notifications.createManyNotifications(
        recipientUserIds.map((recipientUserId) => ({
          tenantId: refusal.tenantId,
          recipientUserId,
          type: "authority.removal_refused",
          title: TEXTS[refusal.reason].title,
          message: `${authorityName ?? "Um órgão"}, ${unitName ?? "sem unidade"}, pediu a remoção do veículo ${refusal.plate}. Endereço informado: ${refusal.address ?? "não informado"}. ${TEXTS[refusal.reason].next}`,
          severity: "critical" as const,
          sourceType: "authority_credential",
          sourceId: refusal.credentialId,
          actionUrl: "/cadastros/credenciais-autoridade",
          idempotencyKey: `authority_removal_refused:${refusal.reason}:${refusal.credentialId}:${refusal.plate}:${deriveBusinessDate(refusal.refusedAt)}`, // CHAMADO-PATIO:uma-vez
        })),
      );
    } catch (error) {
      // Só o nome do erro: o objeto cru carrega consulta e dado.
      logger.error({ tenantId: refusal.tenantId, error: error instanceof Error ? error.name : "unknown" }, "O aviso de pedido de remoção recusado não saiu.");
    }
  };
}

/** Quem pode corrigir: a chave das credenciais, pelo perfil ou por concessão vigente e sem negação, e a empresa inteira. */
export function readRemovalRefusalAudience(client: PrismaClient): (refusal: RemovalRefusal) => Promise<RefusalAudience> {
  return ({ tenantId, credentialId, refusedAt }) =>
    withTenantRls(client, tenantId, async (tx) => {
      const credential = await tx.authorityCredential.findFirst({
        where: { tenant_id: tenantId, id: credentialId },
        select: { authority_name: true, authority_unit: { select: { name: true } } },
      });
      const managers = await tx.user.findMany({
        where: {
          tenant_id: tenantId,
          status: "active",
          OR: [
            { role_assignments: { some: { role: { role_permissions: { some: { permission: { key: MANAGE_CREDENTIALS } } } } } } },
            { permission_grants: { some: currentGrant(tenantId, "allow", refusedAt) } },
          ],
          NOT: { permission_grants: { some: currentGrant(tenantId, "deny", refusedAt) } },
        },
        orderBy: { created_at: "asc" },
        select: { id: true },
      });
      const recipientUserIds: string[] = [];
      for (const { id: userId } of managers) {
        const reach = await readEffectiveReachInTx(tx, { tenantId, userId });
        if (reach.organizationWide) recipientUserIds.push(userId); // CHAMADO-PATIO:empresa-inteira
      }
      return { authorityName: credential?.authority_name ?? null, unitName: credential?.authority_unit?.name ?? null, recipientUserIds };
    });
}

function currentGrant(tenantId: string, effect: "allow" | "deny", now: Date): Prisma.UserPermissionGrantWhereInput {
  return {
    tenant_id: tenantId,
    effect,
    permission: { key: MANAGE_CREDENTIALS },
    revoked_at: null,
    starts_at: { lte: now },
    OR: [{ expires_at: null }, { expires_at: { gt: now } }],
  };
}
