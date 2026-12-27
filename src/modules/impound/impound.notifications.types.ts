import {
  canAccessScopedResource,
  type EffectiveUserAccessScope,
  type ScopedResource,
} from "../core-saas/access-scope/user-access-scope.js";
import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type { ProfileScope } from "../jurisdiction/jurisdiction.types.js";
import type { DeliverySummary } from "./impound.notification-dispatch.types.js";

export type NotificationActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// Ω5P PR-09 — enums em INGLÊS validados na APP (SEM CHECK de enum no banco). Labels PT-BR ficam no DTO.
// OWNER_INITIAL       = notificação inicial ao proprietário (Res. 1025 art. 15, <=10 dias da remoção).
// COMPLEMENTARY_EDICT = edital complementar (Res. 1025 art. 26, após 30 dias sem regularização).
// AUCTION_EDICT       = edital do leilão (Lei 14.133/2021, >=15 d.u.). DECLARADO p/ o gate de leilão (PR-13);
//                       NÃO é agendado por PR-09 (relativo à DATA do certame, não ao t0) — aditivo-friendly.
export const NOTIFICATION_KINDS = ["OWNER_INITIAL", "COMPLEMENTARY_EDICT", "AUCTION_EDICT", "REPAIR_PRESENTATION_OVERDUE"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

// DUE    = SISTEMA marcou como DEVIDA no vencimento (t0 + prazo do perfil). Sem emissão registrada ainda.
// ISSUED = emissão efetiva registrada (ato manual impound:notify; envio real ao destinatário = Ω6).
// WAIVED = dispensa fundamentada (reason obrigatório).
// FAILED = tentativa frustrada registrada (fundamento em reason) — declarado p/ os PRs donos; PR-09 não emite.
export const NOTIFICATION_STATUSES = ["DUE", "ISSUED", "WAIVED", "FAILED"] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

// Canal do envio (parametrizado; envio real = Ω6). SNE exclusivo >=2027 (Lei 14.440/2022) — só rótulo aqui.
export const NOTIFICATION_CHANNELS = ["POSTAL", "SNE", "EDICT", "IN_PERSON", "PHONE_MESSAGE"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

// Projeção consultável MUTÁVEL (DUE→ISSUED carimba issued_at/channel — como ProcessCharge.settled_*).
export type ProcessNotification = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly kind: NotificationKind;
  readonly status: NotificationStatus;
  readonly dueAt: Date;
  readonly issuedAt?: Date;
  readonly channel?: NotificationChannel;
  readonly recipientRef?: string; // MINIMIZADO (§2.8: rótulo/máscara, NUNCA PII/endereço)
  readonly reason?: string;
  readonly issueNote?: string;
  readonly issueProofId?: string;
  readonly delivery?: DeliverySummary;
  // B-LEG-M12-07 — financeira do processo (preenchida na leitura da trilha de notificações).
  readonly financialInstitutionName?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListNotificationsInput = {
  readonly tenantId: string;
  readonly processId: string;
};

// Materialização de UM marco DEVIDO (motor/sweep → repo). Idempotente por (tenant, process, kind).
export type MarkDueInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly presentationId?: string;
  readonly kind: NotificationKind;
  readonly dueAt: Date;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

export function repairNoticeConflict(): NotificationError {
  return new NotificationError(409, "NOTIFICATION_CONFLICT", "repair_presentation_notice_conflict", "The repair notice does not uniquely match the presentation obligation.");
}

export type MarkDueResult = {
  readonly created: boolean;
  readonly notification?: ProcessNotification;
};

// Registro MANUAL de emissão (DUE→ISSUED). comprovante = Attachment OPCIONAL (só prisma cria; §2.8: storage_key
// NUNCA exposto). recipientRef já MINIMIZADO no validator.
export type IssueNotificationInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly notificationId: string;
  readonly presentationId?: string;
  readonly repairReason?: unknown;
  readonly repairProofId?: unknown;
  readonly rawIssuedAt?: unknown;
  readonly channel: NotificationChannel;
  readonly recipientRef?: string;
  readonly issueNote?: string;
  readonly issuedAt: Date;
  readonly comprovante?: NotificationAttachmentInput;
  readonly actorId?: string;
  readonly occurredAt: Date;
  // B-LEG-M08-05 (E1.5) — envio nº 1, já validado e com o destinatário resolvido pelo serviço ANTES de qualquer
  // gravação. O repositório o grava na MESMA transação da emissão (canal e data = os da emissão; sequência 1).
  readonly firstDispatch?: FirstDispatchInput;
};

export type FirstDispatchInput = {
  readonly recipientPartyId?: string;
  readonly recipientRole?: string;
  readonly recipientContactId?: string;
  readonly recipientLabel?: string;
  readonly arNumber?: string;
  readonly clientActionId?: string;
  readonly createdBy?: string;
};

// Comprovante opcional da emissão (Attachment polimórfico, entity_type="process_notification"). §2.8: file_url/
// storage_key nunca vazam ao payload/audit da cadeia.
export type NotificationAttachmentInput = {
  readonly fileUrl: string;
  readonly fileName?: string;
  readonly contentType?: string;
  readonly checksumSha256?: string;
  readonly storageProvider?: string;
  readonly storageKey?: string;
};

// B-LEG-M05-06 F1 — REGISTRO ANTECIPADO de uma OWNER_INITIAL EFETIVAMENTE REALIZADA (E-M05-06, decisão do dono).
// Cria ISSUED direto (não há linha DUE ainda), com as DUAS datas: `issuedAt` (FATO informado) e o `occurredAt`
// (REGISTRO, relógio do servidor). `kind` é FIXADO no servidor (OWNER_INITIAL) — a guarda do repositório é
// defesa em profundidade (o corpo HTTP nunca fornece kind). `dueAt` = marco do perfil (computeNotificationSchedule),
// NUNCA fabricado. `tenantId` sempre das claims do ator.
export type RegisterPerformedNotificationInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly notificationId: string; // UUID do servidor, gerado uma vez ao aceitar o ato (R1 C3), antes do dispatch.
  readonly kind: NotificationKind;
  readonly dueAt: Date;
  readonly issuedAt: Date;
  readonly channel: NotificationChannel;
  readonly recipientRef?: string;
  readonly issueNote?: string;
  readonly comprovante?: NotificationAttachmentInput;
  readonly proofType: NotificationChannel; // categoria da peça de prova (== canal; usado no metadata do Attachment)
  readonly actorId: string;
  readonly occurredAt: Date;
  readonly firstDispatch?: FirstDispatchInput;
};

