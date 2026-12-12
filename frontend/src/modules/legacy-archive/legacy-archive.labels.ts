// B-LEG-M14-08 — rótulos PT-BR do arquivo do sistema antigo e da área de espera. A UI nunca mostra o código interno
// (§3 do contrato): o valor desconhecido cai num rótulo neutro, nunca no código cru.
import type { LegacyImportIssue } from "./legacy-archive.types";

export const LEGACY_RECORD_CLASS_LABELS: Readonly<Record<string, string>> = {
  work: "Em trabalho",
  historical: "Histórico",
  both: "Trabalho e histórico",
  test: "Teste do sistema antigo",
  structure_only: "Só estrutura",
};

export const LEGACY_PERIOD_STATE_LABELS: Readonly<Record<string, string>> = {
  open: "Aberto",
  closed: "Fechado",
  undetermined: "Indeterminado",
  historical: "Histórico",
};

export const LEGACY_HOLD_SEVERITY_LABELS: Readonly<Record<LegacyImportIssue["severity"], string>> = {
  blocking: "Bloqueante",
  review: "Revisão",
  info: "Informativa",
};

export const LEGACY_HOLD_STATE_LABELS: Readonly<Record<LegacyImportIssue["state"], string>> = {
  open: "Aberta",
  resolved: "Resolvida",
  accepted: "Aceita no arquivo",
  promoted: "Promovida",
};

// Códigos de `src/modules/legacy-import/legacy-import-issues.types.ts` (LEGACY_IMPORT_ISSUE_CODES).
export const LEGACY_HOLD_ISSUE_LABELS: Readonly<Record<string, string>> = {
  DATE_IMPOSSIBLE: "Data impossível",
  TEST_ROW: "Registro de teste",
  NO_EXIT_DATE: "Sem data de saída",
  AMBIGUOUS_OPEN_STATE: "Situação em aberto ambígua",
  MISSING_MEDIA: "Mídia ausente",
  ORPHAN_PARENT: "Vínculo sem origem",
  UNKNOWN_CODE: "Código desconhecido",
  DUPLICATE_PERSON: "Pessoa duplicada",
  CREDENTIAL_REMOVED: "Credencial removida",
  MONEY_UNEXPLAINED: "Valor sem explicação",
  M05_E01: "Repasse sem percentual definido",
  M05_E02: "Recebedor de teste",
  M05_E03: "Soma do repasse diferente de 100%",
  M05_E04: "Correspondência não encontrada",
  M05_E05: "Percentual de pessoa só no histórico",
  M05_E06: "Percentual ou conta de repasse inválidos",
  DOCUMENTO_INVALIDO: "Documento inválido",
  DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO: "Documento com formato de outro campo",
  PROCURADOR_SEM_DADOS: "Procurador sem dados",
  CONDUTOR_PAPEL_AMBIGUO: "Papel do condutor ambíguo",
  EMAIL_INVALIDO: "E-mail inválido",
  FONE_COM_TEXTO: "Telefone contém texto",
  CONTA_BANCARIA_A_CONFIRMAR: "Conta bancária a confirmar",
  PESSOA_SEM_NOME: "Pessoa sem nome",
  TABELA_SEM_USO_NO_CODIGO: "Tabela sem uso no código antigo",
  MEDICAO_MISTURADA: "Medição de cidade a conferir",
};

export function legacyHoldIssueLabel(value: string): string {
  return LEGACY_HOLD_ISSUE_LABELS[value] ?? "Outra ocorrência";
}

export function legacyRecordClassLabel(value: string): string {
  return LEGACY_RECORD_CLASS_LABELS[value] ?? "Não classificado";
}

export function legacyPeriodStateLabel(value: string): string {
  return LEGACY_PERIOD_STATE_LABELS[value] ?? "Não informado";
}

// Instante gravado pelo ERP (importação, criação e decisão de pendência): mostrado na hora de São Paulo.
export function formatErpInstant(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

// Data do fato no sistema antigo: mostrada como veio, sem conversão de fuso (o aviso da tela promete não reinterpretar).
export function formatLegacyBusinessDate(value: string | null): string {
  if (!value) return "sem data";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("pt-BR", { timeZone: "UTC" });
}
