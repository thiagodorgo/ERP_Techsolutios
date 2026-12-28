const CANCELLATION_EVENT_TYPE = "101101";
const CANCELLATION_EVENT_SEQUENCE = "001";
const ACCESS_KEY_PATTERN = /^[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]$/;

type NationalCancelRequestIdentity = {
  readonly accessKey: string;
  readonly eventType: string;
  readonly requestId: string;
};

/** Evidência decodificada da consulta oficial, com rejeição já classificada como definitiva. */
export type DecodedNationalCancelEvidence = NationalCancelRequestIdentity & (
  | { readonly kind: "accepted"; readonly eventId: string; readonly sequence: string }
  | { readonly kind: "rejected" }
);

export type NationalCancelEvidenceDecision = "accepted" | "rejected" | "unknown";

export function reconcileNationalCancelEvidence(
  accessKey: string,
  evidence: readonly DecodedNationalCancelEvidence[],
): NationalCancelEvidenceDecision {
  if (!ACCESS_KEY_PATTERN.test(accessKey)) return "unknown";

  let decision: NationalCancelEvidenceDecision = "unknown";
  for (const record of evidence) {
    if (record.accessKey !== accessKey) continue;
    if (record.eventType !== CANCELLATION_EVENT_TYPE) continue;

    // Anexo II v1.02: PRE identifica o pedido. O EVT registrado acrescenta nSeqEvento.
    const identity = `${record.accessKey}${record.eventType}`;
    if (record.requestId !== `PRE${identity}`) continue;
    if (
      record.kind === "accepted" &&
      (record.sequence !== CANCELLATION_EVENT_SEQUENCE ||
        record.eventId !== `EVT${identity}${CANCELLATION_EVENT_SEQUENCE}`)
    ) continue;

    if (decision !== "unknown" && decision !== record.kind) return "unknown";
    decision = record.kind;
  }

  return decision;
}
