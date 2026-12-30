// B-LEG-M05-08b — projeção do arquivo M14 (veiculos_apresentar) e reconciliação das apresentações antigas.
// Planejador PURO: o runner agenda e este módulo calcula; nenhum dos dois recebe cliente de banco (E15/A15.1).
// Regras do dono aplicadas (E14/A14.2): o ato importado usa a data histórica quando válida; autor e motivo ausentes
// permanecem ausentes (nunca inventados); Notificado sem comprovante vira fato histórico no arquivo, sem simular
// emissão; nada financeiro; nenhuma linha é descartada — o que não casa vai para a espera (M05_E08..M05_E13) e a
// partição fecha: lidas = projetadas + repetidas + somente_histórico + em_espera.
import type { LegacyImportIssueCode, LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import type { LegacyReconciliationSnapshot } from "../reconciliation.types.js";

export const LEGACY_M05_PRESENTATION_SOURCE_TABLE = "veiculos_apresentar";
export const LEGACY_M05_PRESENTATION_TARGET_MODEL = "ImpoundPresentation";
export const LEGACY_M05_PRESENTATION_ORIGIN_LABEL = "importado do sistema antigo";

/** As 29 chaves da allowlist do arquivo (legacy-archive.types.ts, veiculos_apresentar@1). */
export const LEGACY_M05_PRESENTATION_PAYLOAD_FIELDS = [
  "ve_id", "ve_veic_placa", "ve_veic_chassi", "ve_veic_renavan", "ve_veic_marca",
  "ve_veic_modelo", "ve_veic_cor", "ve_prop_nome", "ve_prop_cpfcnpj", "ve_prop_cnh",
  "ve_prop_end", "ve_prop_end_num", "ve_prop_end_compl", "ve_prop_bairro", "ve_prop_cidade",
  "ve_prop_uf", "ve_prop_cep", "ve_prop_fone", "ve_data_saida", "ve_data_apresentacao",
  "ve_empresa", "ve_apagado", "ve_reparo", "ve_confirmado", "ve_status",
  "ve_obs", "ve_data_baixa", "ve_usuario", "ve_notificado",
] as const;

/** Linha já arquivada pelo escritor M14 (HistoricalRecord): o projetor lê do arquivo persistido, nunca da base antiga. */
export type LegacyM05PresentationSourceRecord = {
  readonly id: string;
  readonly sourceKey: string;
  readonly payloadHash: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
};

export type M05PresentationCandidate = {
  readonly processId: string;
  readonly releaseId: string;
  readonly dueAt: Date;
};

/**
 * Projeção de uma linha: obrigação + proveniência. O payload segue inteiro (29 campos, null distinto de valor
 * informado); autor/motivo ausentes NÃO ganham campo aqui — a ausência é preservada como ausência.
 */
export type LegacyM05PresentationProjection = {
  readonly historicalRecordId: string;
  readonly sourceTable: typeof LEGACY_M05_PRESENTATION_SOURCE_TABLE;
  readonly sourceKey: string;
  readonly payloadHash: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly processId: string;
  readonly releaseId: string;
  readonly dueAt: Date;
  readonly state: "open" | "presented" | "voided";
  readonly historicalDates: {
    readonly releasedAt: string | null;
    readonly presentedAt: string | null;
    readonly closedAt: string | null;
  };
  readonly notified: boolean;
  readonly presentedAt: Date | null;
  readonly voidedAt: Date | null;
  readonly origin: "LEGACY_IMPORT";
  readonly originLabel: "importado do sistema antigo";
};

export type LegacyM05PresentationTarget = {
  /** Projeção já confirmada para a origem (mapa LegacyRecordMap 1:1), com o hash do arquivo no instante da gravação. */
  findExistingProjection(sourceKey: string): Promise<{ readonly presentationId: string; readonly payloadHash: string | null } | null>;
  /** (empresa, placa normalizada, data de saída) → candidatos FOR_REPAIR com prazo; zero/múltiplos ficam em espera. */
  resolveCandidates(input: { readonly empresa: string; readonly placa: string; readonly dataSaida: string | null }): Promise<readonly M05PresentationCandidate[]>;
  persist(projection: LegacyM05PresentationProjection): Promise<{ readonly presentationId: string }>;
  hold(issue: LegacyImportIssueDraft): Promise<void>;
};

export type LegacyM05PresentationCounters = {
  readonly read: number;
  readonly projected: number;
  readonly replayed: number;
  readonly held: number;
  readonly historicalOnly: number;
  readonly states: {
    readonly open: number;
    readonly presented: number;
    readonly voided: number;
    /** Fatos históricos de notificação declarados na origem; nenhuma emissão é simulada (A14.2). */
    readonly notifiedHistorical: number;
  };
  readonly tables: LegacyReconciliationSnapshot["tables"];
};

export type ProjectLegacyM05PresentationsInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly records: readonly LegacyM05PresentationSourceRecord[];
};

type ParsedDate = Date | "invalid" | null;

