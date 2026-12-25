import type { CustodyDocumentType } from "../attachments/attachment.types.js";
import { isRemovalExitAdjustment } from "../charging/charge.repository.js";
import type { ProcessCharge, ReleaseChargeState } from "../charging/charge.types.js";
import { centsToMoney } from "../charging/charge.validators.js";
import { parseApproval } from "../release/release-approval.js";
import { ReleaseError } from "../release/release.types.js";
import {
  ImpoundError,
  type CanonicalValue,
  type ExitAuthorization,
  type ExitDocumentKind,
  type ImpoundExitDestinationType,
} from "./impound.types.js";

// B-SAIDA-SEM-AUTORIZACAO — nenhum veículo deixa o pátio por outro destino sem quem autorize e sem documento guardado.
// Número, documento e motivo escrito passam pela MESMA leitura da autorização da liberação (`parseApproval`); aqui entra só o
// que é desta saída: o que o documento é, quem mandou, e quem pode sair devendo.

type RawRecord = Record<string, unknown>;

const DOCUMENT_KINDS: readonly ExitDocumentKind[] = ["RELEASE_DOCUMENT", "WRITTEN_ORDER", "POLICE_REPORT"];
const ISSUER_MAX = 160;

export function exitNotFound(): ImpoundError {
  return new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
}

export function exitAuthorizationRequired(): ImpoundError {
  return new ImpoundError(403, "IMPOUND_FORBIDDEN", "exit_authorization_required", "Só quem autoriza saídas pode registrar esta saída.");
}

export function yardTransferUnavailable(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_CONFLICT",
    "yard_transfer_unavailable",
    "O veículo continua neste pátio. A troca de pátio ainda não está disponível: chame o Gestor de unidade.",
  );
}

function repairUsesReleaseFlow(): ImpoundError {
  return new ImpoundError(409, "IMPOUND_CONFLICT", "repair_uses_release_flow", "Para reparo, use a saída para reparo da liberação, com autorização e data de volta.");
}

export function releaseDocumentRequired(): ImpoundError {
  return new ImpoundError(422, "IMPOUND_INVALID", "release_document_required", "Anexe ao veículo o ofício ou o mandado que autoriza a saída.");
}

// B-SAIDA-JUDICIAL-MANDADO — sem o mandado anexado a saída judicial não anda (RODADA-17, item 2).
export function judicialOrderDocumentRequired(): ImpoundError {
  return new ImpoundError(
    422,
    "IMPOUND_INVALID",
    "judicial_order_document_required",
    "Anexe o mandado da ordem judicial deste veículo, guardado e não apagado.",
  );
}

function authorityReferenceRequired(): ImpoundError {
  return new ImpoundError(422, "IMPOUND_INVALID", "authority_reference_required", "Informe o número do documento que autoriza a saída.");
}

export function exitDocumentKindMismatch(): ImpoundError {
  return new ImpoundError(
    422,
    "IMPOUND_INVALID",
    "exit_document_kind_mismatch",
    "Diga o que o documento é: furto exige boletim, e boletim só vale para furto.",
  );
}

function orderIssuerRequired(): ImpoundError {
  return new ImpoundError(422, "IMPOUND_INVALID", "order_issuer_required", "Informe quem mandou liberar e o órgão.");
}

function policeStationRequired(): ImpoundError {
  return new ImpoundError(422, "IMPOUND_INVALID", "police_report_station_required", "Informe a delegacia do boletim.");
}

export function policeReportIsSeizure(): ImpoundError {
  return new ImpoundError(
    422,
    "IMPOUND_INVALID",
    "police_report_is_seizure_number",
    "Este número é o da apreensão do veículo. Informe o número do boletim do furto.",
  );
}

export function secondPersonRequired(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_CONFLICT",
    "release_second_person_required",
    "Quem conferiu o sistema antigo precisa de outra pessoa para autorizar, ou de um motivo escrito.",
  );
}

