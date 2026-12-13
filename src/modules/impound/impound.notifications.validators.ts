import {
  NOTIFICATION_CHANNELS,
  NotificationError,
  type NotificationAttachmentInput,
  type NotificationChannel,
} from "./impound.notifications.types.js";

// B-LEG-M05-06 F1 — corpo do ato "registrar notificação realizada". Allowlist estrita: o corpo NÃO fornece kind
// (fixado OWNER_INITIAL no servidor) nem tenant (sempre das claims); a prova é adequada ao canal. Rótulos de
// destinatário/AR são repassados ao resolvedor de envio pelo serviço.
export type RegisterPerformedRequest = {
  readonly channel: NotificationChannel;
  readonly issuedAt: Date;
  readonly arNumber?: string;
  readonly comprovante?: NotificationAttachmentInput;
  readonly proofType?: NotificationChannel;
  readonly recipientRef?: string;
  readonly issueNote?: string;
  readonly recipientRoleId?: string;
  readonly recipientContactId?: string;
  readonly recipientLabel?: string;
  readonly clientActionId?: string;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "required_field", `${field} is required.`);
  }
  if (!uuidPattern.test(normalized)) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseNotificationChannel(value: unknown): NotificationChannel {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(NOTIFICATION_CHANNELS as readonly string[]).includes(normalized)) {
    throw new NotificationError(
      400,
      "NOTIFICATION_INVALID",
      "invalid_channel",
      `channel must be one of: ${NOTIFICATION_CHANNELS.join(", ")}.`,
    );
  }
  return normalized as NotificationChannel;
}

// Fundamento obrigatório (WAIVE). Texto livre (SEM PII — não fabricamos e não validamos conteúdo de proprietário).
export function parseRequiredReason(value: unknown, maxLength = 500): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new NotificationError(422, "NOTIFICATION_INVALID", "reason_required", "A waived notification requires a reason.");
  }
  if (normalized.length > maxLength) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "field_too_long", `reason must be at most ${maxLength} characters.`);
  }
  return normalized;
}

// Destinatário MINIMIZADO (§2.8: rótulo/máscara curto, NUNCA endereço/PII completa). Limite baixo desencoraja
// colar PII; nunca entra no payload do evento nem no audit.
export function parseOptionalRecipientRef(value: unknown, maxLength = 120): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) return undefined;
  if (normalized.length > maxLength) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "recipient_ref_too_long", `recipientRef must be at most ${maxLength} characters (use a masked label, not full PII).`);
  }
  return normalized;
}

export function optionalString(value: unknown, maxLength = 500): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) return undefined;
  if (normalized.length > maxLength) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "field_too_long", `field must be at most ${maxLength} characters.`);
  }
  return normalized;
}

function performedProofRequired(): NotificationError {
  return new NotificationError(422, "NOTIFICATION_INVALID", "proof_required", "The channel requires adequate proof of the performed notification.");
}

// B-LEG-M05-06 F1 — leitura e validação do corpo do registro antecipado. `kind`/`tenant_id`/`tenantId` recusados
// (allowlist §2.8). `issued_at` (o FATO) é OBRIGATÓRIO; a coerência temporal (enteredAt<=issuedAt<=now) é do serviço.
// Matriz de prova por canal: POSTAL/SNE aceitam AR/protocolo (campo `ar_number`) OU comprovante da categoria;
// IN_PERSON/EDICT exigem comprovante da categoria. O canal sozinho não basta; prova de outra categoria não vale.
export function parseRegisterPerformedBody(body: Record<string, unknown>, _now: Date = new Date()): RegisterPerformedRequest {
  // Allowlist: o corpo nunca fixa o tipo nem a organização; ambos são do servidor/claims (defesa em profundidade).
  if ("kind" in body && body.kind !== undefined && body.kind !== null) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "kind_not_allowed", "kind is fixed by the server for this action.");
  }
  if (("tenant_id" in body && body.tenant_id !== undefined && body.tenant_id !== null) || ("tenantId" in body && body.tenantId !== undefined && body.tenantId !== null)) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "tenant_not_allowed", "tenant is resolved from the authenticated actor.");
  }
  const channel = parseNotificationChannel(body.channel);
  const issuedAt = parseOptionalDateTime(body.issued_at ?? body.issuedAt, "issuedAt");
  if (!issuedAt) {
    throw new NotificationError(422, "NOTIFICATION_INVALID", "issued_at_required", "issued_at (the performed fact date) is required.");
  }
  const arNumber = optionalString(body.ar_number ?? body.arNumber, 120);
  const comprovante = parseOptionalAttachment(body);
  const proofType = body.proof_type ?? body.proofType ? parseNotificationChannel(body.proof_type ?? body.proofType) : undefined;
  // Prova adequada ao canal (R1 C3): POSTAL/SNE ⇒ AR/protocolo OU comprovante da MESMA categoria; IN_PERSON/EDICT
  // ⇒ comprovante da categoria. `proof.type` é a categoria declarada pelo operador; tem de bater com o canal.
  const proof = comprovante ? { type: proofType } : undefined;
  const expectedProofType: NotificationChannel = channel;
  const matchesPerformedChannel = proof ? proof.type === expectedProofType : false;
  const acceptsArNumber = (channel === "POSTAL" || channel === "SNE") && arNumber !== undefined;
  const performedProofAccepted = acceptsArNumber || matchesPerformedChannel;
  if (!performedProofAccepted) throw performedProofRequired();
  return {
    channel,
    issuedAt,
    arNumber,
    comprovante: matchesPerformedChannel ? comprovante : undefined,
    proofType,
    recipientRef: parseOptionalRecipientRef(body.recipient_ref ?? body.recipientRef),
    issueNote: optionalString(body.note ?? body.issue_note ?? body.issueNote, 500),
    recipientRoleId: optionalString(body.recipient_role_id ?? body.recipientRoleId, 64),
    recipientContactId: optionalString(body.recipient_contact_id ?? body.recipientContactId, 64),
    recipientLabel: optionalString(body.recipient_label ?? body.recipientLabel, 120),
    clientActionId: optionalString(body.client_action_id ?? body.clientActionId, 64),
  };
}

// issued_at OPCIONAL (default = agora no serviço). ISO datetime.
export function parseOptionalDateTime(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = typeof value === "string" ? value.trim() : "";
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_date", `${field} must be a valid ISO datetime.`);
  }
  return new Date(ms);
}

// Comprovante OPCIONAL da emissão. Requer file_url quando presente; storage_key NUNCA é exposto (só armazenado).
export function parseOptionalAttachment(body: Record<string, unknown>): NotificationAttachmentInput | undefined {
  const fileUrl = body.file_url ?? body.fileUrl;
  if (fileUrl === undefined || fileUrl === null || fileUrl === "") return undefined;
  const url = typeof fileUrl === "string" ? fileUrl.trim() : "";
  if (!url) return undefined;
  if (url.length > 2000) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_file_url", "file_url must be at most 2000 characters.");
  }
  return {
    fileUrl: url,
    fileName: optionalString(body.file_name ?? body.fileName, 260),
    contentType: optionalString(body.content_type ?? body.contentType, 160),
    checksumSha256: optionalString(body.checksum_sha256 ?? body.checksumSha256, 128),
    storageProvider: optionalString(body.storage_provider ?? body.storageProvider, 80),
    storageKey: optionalString(body.storage_key ?? body.storageKey, 512),
  };
}