const ISO_DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const LEGACY_DMY = /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/;
const BASE64_BLOB = /^[A-Za-z0-9+/]{64,}={0,2}$/;

function parseLegacyDate(value: unknown): ParsedDate {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "invalid" : value;
  if (typeof value !== "string") return "invalid";
  const text = value.trim();
  if (text === "") return null;
  const dmy = LEGACY_DMY.exec(text);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    const built = new Date(Date.UTC(year, month - 1, day));
    if (built.getUTCFullYear() !== year || built.getUTCMonth() !== month - 1 || built.getUTCDate() !== day) return "invalid";
    return built;
  }
  if (ISO_DATE_ONLY.test(text) || ISO_DATE_TIME.test(text)) {
    const built = new Date(text.length === 10 ? `${text}T00:00:00.000Z` : text);
    if (Number.isNaN(built.getTime())) return "invalid";
    // Valida o dia civil antes de aplicar o fuso: Date normaliza 30/02 com horário para março.
    const civilDay = text.slice(0, 10);
    const calendar = new Date(`${civilDay}T00:00:00.000Z`);
    if (Number.isNaN(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== civilDay) return "invalid";
    return built;
  }
  return "invalid";
}

function textOf(payload: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = payload[key];
  if (value === null || value === undefined) return null;
  const text = typeof value === "string" ? value.trim() : String(value).trim();
  return text === "" ? null : text;
}

/** Conteúdo ilegível: blob binário/base64 ou caractere de substituição no campo de texto (reparo/observação). */
function isUnreadableLegacyContent(value: string | null): boolean {
  if (value === null) return false;
  const nul = String.fromCharCode(0);
  const replacement = String.fromCharCode(0xfffd);
  if (value.includes(nul) || value.includes(replacement)) return true;
  return BASE64_BLOB.test(value);
}

