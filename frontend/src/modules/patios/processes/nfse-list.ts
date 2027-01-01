// B-LEG-M07-05 (05c) / M07-02 (02c) — notas na lista de processos. Contrato do servidor: cada processo liberado vem com
// `nfse` (pior estado e contagens já decididos lá), o filtro é `nfse_situation` e os totais vêm de
// `GET /impound-nfse/summary`. A tela não classifica nota nem soma nada.

export const NFSE_LIST_FILTERS = ["to_issue", "processing", "stuck", "rejected", "unknown", "confirmed_this_month"] as const;
export type NfseListFilter = (typeof NFSE_LIST_FILTERS)[number];

export const NFSE_FILTER_LABELS: Readonly<Record<NfseListFilter, string>> = {
  to_issue: "Nota a emitir",
  processing: "Em processamento",
  stuck: "Nota parada",
  rejected: "Nota rejeitada",
  unknown: "Situação a conferir",
  confirmed_this_month: "Emitidas no mês",
};

export type NfseWorst = "rejected" | "stuck" | "unknown" | "to_issue" | "processing" | "confirmed" | "cancelled";

export const NFSE_WORST_LABELS: Readonly<Record<NfseWorst, string>> = {
  rejected: "Rejeitada",
  stuck: "Parada",
  unknown: "A conferir",
  to_issue: "A emitir",
  processing: "Em processamento",
  confirmed: "Emitida",
  cancelled: "Cancelada",
};

export type NfseLineSituation = NfseWorst | "none";

export const NFSE_LINE_LABELS: Readonly<Record<NfseLineSituation, string>> = {
  none: "Não gera nota",
  to_issue: "A emitir",
  processing: "Em processamento",
  stuck: "Parada na prefeitura",
  unknown: "Sem confirmação",
  confirmed: "Emitida",
  rejected: "Rejeitada",
  cancelled: "Cancelada",
};

export type ProcessNfseLine = {
  readonly chargeId: string;
  readonly description: string | null;
  readonly amount: string;
  readonly situation: NfseLineSituation;
  readonly number: string | null;
  readonly daysInProcessing: number | null;
};

export type ProcessNfse = {
  readonly worst: NfseWorst | null;
  readonly withNote: number;
  readonly confirmed: number;
  readonly stuckDays: number | null;
  readonly noNoteReason: "no_eligible_charges" | "no_settled_charges" | null;
  readonly rejectionReason: string | null;
  /** Soma das linhas com nota, já feita no servidor; `null` quando ele não mandou. */
  readonly withNoteAmount: string | null;
  readonly lines: readonly ProcessNfseLine[];
};

const asAmount = (value: unknown): string | null => (typeof value === "string" && /^-?\d+\.\d{2}$/.test(value) ? value : null);

function adaptProcessNfseLine(input: unknown): readonly ProcessNfseLine[] {
  const line = asRecord(input);
  const amount = asAmount(line?.amount);
  if (!line || amount === null || typeof line.chargeId !== "string" || typeof line.situation !== "string" || !Object.hasOwn(NFSE_LINE_LABELS, line.situation)) return [];
  return [{
    chargeId: line.chargeId,
    description: typeof line.description === "string" && line.description ? line.description : null,
    amount,
    situation: line.situation as NfseLineSituation,
    number: typeof line.number === "string" && line.number ? line.number : null,
    daysInProcessing: asCount(line.daysInProcessing),
  }];
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const asCount = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);

