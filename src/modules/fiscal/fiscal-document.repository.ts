import { projectNfseReleasePending } from "./nfse-release-pending.js";
// B-LEG-M07-02a — repositório do documento fiscal: reserva atômica (valida ledger + grava documento + intenção
// durável de despacho numa transação só), idempotência (tenant_id, actor_id, client_action_id) com digest privado
// e exclusividade (tenant_id, charge_id, document_type). A chamada externa NUNCA acontece aqui.
import { createHash, randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { PRIVATE_NFSE_REJECTION_MESSAGE } from "./providers/private/private-nfse.contract.js";
import { assertPrivateNfseReservation, isPrivateNfseProvider } from "./providers/private/private-nfse.selection.js";
import { getMemoryReleaseRepositoryForTests } from "../release/release.service.js";
import type { ImpoundRelease } from "../release/release.types.js";
import type { CustodyEvent } from "../impound/impound.types.js";
import { invoiceLineOf } from "../charging/charge.invoice-basis.js";
import type { ChargeKind } from "../charging/charge.types.js";
import { canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";
import { assertNfseSummaryYard, resolveNfseChargeClassifications, resolveNfseReadContext, type NfseReadInput, type NfseReadDocument, type NfseSummaryInput, type NfseSummarySource } from "./nfse-read.repository.js";
import type { NfseHistoryEvent } from "./nfse-read-history.js";
import { deriveBusinessDate } from "../../config/business-time.js";
import type { FiscalDailyTotal } from "./fiscal-document-daily.js";

import type { HistoricalCharge } from "./fiscal-charge-link.js";
import type { CTeTransportRouteReader } from "./cte-transport-route.js";
import { assertIssueMunicipality, findIssueReplay, resolveIssueClassification, resolveNewIssue, type ScopedNfseIssue } from "./fiscal-nfse-issue.js";
import { calculateIssCents, getMemoryFiscalLinkStore } from "./fiscal.service.js";
import { CONTRACT_VERSION, formatNationalDpsIdentifier, hasNationalDpsIdentity, NationalContractError } from "./providers/national/national-nfse.contract.js";
import { getMemoryChargeRepositoryForTests } from "../charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import {
  FISCAL_DOCUMENT_TYPE,
  FISCAL_DOCUMENT_LIVE_STATUSES,
  FISCAL_DOCUMENT_STATUSES,
  FiscalDocumentError,
  type FiscalDocument,
  type FiscalDocumentProcessContext,
  type FiscalDocumentProjection,
  type FiscalDocumentRecipient,
  type FiscalDocumentServiceSnapshot,
  type FiscalDocumentStatus,
  type FiscalRecipientRole,
} from "./fiscal-document.types.js";
import type { FiscalServiceClassification, FiscalTaxRule, TenantFiscalSetting } from "./fiscal.types.js";

export type ReserveFiscalDocumentInput = {
  /** Evidência interna do portão do cofre; nunca aceita de DTO. */
  readonly privateCredentialVerified?: boolean;
  readonly tenantId: string;
  readonly actorId: string;
  readonly clientActionId: string;
  readonly reissue?: boolean;
  readonly processId: string;
  readonly chargeId: string;
  readonly recipient: FiscalDocumentRecipient;
  readonly classification: FiscalServiceClassification;
  readonly taxRule: FiscalTaxRule;
  readonly issuerSetting: TenantFiscalSetting;
  readonly now: Date;
};

export type ReserveFiscalDocumentResult = {
  readonly document: FiscalDocument;
  readonly replayed: boolean;
};

export type NationalFiscalDocumentConfirmation = {
  readonly expectedGeneration: number;
  readonly expectedDpsId: string;
  readonly accessKey: string;
  readonly number: string;
  /** XML recebido após validação pelo emissor nacional. */
  readonly xml: string;
  readonly at: Date;
};

export type NationalDanfseDocumentScope = Pick<FiscalDocument, "id" | "tenantId" | "processId" | "yardId">;

export type NationalDanfseSource = {
  readonly status: FiscalDocumentStatus;
  readonly xmlBytes: Uint8Array;
  readonly persistedSha256: string;
};

export interface FiscalDocumentRepository {
  readProviderStamp?(document: FiscalDocument): Promise<import("./nfse-issuer.port.js").NfseProviderStamp | undefined>;
  loadProcessContext(tenantId: string, processId: string): Promise<FiscalDocumentProcessContext | undefined>;
  findById(tenantId: string, documentId: string): Promise<FiscalDocument | undefined>;
  /** Uso interno após o serviço resolver e autorizar o documento para impressão. */
  readNationalDanfseSource(document: NationalDanfseDocumentScope): Promise<NationalDanfseSource | undefined>;
  claimRefresh(tenantId: string, documentId: string, now: Date, leaseMs: number): Promise<FiscalDocument | undefined>;
  claimNextDueRefresh(tenantId: string, now: Date, leaseMs: number, providerCode?: "NATIONAL"): Promise<FiscalDocument | undefined>;
  finishRefresh(tenantId: string, documentId: string, generation: number, next: FiscalDocument, event: FiscalDocumentTransitionEvent | null): Promise<FiscalDocument | undefined>;
  releaseRefresh(tenantId: string, documentId: string, generation: number): Promise<void>;
  listByProcessIds(tenantId: string, processIds: readonly string[]): Promise<readonly FiscalDocumentProjection[]>;
  listPaginated(tenantId: string, query: FiscalDocumentListQuery): Promise<FiscalDocumentListPage>;
  /** As notas da lista (mesmo recorte e filtros) contadas e somadas por dia civil de emissão. */
  listDailyTotals(tenantId: string, query: FiscalDocumentListQuery): Promise<readonly FiscalDailyTotal[]>;
  reserve(input: ReserveFiscalDocumentInput): Promise<ReserveFiscalDocumentResult>;
  executeIssue(input: ScopedNfseIssue, write: boolean): Promise<ReserveFiscalDocumentResult | undefined>;
  findByCharge(tenantId: string, processId: string, chargeId: string): Promise<FiscalDocument | undefined>;
  findLatestTerminalByCharge(tenantId: string, processId: string, chargeId: string): Promise<FiscalDocument | undefined>;
  leaseNextPending(tenantId: string, now: Date, leaseMs: number, providerCode?: "NATIONAL"): Promise<FiscalDocument | undefined>;
  leaseForResolution(tenantId: string, now: Date, leaseMs: number, providerCode?: "NATIONAL"): Promise<FiscalDocument | undefined>;
  markSent(tenantId: string, documentId: string, now: Date, leaseMs: number, expectedGeneration: number): Promise<boolean>;
  markProcessing(tenantId: string, documentId: string, externalId: string, at: Date, expectedGeneration: number): Promise<FiscalDocument | undefined>;
  markNationalConfirmed(tenantId: string, documentId: string, confirmation: NationalFiscalDocumentConfirmation): Promise<FiscalDocument | undefined>;
  markRejected(tenantId: string, documentId: string, code: string, at: Date, expectedGeneration: number): Promise<FiscalDocument | undefined>;
  markUnknown(tenantId: string, documentId: string, at: Date, expectedGeneration: number, retryAt?: Date): Promise<FiscalDocument | undefined>;
  releaseLease(tenantId: string, documentId: string, expectedGeneration: number, knownNoSend?: boolean, retryAt?: Date): Promise<void>;
  reset?(): void;
  readNfseForProcess(input: NfseReadInput): Promise<Awaited<ReturnType<typeof resolveNfseReadContext>> | undefined>;
  readNfseSummary(input: NfseSummaryInput): Promise<NfseSummarySource>;
}

export type FiscalDocumentTransitionEvent = {
  readonly action: string;
  readonly actorId: string | null;
  readonly fromStatus: FiscalDocument["status"];
  readonly toStatus: FiscalDocument["status"];
  readonly reasonCode?: string | null;
  readonly providerReference?: string | null;
  readonly occurredAt: Date;
};

export type FiscalLedgerProcess = {
  readonly status: string;
  readonly yardId: string | null;
  readonly branchId?: string | null;
  readonly profileId?: string | null;
  readonly removalDocumentNumber: string | null;
  readonly vehiclePlate?: string | null;
};

export type FiscalLedgerCharge = {
  readonly id: string;
  readonly kind: string;
  readonly totalAmount: string;
  /** Bruto imutável do encargo, só para reconhecer notas antigas já confirmadas por esse valor. */
  readonly grossTotalAmount?: string;
  readonly currency: string;
  readonly description: string | null;
  readonly refDate: string | null;
  readonly settledAt: Date | null;
  /** Ajuste já descontado do valor do encargo que ele corrige. */
  readonly absorbed?: true;
  readonly fiscalOrigin?: HistoricalCharge;
};

export type FiscalLedgerYard = {
  readonly id: string;
  readonly cityIbgeCode: string | null;
};

export interface FiscalDocumentLedger {
  loadProcess(tenantId: string, processId: string): Promise<FiscalLedgerProcess | undefined>;
  loadCharge(tenantId: string, processId: string, chargeId: string): Promise<FiscalLedgerCharge | undefined>;
  loadYard(tenantId: string, yardId: string): Promise<FiscalLedgerYard | undefined>;
}

type LedgerBook = readonly import("../charging/charge.types.js").ProcessCharge[];

function toFiscalLedgerCharge(charge: LedgerBook[number], book: LedgerBook): FiscalLedgerCharge {
  return {
    id: charge.id,
    kind: charge.kind,
    currency: charge.currency,
    description: charge.description ?? null,
    refDate: charge.refDate ?? null,
    ...invoiceLineOf(charge, book),
    grossTotalAmount: charge.totalAmount,
    fiscalOrigin: {
      kind: charge.kind,
      serviceCatalogId: charge.serviceCatalogId ?? null,
      billingMode: charge.billingMode ?? null,
      tariffId: charge.tariffId ?? null,
    },
  };
}

export class MemoryFiscalDocumentLedger implements FiscalDocumentLedger {
  async loadProcess(tenantId: string, processId: string): Promise<FiscalLedgerProcess | undefined> {
    const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
    if (!process) return undefined;
    return {
      status: process.status,
      yardId: process.yardId ?? null,
      branchId: process.branchId ?? null,
      profileId: process.profileId ?? null,
      removalDocumentNumber: process.removalDocumentNumber ?? null,
      vehiclePlate: process.vehiclePlate ?? null,
    };
  }

  async loadCharge(tenantId: string, processId: string, chargeId: string): Promise<FiscalLedgerCharge | undefined> {
    const charges = await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId });
    const charge = charges.find((item) => item.id === chargeId);
    if (!charge) return undefined;
    return toFiscalLedgerCharge(charge, charges);
  }

  async loadYard(tenantId: string, yardId: string): Promise<FiscalLedgerYard | undefined> {
    const yard = await getMemoryYardRepositoryForTests().findYardById(tenantId, yardId);
    if (!yard) return undefined;
    return { id: yard.id, cityIbgeCode: yard.cityIbgeCode ?? null };
  }
}

