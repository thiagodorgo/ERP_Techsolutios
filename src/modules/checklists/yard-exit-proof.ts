import { parseChecklistSignatureAnswer } from "./checklist.signature.js";

export type YardExitProofStatus = "missing_exit" | "not_final" | "not_bound_to_release" | "recipient_signature_pending" | "signature_recipient_changed" | "acknowledgement_pending" | "acknowledgement_recipient_changed" | "recipient_mismatch" | "refusal_incomplete" | "observation_missing" | "satisfied";
export type YardExitProofInput = {
  release: { id: string; createdAt: Date; recipientPartyId?: string | null; recipientVersion: number };
  exitRun?: { status: string; startedAt: Date };
  recipientSignature?: { status: "signed" | "refused"; attachmentPresent: boolean; recipientPartyId?: string | null; recipientVersion?: number };
  latestAcknowledgement?: { recipientPartyId?: string | null; recipientVersion?: number; observation?: string | null; refused?: boolean; refusalReason?: string | null; witnesses?: readonly string[] };
};
export function evaluateYardExitProof({ release, exitRun, recipientSignature, latestAcknowledgement }: YardExitProofInput): { satisfied: boolean; status: YardExitProofStatus } {
  const result = (status: YardExitProofStatus) => ({ satisfied: status === "satisfied", status });
  if (!exitRun) return result("missing_exit");
  if (exitRun.status !== "completed" && exitRun.status !== "completed_with_divergence") return result("not_final");
  if (!(exitRun.startedAt.getTime() >= release.createdAt.getTime())) return result("not_bound_to_release");
  if (!recipientSignature || !(recipientSignature.status === "refused" || (recipientSignature.status === "signed" && recipientSignature.attachmentPresent))) return result("recipient_signature_pending");
  const signatureIsCurrent = recipientSignature.recipientVersion === release.recipientVersion && recipientSignature.recipientPartyId === release.recipientPartyId;
  if (!release.recipientPartyId || !signatureIsCurrent) return result("signature_recipient_changed");
  if (!latestAcknowledgement) return result("acknowledgement_pending");
  if (!(latestAcknowledgement.recipientPartyId === release.recipientPartyId)) return result("recipient_mismatch");
  const acknowledgementIsCurrent = latestAcknowledgement.recipientVersion === release.recipientVersion;
  if (!acknowledgementIsCurrent) return result("acknowledgement_recipient_changed");
  const witnesses = (latestAcknowledgement.witnesses ?? []).map((witness) => witness.trim()).filter(Boolean);
  if ((recipientSignature.status === "refused") !== (latestAcknowledgement.refused === true) || (recipientSignature.status === "refused" && (!latestAcknowledgement.refusalReason?.trim() || witnesses.length !== 2 || !(new Set(witnesses).size === 2)))) return result("refusal_incomplete");
  if (exitRun.status === "completed_with_divergence" && !latestAcknowledgement.observation?.trim()) return result("observation_missing");
  return result("satisfied");
}

// ── B-LEG-M02-04b-serv (EM-M0204-04B-SERV-2125, E2.1/E2.7/E2.10) ─────────────────────────────────────────
// Ponte entre os consumidores (portão do consume, GET derivado da liberação, GET de comparação) e a função
// pura acima: monta a entrada da prova a partir dos DETALHES da run vigente (respostas, anexos, ciências) e
// da liberação ativa. Sem I/O — os consumidores lêem, esta função só traduz.

/** A liberação ativa como a prova a enxerga (E2.7: o porto recebe a liberação, não só tenant/processo). */
export type YardExitProofRelease = {
  readonly id: string;
  readonly createdAt: Date;
  readonly recipientPartyId?: string | null;
  readonly recipientVersion?: number;
};

/** Estrutura mínima dos detalhes de uma run (satisfeita por `RepositoryRunDetails`). */
export type YardExitRunDetailsLike = {
  readonly run: { readonly status: string; readonly startedAt: Date };
  readonly answers: readonly { readonly componentId: string; readonly value: unknown; readonly metadata?: unknown }[];
  readonly attachments: readonly { readonly id: string; readonly componentId: string }[];
  readonly acknowledgements: readonly { readonly acknowledgedAt: Date; readonly observation?: string | null; readonly metadata?: unknown }[];
};

