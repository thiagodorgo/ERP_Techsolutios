import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { createLogger } from "../../infra/logging/logger.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { REMOVAL_NOTICE_SOURCE, REMOVAL_OPENING_NOTICE } from "../notifications/notification.removal-visibility.js";
import type { NotificationService } from "../notifications/notification.service.js";
import type { CreateNotificationInput } from "../notifications/notification.types.js";
import { authorityRemovalReachYards } from "./authority-removal.types.js";

const RECEIVE = "authority_removals:receive";
const MANAGE_CREDENTIALS = "authority_credentials:manage";
const logger = createLogger();

const TEXTS = {
  created: { type: REMOVAL_OPENING_NOTICE, title: "Pedido novo para completar", next: "Complete os dados e aceite o pedido." },
  moved: { type: REMOVAL_OPENING_NOTICE, title: "Pedido transferido para o pátio", next: "Abra o pedido para acompanhar." },
  joined: { type: "authority.removal_new_info", title: "Informação nova no pedido", next: "Abra o pedido e veja o que chegou." },
} as const;

export type RemovalTriageEvent = {
  readonly kind: keyof typeof TEXTS;
  readonly tenantId: string;
  readonly credentialId: string;
  readonly callId: string;
  readonly plate?: string;
  readonly address?: string;
  readonly yardIds: readonly string[]; // do pedido e do conteúdo que chegou; vazio = só quem vê a empresa inteira
  readonly contentYardId: string | null; // do conteúdo que chegou agora; nulo = só quem vê a empresa inteira o lê
  readonly occurredAt: Date;
};

export type RemovalTriageNotice = (event: RemovalTriageEvent) => Promise<void>;

type NoticeAudience = {
  readonly authorityName: string | null;
  readonly unitName: string | null;
  readonly recipientUserIds: readonly string[];
  readonly contentReaderIds: ReadonlySet<string>; // quem alcança o pátio do conteúdo que chegou
  readonly principalReaderIds: ReadonlySet<string>;
};

/**
 * Avisa quem completa e aceita os pedidos que um chegou, ou que chegou informação nova. Leva a placa e o endereço, para a
 * empresa socorrer; nunca o proprietário nem o fundamento legal. Quem recebe pelo pátio do pedido, mas não alcança o do conteúdo
 * que chegou, sabe só que há informação nova: o órgão, a unidade e o endereço do outro pátio não vão no texto. Nunca lança: falhando, a resposta ao órgão é a mesma.
 */
export function createRemovalTriageNotice(deps: {
  readonly readAudience: (event: RemovalTriageEvent) => Promise<NoticeAudience>;
  readonly notifications: () => Promise<Pick<NotificationService, "createManyNotifications">>;
}): RemovalTriageNotice {
  return async (event) => {
    try {
      const inputs = removalTriageNotifications(event, await deps.readAudience(event));
      if (inputs.length === 0) {
        logger.warn({ tenantId: event.tenantId, kind: event.kind }, "Pedido de remoção sem ninguém na empresa que possa receber o aviso.");
        return;
      }
      const notifications = await deps.notifications();
      await notifications.createManyNotifications(inputs);
    } catch (error) {
      // Só o nome do erro: o objeto cru carrega consulta e dado.
      logger.error({ tenantId: event.tenantId, error: error instanceof Error ? error.name : "unknown" }, "O aviso do pedido de remoção não saiu.");
    }
  };
}

function removalTriageNotifications(event: RemovalTriageEvent, audience: NoticeAudience): CreateNotificationInput[] {
  const { authorityName, unitName, recipientUserIds, contentReaderIds, principalReaderIds } = audience;
  const text = TEXTS[event.kind];
  const eventKey = event.kind === "joined" ? randomUUID() : "1";
  return recipientUserIds.map((recipientUserId) => ({
    tenantId: event.tenantId,
    recipientUserId,
    type: text.type,
    title: text.title,
    message: !contentReaderIds.has(recipientUserId) // TRI:m-13
      ? `Chegou informação nova no pedido do veículo ${event.plate ?? "sem placa informada"}.`
      : `${authorityName ?? "Um órgão"}, ${unitName ?? "sem unidade"}, pediu a remoção do veículo ${event.plate ?? "sem placa informada"}. Endereço informado: ${event.address ?? "não informado"}. ${principalReaderIds.has(recipientUserId) && contentReaderIds.has(recipientUserId) ? text.next : ""}`, // TRI:m-09
    metadata: event.kind === "joined" ? { removalContentYardId: event.contentYardId } : {},
    severity: "critical" as const,
    sourceType: REMOVAL_NOTICE_SOURCE,
    sourceId: principalReaderIds.has(recipientUserId) ? event.callId : undefined,
    actionUrl: principalReaderIds.has(recipientUserId) && contentReaderIds.has(recipientUserId) ? "/patios/pedidos" : undefined,
    idempotencyKey: `${text.type}:${event.callId}:${eventKey}`, // CHAMADO-PATIO:uma-vez
  }));
}