const CANONICAL_AMOUNT = /^-?\d+\.\d{2}$/;

// O Prisma devolve `Decimal`, e `Decimal.toString()` DERRUBA os zeros à direita ("150" para 150.00). O ledger
// canônico deste módulo tem SEMPRE duas casas — é o que `parseCanonicalAmountCents` exige e o que o DTO publica.
// A coluna é `numeric(12,2)`, então `toFixed(2)` é exato e não arredonda nada.
export function canonicalLedgerAmount(value: { toFixed(scale: number): string }): string {
  return value.toFixed(2);
}

export function parseCanonicalAmountCents(value: string): bigint {
  if (!CANONICAL_AMOUNT.test(value)) {
    throw new FiscalDocumentError(422, "FISCAL_AMOUNT_INVALID", "ledger_amount_invalid", "Persisted ledger amount is not canonical money.");
  }
  const [whole, fraction] = value.split(".");
  const sign = whole!.startsWith("-") ? -1n : 1n;
  const digits = sign === -1n ? whole!.slice(1) : whole!;
  return sign * (BigInt(digits) * 100n + BigInt(fraction!));
}

export function isoBusinessDateUtc(now: Date): string {
  return now.toISOString().slice(0, 10);
}

// STUCK (tela de documentos fiscais, referência NFSe §n): uma nota presa é PROCESSING com ISSUED há
// 2+ dias. O threshold vive NO SERVIDOR e não no relógio do navegador — a mutação M-06 derruba esta
// constante e o ensaio da bateria a ataca diretamente.
export const STUCK_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

export type FiscalDocumentListSort = `${"issued_at" | "number" | "amount_cents" | "status"}:${"asc" | "desc"}`;

export type FiscalDocumentListQuery = {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: FiscalDocumentStatus;
  readonly yardId?: string;
  readonly branchId?: string;
  readonly profileId?: string;
  // B-NFSE-TELA F3 — o painel da ficha pede as notas de UM processo. Diferente de status/pátio (lentes que só filtram a
  // lista), o processo é o CONTEXTO: entra no universo, então o resumo também é só daquele processo, sob o mesmo escopo.
  readonly processId?: string;
  // B-NFSE-TELA F5 — nota arquivada só aparece no filtro explícito (`P-07B-D4 = A`). Ausente/false: as arquivadas ficam
  // fora dos itens, da contagem e do resumo; true: só elas. Entra no UNIVERSO, como o processo.
  readonly archived?: boolean;
  readonly issuedFrom?: Date;
  readonly issuedTo?: Date;
  readonly q?: string;
  readonly searchPersonalName?: boolean;
  readonly sort?: FiscalDocumentListSort;
  // null = organização inteira; array (mesmo vazio) = somente estes pátios. Falha fechada: array vazio
  // sem grant ORGANIZATION não enxerga nada.
  readonly scopeYardIds: readonly string[] | null;
  readonly now: Date;
};

export type FiscalDocumentListRow = {
  readonly id: string;
  readonly processId: string;
  readonly chargeId: string;
  readonly yardId: string;
  readonly documentType: FiscalDocument["documentType"];
  readonly status: FiscalDocumentStatus;
  readonly isStuck: boolean;
  readonly totalAmount: string;
  readonly currency: string;
  readonly recipientRole: FiscalDocument["recipientRole"];
  readonly number: string | null;
  readonly issuedAt: Date | null;
  readonly plate: string | null;
  /** Nome do tomador como foi gravado na nota. Dado pessoal: o DTO o publica abreviado para quem não pode ler o cadastro. */
  readonly partyName: string | null;
};

export type FiscalDocumentListSummary = {
  readonly total: number;
  readonly byStatus: Readonly<Record<FiscalDocumentStatus, number>>;
  readonly stuck: number;
  readonly totalAmount: string;
};

type FiscalStatusTotal = { count: number; totalAmount: string };

export type FiscalFilteredSummary = {
  readonly byStatus: Readonly<Record<FiscalDocumentStatus, FiscalStatusTotal>>;
  readonly stuck: number;
};

