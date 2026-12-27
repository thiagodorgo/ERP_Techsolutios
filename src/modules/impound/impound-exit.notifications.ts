import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { createLogger } from "../../infra/logging/logger.js";
import { canAccessRequiredYard, resolveEffectiveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import type { NotificationService } from "../notifications/notification.service.js";

const APPROVE_PERMISSION = "release:approve";
const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;
const MILLIS_PER_WEEK = 7 * MILLIS_PER_DAY;
const logger = createLogger();

/**
 * Audiência comum de quem autoriza saídas num pátio: ativos, com `release:approve` por perfil ou concessão vigente,
 * sem negação vigente, e alcançando o pátio informado ou o pátio atual do processo. A consulta pode ser usada sem
 * excluir ninguém por padrão (o autor sai por `excludeUserId`, quando existe um para excluir).
 */
export type YardApproverAudience = {
  readonly plate: string | null;
  readonly approverName: string | null;
  readonly recipientUserIds: readonly string[];
  readonly yardTimezone: string;
};

export type YardApproversInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly yardId?: string;
  readonly excludeUserId?: string;
  readonly authorId?: string;
};

export type YardApproversReader = (input: YardApproversInput) => Promise<YardApproverAudience>;

export function readYardApprovers(client: PrismaClient): YardApproversReader {
  return (input) =>
    withTenantRls(client, input.tenantId, async (tx) => {
      const process = await tx.impoundProcess.findFirst({
        where: { tenant_id: input.tenantId, id: input.processId },
        select: { yard_id: true, vehicle_plate: true },
      });
      const yardId = input.yardId ?? process?.yard_id;
      const yardTimezone = yardId
        ? (await tx.yard.findFirst({ where: { tenant_id: input.tenantId, id: yardId }, select: { timezone: true } }))?.timezone ?? "America/Sao_Paulo"
        : "America/Sao_Paulo";
      const [approvers, approverName] = await Promise.all([
        tx.user.findMany({
          where: {
            tenant_id: input.tenantId,
            status: "active",
            OR: [
              { role_assignments: { some: { role: { role_permissions: { some: { permission: { key: APPROVE_PERMISSION } } } } } } },
              { permission_grants: { some: currentGrant(input.tenantId, "allow") } },
            ],
            NOT: { permission_grants: { some: currentGrant(input.tenantId, "deny") } }, // NOTICE_SKIPS_THE_DENIED
          },
          orderBy: { created_at: "asc" },
          select: { id: true },
        }),
        input.authorId
          ? tx.user.findFirst({ where: { tenant_id: input.tenantId, id: input.authorId }, select: { name: true } }).then((user) => user?.name ?? null)
          : Promise.resolve(null),
      ]);
      const recipientUserIds: string[] = [];
      for (const { id: userId } of approvers) {
        if (input.excludeUserId && userId === input.excludeUserId) continue; // NOTICE_SKIPS_THE_APPROVER
        const scope = await resolveEffectiveActorAccessScope(
          { listByUserForTenant: (id, tenantId) => resolveCanonicalUserAccessScopes(tx, id, tenantId) },
          { tenantId: input.tenantId, userId },
        );
        if (canAccessRequiredYard(scope, yardId)) recipientUserIds.push(userId); // NOTICE_ONLY_THIS_YARD
      }
      return { plate: process?.vehicle_plate ?? null, approverName, recipientUserIds, yardTimezone };
    });
}

function currentGrant(tenantId: string, effect: "allow" | "deny"): Prisma.UserPermissionGrantWhereInput {
  const now = new Date();
  return {
    tenant_id: tenantId,
    effect,
    permission: { key: APPROVE_PERMISSION },
    revoked_at: null,
    starts_at: { lte: now },
    OR: [{ expires_at: null }, { expires_at: { gt: now } }],
  };
}

export type ExitSamePersonNoticeInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly exitId: string;
  readonly authorId: string;
  readonly yardId?: string;
};

export type ExitSamePersonNotice = (input: ExitSamePersonNoticeInput) => Promise<void>;

/**
 * Avisa quem também autoriza naquele pátio, menos o autor, que a mesma pessoa conferiu o sistema antigo e autorizou
 * a saída por outro destino ou o início de uma troca de pátio (`…/exits`). Na troca, usa a origem gravada.
 * Sai depois da gravação e nunca a desfaz. O motivo escrito fica só no ato.
 */