export async function projectLegacyM05Presentations(
  input: ProjectLegacyM05PresentationsInput,
  target: LegacyM05PresentationTarget,
): Promise<LegacyM05PresentationCounters> {
  // Classificação por origem única para o retrato de reconciliação (o engine exige chaves únicas):
  // espera vence projeção, que vence histórico — a divergência de reconciliação nunca se esconde.
  const classifications = new Map<string, "preserved" | "held" | "structure_only">();
  const classify = (sourceKey: string, kind: "preserved" | "held" | "structure_only"): void => {
    if (kind === "held") classifications.set(sourceKey, "held");
    else if (!classifications.has(sourceKey)) classifications.set(sourceKey, kind);
  };
  const seenSourceKeys = new Set<string>();
  const claimedReleaseIds = new Set<string>();
  let read = 0;
  let projected = 0;
  let replayed = 0;
  let held = 0;
  let historicalOnly = 0;
  let openCount = 0;
  let presentedCount = 0;
  let voidedCount = 0;
  let notifiedHistorical = 0;

  const hold = async (sourceKey: string, issueCode: LegacyImportIssueCode, reason: string): Promise<void> => {
    held += 1;
    classify(sourceKey, "held");
    await target.hold({
      sourceTable: "veiculos_apresentar",
      sourceKeyRef: sourceKey,
      issueCode,
      severity: "blocking",
      reason,
    });
  };

  for (const record of input.records) {
    read += 1;
    const rawKey = typeof record.sourceKey === "string" ? record.sourceKey.trim() : "";
    if (rawKey === "" || seenSourceKeys.has(rawKey)) {
      classify(rawKey, "held");
      await hold(rawKey, "M05_E13", rawKey === ""
        ? "Origem sem identificador no lote: divergência de reconciliação."
        : "Origem duplicada no mesmo lote: divergência de reconciliação.");
      continue;
    }
    seenSourceKeys.add(rawKey);

    // Replay fechado: mesma origem já projetada com o mesmo hash → grava ZERO; hash divergente → falha a projeção
    // inteira (âncora M23); diagnóstico de divergência não confirma projeção parcial.
    const existing = await target.findExistingProjection(rawKey);
    if (existing) {
      if ((existing.payloadHash ?? null) !== (record.payloadHash ?? null)) {
        throw new Error(`legacy_m05_presentation_projection_failed:source_record_changed:${rawKey}`);
      }
      replayed += 1;
      classify(rawKey, "preserved");
      continue;
    }

    const payload: Readonly<Record<string, unknown>> = record.payload ?? {};
    const repair = textOf(payload, "ve_reparo");
    const observation = textOf(payload, "ve_obs");
    if (isUnreadableLegacyContent(repair) || isUnreadableLegacyContent(observation)) {
      await hold(rawKey, "M05_E11", "Conteúdo de reparo ou observação ilegível no arquivo.");
      continue;
    }

    const exitDate = parseLegacyDate(payload.ve_data_saida ?? null);
    const presentedDate = parseLegacyDate(payload.ve_data_apresentacao ?? null);
    const closureDate = parseLegacyDate(payload.ve_data_baixa ?? null);
    if (exitDate === "invalid" || presentedDate === "invalid" || closureDate === "invalid") {
      await hold(rawKey, "M05_E10", "Data impossível em campo de saída, apresentação ou baixa.");
      continue;
    }
    if (presentedDate && exitDate && presentedDate.getTime() < exitDate.getTime()) {
      await hold(rawKey, "M05_E10", "Data de apresentação anterior à data de saída.");
      continue;
    }
    if (closureDate && exitDate && closureDate.getTime() < exitDate.getTime()) {
      await hold(rawKey, "M05_E10", "Data de baixa anterior à data de saída.");
      continue;
    }

    const erased = textOf(payload, "ve_apagado") === "S";
    const status = (textOf(payload, "ve_status") ?? "").toLowerCase();
    const notified = textOf(payload, "ve_notificado") === "S" || status === "notificado";
    const presented = status === "apresentado" || (!erased && presentedDate !== null);
    const open = status === "aberto" || status === "";
    if (!erased && !notified && !presented && !open) {
      await hold(rawKey, "M05_E12", `Situação incompatível com o mapa de apresentações: '${status}'.`);
      continue;
    }
    if (notified) notifiedHistorical += 1;

    const plate = (textOf(payload, "ve_veic_placa") ?? "").toUpperCase();
    const company = textOf(payload, "ve_empresa") ?? "";
    if (!erased && (plate === "" || exitDate === null)) {
      await hold(rawKey, "M05_E08", "Vínculo obrigatório ausente: placa ou data de saída faltando para resolver processo e liberação.");
      continue;
    }

    const candidates = plate === ""
      ? []
      : await target.resolveCandidates({
          empresa: company,
          placa: plate,
          dataSaida: exitDate instanceof Date ? exitDate.toISOString().slice(0, 10) : null,
        });
    const candidateCount = candidates.length;
    if (erased && candidateCount === 0) {
      // Apagado no antigo e fora do vivo (contrato legacy-deletion-marks): preserva no arquivo, sem obrigação e sem espera.
      const classification = { state: "historical_only", sourceKey: rawKey } as const;
      historicalOnly += 1;
      classify(classification.sourceKey, "structure_only");
      continue;
    }
    if (candidateCount !== 1) {
      await hold(rawKey, candidateCount === 0 ? "M05_E08" : "M05_E09", candidateCount === 0
        ? "Vínculo obrigatório ausente: nenhum processo e liberação FOR_REPAIR para (empresa, placa, data de saída)."
        : `Correspondência ambígua: ${candidateCount} candidatos para (empresa, placa, data de saída).`);
      continue;
    }
    const candidate = candidates[0]!;
    if (claimedReleaseIds.has(candidate.releaseId)) {
      await hold(rawKey, "M05_E09", "Conflito de correspondência: liberação já projetada por outra linha do mesmo lote.");
      continue;
    }

    const state: "open" | "presented" | "voided" = erased ? "voided" : presented ? "presented" : "open";
    if (state === "presented" && presentedDate === null) {
      await hold(rawKey, "M05_E12", "Situação incompatível: declarada apresentada sem data de apresentação válida.");
      continue;
    }
    if (state === "voided" && closureDate === null) {
      await hold(rawKey, "M05_E10", "Data impossível: exclusão antiga sem data de baixa válida.");
      continue;
    }

    await target.persist({
      historicalRecordId: record.id,
      sourceTable: LEGACY_M05_PRESENTATION_SOURCE_TABLE,
      sourceKey: rawKey,
      payloadHash: record.payloadHash ?? null,
      payload: { ...payload },
      processId: candidate.processId,
      releaseId: candidate.releaseId,
      dueAt: candidate.dueAt,
      state,
      historicalDates: {
        releasedAt: exitDate?.toISOString() ?? null,
        presentedAt: presentedDate?.toISOString() ?? null,
        closedAt: closureDate?.toISOString() ?? null,
      },
      notified,
      presentedAt: state === "presented" ? presentedDate : null,
      voidedAt: state === "voided" ? closureDate : null,
      origin: "LEGACY_IMPORT",
      originLabel: LEGACY_M05_PRESENTATION_ORIGIN_LABEL,
    });
    claimedReleaseIds.add(candidate.releaseId);
    projected += 1;
    classify(rawKey, "preserved");
    if (state === "open") openCount += 1;
    if (state === "presented") presentedCount += 1;
    if (state === "voided") voidedCount += 1;
  }

  return {
    read,
    projected,
    replayed,
    held,
    historicalOnly,
    states: { open: openCount, presented: presentedCount, voided: voidedCount, notifiedHistorical },
    tables: [
      {
        sourceTable: LEGACY_M05_PRESENTATION_SOURCE_TABLE,
        sourceKeys: [...classifications.keys()],
        preservedKeys: [...classifications.keys()].filter((key) => classifications.get(key) === "preserved"),
        heldKeys: [...classifications.keys()].filter((key) => classifications.get(key) === "held"),
        structureOnlyKeys: [...classifications.keys()].filter((key) => classifications.get(key) === "structure_only"),
      },
    ],
  };
}
