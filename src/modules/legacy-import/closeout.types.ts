// B-LEG-M14-13 F13a — contrato do fechamento pós-virada.
// Entrada privada (só referências opacas e agregados) e saída pública sanitizada,
// conforme plano-B-LEG-M14-13.md §3.1.

export const CLOSEOUT_POST_CUTOVER_DOMAINS = ["receipts", "transfers", "fiscal", "photos", "queues"] as const;
export type CloseoutPostCutoverDomain = (typeof CLOSEOUT_POST_CUTOVER_DOMAINS)[number];

export type CloseoutDomainState = "passed" | "accepted_pending";

export type CloseoutDailyReceipt = {
  readonly approvedHead: string;
  readonly cutoverReceiptSha256: string;
  /** Data útil já classificada pelo contrato do corte; ISO date `YYYY-MM-DD`. */
  readonly businessDayUtc: string;
  readonly domains: Readonly<Record<CloseoutPostCutoverDomain, CloseoutDomainState>>;
};

export const CLOSEOUT_FINAL_CONFIRMATION_ROLES = ["group_admin", "operations_lead", "finance_lead"] as const;
export type CloseoutFinalConfirmationRole = (typeof CLOSEOUT_FINAL_CONFIRMATION_ROLES)[number];

export type CloseoutFinalConfirmation = {
  readonly role: CloseoutFinalConfirmationRole;
  readonly written: boolean;
  readonly atUtc: string;
  readonly digestSha256: string;
};

export const CLOSEOUT_PROOF_KINDS = ["backup", "restore", "rollback_pre_open", "rollback_post_open"] as const;
export type CloseoutProofKind = (typeof CLOSEOUT_PROOF_KINDS)[number];

export type CloseoutProof = {
  readonly kind: CloseoutProofKind;
  readonly digestSha256: string;
  readonly status: "passed";
};

export type CloseoutAccessProbeKind = "history_authorized" | "history_unauthorized";
export type CloseoutAccessProbe = {
  readonly kind: CloseoutAccessProbeKind;
  readonly outcome: "passed" | "denied";
  readonly digestSha256: string;
  readonly atUtc: string;
};

export type CloseoutIncident = {
  readonly code: string;
  readonly severity: "grave" | "medium" | "low";
  readonly state: "resolved" | "accepted_pending";
  /** Referência da pessoa responsável — exigida quando grave e aceito como pendência. */
  readonly responsibleRef?: string;
  readonly deadlineUtc?: string;
};

export type CloseoutOrphanCounts = {
  readonly orphanProcesses: number;
  readonly orphanTestDatabases: number;
  readonly orphanJobs: number;
};

export type LegacyCloseoutChecklistInput = {
  readonly batchId: string;
  readonly clientActionId: string;
  readonly approvedHead: string;
  readonly cutoverReceiptSha256: string;
  readonly openedAt: string;
  /** Sequência já classificada pelo contrato do corte aprovado. */
  readonly approvedBusinessDaysUtc: readonly string[];
  readonly businessDayReceipts: readonly CloseoutDailyReceipt[];
  readonly finalConfirmations: readonly CloseoutFinalConfirmation[];
  readonly proofs: readonly CloseoutProof[];
  readonly accessProbes: readonly CloseoutAccessProbe[];
  readonly temporaryCredentials: "revoked";
  readonly temporaryCredentialsDigest: string;
  readonly orphanCounts: CloseoutOrphanCounts;
  readonly activeFlowCount: number;
  readonly activeFlowReceiptSha256: string;
  readonly retentionMode: "retain_indefinitely";
  readonly incidents: readonly CloseoutIncident[];
};

/** Códigos nomeados de bloqueio — falha fechada, nunca razão vazia. */
export type CloseoutBlockCode =
  | "followup_days"
  | "post_cutover_domain"
  | "final_confirmation"
  | "cutover_proof"
  | "active_flow_count"
  | "access_probe"
  | "credentials_and_orphans"
  | "grave_incident"
  | "retention_mode";

export type LegacyCloseoutEvaluation = {
  readonly batchId: string;
  readonly closed: boolean;
  readonly blockedBy: readonly CloseoutBlockCode[];
  readonly evidenceSha256: string;
  readonly acceptedPendingCodes: readonly string[];
  readonly closedAt: string | null;
};

export type LegacyCloseoutReceipt = {
  readonly batchId: string;
  readonly status: "closed";
  readonly evidenceSha256: string;
  readonly closedAt: string;
  readonly idempotentReplay: boolean;
  readonly acceptedPendingCodes: readonly string[];
};