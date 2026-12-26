import type { PrismaClient } from "@prisma/client";

import { createLogger } from "../../infra/logging/logger.js";
import { readYardApprovers } from "../impound/impound-exit.notifications.js";
import type { NotificationService } from "../notifications/notification.service.js";

const logger = createLogger();

export type SamePersonNoticeInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly approverId: string;
};

export type SamePersonApproval = SamePersonNoticeInput & {
  readonly approvedAt: Date;
};

export type SamePersonNotice = (approval: SamePersonApproval) => Promise<void>;

export type UndoApprovalNoticeInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId: string;
  readonly undoId: string;
  readonly undoneById: string;
};

export type UndoApprovalNotice = (input: UndoApprovalNoticeInput) => Promise<void>;

type NoticeAudience = {
  readonly plate: string | null;
  readonly approverName: string | null;
  readonly recipientUserIds: readonly string[];
};

/**
 * Avisa quem também autoriza naquele pátio que a mesma pessoa conferiu o sistema antigo e autorizou a saída. Sai depois da
 * gravação e nunca a desfaz: a marca continua na tela. O motivo escrito fica só na liberação.
 */
export function createSamePersonNotice(deps: {
  readonly readAudience: (input: SamePersonNoticeInput) => Promise<NoticeAudience>;
  readonly notifications: () => Promise<Pick<NotificationService, "createManyNotifications">>;
}): SamePersonNotice {
  return async (approval) => {
    try {
      const { plate, approverName, recipientUserIds } = await deps.readAudience(approval);
      if (recipientUserIds.length === 0) return;
      const notifications = await deps.notifications();
      await notifications.createManyNotifications(
        recipientUserIds.map((recipientUserId) => ({
          tenantId: approval.tenantId,
          recipientUserId,
          type: "release.same_person_approval",
          title: "Mesma pessoa conferiu e autorizou a saída",
          message: `${approverName ?? "Uma pessoa"} conferiu o sistema antigo e autorizou a saída do veículo ${plate ?? "sem placa"}.`,
          severity: "warning" as const,
          sourceType: "impound_release",
          sourceId: approval.releaseId,
          actionUrl: `/patios/processos/${approval.processId}`,
          idempotencyKey: `release_same_person:${approval.releaseId}:${approval.approvedAt.toISOString()}`,
          metadata: { processId: approval.processId, releaseId: approval.releaseId },
        })),
      );
    } catch (error) {
      // Só o nome do erro: o objeto cru carrega consulta e dado.
      logger.error({ releaseId: approval.releaseId, error: error instanceof Error ? error.name : "unknown" }, "O aviso de autorização pela mesma pessoa não saiu; a autorização vale.");
    }
  };
}

/**
 * Avisa quem também autoriza naquele pátio, menos quem desfez, que a autorização da saída caiu. Sai depois da gravação e
 * nunca a desfaz. Leva só o nome de quem desfez e a placa: motivo e número ficam na história.
 */
export function createUndoNotice(deps: {
  readonly readAudience: (input: SamePersonNoticeInput) => Promise<NoticeAudience>;
  readonly notifications: () => Promise<Pick<NotificationService, "createManyNotifications">>;
}): UndoApprovalNotice {
  return async (input) => {
    try {
      const { plate, approverName, recipientUserIds } = await deps.readAudience({
        tenantId: input.tenantId,
        processId: input.processId,
        releaseId: input.releaseId,
        approverId: input.undoneById,
      });
      if (recipientUserIds.length === 0) return;
      const notifications = await deps.notifications();
      await notifications.createManyNotifications(
        recipientUserIds.map((recipientUserId) => ({
          tenantId: input.tenantId,
          recipientUserId,
          type: "release.approval_undone",
          title: "Autorização da saída desfeita",
          message: `${approverName ?? "Uma pessoa"} desfez a autorização de saída do veículo ${plate ?? "sem placa"}.`,
          severity: "warning" as const,
          sourceType: "impound_release",
          sourceId: input.releaseId,
          actionUrl: `/patios/processos/${input.processId}`,
          idempotencyKey: `release_approval_undo:${input.undoId}`,
          metadata: { processId: input.processId, releaseId: input.releaseId },
        })),
      );
    } catch (error) {
      logger.error({ releaseId: input.releaseId, error: error instanceof Error ? error.name : "unknown" }, "O aviso de autorização desfeita não saiu; o desfazer vale.");
    }
  };
}

export function readSamePersonAudience(client: PrismaClient): (input: SamePersonNoticeInput) => Promise<NoticeAudience> {
  const read = readYardApprovers(client);
  return (approval) =>
    read({
      tenantId: approval.tenantId,
      processId: approval.processId,
      excludeUserId: approval.approverId,
      authorId: approval.approverId,
    });
}