export function emptyFiscalStatusTotals(): Record<FiscalDocumentStatus, FiscalStatusTotal> {
  return {
    DRAFT: { count: 0, totalAmount: "0.00" },
    PROCESSING: { count: 0, totalAmount: "0.00" },
    UNKNOWN: { count: 0, totalAmount: "0.00" },
    CONFIRMED: { count: 0, totalAmount: "0.00" },
    REJECTED: { count: 0, totalAmount: "0.00" },
    CANCELLING: { count: 0, totalAmount: "0.00" },
    CANCELLED: { count: 0, totalAmount: "0.00" },
  };
}

export type FiscalDocumentListPage = {
  readonly items: readonly FiscalDocumentListRow[];
  readonly summary: FiscalDocumentListSummary;
  readonly filteredSummary: FiscalFilteredSummary;
  readonly totalAmountCents: number;
  readonly pagination: { readonly page: number; readonly pageSize: number; readonly totalItems: number; readonly totalPages: number };
};

export function safeAmountCents(amount: string): number {
  const cents = parseCanonicalAmountCents(amount);
  const result = Number(cents);
  if (!Number.isSafeInteger(result)) throw new RangeError("Fiscal document total exceeds safe integer range");
  return result;
}

export function isStuckFiscalDocument(status: FiscalDocumentStatus, issuedAt: Date | null | undefined, now: Date): boolean {
  return status === "PROCESSING" && issuedAt != null && now.getTime() - issuedAt.getTime() >= STUCK_AFTER_MS;
}

export function emptyFiscalDocumentListSummary(): FiscalDocumentListSummary {
  const byStatus = { DRAFT: 0, PROCESSING: 0, UNKNOWN: 0, CONFIRMED: 0, REJECTED: 0, CANCELLING: 0, CANCELLED: 0 } as Record<FiscalDocumentStatus, number>;
  return { total: 0, byStatus, stuck: 0, totalAmount: "0.00" };
}

// Soma centavos no domínio inteiro e devolve o total canônico com 2 casas — nenhum float participa.
function sumCanonicalAmounts(amounts: readonly string[]): string {
  const totalCents = amounts.reduce((sum, amount) => sum + parseCanonicalAmountCents(amount), 0n);
  const sign = totalCents < 0n ? "-" : "";
  const absolute = totalCents < 0n ? -totalCents : totalCents;
  return `${sign}${(absolute / 100n).toString()}.${(absolute % 100n).toString().padStart(2, "0")}`;
}

export function toFiscalDocumentListRow(row: FiscalDocument, now: Date, plate: string | null): FiscalDocumentListRow {
  return {
    id: row.id,
    processId: row.processId,
    chargeId: row.chargeId,
    yardId: row.yardId,
    documentType: row.documentType,
    status: row.status === "DRAFT" || row.status === "UNKNOWN" ? "PROCESSING" : row.status,
    isStuck: isStuckFiscalDocument(row.status, row.issuedAt, now),
    totalAmount: row.totalAmount,
    currency: row.currency,
    recipientRole: row.recipientRole,
    number: row.number ?? null,
    issuedAt: row.issuedAt ?? null,
    plate,
    partyName: row.recipientSnapshot?.displayName?.trim() || null,
  };
}

function matchesFiscalListFilters(row: FiscalDocument, query: FiscalDocumentListQuery): boolean {
  return (!query.status || row.status === query.status || (query.status === "PROCESSING" && (row.status === "DRAFT" || row.status === "UNKNOWN")))
    && (!query.yardId || row.yardId === query.yardId)
    && (!query.q || (row.number ?? "").toLowerCase().includes(query.q.toLowerCase()) || (query.searchPersonalName === true && (row.recipientSnapshot.displayName ?? "").toLowerCase().includes(query.q.toLowerCase())))
    && (!query.issuedFrom || (row.issuedAt != null && row.issuedAt >= query.issuedFrom))
    && (!query.issuedTo || (row.issuedAt != null && row.issuedAt <= query.issuedTo));
}

// `universe` já vem filtrado por tenant + escopo. O resumo conta ESSE UNIVERSO (as "contagens do universo
// da organização" da referência), enquanto itens e paginação aplicam ainda status/pátio. O ordenador é
// issued_at DESC, id DESC (nulos por último) — determinismo estável para paginação; o totalAmount do resumo soma o
// universo inteiro, nunca a página.
export function buildFiscalDocumentListPage(universe: readonly FiscalDocument[], query: FiscalDocumentListQuery, plateOf: (processId: string) => string | null = () => null): FiscalDocumentListPage {
  const byStatus = { DRAFT: 0, PROCESSING: 0, UNKNOWN: 0, CONFIRMED: 0, REJECTED: 0, CANCELLING: 0, CANCELLED: 0 } as Record<FiscalDocumentStatus, number>;
  let stuck = 0;
  const amounts: string[] = [];
  for (const row of universe) {
    byStatus[row.status === "DRAFT" || row.status === "UNKNOWN" ? "PROCESSING" : row.status] += 1;
    if (isStuckFiscalDocument(row.status, row.issuedAt, query.now)) stuck += 1;
    amounts.push(row.totalAmount);
  }
  const filtered = universe.filter((row) => matchesFiscalListFilters(row, query));
  const amountsByStatus = new Map<FiscalDocumentStatus, string[]>();
  let filteredStuck = 0;
  for (const row of filtered) {
    const status = row.status === "DRAFT" || row.status === "UNKNOWN" ? "PROCESSING" : row.status;
    const group = amountsByStatus.get(status) ?? [];
    group.push(row.totalAmount);
    amountsByStatus.set(status, group);
    if (isStuckFiscalDocument(row.status, row.issuedAt, query.now)) filteredStuck += 1;
  }
  const filteredByStatus = emptyFiscalStatusTotals();
  for (const [status, group] of amountsByStatus) {
    filteredByStatus[status] = { count: group.length, totalAmount: sumCanonicalAmounts(group) };
  }
  const ordered = [...filtered].sort((left, right) => {
    const [field, direction] = (query.sort ?? "issued_at:desc").split(":");
    let delta = 0;
    if (field === "issued_at") {
      if (!left.issuedAt || !right.issuedAt) return (left.issuedAt ? -1 : right.issuedAt ? 1 : 0) || right.id.localeCompare(left.id);
      delta = left.issuedAt.getTime() - right.issuedAt.getTime();
    } else if (field === "number") {
      if (left.number == null || right.number == null) return (left.number != null ? -1 : right.number != null ? 1 : 0) || right.id.localeCompare(left.id);
      delta = Buffer.compare(Buffer.from(left.number), Buffer.from(right.number));
    } else if (field === "amount_cents") {
      const a = parseCanonicalAmountCents(left.totalAmount);
      const b = parseCanonicalAmountCents(right.totalAmount);
      delta = a < b ? -1 : a > b ? 1 : 0;
    } else {
      const displayed = (status: FiscalDocumentStatus) => status === "DRAFT" || status === "UNKNOWN" ? "PROCESSING" : status;
      delta = Buffer.compare(Buffer.from(displayed(left.status)), Buffer.from(displayed(right.status)));
    }
    return (direction === "asc" ? delta : -delta) || right.id.localeCompare(left.id);
  });
  const totalItems = ordered.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / query.pageSize));
  const start = (query.page - 1) * query.pageSize;
  const items = ordered.slice(start, start + query.pageSize).map((row) => toFiscalDocumentListRow(row, query.now, plateOf(row.processId)));
  return {
    items,
    summary: { total: universe.length, byStatus, stuck, totalAmount: sumCanonicalAmounts(amounts) },
    filteredSummary: { byStatus: filteredByStatus, stuck: filteredStuck },
    totalAmountCents: safeAmountCents(sumCanonicalAmounts(filtered.map((row) => row.totalAmount))),
    pagination: { page: query.page, pageSize: query.pageSize, totalItems, totalPages },
  };
}