export function exitChargesMissing(): ImpoundError {
  return new ImpoundError(409, "IMPOUND_CONFLICT", "charges_missing", "Não foi possível calcular as diárias até agora: falta tarifa ou serviço de diária.");
}

export function exitNoChargesPosted(): ImpoundError {
  return new ImpoundError(409, "IMPOUND_CONFLICT", "exit_no_charges_posted", "Não há nenhuma cobrança lançada para este veículo.");
}

const DEBTS_UNSETTLED = "exit_debts_unsettled";

export function exitDebtsUnsettled(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_CONFLICT",
    DEBTS_UNSETTLED,
    "Há valor a pagar. Ele já está no extrato do veículo; receba no caixa e repita a saída.",
  );
}

export function isExitDebtsUnsettled(error: unknown): boolean {
  return error instanceof ImpoundError && error.reason === DEBTS_UNSETTLED;
}

export function exitRetryError(): ImpoundError {
  return new ImpoundError(409, "IMPOUND_CONFLICT", "concurrent_custody_append", "A vaga mudou enquanto a saída era registrada. Nada foi gravado; tente de novo.");
}

const DEBT_CHANGED = "exit_debt_changed";

// A pessoa confirmou um valor e o que ficaria gravado é outro (diária lançada na hora, cobrança nova): nada sai.
export function exitDebtChanged(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_CONFLICT",
    DEBT_CHANGED,
    "O valor do débito mudou depois da sua conferência. A saída não foi feita: confira o valor novo e confirme outra vez.",
  );
}

export function isExitDebtChanged(error: unknown): boolean {
  return error instanceof ImpoundError && error.reason === DEBT_CHANGED;
}

/** Valor que a tela mostrou antes de confirmar; ausente quando quem confirma não vê dinheiro. Só confirma, nunca define. */
export function parseConfirmedDebtAmount(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "confirmed_debt_amount_invalid", "O valor do débito conferido não é válido.", "confirmed_debt_amount");
  }
  const [whole, fraction = ""] = text.split(".");
  return centsToMoney(Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
}

export function assertConfirmedDebt(confirmed: string | undefined, actual: string): void {
  if (confirmed !== undefined && confirmed !== actual) throw exitDebtChanged(); // EXIT_DEBT_IS_WHAT_WAS_CONFIRMED
}

/** Retrato da saída judicial (EM-3b): SEM overAccruedDailyIds (ids internos) e sem valor de linha. */
export function judicialDebtSnapshot(state: ReleaseChargeState): CanonicalValue {
  return {
    debtsSettled: state.debtsSettled,
    reconciliationConsistent: state.reconciliationConsistent,
    settledTotal: state.settledTotal,
    persistedDailyCount: state.persistedDailyCount,
    nDueNow: state.nDueNow,
    nAccrueAtFreeze: state.nAccrueAtFreeze,
    dailyShortfall: state.dailyShortfall,
    exigibleCount: state.exigibleCount,
    enteredAt: state.enteredAt ? state.enteredAt.toISOString() : null,
    frozenAt: state.frozenAt ? state.frozenAt.toISOString() : null,
  };
}

/** Destinos fechados para todos. Reparo tem caminho próprio; a troca de pátio volta na próxima entrega. */
export const CLOSED_DESTINATIONS: Readonly<Partial<Record<ImpoundExitDestinationType, () => ImpoundError>>> = {
  REPAIR: repairUsesReleaseFlow,
  SAME_TENANT_YARD: yardTransferUnavailable,
};

