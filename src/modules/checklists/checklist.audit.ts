export const CHECKLIST_AUDIT_ACTIONS = {
  templateCreated: "checklist_template.created",
  templateUpdated: "checklist_template.updated",
  templatePublished: "checklist_template.published",
  templateDeleted: "checklist_template.deleted",
  runCreated: "checklist_run.created",
  runUpdated: "checklist_run.updated",
  attachmentUploaded: "checklist_run.attachment_uploaded",
  runCompleted: "checklist_run.completed",
  // CHECKLIST P1 PR-03 — reabertura de vistoria concluída (nova versão vinculada). Quem, quando e de qual
  // vistoria: a trilha é obrigatória porque o ato mexe na prova jurídica do estado do veículo.
  runReopened: "checklist_run.reopened",
  runDivergenceRegistered: "checklist_run.divergence_reported",
  runAcknowledged: "checklist_run.acknowledgement_created",
  yardDefaultsProvisioned: "checklist_template.yard_defaults_provisioned",
  // d15colsrv (F2) — a justificativa da vistoria de coleta/entrega pela web foi gravada. Ato atômico com a
  // justificativa (mesma transação). Sem o texto (metadata com allowlist: nada de PII nem texto livre).
  runCollectionJustificationRecorded: "checklist_run.collection_justification_recorded",
} as const;

export type ChecklistAuditAction =
  (typeof CHECKLIST_AUDIT_ACTIONS)[keyof typeof CHECKLIST_AUDIT_ACTIONS];

export type ChecklistAuditEvent = {
  readonly tenantId: string;
  readonly actorUserId?: string;
  readonly action: ChecklistAuditAction;
  readonly entity: string;
  readonly entityId: string;
  readonly metadata?: Record<string, unknown>;
};
