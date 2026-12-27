import { FISCAL_ISSUE_PERMISSION, FISCAL_ISSUE_SCREEN_PERMISSION, type PermissionSet } from "./fiscal-documents.labels";
import type { ManualNoteInput, ManualNoteStatus, ManualNoteType } from "./manual-notes.types";

// Rótulos, limites e frases da nota lançada à mão. Tudo puro, sem React.

/** Lançar, anexar e anular: as DUAS chaves que as rotas de escrita exigem. Quem só consulta não lança. */
export function canWriteManualNotes(perms: PermissionSet): boolean {
  return perms.has(FISCAL_ISSUE_PERMISSION) && perms.has(FISCAL_ISSUE_SCREEN_PERMISSION);
}

export const MANUAL_NOTE_TYPE_LABEL: Readonly<Record<ManualNoteType, string>> = {
  NFSE: "Nota fiscal de serviço",
  CTE: "Conhecimento de transporte",
};

const tint = (token: string) => `color-mix(in srgb, var(${token}) 12%, var(--surface-panel))`;

export const MANUAL_NOTE_STATUS: Readonly<Record<ManualNoteStatus, { readonly label: string; readonly bg: string; readonly fg: string }>> = {
  REGISTERED: { label: "Registrada", bg: tint("--color-status-success"), fg: "var(--color-status-success)" },
  VOIDED: { label: "Anulada", bg: "var(--color-neutral-50)", fg: "var(--color-status-audit)" },
};
/** A origem fica à vista na linha: ninguém confunde nota lançada à mão com nota emitida pelo sistema. */
export const MANUAL_NOTE_ORIGIN = { label: "Lançada à mão", bg: tint("--color-status-service"), fg: "var(--color-status-service)" } as const;

export const JUSTIFICATION_MIN = 10;
export const JUSTIFICATION_MAX = 500;
export const VOID_REASON_MIN = 5;
export const VOID_REASON_MAX = 200;
export const NOTES_MAX = 200;
export const MANUAL_NOTE_FILES_MAX = 4;
export const MANUAL_NOTE_FILE_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";

export type ManualNoteField = "documentType" | "documentNumber" | "issueDate" | "accessKey" | "documentUrl" | "notes" | "justification" | "reason";
export type ManualNoteProblem = { readonly field: ManualNoteField | null; readonly text: string };

/** O mesmo comprimento do servidor: por caractere, sem os espaços das pontas. */
const lengthOf = (value: string) => Array.from(value.trim()).length;

/** Confere só o que evita um pedido inútil; quem decide é o servidor. `today` é o dia em São Paulo ("AAAA-MM-DD"). */
export function checkManualNote(input: ManualNoteInput, today: string): ManualNoteProblem | null {
  if (!/^[0-9]{1,20}$/.test(input.documentNumber)) return { field: "documentNumber", text: REFUSALS.document_number_invalid!.text };
  if (!input.issueDate) return { field: "issueDate", text: REFUSALS.issue_date_invalid!.text };
  if (input.issueDate > today) return { field: "issueDate", text: REFUSALS.issue_date_future!.text };
  if (input.accessKey !== undefined && !/^[0-9]{44}$/.test(input.accessKey)) return { field: "accessKey", text: REFUSALS.access_key_invalid!.text };
  if (input.documentUrl !== undefined && !input.documentUrl.startsWith("https://")) return { field: "documentUrl", text: REFUSALS.url_not_allowed!.text };
  if (lengthOf(input.justification) < JUSTIFICATION_MIN) return { field: "justification", text: REFUSALS.justification_required!.text };
  return null;
}

export function checkVoidReason(reason: string): ManualNoteProblem | null {
  return lengthOf(reason) < VOID_REASON_MIN ? { field: "reason", text: REFUSALS.void_reason_required!.text } : null;
}