export function computePayloadDigest(input: {
  processId: string;
  chargeId: string;
  recipient: Pick<FiscalDocumentRecipient, "role" | "partyId">;
  classification: { id: string };
  taxRule: { id: string };
  issuerSetting: { id: string };
}): string {
  const canonical = JSON.stringify({
    v: 1,
    documentType: FISCAL_DOCUMENT_TYPE,
    processId: input.processId,
    chargeId: input.chargeId,
    recipientRole: input.recipient.role,
    partyId: input.recipient.partyId,
    classificationId: input.classification.id,
    taxRuleId: input.taxRule.id,
    issuerSettingId: input.issuerSetting.id,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export type LedgerEligibilityContext = {
  readonly process: FiscalLedgerProcess;
  readonly yardCityIbgeCode: string | null;
  readonly charge: FiscalLedgerCharge;
};

// Validações de elegibilidade do ledger (plano §2): processo liberado, encargo liquidado e positivo, pátio do
// processo com município de prestação. Roda DENTRO da transação de reserva (memória e Prisma) — nunca antes.
export function assertLedgerEligibility(context: LedgerEligibilityContext): void {
  if (context.process.status !== "RELEASED") {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "process_not_released", "Only a released impound process may issue an NFS-e.");
  }
  if (!context.process.yardId) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "yard_required", "The impound process has no yard; NFS-e requires the provision municipality.");
  }
  if (!context.yardCityIbgeCode) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "yard_municipality_required", "The yard has no municipal IBGE code; NFS-e requires the provision municipality.");
  }
  if (!context.charge.settledAt) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "charge_not_settled", "Only a settled charge may issue an NFS-e.");
  }
  if (parseCanonicalAmountCents(context.charge.totalAmount) <= 0n) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "non_positive_amount", "Zero or negative charges do not issue an NFS-e.");
  }
}

export type ChargeDocumentState = Pick<FiscalDocument, "id" | "status" | "createdAt"> & { readonly archivedAt?: Date | null };

// B-NFSE-TELA F5 (G-1) — o serviço pode receber uma nota nova? `documents` são TODAS as notas do serviço, lidas de uma vez
// só dentro da transação da reserva: com uma viva, 409 `document_exists`; com a última cancelada, só passa com a intenção
// explícita (`reissue`), senão 409 `reissue_required`. Uma leitura só, porque um cancelamento que termina entre duas leituras
// deixaria a nota escapar das duas. "Última" é a da lista da tela: a mais nova que não foi arquivada.
export function assertChargeAcceptsNewDocument(documents: readonly ChargeDocumentState[], reissue: boolean): void {
  if (documents.some((row) => (FISCAL_DOCUMENT_LIVE_STATUSES as readonly string[]).includes(row.status))) {
    throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "document_exists", "An NFS-e document already exists for this charge.");
  }
  const latest = documents
    .filter((row) => !row.archivedAt)
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id))[0];
  if (latest?.status === "CANCELLED" && !reissue) { // FISCAL_REISSUE_INTENT
    throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "reissue_required", "The latest NFS-e of this charge was cancelled; issuing another one requires an explicit reissue.");
  }
}