export function parseExitAuthorization(body: RawRecord, destinationType: ImpoundExitDestinationType): ExitAuthorization {
  const approval = parseSharedApproval(body);
  const kind = DOCUMENT_KINDS.find((candidate) => candidate === (body.document_kind ?? body.documentKind));
  if (!kind) throw exitDocumentKindMismatch();
  if ((destinationType === "THEFT_REPORT") !== (kind === "POLICE_REPORT")) throw exitDocumentKindMismatch(); // THEFT_NEEDS_POLICE_REPORT
  const issuerName = issuerText(body.issuer_name ?? body.issuerName);
  const issuerBody = issuerText(body.issuer_body ?? body.issuerBody);
  const base = { documentId: approval.documentId, reference: approval.reference, samePersonReason: approval.samePersonReason, kind };
  if (kind === "WRITTEN_ORDER") {
    const orderComplete = issuerName && issuerBody; // ORDER_IS_COMPLETE
    if (!orderComplete) throw orderIssuerRequired();
    return { ...base, issuerName, issuerBody };
  }
  if (kind === "POLICE_REPORT") {
    if (!issuerBody) throw policeStationRequired();
    return { ...base, issuerBody };
  }
  return base;
}

function parseSharedApproval(body: RawRecord): ReturnType<typeof parseApproval> {
  try {
    return parseApproval(body);
  } catch (error) {
    if (!(error instanceof ReleaseError)) throw error;
    if (error.reason === "authority_reference_required") throw authorityReferenceRequired();
    if (error.reason === "release_document_required") throw releaseDocumentRequired();
    throw new ImpoundError(error.statusCode, "IMPOUND_INVALID", error.reason, error.message);
  }
}

function issuerText(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length > ISSUER_MAX) throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_field", `O nome e o órgão têm no máximo ${ISSUER_MAX} caracteres.`);
  return /[\p{L}\p{N}]/u.test(text) ? text : undefined;
}

/** O arquivo do boletim entra como ofício: ainda não existe tipo próprio de anexo para ele. */
export function acceptedExitDocumentTypes(kind: ExitDocumentKind): readonly CustodyDocumentType[] {
  return kind === "POLICE_REPORT" ? ["oficio"] : ["oficio", "mandado"];
}

/** Quem PODE sair devendo: ordem escrita ou furto. Todo o resto, inclusive destino novo, nasce exigindo quitação. */
export function leavesOwing(input: { readonly destinationType: ImpoundExitDestinationType; readonly authorization: Pick<ExitAuthorization, "kind"> }): boolean {
  return input.authorization.kind === "WRITTEN_ORDER" || (input.destinationType === "THEFT_REPORT" && input.authorization.kind === "POLICE_REPORT");
}

const comparable = (value: string): string => value.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").toUpperCase();

/** Mesmo número, escrito com ou sem espaço, ponto, barra, traço e maiúscula. */
export function sameNumber(reference: string, others: readonly (string | null | undefined)[]): boolean {
  const wanted = comparable(reference);
  return others.some((other) => Boolean(other) && comparable(other!) === wanted);
}

export type ExitDebt = {
  readonly isSettled: boolean;
  readonly nothingPosted: boolean;
  readonly openAmount: string;
  readonly openCount: number;
};

/** A conta de quitado da liberação: nenhuma cobrança exigível em aberto e ao menos uma lançada. O valor é o do extrato. */
export function summarizeExitDebt(lines: readonly ProcessCharge[], dueCents: number, legacyPaidInFull: boolean): ExitDebt {
  const exigible = lines.filter((line) => line.kind !== "ADJUSTMENT" || isRemovalExitAdjustment(line));
  const openCount = exigible.filter((line) => line.settledAt === undefined).length;
  return {
    isSettled: openCount === 0,
    nothingPosted: exigible.length === 0 && !legacyPaidInFull,
    openAmount: centsToMoney(dueCents),
    openCount,
  };
}

/** Retrato que fica no ato, ao lado do valor em aberto. */
export function exitDebtSnapshot(debt: ExitDebt, towIncreaseCents: number, computedAt: Date): CanonicalValue {
  return {
    debtsSettled: debt.isSettled,
    openCount: debt.openCount,
    towIncreasePosted: centsToMoney(towIncreaseCents),
    computedAt: computedAt.toISOString(),
  };
}