// Resultado do ato sob o lock: distingue o registro novo (created) do já existente (already_registered → 409).
export type RegisterPerformedOutcome =
  | { readonly outcome: "created"; readonly notification: ProcessNotification }
  | { readonly outcome: "already_registered" };

// Predicado ÚNICO de acesso do ato novo (pátio/autoridade do processo), consumido pelo serviço (pré-lock) e pelo
// executor Prisma/memória (sob o lock). Recusa = 404 uniforme (indistinguível de processo inexistente). Fail-closed:
// sem grant aplicável, nega (canAccessScopedResource já falha fechado).
export function canRegisterPerformedResource(
  performedScope: EffectiveUserAccessScope,
  performedResource: ScopedResource,
): boolean {
  return canAccessScopedResource(performedScope, performedResource);
}

// Localização mínima do processo para autorizar o ato ANTES de ler regime/datas/prova (R1 C2). authorityId = profileId.
export type ProcessLocation = {
  readonly yardId?: string;
  readonly authorityId?: string;
};

// DUE→WAIVED (dispensa fundamentada; reason obrigatório).
export type WaiveNotificationInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly notificationId: string;
  readonly reason: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// Contexto de agendamento do sweep (impound_processes + jurisdiction_profiles). undefined = processo inexistente.
// Os prazos VÊM do JurisdictionProfile (NUNCA hardcode); scope decide se o rito administrativo corre.
export type NotificationScheduleContext = {
  readonly tenantId: string;
  readonly processId: string;
  readonly enteredAt?: Date;
  readonly frozenAt?: Date;
  readonly status: string;
  readonly scope: ProfileScope;
  readonly ownerNotifDays: number;
  readonly noticeEdictDay: number;
};

export type MarkDueProcessResult = {
  readonly examined: boolean; // false se o processo não tem t0 / não é candidato do rito (scope privado)
  readonly marked: number; // marcos DUE criados neste passe
  readonly errors: number; // marcos pulados por fail-closed (prazo ausente/<=0)
};

export type TenantNotifyScanResult = {
  readonly processed: number;
  readonly marked: number;
  readonly errors: number;
};

export class NotificationError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "NotificationError";
  }
}