export type YardExitRecipientSignature = NonNullable<YardExitProofInput["recipientSignature"]>;
export type YardExitAcknowledgementProof = NonNullable<YardExitProofInput["latestAcknowledgement"]>;

function asRecord(value: unknown): Record<string, unknown> {
  let raw: unknown = value;
  if (typeof value === "string") {
    try {
      raw = JSON.parse(value) as unknown;
    } catch {
      return {};
    }
  }
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/**
 * Carimbo E2.10 gravado pelo servidor (nunca pelo corpo) ao colher assinatura/ciência de saída ligada:
 * `recipientPartyId` e `recipientVersion` lidos da liberação ativa no momento da coleta.
 */
export function readRecipientStamp(source: unknown): { recipientPartyId: string | null; recipientVersion?: number } {
  const record = asRecord(source);
  const recipientPartyId = typeof record.recipientPartyId === "string" && record.recipientPartyId.trim()
    ? record.recipientPartyId
    : null;
  const recipientVersion = typeof record.recipientVersion === "number" && Number.isInteger(record.recipientVersion)
    ? record.recipientVersion
    : undefined;
  return { recipientPartyId, ...(recipientVersion === undefined ? {} : { recipientVersion }) };
}

/**
 * A assinatura `responsible` da run (E2.3): status, presença do anexo NA MESMA run e NO MESMO componente
 * (a reabertura copia a resposta e não copia o anexo — CA-09) e o carimbo do retirante (E2.10).
 */
export function readResponsibleSignature(details: YardExitRunDetailsLike): YardExitRecipientSignature | undefined {
  for (const answer of details.answers) {
    const signature = parseChecklistSignatureAnswer(answer.value);
    if (!signature || signature.role !== "responsible") continue;
    const stamp = readRecipientStamp(answer.metadata);
    const attachmentPresent = signature.status === "signed"
      && details.attachments.some((item) => item.id === signature.attachmentId && item.componentId === answer.componentId);
    return {
      status: signature.status,
      attachmentPresent,
      recipientPartyId: stamp.recipientPartyId,
      ...(stamp.recipientVersion === undefined ? {} : { recipientVersion: stamp.recipientVersion }),
    };
  }
  return undefined;
}

/** A última ciência da run (ordem por `acknowledgedAt`), traduzida para a entrada da prova. */
export function acknowledgementProofFromRecord(
  observation: string | null | undefined,
  metadata: unknown,
): YardExitAcknowledgementProof {
  const record = asRecord(metadata);
  const stamp = readRecipientStamp(metadata);
  const witnesses = Array.isArray(record.witnesses)
    ? record.witnesses.filter((witness): witness is string => typeof witness === "string")
    : undefined;
  const refusalReason = typeof record.refusalReason === "string" ? record.refusalReason : undefined;
  return {
    recipientPartyId: stamp.recipientPartyId,
    ...(stamp.recipientVersion === undefined ? {} : { recipientVersion: stamp.recipientVersion }),
    observation: observation ?? null,
    refused: record.refused === true,
    ...(refusalReason === undefined ? {} : { refusalReason }),
    ...(witnesses === undefined ? {} : { witnesses }),
  };
}

export function latestAcknowledgementOf(
  details: YardExitRunDetailsLike,
): YardExitRunDetailsLike["acknowledgements"][number] | undefined {
  return details.acknowledgements
    .slice()
    .sort((left, right) => right.acknowledgedAt.getTime() - left.acknowledgedAt.getTime())[0];
}

/**
 * Entrada da prova a partir dos detalhes da run vigente + liberação ativa (C3-04b-serv, passo 1).
 * `recipientVersion` ausente na liberação vale 0 (nenhuma troca de retirante registrada).
 */
export function proofInputFromRunDetails(
  exit: YardExitRunDetailsLike,
  release: YardExitProofRelease,
): YardExitProofInput {
  const signature = readResponsibleSignature(exit);
  const latest = latestAcknowledgementOf(exit);
  return {
    release: {
      id: release.id,
      createdAt: release.createdAt,
      recipientPartyId: release.recipientPartyId ?? null,
      recipientVersion: release.recipientVersion ?? 0,
    },
    exitRun: { status: exit.run.status, startedAt: exit.run.startedAt },
    ...(signature ? { recipientSignature: signature } : {}),
    ...(latest ? { latestAcknowledgement: acknowledgementProofFromRecord(latest.observation, latest.metadata) } : {}),
  };
}