export function buildFiscalDocumentRecord(
  input: ReserveFiscalDocumentInput,
  context: LedgerEligibilityContext,
  identityV2 = false,
): FiscalDocument {
  const businessDate = isoBusinessDateUtc(input.now);
  const classification = input.classification;
  if (!identityV2 && (!classification || classification.status !== "ACTIVE" || (classification.effectiveFrom && classification.effectiveFrom > businessDate) || (classification.effectiveTo && classification.effectiveTo <= businessDate))) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "fiscal_classification_missing", "Classificação fiscal vigente não encontrada. Configurar agora.");
  }
  const amountCents = parseCanonicalAmountCents(context.charge.totalAmount);
  const issCents = calculateIssCents(amountCents, input.taxRule, businessDate);
  const serviceSnapshot: FiscalDocumentServiceSnapshot = {
    ...(input.classification.nationalServiceCode ? { nationalServiceCode: input.classification.nationalServiceCode } : {}),
    isWithheld: input.classification.isWithheld,
    serviceCode: input.classification.serviceCode,
    ...(context.charge.fiscalOrigin ? {
      chargeKind: context.charge.kind,
      chargeServiceCatalogId: context.charge.fiscalOrigin.serviceCatalogId,
    } : {}),
    ...(input.classification.municipalServiceCode == null ? {} : {
      municipalServiceCode: input.classification.municipalServiceCode,
    }),
    description: input.classification.description,
    amountCents: amountCents.toString(),
    issCents: issCents.toString(),
    ratePercent: input.taxRule.ratePercent,
    regime: input.taxRule.regime,
    taxCode: input.taxRule.taxCode,
    provisionMunicipalityCode: context.yardCityIbgeCode!,
    issuerMunicipalityCode: input.issuerSetting.issuerMunicipalityCode,
    ...(context.process.removalDocumentNumber ? { removalDocumentNumber: context.process.removalDocumentNumber } : {}),
    businessDate,
    competence: businessDate.slice(0, 7),
  };
  return {
    id: randomUUID(),
    tenantId: input.tenantId,
    processId: input.processId,
    chargeId: input.chargeId,
    yardId: context.process.yardId!,
    documentType: FISCAL_DOCUMENT_TYPE,
    status: "DRAFT",
    totalAmount: context.charge.totalAmount,
    currency: context.charge.currency,
    recipientRole: input.recipient.role,
    recipientSnapshot: input.recipient,
    classificationId: input.classification.id,
    taxRuleId: input.taxRule.id,
    issuerSettingId: input.issuerSetting.id,
    serviceSnapshot,
    actorId: input.actorId,
    clientActionId: input.clientActionId,
    payloadDigest: identityV2 ? createHash("sha256").update(JSON.stringify({
      v: 2,
      documentType: FISCAL_DOCUMENT_TYPE,
      processId: input.processId,
      chargeId: input.chargeId,
      recipientRole: input.recipient.role,
      partyId: input.recipient.partyId,
      reissue: input.reissue === true,
    })).digest("hex") : computePayloadDigest(input),
    ...(identityV2 ? { issueIdentityVersion: 2, issueReissue: input.reissue === true } : {}),
    dispatchState: "PENDING",
    dispatchLeaseUntil: null,
    externalId: null,
    issuedAt: null,
    failureCode: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function matchesDpsRequest(
  document: FiscalDocument,
  processId: string,
  chargeId: string,
  recipientRole: FiscalRecipientRole,
): boolean {
  return Boolean(document.dpsId) &&
    document.processId === processId &&
    document.chargeId === chargeId &&
    document.recipientRole === recipientRole;
}

export function configuredSeries(setting: TenantFiscalSetting): string {
  const series = setting.dpsSeries;
  if (!series || !/^[0-9]{1,5}$/.test(series)) {
    throw new FiscalDocumentError(422, "FISCAL_SETTING_PENDING", "dps_series_required", "Configure a série da DPS no emissor.");
  }
  return series.padStart(5, "0");
}

export function nationalDps(setting: TenantFiscalSetting, series: string, sequence: bigint) {
  const registration = setting.issuerDocument;
  const number = sequence.toString();
  try {
    const dpsId = formatNationalDpsIdentifier({
      municipalityCode: setting.issuerMunicipalityCode,
      registrationType: registration.length === 11 ? "cpf" : "cnpj",
      registration,
      series,
      number,
    });
    return { providerCode: "NATIONAL" as const, providerContractVersion: CONTRACT_VERSION, dpsId, dpsSeries: series, dpsNumber: number };
  } catch (error) {
    if (!(error instanceof NationalContractError)) throw error;
    throw new FiscalDocumentError(422, "FISCAL_SETTING_PENDING", "invalid_dps", "Identificação da DPS inválida.");
  }
}

function projectMemoryReleasePending(input: {
  readonly tenantId: string;
  readonly processId: string;
  readonly yardId: string;
  readonly status: string;
  readonly release: ImpoundRelease | undefined;
  readonly events: readonly CustodyEvent[];
  readonly charges: readonly FiscalLedgerCharge[];
  readonly documentedChargeIds: ReadonlySet<string>;
}, now: Date) {
  const { tenantId, processId, yardId, status, release, events, charges, documentedChargeIds } = input;
  const currentRelease = release && !getMemoryReleaseRepositoryForTests().hasAuthorityRevocation(tenantId, release.id)
    ? release : null;
  const event = events.filter((item) => item.type === "RELEASE").at(-1);
  const payload = event?.payload;
  return projectNfseReleasePending([{
    processId, yardId, status,
    release: currentRelease ? { ...currentRelease, releasedAt: currentRelease.releasedAt ?? null } : null,
    releaseEvent: event ? {
      releaseId: payload && typeof payload === "object" && "releaseId" in payload ? payload.releaseId : undefined,
    } : null,
    charges: charges.filter((charge) => !documentedChargeIds.has(charge.id)).map((charge) => ({
      id: charge.id, kind: charge.kind as ChargeKind,
      amountCents: parseCanonicalAmountCents(charge.totalAmount), settled: charge.settledAt !== null,
    })),
  }], now);
}

export class InMemoryFiscalDocumentRepository implements FiscalDocumentRepository {
  private readonly sequences = new Map<string, bigint>();
  private readonly rows: FiscalDocument[] = [];
  private readonly events: Array<FiscalDocumentTransitionEvent & { tenantId: string; documentId: string }> = [];

  constructor(
    private readonly ledger: FiscalDocumentLedger = new MemoryFiscalDocumentLedger(),
    private readonly routes: CTeTransportRouteReader = { findLatest: async () => null },
  ) {}

  countStuckNfse(tenantId: string, yardId: string, now: Date): number {
    return this.rows.filter((row) =>
      row.tenantId === tenantId && row.yardId === yardId &&
      row.documentType === FISCAL_DOCUMENT_TYPE && !row.archivedAt &&
      isStuckFiscalDocument(row.status, row.issuedAt, now),
    ).length;
  }

  async loadProcessContext(tenantId: string, processId: string): Promise<FiscalDocumentProcessContext | undefined> {
    return this.ledger.loadProcess(tenantId, processId);
  }

  async findById(tenantId: string, documentId: string): Promise<FiscalDocument | undefined> {
    return this.rows.find((row) => row.tenantId === tenantId && row.id === documentId);
  }

  async readNationalDanfseSource(_document: NationalDanfseDocumentScope): Promise<undefined> {
    // A confirmação nacional exige persistência durável do XML.
    return undefined;
  }

  hasActiveAccessKey(tenantId: string, key: string): boolean {
    return this.rows.some((row) => row.tenantId === tenantId && row.accessKey === key && row.status !== "CANCELLED");
  }

  applyActionAtomically(
    tenantId: string,
    documentId: string,
    predicate: (current: FiscalDocument) => boolean,
    update: (current: FiscalDocument) => FiscalDocument,
    event?: FiscalDocumentTransitionEvent,
  ): FiscalDocument | undefined {
    const current = this.rows.find((row) => row.tenantId === tenantId && row.id === documentId);
    if (!current || !predicate(current)) return undefined;
    const next = update(current);
    this.replace(current, next);
    if (event) this.events.push({ ...event, tenantId, documentId });
    return next;
  }

  claimStalledCancelAtomically(tenantId: string, now: Date, leaseMs: number, providerCode?: string): FiscalDocument | undefined {
    const current = this.rows.find((row) => row.tenantId === tenantId &&
      (row.status === "CONFIRMED" || (row.providerCode === "NATIONAL" && row.status === "CANCELLING")) &&
      (providerCode === undefined || row.providerCode === providerCode) &&
      ["SENT", "UNKNOWN"].includes(row.cancelDispatchState ?? "NONE") && row.cancelActionId &&
      row.cancelLeaseUntil && row.cancelLeaseUntil <= now && !row.refreshLeaseUntil);
    if (!current) return undefined;
    const next = { ...current, cancelDispatchState: "SENT",
      cancelGeneration: (current.cancelGeneration ?? 0) + 1,
      cancelLeaseUntil: new Date(now.getTime() + leaseMs) };
    this.replace(current, next);
    return next;
  }

  async claimRefresh(tenantId: string, documentId: string, now: Date, leaseMs: number): Promise<FiscalDocument | undefined> {
    const current = await this.findById(tenantId, documentId);
    if (!current || current.archivedAt || !["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED", "CANCELLING"].includes(current.status)) return undefined;
    if (current.refreshLeaseUntil && current.refreshLeaseUntil > now) return undefined;
    if (current.cancelDispatchState === "SENT" || current.cancelDispatchState === "UNKNOWN") return undefined;
    if (current.dispatchState === "PENDING" || current.dispatchState === "LEASED" || current.dispatchState === "SENT") return undefined;
    if (current.dispatchState === "UNKNOWN" && current.dispatchLeaseUntil && current.dispatchLeaseUntil > now) return undefined;
    const claimed: FiscalDocument = {
      ...current,
      refreshGeneration: (current.refreshGeneration ?? 0) + 1,
      refreshLeaseUntil: new Date(now.getTime() + leaseMs),
      dispatchState: current.dispatchState === "UNKNOWN" ? "DONE" : current.dispatchState,
      dispatchLeaseUntil: null,
      dispatchGeneration: (current.dispatchGeneration ?? 0) + 1,
    };
    this.replace(current, claimed);
    return claimed;
  }

  async claimNextDueRefresh(tenantId: string, now: Date, leaseMs: number, providerCode?: "NATIONAL"): Promise<FiscalDocument | undefined> {
    const candidate = this.rows.find((row) => row.tenantId === tenantId && !row.archivedAt &&
      (providerCode === undefined || row.providerCode === providerCode) &&
      ["PROCESSING", "UNKNOWN", "CANCELLING"].includes(row.status) &&
      (!row.nextRefreshAt || row.nextRefreshAt <= now) &&
      (!row.refreshLeaseUntil || row.refreshLeaseUntil <= now) &&
      !["PENDING", "LEASED", "SENT"].includes(row.dispatchState) &&
      !["SENT", "UNKNOWN"].includes(row.cancelDispatchState ?? "NONE") &&
      (!row.dispatchLeaseUntil || row.dispatchLeaseUntil <= now));
    return candidate ? this.claimRefresh(tenantId, candidate.id, now, leaseMs) : undefined;
  }

  async finishRefresh(tenantId: string, documentId: string, generation: number, next: FiscalDocument, event: FiscalDocumentTransitionEvent | null): Promise<FiscalDocument | undefined> {
    const current = await this.findById(tenantId, documentId);
    if (!current || current.refreshGeneration !== generation || current.status !== event?.fromStatus && event !== null) return undefined;
    const dueAgain = ["PROCESSING", "UNKNOWN", "CANCELLING"].includes(next.status);
    const finished: FiscalDocument = { ...next, refreshLeaseUntil: null, dispatchState: next.status === "REJECTED" ? "REJECTED" : "DONE", dispatchLeaseUntil: null, dispatchGeneration: (current.dispatchGeneration ?? 0) + 1,
      nextRefreshAt: dueAgain ? new Date((event?.occurredAt ?? new Date()).getTime() + 60_000) : null };
    this.replace(current, finished);
    if (event) this.events.push({ ...event, tenantId, documentId });
    return finished;
  }

  async releaseRefresh(tenantId: string, documentId: string, generation: number): Promise<void> {
    const current = await this.findById(tenantId, documentId);
    if (current?.refreshGeneration === generation) this.replace(current, { ...current, refreshLeaseUntil: null });
  }

  async listPaginated(tenantId: string, query: FiscalDocumentListQuery): Promise<FiscalDocumentListPage> {
    const { rows, processes } = await this.listUniverse(tenantId, query);
    return buildFiscalDocumentListPage(rows, query, (processId) => processes.get(processId)?.vehiclePlate ?? null);
  }

  async listDailyTotals(tenantId: string, query: FiscalDocumentListQuery): Promise<readonly FiscalDailyTotal[]> {
    const { rows } = await this.listUniverse(tenantId, query);
    const byDate = new Map<string, FiscalDailyTotal>();
    for (const row of rows) {
      if (!row.issuedAt || !matchesFiscalListFilters(row, query)) continue;
      const date = deriveBusinessDate(row.issuedAt);
      const day = byDate.get(date) ?? { date, count: 0, amountCents: 0 };
      byDate.set(date, { date, count: day.count + 1, amountCents: day.amountCents + safeAmountCents(row.totalAmount) });
    }
    return [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date));
  }

  private async listUniverse(tenantId: string, query: FiscalDocumentListQuery) {
    const universe = this.rows.filter((row) => {
      if (row.tenantId !== tenantId) return false;
      if (query.scopeYardIds !== null && !query.scopeYardIds.includes(row.yardId)) return false;
      if (query.processId && row.processId !== query.processId) return false;
      if (query.archived ? !row.archivedAt : row.archivedAt) return false;
      return true;
    });
    const processes = new Map(await Promise.all([...new Set(universe.map((row) => row.processId))].map(async (processId) =>
      [processId, await this.ledger.loadProcess(tenantId, processId)] as const)));
    const rows = !query.branchId && !query.profileId ? universe : universe.filter((row) => {
      const process = processes.get(row.processId);
      return process !== undefined && (!query.branchId || process.branchId === query.branchId) &&
        (!query.profileId || process.profileId === query.profileId);
    });
    return { rows, processes };
  }

  async listByProcessIds(tenantId: string, processIds: readonly string[]): Promise<readonly FiscalDocumentProjection[]> {
    const yards = new Map<string, string | null>();
    for (const processId of new Set(processIds)) {
      yards.set(processId, (await this.ledger.loadProcess(tenantId, processId))?.yardId ?? null);
    }
    return this.rows
      .filter((row) => row.tenantId === tenantId && yards.has(row.processId))
      .map((row) => ({
        processId: row.processId, currentYardId: yards.get(row.processId) ?? null,
        id: row.id, chargeId: row.chargeId, documentType: row.documentType,
        status: row.status, externalId: row.externalId ?? null, issuedAt: row.issuedAt ?? null,
      }))
      .sort((left, right) => left.processId.localeCompare(right.processId) ||
        (left.issuedAt?.getTime() ?? 0) - (right.issuedAt?.getTime() ?? 0) || left.id.localeCompare(right.id));
  }

  seedDocumentForTests(document: FiscalDocument): void {
    this.rows.push({ ...document });
  }

  async executeIssue(input: ScopedNfseIssue, write: boolean): Promise<ReserveFiscalDocumentResult | undefined> {
    const tenantId = input.actor.tenantId;
    return getMemoryFiscalLinkStore().run(input.actor, async (session) => {
      const process = await this.ledger.loadProcess(tenantId, input.processId);
      if (!process) throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
      await input.assertYard(process.yardId);
      const loadCharge = () => this.ledger.loadCharge(tenantId, input.processId, input.chargeId);
      const existing = input.attempt && this.findByClientAction(tenantId, input.actor.userId, input.attempt.clientActionId);
      if (existing) return { document: await findIssueReplay(input, existing, !write, loadCharge), replayed: true };

      const charge = await loadCharge();
      if (!charge) {
        throw new FiscalDocumentError(404, "NOT_FOUND", write ? "charge_not_found" : "process_not_found",
          write ? "Process charge was not found." : "Impound process was not found.");
      }
      const yard = await session.yard(process.yardId!);
      if (!yard) throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
      const context = { process, charge, yardCityIbgeCode: yard.cityIbgeCode };
      assertLedgerEligibility(context);
      const transport = { repository: this.routes, scope: { tenantId, processId: input.processId } };
      const resolved = await resolveNewIssue(input, yard, session, charge.fiscalOrigin, write, transport);
      if (!resolved) return undefined;
      if (!write) {
        await assertIssueMunicipality(input.nationalMunicipality, resolved);
        return undefined;
      }
      const [currentProcess, currentCharge, currentYard] = await Promise.all([
        this.ledger.loadProcess(tenantId, input.processId),
        this.ledger.loadCharge(tenantId, input.processId, input.chargeId),
        session.yard(yard.id),
      ]);
      if (!currentProcess || currentProcess.yardId !== yard.id || !currentCharge || !currentYard) {
        throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
      }
      const current = { process: currentProcess, charge: currentCharge, yardCityIbgeCode: currentYard.cityIbgeCode };
      assertLedgerEligibility(current);
      const classification = await resolveIssueClassification(session, currentYard, currentCharge.fiscalOrigin, true, { transport });
      const prepared = { ...resolved, classification };
      if (input.nationalMunicipality !== undefined) {
        await assertIssueMunicipality(input.nationalMunicipality, prepared);
      }
      assertChargeAcceptsNewDocument(
        this.rows.filter((row) => row.tenantId === tenantId && row.chargeId === input.chargeId && row.documentType === FISCAL_DOCUMENT_TYPE),
        prepared.reissue === true,
      );
      const record = buildFiscalDocumentRecord(prepared, current, true);
      return { document: this.persistReservation(prepared, record), replayed: false };
    });
  }

  async reserve(input: ReserveFiscalDocumentInput): Promise<ReserveFiscalDocumentResult> {
    const digest = computePayloadDigest(input);
    const replay = this.findReplay(input, digest);
    if (replay) return replay;
    const process = await this.ledger.loadProcess(input.tenantId, input.processId);
    if (!process) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
    }
    const charge = await this.ledger.loadCharge(input.tenantId, input.processId, input.chargeId);
    if (!charge) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "charge_not_found", "Process charge was not found.");
    }
    const yard = process.yardId ? await this.ledger.loadYard(input.tenantId, process.yardId) : undefined;
    // A busca precisa ser repetida após as leituras assíncronas do ledger.
    const concurrentReplay = this.findReplay(input, digest);
    if (concurrentReplay) return concurrentReplay;
    assertLedgerEligibility({ process, yardCityIbgeCode: yard?.cityIbgeCode ?? null, charge });
    assertChargeAcceptsNewDocument(
      this.rows.filter((row) => row.tenantId === input.tenantId && row.chargeId === input.chargeId && row.documentType === FISCAL_DOCUMENT_TYPE),
      input.reissue === true,
    );
    const record = buildFiscalDocumentRecord(input, { process, yardCityIbgeCode: yard!.cityIbgeCode, charge });
    return { document: this.persistReservation(input, record), replayed: false };
  }

  private persistReservation(input: ReserveFiscalDocumentInput, record: FiscalDocument): FiscalDocument {
    assertPrivateNfseReservation(input.issuerSetting, input.tenantId, env.NFSE_PRIVATE_PROVIDERS_ENABLED, input.privateCredentialVerified === true, input.classification.nationalServiceCode);
    const privateProvider = isPrivateNfseProvider(input.issuerSetting.providerCode);
    if (privateProvider && input.issuerSetting.providerRoute !== "national") {
      const document = { ...record, providerCode: input.issuerSetting.providerCode, providerContractVersion: input.issuerSetting.providerContractVersion };
      this.rows.push(document);
      return document;
    }
    const series = configuredSeries(input.issuerSetting);
    const key = JSON.stringify([
      input.tenantId, input.issuerSetting.issuerDocument, input.issuerSetting.issuerMunicipalityCode, series,
    ]);
    const next = (this.sequences.get(key) ?? 0n) + 1n;
    const document = {
      ...record,
      ...nationalDps(input.issuerSetting, series, next),
      ...(privateProvider ? { providerCode: input.issuerSetting.providerCode, providerContractVersion: input.issuerSetting.providerContractVersion, dpsId: undefined } : {}),
    };
    this.sequences.set(key, next);
    this.rows.push(document);
    return document;
  }

  async findByCharge(tenantId: string, processId: string, chargeId: string): Promise<FiscalDocument | undefined> {
    return this.rows.find(
      (row) => row.tenantId === tenantId && row.processId === processId && row.chargeId === chargeId && row.documentType === FISCAL_DOCUMENT_TYPE && (FISCAL_DOCUMENT_LIVE_STATUSES as readonly string[]).includes(row.status),
    );
  }

  async findLatestTerminalByCharge(tenantId: string, processId: string, chargeId: string): Promise<FiscalDocument | undefined> {
    const stamp = (row: FiscalDocument) => (row.cancelledAt ?? row.confirmedAt ?? row.issuedAt ?? row.updatedAt ?? null)?.getTime() ?? 0;
    return this.rows
      .filter((row) => row.tenantId === tenantId && row.processId === processId && row.chargeId === chargeId && row.documentType === FISCAL_DOCUMENT_TYPE && !(FISCAL_DOCUMENT_LIVE_STATUSES as readonly string[]).includes(row.status))
      .sort((left, right) => stamp(right) - stamp(left) || right.id.localeCompare(left.id))[0];
  }

  async leaseNextPending(tenantId: string, now: Date, leaseMs: number, providerCode?: "NATIONAL"): Promise<FiscalDocument | undefined> {
    const candidate = this.rows.find(
      (row) =>
        row.tenantId === tenantId &&
        (providerCode === undefined || hasNationalDpsIdentity(row)) &&
        row.dispatchState === "PENDING" && ["DRAFT", "PROCESSING", "UNKNOWN"].includes(row.status) &&
        typeof row.serviceSnapshot.municipalServiceCode === "string" && !!row.serviceSnapshot.municipalServiceCode.trim() &&
        (!row.refreshLeaseUntil || row.refreshLeaseUntil <= now) &&
        (!row.dispatchLeaseUntil || row.dispatchLeaseUntil.getTime() <= now.getTime()),
    );
    return candidate ? this.lease(candidate, now, leaseMs) : undefined;
  }

  async leaseForResolution(tenantId: string, now: Date, leaseMs: number, providerCode?: "NATIONAL"): Promise<FiscalDocument | undefined> {
    const candidate = this.rows.filter(
      (row) =>
        row.tenantId === tenantId &&
        (providerCode === undefined || hasNationalDpsIdentity(row)) &&
        (row.dispatchState === "SENT" || row.dispatchState === "UNKNOWN") && ["DRAFT", "PROCESSING", "UNKNOWN"].includes(row.status) &&
        (!row.refreshLeaseUntil || row.refreshLeaseUntil <= now) &&
        (!row.dispatchLeaseUntil || row.dispatchLeaseUntil.getTime() <= now.getTime()),
    ).sort((left, right) =>
      left.updatedAt.getTime() - right.updatedAt.getTime() ||
      left.createdAt.getTime() - right.createdAt.getTime() ||
      left.id.localeCompare(right.id),
    )[0];
    return candidate ? this.lease(candidate, now, leaseMs) : undefined;
  }

  async markSent(tenantId: string, documentId: string, now: Date, leaseMs: number, expectedGeneration: number): Promise<boolean> {
    const row = await this.findById(tenantId, documentId);
    if (!row || !this.canFinishDispatch(row, expectedGeneration, ["LEASED"])) return false;
    this.replace(row, { ...row, dispatchState: "SENT", dispatchLeaseUntil: new Date(now.getTime() + leaseMs), updatedAt: now });
    return true;
  }

  async markProcessing(tenantId: string, documentId: string, externalId: string, at: Date, expectedGeneration: number): Promise<FiscalDocument | undefined> {
    const current = await this.findById(tenantId, documentId);
    if (!current || !this.canFinishDispatch(current, expectedGeneration, ["LEASED", "SENT", "UNKNOWN"])) return undefined;
    return this.mutate(tenantId, documentId, (row) => ({
      ...row,
      status: "PROCESSING",
      dispatchState: "DONE",
      dispatchLeaseUntil: null,
      dispatchGeneration: (row.dispatchGeneration ?? 0) + 1,
      externalId,
      issuedAt: at,
      failureCode: null,
      updatedAt: at,
    }));
  }

  async markNationalConfirmed(
    _tenantId: string,
    _documentId: string,
    _confirmation: NationalFiscalDocumentConfirmation,
  ): Promise<undefined> {
    // A confirmação nacional exige persistência durável do XML.
    return undefined;
  }

  async markRejected(tenantId: string, documentId: string, code: string, at: Date, expectedGeneration: number): Promise<FiscalDocument | undefined> {
    const current = await this.findById(tenantId, documentId);
    if (!current || !this.canFinishDispatch(current, expectedGeneration, ["LEASED", "SENT", "UNKNOWN"])) return undefined;
    return this.mutate(tenantId, documentId, (row) => ({
      ...row,
      status: "REJECTED",
      dispatchState: "REJECTED",
      dispatchLeaseUntil: null,
      dispatchGeneration: (row.dispatchGeneration ?? 0) + 1,
      failureCode: code,
      ...(code === "private_provider_rejected" ? { rejectionMessage: PRIVATE_NFSE_REJECTION_MESSAGE } : {}),
      updatedAt: at,
    }));
  }

  async markUnknown(tenantId: string, documentId: string, at: Date, expectedGeneration: number, retryAt?: Date): Promise<FiscalDocument | undefined> {
    const current = await this.findById(tenantId, documentId);
    if (!current || !this.canFinishDispatch(current, expectedGeneration, ["LEASED", "SENT", "UNKNOWN"])) return undefined;
    return this.mutate(tenantId, documentId, (row) => ({
      ...row,
      status: "UNKNOWN",
      dispatchState: "UNKNOWN",
      dispatchLeaseUntil: retryAt ?? null,
      dispatchGeneration: (row.dispatchGeneration ?? 0) + 1,
      updatedAt: at,
    }));
  }

  async releaseLease(tenantId: string, documentId: string, expectedGeneration: number, knownNoSend = false, retryAt?: Date): Promise<void> {
    const current = await this.findById(tenantId, documentId);
    if (!current || !this.canFinishDispatch(current, expectedGeneration, ["LEASED", "SENT"])) return;
    this.replace(current, { ...current, dispatchState: knownNoSend || current.dispatchState === "LEASED" ? "PENDING" : "UNKNOWN", dispatchLeaseUntil: retryAt ?? null, dispatchGeneration: (current.dispatchGeneration ?? 0) + 1, updatedAt: new Date() });
  }

  reset(): void {
    this.sequences.clear();
    this.rows.length = 0;
    this.events.length = 0;
  }

  private findReplay(input: ReserveFiscalDocumentInput, digest: string): ReserveFiscalDocumentResult | undefined {
    const existing = this.findByClientAction(input.tenantId, input.actorId, input.clientActionId);
    if (!existing) return undefined;
    if (existing.payloadDigest === digest || matchesDpsRequest(existing, input.processId, input.chargeId, input.recipient.role)) {
      return { document: existing, replayed: true };
    }
    throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "idempotency_conflict", "The client action id was already used with a different payload.");
  }

  private findByClientAction(tenantId: string, actorId: string, clientActionId: string): FiscalDocument | undefined {
    return this.rows.find((row) => row.tenantId === tenantId && row.actorId === actorId && row.clientActionId === clientActionId);
  }

  private lease(row: FiscalDocument, now: Date, leaseMs: number): FiscalDocument {
    const leased: FiscalDocument = { ...row, dispatchState: "LEASED", dispatchLeaseUntil: new Date(now.getTime() + leaseMs), dispatchGeneration: (row.dispatchGeneration ?? 0) + 1, updatedAt: now };
    this.replace(row, leased);
    return leased;
  }

  private canFinishDispatch(row: FiscalDocument, generation: number, states: readonly FiscalDocument["dispatchState"][]): boolean {
    return row.dispatchGeneration === generation && states.includes(row.dispatchState) &&
      ["DRAFT", "PROCESSING", "UNKNOWN"].includes(row.status) && !row.refreshLeaseUntil;
  }

  private mutate(tenantId: string, documentId: string, update: (row: FiscalDocument) => FiscalDocument): FiscalDocument | undefined {
    const row = this.rows.find((item) => item.tenantId === tenantId && item.id === documentId);
    if (!row) return undefined;
    const next = update(row);
    this.replace(row, next);
    return next;
  }

  private replace(previous: FiscalDocument, next: FiscalDocument): void {
    const index = this.rows.indexOf(previous);
    if (index >= 0) this.rows[index] = next;
  }

  async readNfseForProcess(input: NfseReadInput) {
    const { actor, processId, yardId } = input;
    const { tenantId } = actor;
    return getMemoryFiscalLinkStore().run(actor, async (session) => {
      const process = await this.ledger.loadProcess(tenantId, processId);
      if (!process || process.yardId !== yardId) return undefined;

      const [ledger, release, events] = await Promise.all([
        getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId }),
        getMemoryReleaseRepositoryForTests().findLatestReleaseByProcess(tenantId, processId),
        getMemoryImpoundRepositoryForTests().listEvents(tenantId, processId),
      ]);
      const completed = release?.status === "COMPLETED" ? release : undefined;
      const documents: NfseReadDocument[] = this.rows
        .filter((row) => row.tenantId === tenantId && row.processId === processId && row.documentType === FISCAL_DOCUMENT_TYPE)
        .map((row) => ({
          ...row,
          competence: row.serviceSnapshot.competence,
          unknownAt: row.status === "UNKNOWN"
            ? this.events.filter((event) => event.tenantId === tenantId && event.documentId === row.id && event.toStatus === "UNKNOWN" && event.fromStatus !== "UNKNOWN")
              .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())[0]?.occurredAt ?? null
            : null,
        }));
      const charges = ledger.map((charge) => toFiscalLedgerCharge(charge, ledger));
      const { pending } = projectMemoryReleasePending({
        tenantId, processId, yardId, status: process.status, release, events, charges,
        documentedChargeIds: new Set(documents.map(({ chargeId }) => chargeId)),
      }, input.now);
      return resolveNfseReadContext(input, {
        status: process.status, releasedAt: completed?.releasedAt ?? null, settledTotal: completed?.settledTotal ?? null,
        charges, documents, pendingChargeIds: new Set(pending.map(({ chargeId }) => chargeId)),
      }, session);
    });
  }

  async readNfseSummary(input: NfseSummaryInput): Promise<NfseSummarySource> {
    const { actor, scope, yardId, now, list } = input;
    const { tenantId } = actor;
    return getMemoryFiscalLinkStore().run(actor, async (session) => {
      const yards = (await session.yards())
        .filter((yard) => canAccessRequiredYard(scope, yard.id) && (yardId === undefined || yard.id === yardId))
        .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
      if (!list) assertNfseSummaryYard(input, yards);
      const impound = getMemoryImpoundRepositoryForTests();
      const charges = getMemoryChargeRepositoryForTests();
      const releases = getMemoryReleaseRepositoryForTests();
      const classify = resolveNfseChargeClassifications(session, now);
      const processesByYard = await Promise.all(yards.map(async (yard) => ({
        yard,
        processes: (await impound.listProcesses({
          tenantId, yardId: yard.id, statuses: ["RELEASED"], processIds: list?.processIds,
          limit: Number.MAX_SAFE_INTEGER, offset: 0,
        })).items,
      })));
      const processIds = new Set(processesByYard.flatMap(({ processes }) => processes.map(({ id }) => id)));
      const documentsByProcess = new Map<string, FiscalDocument[]>();
      const eventsByDocument = new Map<string, NfseHistoryEvent[]>();
      for (const document of this.rows) {
        if (document.tenantId !== tenantId || document.documentType !== FISCAL_DOCUMENT_TYPE || !processIds.has(document.processId)) continue;
        const documents = documentsByProcess.get(document.processId) ?? [];
        documents.push(document);
        documentsByProcess.set(document.processId, documents);
        if (!list) eventsByDocument.set(document.id, []);
      }
      if (!list) this.events.forEach((event, index) => {
        if (event.tenantId !== tenantId) return;
        eventsByDocument.get(event.documentId)?.push({
          id: String(index).padStart(16, "0"), action: event.action, occurredAt: event.occurredAt,
          fromStatus: event.fromStatus, toStatus: event.toStatus,
        });
      });
      const processes = await Promise.all(processesByYard.flatMap(({ yard, processes }) => processes.map(async ({ id }) => {
        const [ledger, release, events] = await Promise.all([
          charges.listCharges({ tenantId, processId: id }),
          releases.findLatestReleaseByProcess(tenantId, id),
          impound.listEvents(tenantId, id),
        ]);
        const rows = ledger.map((charge) => toFiscalLedgerCharge(charge, ledger));
        const classifications = await classify(yard, rows);
        const documented = new Set(documentsByProcess.get(id)?.map((doc) => doc.chargeId));
        const { pending } = projectMemoryReleasePending({
          tenantId, processId: id, yardId: yard.id, status: "RELEASED", release, events,
          charges: rows, documentedChargeIds: documented,
        }, now);
        return {
          pending,
          processId: id,
          yardId: yard.id,
          releasedAt: release?.status === "COMPLETED" ? release.releasedAt ?? null : null,
          charges: rows.map((charge, index) => ({ charge, isCte: classifications[index]!.isCte })).filter(({ charge }) => documented.has(charge.id) || pending.some((line) => line.chargeId === charge.id)),
          documents: (documentsByProcess.get(id) ?? []).map((document) => ({
            id: document.id, chargeId: document.chargeId, status: document.status, dispatchState: document.dispatchState,
            createdAt: document.createdAt, issuedAt: document.issuedAt ?? null, archivedAt: document.archivedAt ?? null,
            confirmedAt: document.confirmedAt ?? null, totalAmount: document.totalAmount, events: eventsByDocument.get(document.id) ?? null,
            ...(list ? { number: document.number, rejectionMessage: document.rejectionMessage } : {}),
          })),
        };
      })));
      return {
        yards: yards.map(({ id, name }) => ({ yardId: id, yardName: name })),
        processes,
        pending: processes.flatMap((process) => process.pending),
        lockedYards: list ? 0 : yards.filter(({ id }) => this.countStuckNfse(tenantId, id, now) > 0).length,
      };
    });
  }
}