/** A chamada ocorre após gravar o pátio do chamado, na transação da OS. */
export async function buildRemovalYardChangeNoticesInTx(
  tx: Prisma.TransactionClient, input: Omit<RemovalTriageEvent, "kind">,
): Promise<CreateNotificationInput[]> {
  const event = { ...input, kind: "moved" } as const;
  return removalTriageNotifications(event, await readRemovalTriageAudienceInTx(tx, event));
}

/** Quem pode agir: a chave de aceite, pelo perfil ou por concessão vigente e sem negação, e alcance do pátio (sem pátio, a empresa inteira). */
export function readRemovalTriageAudience(client: PrismaClient): (event: RemovalTriageEvent) => Promise<NoticeAudience> {
  return (event) => withTenantRls(client, event.tenantId, (tx) => readRemovalTriageAudienceInTx(tx, event));
}

async function readRemovalTriageAudienceInTx(
  tx: Prisma.TransactionClient, { tenantId, credentialId, callId, yardIds, contentYardId, occurredAt }: RemovalTriageEvent,
): Promise<NoticeAudience> {
  const credential = await tx.authorityCredential.findFirst({
    where: { tenant_id: tenantId, id: credentialId },
    select: { authority_name: true, authority_unit: { select: { name: true } } },
  });
  const readHolders = (key: string) =>
    tx.user.findMany({ where: holdersOf(tenantId, key, occurredAt), orderBy: { created_at: "asc" }, select: { id: true } });
  const principal = await tx.$queryRaw<Array<{ status: string; yard_id: string | null; process_yard_id: string | null }>>`
    SELECT r.status, r.yard_id, ip.yard_id AS process_yard_id
    FROM authority_removal_requests r
    LEFT JOIN impound_processes ip ON ip.tenant_id = r.tenant_id AND ip.service_order_id = r.work_order_id
    WHERE r.tenant_id = ${tenantId}::uuid AND r.id = ${callId}::uuid`;
  const principalYards = principal.flatMap((row) => authorityRemovalReachYards(row.status, row.yard_id, row.process_yard_id));
  const principalReaderIds = new Set<string>();
  const recipientUserIds: string[] = [];
  const contentReaderIds = new Set<string>();
  for (const { id: userId } of await readHolders(RECEIVE)) {
    const reach = await readEffectiveReachInTx(tx, { tenantId, userId });
    if (reach.organizationWide || yardIds.some((yardId) => reach.yardIds.has(yardId))) recipientUserIds.push(userId);
    if (reach.organizationWide || (contentYardId !== null && reach.yardIds.has(contentYardId))) contentReaderIds.add(userId);
    if (principal.length > 0 && (reach.organizationWide || principalYards.some((id) => reach.yardIds.has(id)))) principalReaderIds.add(userId);
  }
  // Ninguém que possa aceitar: avisa quem cuida das credenciais e vê a empresa inteira.
  if (recipientUserIds.length === 0) {
    for (const { id: userId } of await readHolders(MANAGE_CREDENTIALS)) {
      const reach = await readEffectiveReachInTx(tx, { tenantId, userId });
      if (!reach.organizationWide) continue; // CHAMADO-PATIO:empresa-inteira
      recipientUserIds.push(userId);
      contentReaderIds.add(userId);
      if (principal.length > 0) principalReaderIds.add(userId);
    }
  }
  return { authorityName: credential?.authority_name ?? null, unitName: credential?.authority_unit?.name ?? null, recipientUserIds, contentReaderIds, principalReaderIds };
}

function holdersOf(tenantId: string, key: string, now: Date): Prisma.UserWhereInput {
  const currentGrant = (effect: "allow" | "deny"): Prisma.UserPermissionGrantWhereInput => ({
    tenant_id: tenantId,
    effect,
    permission: { key },
    revoked_at: null,
    starts_at: { lte: now },
    OR: [{ expires_at: null }, { expires_at: { gt: now } }],
  });
  return {
    tenant_id: tenantId,
    status: "active",
    OR: [
      { role_assignments: { some: { role: { role_permissions: { some: { permission: { key } } } } } } },
      { permission_grants: { some: currentGrant("allow") } },
    ],
    NOT: { permission_grants: { some: currentGrant("deny") } },
  };
}
