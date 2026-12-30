import type { Permission, Role } from "../core-saas/permissions/catalog.js";

// Ω4C PR-01 — Anexo genérico POLIMÓRFICO. Ator SEMPRE autenticado; tenant resolvido do ator (§2.8).
export type AttachmentActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
  readonly email?: string;
  readonly authType?: "jwt" | "legacy_headers";
};

// storage_key/provider/checksum/file_url são INTERNOS (nunca no DTO — §2.8). `status` é a reserva do
// pipeline AV-assíncrono (default 'stored' no slice síncrono; infected/failed nunca gravam row).
// `deletedAt` = delete lógico.
export type AttachmentStatus = "stored" | "rejected" | "scan_failed" | "pending_review";

export type Attachment = {
  readonly id: string;
  readonly tenantId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly fileUrl: string;
  readonly fileName?: string;
  readonly extension?: string;
  readonly contentType?: string;
  readonly sizeBytes?: number;
  readonly checksumSha256?: string;
  readonly storageProvider?: string;
  readonly storageKey?: string;
  readonly status: AttachmentStatus;
  readonly clientActionId?: string;
  readonly metadata: Record<string, unknown>;
  readonly uploadedBy?: string;
  readonly createdBy?: string;
  readonly uploadedAt: Date;
  readonly createdAt: Date;
  readonly deletedAt?: Date;
  readonly purgeRequestedAt?: Date;
};

export type CreateAttachmentInput = {
  readonly tenantId: string;
  readonly actor?: AttachmentActorContext;
  readonly entityType: string;
  readonly entityId: string;
  readonly fileUrl: string;
  readonly fileName?: string;
  readonly extension?: string;
  readonly contentType?: string;
  readonly sizeBytes?: number;
  readonly checksumSha256?: string;
  readonly storageProvider?: string;
  readonly storageKey?: string;
  readonly status?: AttachmentStatus;
  readonly clientActionId?: string;
  readonly metadata?: Record<string, unknown>;
  readonly uploadedBy?: string;
  readonly createdBy?: string;
};

export class AttachmentError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "AttachmentError";
  }
}

// B-LEG-M02-07 — documentos do veículo anexados à custódia (T.R.V., CRLV, ofício, procuração, mandado).
// entity_type polimórfico do anexo; o TIPO do documento é metadado (metadata.documentType), um enum aditivo
// app-validado — sem CHECK de enum no banco, mesmo padrão dos demais enums. Nome = metadata.description.
export const CUSTODY_DOCUMENT_ENTITY_TYPE = "custody_document";
export const FISCAL_MANUAL_DOCUMENT_ENTITY_TYPE = "fiscal_manual_document";

export const CUSTODY_DOCUMENT_TYPES = ["trv", "crlv", "oficio", "procuracao", "mandado"] as const;
export type CustodyDocumentType = (typeof CUSTODY_DOCUMENT_TYPES)[number];

export function isCustodyDocumentType(value: string): value is CustodyDocumentType {
  return (CUSTODY_DOCUMENT_TYPES as readonly string[]).includes(value);
}

// B-LEG-M02-02 — assinatura e carteira funcional do usuário são anexos privados, não colunas/blob no
// cadastro. O entity type usa o usuário tenant-scoped como posse; documentType é uma allowlist curta.
export const USER_TERM_IDENTITY_ENTITY_TYPE = "user_term_identity";
export const OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE = "official_signatory_signature";
export const OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE = "official_authority_seal";
// B-CONFIGURACOES-USUARIO (F2) — a foto de perfil da própria pessoa. NÃO entra no resolvedor geral de propósito: as rotas
// comuns de anexo não a enviam, listam, baixam nem apagam. Só os métodos estreitos do serviço, chamados por `/me/photo`.
export const USER_PROFILE_PHOTO_ENTITY_TYPE = "user_profile_photo";
export const USER_TERM_IDENTITY_DOCUMENT_TYPES = ["signature", "functional_card"] as const;
export type UserTermIdentityDocumentType = (typeof USER_TERM_IDENTITY_DOCUMENT_TYPES)[number];

export function isUserTermIdentityDocumentType(value: string): value is UserTermIdentityDocumentType {
  return (USER_TERM_IDENTITY_DOCUMENT_TYPES as readonly string[]).includes(value);
}