export function createExitSamePersonNotice(deps: {
  readonly readAudience: YardApproversReader;
  readonly notifications: () => Promise<Pick<NotificationService, "createManyNotifications">>;
}): ExitSamePersonNotice {
  return async (input) => {
    try {
      const { plate, approverName, recipientUserIds } = await deps.readAudience({
        tenantId: input.tenantId,
        processId: input.processId,
        yardId: input.yardId,
        excludeUserId: input.authorId,
        authorId: input.authorId,
      });
      if (recipientUserIds.length === 0) return;
      const notifications = await deps.notifications();
      await notifications.createManyNotifications(
        recipientUserIds.map((recipientUserId) => ({
          tenantId: input.tenantId,
          recipientUserId,
          type: "impound_exit.same_person",
          title: "Mesma pessoa conferiu e autorizou a saída",
          message: `${approverName ?? "Uma pessoa"} conferiu o sistema antigo e autorizou a saída do veículo ${plate ?? "sem placa"}.`,
          severity: "warning" as const,
          sourceType: "impound_exit",
          sourceId: input.exitId,
          actionUrl: `/patios/processos/${input.processId}`,
          idempotencyKey: `exit_same_person:${input.exitId}`,
          metadata: { processId: input.processId, exitId: input.exitId },
        })),
      );
    } catch (error) {
      // Só o nome do erro: o objeto cru carrega consulta e dado.
      logger.error({ exitId: input.exitId, error: error instanceof Error ? error.name : "unknown" }, "O aviso de autorização pela mesma pessoa não saiu; a saída vale.");
    }
  };
}

export type RepairOverdueNoticeInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly presentationId: string;
  readonly dueAt: Date;
  readonly now: Date;
};

export type RepairOverdueNotice = (input: RepairOverdueNoticeInput) => Promise<void>;

/**
 * Avisa quem autoriza naquele pátio que o veículo devia ter voltado do reparo. Cadência semanal: a chave leva
 * `k = piso((agora − vencimento) / 7 dias)`, então a primeira varredura depois do vencimento avisa e as seguintes
 * repetem uma vez por janela de 7 dias, até a volta. Correção do prazo muda a data na chave e recomeça a conta.
 */
export function createRepairOverdueNotice(deps: {
  readonly readAudience: YardApproversReader;
  readonly notifications: () => Promise<Pick<NotificationService, "createManyNotifications">>;
}): RepairOverdueNotice {
  return async (input) => {
    try {
      const { plate, recipientUserIds, yardTimezone } = await deps.readAudience({ tenantId: input.tenantId, processId: input.processId });
      if (recipientUserIds.length === 0) return;
      const k = overdueWeek(input.dueAt, input.now); // REPAIR_OVERDUE_WEEK_KEY
      const n = overdueDays(input.dueAt, input.now);
      const dueLabel = formatInYard(input.dueAt, yardTimezone);
      const message =
        n === 0
          ? `O veículo ${plate ?? "sem placa"} devia ter voltado em ${dueLabel} e ainda não voltou.`
          : `O veículo ${plate ?? "sem placa"} devia ter voltado em ${dueLabel}. Está há ${n} dias atrasado.`;
      const notifications = await deps.notifications();
      await notifications.createManyNotifications(
        recipientUserIds.map((recipientUserId) => ({
          tenantId: input.tenantId,
          recipientUserId,
          type: "impound.repair_overdue",
          title: "Veículo não voltou do reparo",
          message,
          severity: "warning" as const,
          sourceType: "impound_presentation",
          sourceId: input.presentationId,
          actionUrl: `/patios/processos/${input.processId}`,
          idempotencyKey: `repair_overdue:${input.presentationId}:${input.dueAt.toISOString()}:${k}`,
          metadata: { processId: input.processId, presentationId: input.presentationId },
        })),
      );
    } catch (error) {
      logger.error({ presentationId: input.presentationId, error: error instanceof Error ? error.name : "unknown" }, "O aviso de atraso do reparo não saiu; a varredura segue.");
    }
  };
}

/** Semana do atraso: piso((agora − vencimento) / 7 dias). Só é chamada com a obrigação já vencida (due <= agora). */
export function overdueWeek(dueAt: Date, now: Date): number {
  return Math.floor((now.getTime() - dueAt.getTime()) / MILLIS_PER_WEEK);
}

/** Dias de atraso: piso((agora − vencimento) / 1 dia). */
export function overdueDays(dueAt: Date, now: Date): number {
  return Math.floor((now.getTime() - dueAt.getTime()) / MILLIS_PER_DAY);
}

function formatInYard(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: timezone, day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}