import { buildConferenceEvidence, conferenceEvidenceError, type ConferenceEvidence, type ConferenceEvidenceSources } from "./m03-conference-evidence.js";

export type M03ConferenceProjectionInput = Omit<ConferenceEvidenceSources, "vehicles"> & {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
};

/** Porta transacional: toda operação pertence à organização e ao lote já autenticados. */
export type ConferenceEvidenceTarget = {
  resolveProcessId(sourceKey: string): Promise<string | null>;
  hold(reason: string): Promise<void>;
  archive(evidence: ConferenceEvidence): Promise<void>;
};

/** Registra a ocorrência sem inventar resumo quando qualquer fonte está incompleta. */
export async function projectConferenceEvidence(input: ConferenceEvidenceSources, target: ConferenceEvidenceTarget): Promise<number> {
  const problem = conferenceEvidenceError(input);
  if (problem !== null) {
    await target.hold(problem);
    return 0;
  }
  let projected = 0;
  for (const evidence of buildConferenceEvidence(input)) {
    const processId = await target.resolveProcessId(evidence.sourceKey);
    if (processId === null) continue; // EVIDENCE_MAPPED
    await target.archive(evidence);
    projected += 1;
  }
  return projected;
}