/** `null` = o servidor não mandou nota para esta linha (processo não liberado ou perfil sem leitura fiscal). */
export function adaptProcessNfse(input: unknown): ProcessNfse | null {
  const row = asRecord(input);
  const withNote = asCount(row?.withNote);
  const confirmed = asCount(row?.confirmed);
  if (!row || withNote === null || confirmed === null) return null;
  const worst = typeof row.worst === "string" && Object.hasOwn(NFSE_WORST_LABELS, row.worst) ? (row.worst as NfseWorst) : null;
  const reason = row.noNoteReason;
  return {
    worst,
    withNote,
    confirmed,
    stuckDays: asCount(row.stuckDays),
    noNoteReason: reason === "no_eligible_charges" || reason === "no_settled_charges" ? reason : null,
    rejectionReason: typeof row.rejectionReason === "string" && row.rejectionReason ? row.rejectionReason : null,
    withNoteAmount: asAmount(row.withNoteAmount),
    lines: Array.isArray(row.lines) ? row.lines.flatMap(adaptProcessNfseLine) : [],
  };
}

/** O texto da célula (curto, uma linha) e o complemento que aparece ao passar o mouse. */
export function nfseCellText(nfse: ProcessNfse): { readonly label: string; readonly count: string | null; readonly title: string } {
  if (!nfse.worst) {
    const label = nfse.noNoteReason === "no_settled_charges" ? "Sem cobrança quitada" : "Nada a emitir";
    return { label, count: null, title: label };
  }
  const stuck = nfse.worst === "stuck" && nfse.stuckDays !== null ? ` há ${nfse.stuckDays} ${nfse.stuckDays === 1 ? "dia" : "dias"}` : "";
  const label = `${NFSE_WORST_LABELS[nfse.worst]}${stuck}`;
  const count = nfse.withNote > 0 ? `${nfse.confirmed}/${nfse.withNote}` : null;
  const notes = count ? `${nfse.confirmed} emitida(s) de ${nfse.withNote} com nota` : "Nenhum serviço com nota";
  return { label, count, title: [label, notes, nfse.worst === "rejected" ? nfse.rejectionReason : null].filter(Boolean).join(" · ") };
}

export type NfseSummaryCounts = {
  readonly counts: Readonly<Record<NfseListFilter, number>>;
  readonly lockedYards: number;
};

const SUMMARY_KEYS: Readonly<Record<NfseListFilter, string>> = {
  to_issue: "toIssue",
  processing: "processing",
  stuck: "stuck",
  rejected: "rejected",
  unknown: "unknown",
  confirmed_this_month: "confirmedThisMonth",
};

/** Os números são de PROCESSOS (a mesma unidade da lista que o indicador abre). Resposta incompleta = erro. */
export function adaptNfseSummary(response: unknown): NfseSummaryCounts {
  const envelope = asRecord(response);
  const kpis = asRecord((asRecord(envelope?.data) ?? envelope)?.kpis);
  const counts = {} as Record<NfseListFilter, number>;
  for (const filter of NFSE_LIST_FILTERS) {
    const value = asCount(asRecord(kpis?.[SUMMARY_KEYS[filter]])?.processes);
    if (value === null) throw new Error("Resposta inesperada do resumo de notas.");
    counts[filter] = value;
  }
  return { counts, lockedYards: asCount(kpis?.lockedYards) ?? 0 };
}

export type ManualNote = {
  readonly id: string;
  readonly documentType: string;
  readonly documentNumber: string;
  readonly issueDate: string;
  readonly voided: boolean;
  readonly justification: string;
};

export function adaptManualNotes(response: unknown): readonly ManualNote[] {
  const envelope = asRecord(response);
  const items = Array.isArray(response) ? response : envelope?.data;
  if (!Array.isArray(items)) throw new Error("Resposta inesperada das notas lançadas à mão.");
  return items.flatMap((input) => {
    const item = asRecord(input);
    if (!item || typeof item.id !== "string" || typeof item.documentNumber !== "string") return [];
    return [{
      id: item.id,
      documentType: String(item.documentType ?? ""),
      documentNumber: item.documentNumber,
      issueDate: typeof item.issueDate === "string" ? item.issueDate : "",
      voided: item.status !== "REGISTERED",
      justification: typeof item.justification === "string" ? item.justification.trim() : "",
    }];
  });
}