const REFUSALS: Readonly<Record<string, ManualNoteProblem>> = {
  invalid_enum: { field: "documentType", text: "Escolha o tipo da nota." },
  document_number_invalid: { field: "documentNumber", text: "Informe o número da nota, só com algarismos (até 20)." },
  issue_date_invalid: { field: "issueDate", text: "Informe a data de emissão da nota, a partir do ano 2000." },
  issue_date_future: { field: "issueDate", text: "A data de emissão não pode ser depois de hoje." },
  key_or_url_required: { field: null, text: "Informe a chave de acesso ou o link da nota, um dos dois." },
  access_key_invalid: { field: "accessKey", text: "A chave de acesso tem 44 algarismos. Confira na nota." },
  access_key_check_digit: { field: "accessKey", text: "Esta chave de acesso não confere. Verifique se algum algarismo foi trocado." },
  duplicate_access_key: { field: "accessKey", text: "Já existe uma nota com esta chave de acesso na organização." },
  url_not_allowed: { field: "documentUrl", text: "O link precisa começar com https:// e ser de um site do governo (.gov.br)." },
  credential_in_url: { field: "documentUrl", text: "Este link traz uma senha ou um código de acesso. Copie o link público da nota." },
  notes_too_long: { field: "notes", text: `A observação tem no máximo ${NOTES_MAX} caracteres.` },
  duplicate_document_number: { field: "documentNumber", text: "Este processo já tem uma nota com o mesmo tipo, número e data." },
  justification_required: { field: "justification", text: `Escreva a justificativa, de ${JUSTIFICATION_MIN} a ${JUSTIFICATION_MAX} caracteres.` },
  void_reason_required: { field: "reason", text: `Escreva o motivo da anulação, de ${VOID_REASON_MIN} a ${VOID_REASON_MAX} caracteres.` },
  void_reason_conflict: { field: null, text: "Esta nota já foi anulada, com outro motivo." },
  process_not_eligible: { field: null, text: "O veículo ainda está em remoção. A nota pode ser lançada depois da chegada ao pátio." },
  yard_required: { field: null, text: "O processo está sem pátio definido. Defina o pátio antes de lançar a nota." },
  idempotency_conflict: { field: null, text: "Este pedido já foi usado com outros dados. Feche a janela e abra de novo." },
};

const SENSITIVE = "Não escreva CPF, CNPJ, chave da nota, e-mail nem link neste texto.";

/** A recusa do servidor (resultado conhecido), com o campo a corrigir. `text` é o campo de texto livre da janela. */
export function manualNoteRefusal(error: unknown, text: "justification" | "reason"): ManualNoteProblem {
  const { reason, status } = (error ?? {}) as { reason?: unknown; status?: unknown };
  if (reason === "justification_sensitive") return { field: text, text: SENSITIVE };
  if (typeof reason === "string" && Object.hasOwn(REFUSALS, reason)) return REFUSALS[reason]!;
  if (status === 403) return { field: null, text: text === "reason" ? "O seu perfil não pode anular notas." : "O seu perfil não pode lançar notas." };
  if (status === 404) return { field: null, text: "O processo ou a nota não foi encontrado, ou o seu perfil não atende o pátio dele." };
  return { field: null, text: "O servidor recusou o pedido e nada foi gravado. Confira os dados e tente de novo." };
}

const FILE_REFUSALS: Readonly<Record<string, string>> = {
  file_too_large: "o arquivo é grande demais.",
  file_required: "o arquivo está vazio.",
  attachment_limit_reached: `a nota já tem ${MANUAL_NOTE_FILES_MAX} arquivos, que é o máximo.`,
  entity_voided: "a nota foi anulada e não recebe mais arquivos.",
  evidence_rejected: "o arquivo foi recusado pela verificação de segurança.",
  scan_unavailable: "a verificação de segurança dos arquivos está fora do ar. Tente de novo em instantes.",
};

/** Por que o arquivo não entrou. `null` = ele JÁ estava guardado (repetição do mesmo envio). */
export function manualNoteFileRefusal(error: unknown): string | null {
  const { reason, status } = (error ?? {}) as { reason?: unknown; status?: unknown };
  if (reason === "already_uploaded") return null;
  if (typeof reason === "string" && Object.hasOwn(FILE_REFUSALS, reason)) return FILE_REFUSALS[reason]!;
  if (status === 415) return "só PDF, JPG, PNG ou WebP.";
  if (status === 403) return "o seu perfil não pode anexar arquivos.";
  if (status === 404) return "a nota não foi encontrada.";
  if (typeof status !== "number" || status >= 500) return "a resposta do servidor não chegou. Repita: o arquivo não entra duas vezes.";
  return "o servidor recusou o arquivo.";
}

export const REGISTER_UNCERTAIN = "A resposta do servidor não chegou, e a nota pode já ter sido lançada. Tente de novo com os mesmos dados: repetir não cria duas notas.";
export const VOID_UNCERTAIN = "A resposta do servidor não chegou, e a nota pode já ter sido anulada. Tente de novo com o mesmo motivo.";

/** "AAAA-MM-DD" → "DD/MM/AAAA", sem passar por fuso: é um dia, não um instante. */
export function formatIssueDay(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "—";
}

/** Hoje em São Paulo, "AAAA-MM-DD". */
export function todayInSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function formatFileSize(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}
