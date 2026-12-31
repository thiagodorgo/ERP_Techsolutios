import type { NfseProviderStamp } from "./nfse-issuer.port.js";
import { assertPrivateNfseReservation, isPrivateNfseProvider } from "./providers/private/private-nfse.selection.js";
import { PRIVATE_NFSE_REJECTION_MESSAGE } from "./providers/private/private-nfse.contract.js";
import { readNfseReleasePending } from "./nfse-release-pending.js";
// B-LEG-M07-02a — repositório Prisma do documento fiscal. Toda operação roda sob withTenantRls (GUC de
// tenant; RLS FORCE na tabela). A reserva valida o ledger E grava o documento + a intenção de despacho numa
// ÚNICA transação; a corrida entre requisições concorrentes termina no índice único e é reconciliada pelo
// digest (replay) ou 409 (payload diferente). O worker usa FOR UPDATE SKIP LOCKED para o lease.
import { createHash } from "node:crypto";

import { Prisma, type PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { isProviderAdapterAvailable } from "../provider-connections/provider-connections.catalog.js";
import { createPrismaProviderResolverReader } from "../provider-connections/provider-resolver-prisma.reader.js";
import { ProviderResolutionError, resolveProviderForYard } from "../provider-connections/provider-resolver.js";
import { EnvVaultKeyProvider, type VaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";

import { PrismaProcessPartyRoleRepository } from "../parties/process-party-prisma.repository.js";
import { INVOICE_BASIS_SELECT, invoiceBasisOf, isManualAdjustment, toInvoiceBasisLine } from "../charging/charge.invoice-basis.js";
import { fiscalMembershipDay, listFiscalConfigurationInTransaction } from "./fiscal-prisma.repository.js";
import { PrismaFiscalLinkSession } from "./fiscal-charge-link-prisma.js";
import { PrismaCteTransportRouteRepository } from "./cte-transport-route.repository.js";
import type { HistoricalCharge } from "./fiscal-charge-link.js";
import { assertIssueMunicipality, findIssueReplay, mostRecentRecipient, resolveNewIssue, type ScopedNfseIssue } from "./fiscal-nfse-issue.js";
import { assertNfseSummaryYard, resolveNfseChargeClassifications, resolveNfseReadContext, type NfseReadInput, type NfseReadDocument, type NfseSummaryDocument, type NfseSummaryInput, type NfseSummarySource } from "./nfse-read.repository.js";
import { loadNfseHistoryEvents } from "./nfse-read-history.js";
import { FISCAL_DAILY_TIME_ZONE, type FiscalDailyTotal } from "./fiscal-document-daily.js";
import { CONTRACT_VERSION, NATIONAL_DPS_ID_PATTERN } from "./providers/national/national-nfse.contract.js";
import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import {
  FISCAL_DOCUMENT_TYPE,
  FISCAL_DOCUMENT_LIVE_STATUSES,
  PRINTABLE_FISCAL_DOCUMENT_STATUSES,
  FiscalDocumentError,
  type FiscalDocument,
  type FiscalDocumentDispatchState,
  type FiscalDocumentProcessContext,
  type FiscalDocumentProjection,
  type FiscalDocumentRecipient,
  type FiscalDocumentServiceSnapshot,
  type FiscalDocumentStatus,
} from "./fiscal-document.types.js";
import {
  assertChargeAcceptsNewDocument,
  assertLedgerEligibility,
  buildFiscalDocumentListPage,
  buildFiscalDocumentRecord,
  canonicalLedgerAmount,
  computePayloadDigest,
  configuredSeries,
  emptyFiscalStatusTotals,
  isStuckFiscalDocument,
  matchesDpsRequest,
  nationalDps,
  safeAmountCents,
  STUCK_AFTER_MS,
  toFiscalDocumentListRow,
  type FiscalLedgerCharge,
  type FiscalDocumentListPage,
  type FiscalDocumentListQuery,
  type FiscalDocumentRepository,
  type FiscalDocumentTransitionEvent,
  type NationalDanfseDocumentScope,
  type NationalDanfseSource,
  type NationalFiscalDocumentConfirmation,
  type ReserveFiscalDocumentInput,
  type ReserveFiscalDocumentResult,
} from "./fiscal-document.repository.js";

const nationalDpsFilter = Prisma.sql`(
  (provider_code IS NULL OR provider_code = 'NATIONAL')
  AND dps_id ~ ${NATIONAL_DPS_ID_PATTERN} AND right(dps_id, 15) <> '000000000000000'
  AND (dps_series IS NULL OR (dps_series ~ '^[0-9]{1,5}$' AND lpad(dps_series, 5, '0') = left(right(dps_id, 20), 5)))
  AND (dps_number IS NULL OR dps_number::text = ltrim(right(dps_id, 15), '0'))
  AND provider_connection_id IS NULL AND provider IS NULL AND provider_source IS NULL
  AND (provider_contract_version IS NULL OR provider_contract_version = ${CONTRACT_VERSION})
)`;

export type DocumentRow = {
  id: string;
  tenant_id: string;
  process_id: string;
  charge_id: string;
  yard_id: string;
  document_type: string;
  status: string;
  number: string | null;
  access_key: string | null;
  confirmed_at: Date | null;
  cancelled_at: Date | null;
  rejection_message: string | null;
  archived_at: Date | null;
  cancel_reason: string | null;
  total_amount: { toFixed(scale: number): string };
  currency: string;
  recipient_role: string;
  recipient_snapshot: unknown;
  classification_id: string;
  tax_rule_id: string;
  provider_code?: string | null;
  provider_connection_id?: string | null;
  provider?: string | null;
  provider_source?: string | null;
  provider_contract_version?: string | null;
  dps_id?: string | null;
  dps_series?: string | null;
  dps_number?: bigint | null;
  issuer_setting_id: string;
  service_snapshot: unknown;
  actor_id: string;
  client_action_id: string;
  payload_digest: string;
  issue_identity_version?: number | null;
  issue_reissue?: boolean | null;
  dispatch_state: string;
  dispatch_lease_until: Date | null;
  dispatch_generation: number;
  refresh_lease_until: Date | null;
  refresh_generation: number;
  next_refresh_at: Date | null;
  cancel_dispatch_state: string;
  cancel_lease_until: Date | null;
  cancel_generation: number;
  cancel_action_id: string | null;
  cancel_requested_at: Date | null;
  cancel_failure_code: string | null;
  external_id: string | null;
  issued_at: Date | null;
  failure_code: string | null;
  created_at: Date;
  updated_at: Date;
};

type FiscalDocumentListSummarySql = {
  total: number;
  draft: number;
  processing: number;
  unknown: number;
  confirmed: number;
  rejected: number;
  cancelling: number;
  cancelled: number;
  stuck: number;
  total_amount: { toFixed(scale: number): string };
};

type FiscalFilteredTotalSql = {
  status: FiscalDocumentStatus | null;
  total: number;
  stuck: number;
  total_amount: { toFixed(scale: number): string };
};

export function mapDocumentRow(row: DocumentRow): FiscalDocument {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    processId: row.process_id,
    chargeId: row.charge_id,
    yardId: row.yard_id,
    documentType: row.document_type as FiscalDocument["documentType"],
    status: row.status as FiscalDocumentStatus,
    number: row.number,
    accessKey: row.access_key,
    confirmedAt: row.confirmed_at,
    cancelledAt: row.cancelled_at,
    rejectionMessage: row.rejection_message,
    archivedAt: row.archived_at,
    cancelReason: row.cancel_reason,
    totalAmount: canonicalLedgerAmount(row.total_amount),
    currency: row.currency,
    recipientRole: row.recipient_role as FiscalDocument["recipientRole"],
    recipientSnapshot: row.recipient_snapshot as FiscalDocumentRecipient,
    classificationId: row.classification_id,
    taxRuleId: row.tax_rule_id,
    providerCode: row.provider_code,
    ...(row.provider_connection_id ? { providerConnectionId: row.provider_connection_id, provider: row.provider } : {}),
    ...(row.provider_source === "yard" || row.provider_source === "organization_default" ? { providerSource: row.provider_source } : {}),
    providerContractVersion: row.provider_contract_version,
    dpsId: row.dps_id,
    dpsSeries: row.dps_series,
    dpsNumber: row.dps_number?.toString() ?? null,
    issuerSettingId: row.issuer_setting_id,
    serviceSnapshot: row.service_snapshot as FiscalDocumentServiceSnapshot,
    actorId: row.actor_id,
    clientActionId: row.client_action_id,
    payloadDigest: row.payload_digest,
    issueIdentityVersion: row.issue_identity_version,
    issueReissue: row.issue_reissue,
    dispatchState: row.dispatch_state as FiscalDocumentDispatchState,
    dispatchLeaseUntil: row.dispatch_lease_until,
    dispatchGeneration: row.dispatch_generation,
    refreshLeaseUntil: row.refresh_lease_until,
    refreshGeneration: row.refresh_generation,
    nextRefreshAt: row.next_refresh_at,
    cancelDispatchState: row.cancel_dispatch_state,
    cancelLeaseUntil: row.cancel_lease_until,
    cancelGeneration: row.cancel_generation,
    cancelActionId: row.cancel_action_id,
    cancelRequestedAt: row.cancel_requested_at,
    cancelFailureCode: row.cancel_failure_code,
    externalId: row.external_id,
    issuedAt: row.issued_at,
    failureCode: row.failure_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function issueProcessNotFound() {
  return new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function canApplyDispatchOutcome(expectedGeneration: number): Prisma.Sql {
  return Prisma.sql`status IN ('DRAFT','PROCESSING','UNKNOWN') AND dispatch_state IN ('LEASED','SENT','UNKNOWN') AND dispatch_generation = ${expectedGeneration} AND refresh_lease_until IS NULL`;
}

// Execução no tx do balcão, que já carrega o contexto da organização e a trava do processo.
export function countStuckNfseInTx(executor: Prisma.TransactionClient, tenantId: string, yardId: string, now: Date): Promise<number> {
  const stuckCutoff = new Date(now.getTime() - STUCK_AFTER_MS);
  return executor.fiscalDocument.count({
    where: {
      tenant_id: tenantId,
      yard_id: yardId,
      document_type: FISCAL_DOCUMENT_TYPE,
      status: "PROCESSING",
      archived_at: null,
      issued_at: { lte: stuckCutoff },
    },
  });
}

// O recorte da lista, num lugar só: a página, o total, o relatório e as emissões por dia não podem divergir.
function fiscalListWhere(tenantId: string, query: FiscalDocumentListQuery) {
  const yardFilter = query.scopeYardIds === null
    ? Prisma.empty
    : Prisma.sql`AND yard_id IN (${Prisma.join(query.scopeYardIds.map((id) => Prisma.sql`${id}::uuid`))})`;
  const statusFilter = query.status === "PROCESSING" ? Prisma.sql`AND status IN ('PROCESSING', 'DRAFT', 'UNKNOWN')` : query.status ? Prisma.sql`AND status = ${query.status}` : Prisma.empty;
  const yardIdFilter = query.yardId ? Prisma.sql`AND yard_id = ${query.yardId}::uuid` : Prisma.empty;
  const issuedFilter = query.issuedFrom && query.issuedTo ? Prisma.sql`AND issued_at >= ${query.issuedFrom} AND issued_at <= ${query.issuedTo}` : Prisma.empty;
  const searchFilter = query.q ? Prisma.sql`AND (strpos(lower(COALESCE(number, '')), lower(${query.q})) > 0
    OR (${query.searchPersonalName === true} AND strpos(lower(COALESCE(recipient_snapshot->>'displayName', '')), lower(${query.q})) > 0))` : Prisma.empty;
  // B-NFSE-TELA F3 — o processo entra no UNIVERSO (resumo, contagem e itens), junto do escopo de pátio.
  const processFilter = query.processId ? Prisma.sql`AND process_id = ${query.processId}::uuid` : Prisma.empty;
  const unitFilter = query.branchId || query.profileId ? Prisma.sql`AND EXISTS (
    SELECT 1 FROM impound_processes fiscal_process
    WHERE fiscal_process.tenant_id = fiscal_documents.tenant_id AND fiscal_process.id = fiscal_documents.process_id
      ${query.branchId ? Prisma.sql`AND fiscal_process.branch_id = ${query.branchId}::uuid` : Prisma.empty}
      ${query.profileId ? Prisma.sql`AND fiscal_process.profile_id = ${query.profileId}::uuid` : Prisma.empty}
  )` : Prisma.empty;
  // B-NFSE-TELA F5 — arquivadas fora do universo, ou só elas. `Prisma.raw` recebe SÓ estes dois literais, nunca texto do pedido.
  const archivedFilter = Prisma.raw(query.archived ? "AND archived_at IS NOT NULL" : "AND archived_at IS NULL"); // FISCAL_LIST_ARCHIVED
  const universe = Prisma.sql`tenant_id = ${tenantId}::uuid ${yardFilter} ${processFilter} ${archivedFilter} ${unitFilter}`;
  return { universe, filtered: Prisma.sql`${universe} ${statusFilter} ${yardIdFilter} ${issuedFilter} ${searchFilter}` };
}

type InvoiceProvider = Awaited<ReturnType<typeof resolveProviderForYard>>;
type PrivateNfseChannels = {
  readonly hasAdapter: (provider: string) => boolean;
  readonly isEnabled: (provider: string, environment: InvoiceProvider["environment"]) => boolean;
  readonly keys: VaultKeyProvider;
};

const closedPrivateNfseChannels: PrivateNfseChannels = {
  hasAdapter: isProviderAdapterAvailable,
  isEnabled: () => false,
  keys: new EnvVaultKeyProvider(env),
};

export class PrismaFiscalDocumentRepository implements FiscalDocumentRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly privateChannels: PrivateNfseChannels = closedPrivateNfseChannels,
  ) {}

  async findById(tenantId: string, documentId: string): Promise<FiscalDocument | undefined> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const row = await tx.fiscalDocument.findFirst({ where: { tenant_id: tenantId, id: documentId } });
      return row ? mapDocumentRow(row) : undefined;
    });
  }

  async readProviderStamp(document: FiscalDocument): Promise<NfseProviderStamp | undefined> {
    const { tenantId, providerConnectionId, provider } = document;
    if (!providerConnectionId || !provider) return undefined;
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const connection = await tx.providerConnection.findFirst({
        where: { tenant_id: tenantId, id: providerConnectionId, provider, kind: "invoice" },
        select: { environment: true },
      });
      if (connection?.environment !== "production" && connection?.environment !== "sandbox") return undefined;
      return { connectionId: providerConnectionId, provider, environment: connection.environment };
    });
  }

  async readNationalDanfseSource(
    { id, tenantId, processId, yardId }: NationalDanfseDocumentScope,
  ): Promise<NationalDanfseSource | undefined> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const row = await tx.fiscalDocument.findFirst({
        where: {
          tenant_id: tenantId,
          id,
          process_id: processId,
          yard_id: yardId,
          document_type: FISCAL_DOCUMENT_TYPE,
          provider_code: "NATIONAL",
          provider_contract_version: CONTRACT_VERSION,
          status: { in: [...PRINTABLE_FISCAL_DOCUMENT_STATUSES] },
        },
        select: { status: true, provider_xml: true, provider_xml_sha256: true },
      });
      if (!row?.provider_xml?.byteLength || !row.provider_xml_sha256?.trim()) return undefined;
      return { status: row.status as FiscalDocumentStatus, xmlBytes: row.provider_xml, persistedSha256: row.provider_xml_sha256 };
    });
  }

  async claimRefresh(tenantId: string, documentId: string, now: Date, leaseMs: number): Promise<FiscalDocument | undefined> {
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const rows = await withTenantRls(this.prisma, tenantId, (tx) => tx.$queryRaw<DocumentRow[]>`
      UPDATE fiscal_documents
         SET refresh_generation = refresh_generation + 1,
             refresh_lease_until = ${leaseUntil},
             dispatch_generation = dispatch_generation + 1,
             dispatch_state = CASE WHEN dispatch_state = 'UNKNOWN' THEN 'DONE' ELSE dispatch_state END,
             dispatch_lease_until = NULL
       WHERE tenant_id = ${tenantId}::uuid AND id = ${documentId}::uuid
         AND status IN ('DRAFT','PROCESSING','UNKNOWN','CONFIRMED','CANCELLING')
         AND archived_at IS NULL
         AND (refresh_lease_until IS NULL OR refresh_lease_until <= ${now})
         AND cancel_dispatch_state NOT IN ('SENT','UNKNOWN')
         AND dispatch_state NOT IN ('PENDING','LEASED','SENT')
         AND (dispatch_state <> 'UNKNOWN' OR dispatch_lease_until IS NULL OR dispatch_lease_until <= ${now})
      RETURNING *`);
    return rows[0] ? mapDocumentRow(rows[0]) : undefined;
  }

  async claimNextDueRefresh(tenantId: string, now: Date, leaseMs: number, providerCode?: "NATIONAL"): Promise<FiscalDocument | undefined> {
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const providerFilter = providerCode === undefined ? Prisma.empty : Prisma.sql`AND provider_code = ${providerCode}`;
    const rows = await withTenantRls(this.prisma, tenantId, (tx) => tx.$queryRaw<DocumentRow[]>`
      UPDATE fiscal_documents
         SET refresh_generation = refresh_generation + 1,
             refresh_lease_until = ${leaseUntil},
             dispatch_generation = dispatch_generation + 1,
             dispatch_state = CASE WHEN dispatch_state = 'UNKNOWN' THEN 'DONE' ELSE dispatch_state END,
             dispatch_lease_until = NULL
       WHERE id = (
         SELECT id FROM fiscal_documents
          WHERE tenant_id = ${tenantId}::uuid
            ${providerFilter}
            AND status IN ('PROCESSING','UNKNOWN','CANCELLING') AND archived_at IS NULL
            AND (next_refresh_at IS NULL OR next_refresh_at <= ${now})
            AND (refresh_lease_until IS NULL OR refresh_lease_until <= ${now})
            AND (dispatch_lease_until IS NULL OR dispatch_lease_until <= ${now})
            AND dispatch_state NOT IN ('PENDING','LEASED','SENT')
            AND cancel_dispatch_state NOT IN ('SENT','UNKNOWN')
          ORDER BY COALESCE(next_refresh_at, created_at), created_at
          LIMIT 1 FOR UPDATE SKIP LOCKED
       ) RETURNING *`);
    return rows[0] ? mapDocumentRow(rows[0]) : undefined;
  }

  async finishRefresh(tenantId: string, documentId: string, generation: number, next: FiscalDocument, event: FiscalDocumentTransitionEvent | null): Promise<FiscalDocument | undefined> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const updated = await tx.fiscalDocument.updateMany({
        where: { tenant_id: tenantId, id: documentId, refresh_generation: generation, status: event?.fromStatus ?? next.status, refresh_lease_until: { not: null } },
        data: {
          status: next.status,
          number: next.number ?? null,
          access_key: next.accessKey ?? null,
          confirmed_at: next.confirmedAt ?? null,
          cancelled_at: next.cancelledAt ?? null,
          rejection_message: next.rejectionMessage ?? null,
          failure_code: next.failureCode ?? null,
          cancel_failure_code: next.cancelFailureCode ?? null,
          dispatch_state: next.status === "REJECTED" ? "REJECTED" : "DONE",
          dispatch_lease_until: null,
          dispatch_generation: { increment: 1 },
          refresh_lease_until: null,
          next_refresh_at: ["PROCESSING", "UNKNOWN", "CANCELLING"].includes(next.status) ? new Date((event?.occurredAt ?? new Date()).getTime() + 60_000) : null,
          updated_at: event?.occurredAt ?? new Date(),
          updated_by: event?.actorId ?? next.actorId,
        },
      });
      if (updated.count === 0) return undefined;
      if (event) await tx.fiscalDocumentEvent.create({
        data: {
          tenant_id: tenantId,
          document_id: documentId,
          action: event.action,
          from_status: event.fromStatus,
          to_status: event.toStatus,
          actor_id: event.actorId,
          reason_code: event.reasonCode ?? null,
          provider_reference: event.providerReference ?? null,
          occurred_at: event.occurredAt,
        },
      });
      const row = await tx.fiscalDocument.findFirst({ where: { tenant_id: tenantId, id: documentId } });
      return row ? mapDocumentRow(row) : undefined;
    });
  }

  async releaseRefresh(tenantId: string, documentId: string, generation: number): Promise<void> {
    await withTenantRls(this.prisma, tenantId, (tx) => tx.fiscalDocument.updateMany({
      where: { tenant_id: tenantId, id: documentId, refresh_generation: generation },
      data: { refresh_lease_until: null },
    }));
  }

  async loadProcessContext(tenantId: string, processId: string): Promise<FiscalDocumentProcessContext | undefined> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const process = await tx.impoundProcess.findFirst({
        where: { tenant_id: tenantId, id: processId },
        select: { status: true, yard_id: true, removal_document_number: true },
      });
      if (!process) return undefined;
      return {
        status: process.status,
        yardId: process.yard_id,
        removalDocumentNumber: process.removal_document_number,
      };
    });
  }

  async listPaginated(tenantId: string, query: FiscalDocumentListQuery): Promise<FiscalDocumentListPage> {
    if (query.scopeYardIds !== null && query.scopeYardIds.length === 0) {
      return buildFiscalDocumentListPage([], query);
    }
    const { universe, filtered } = fiscalListWhere(tenantId, query);
    return this.prisma.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      // Apenas literais escolhidos pelo servidor; nunca interpolar a ordenação do cliente como SQL.
      const displayedStatus = Prisma.sql`(CASE WHEN status IN ('DRAFT', 'UNKNOWN') THEN 'PROCESSING' ELSE status END)`;
      const order = query.sort === "issued_at:asc" ? Prisma.sql`issued_at ASC NULLS LAST, id DESC`
        : query.sort === "number:asc" ? Prisma.sql`number COLLATE "C" ASC NULLS LAST, id DESC`
        : query.sort === "number:desc" ? Prisma.sql`number COLLATE "C" DESC NULLS LAST, id DESC`
        : query.sort === "amount_cents:asc" ? Prisma.sql`total_amount ASC, id DESC`
        : query.sort === "amount_cents:desc" ? Prisma.sql`total_amount DESC, id DESC`
        : query.sort === "status:asc" ? Prisma.sql`${displayedStatus} COLLATE "C" ASC, id DESC`
        : query.sort === "status:desc" ? Prisma.sql`${displayedStatus} COLLATE "C" DESC, id DESC`
        : Prisma.sql`issued_at DESC NULLS LAST, id DESC`;
      const stuckCutoff = new Date(query.now.getTime() - STUCK_AFTER_MS);

      const [summaryRow, filteredTotals, rows] = await Promise.all([
        tx.$queryRaw<[FiscalDocumentListSummarySql]>`
          SELECT
            (COUNT(*))::int AS total,
            (COUNT(*) FILTER (WHERE status = 'DRAFT'))::int AS draft,
            (COUNT(*) FILTER (WHERE status = 'PROCESSING'))::int AS processing,
            (COUNT(*) FILTER (WHERE status = 'UNKNOWN'))::int AS unknown,
            (COUNT(*) FILTER (WHERE status = 'CONFIRMED'))::int AS confirmed,
            (COUNT(*) FILTER (WHERE status = 'REJECTED'))::int AS rejected,
            (COUNT(*) FILTER (WHERE status = 'CANCELLING'))::int AS cancelling,
            (COUNT(*) FILTER (WHERE status = 'CANCELLED'))::int AS cancelled,
            (COUNT(*) FILTER (WHERE status = 'PROCESSING' AND issued_at IS NOT NULL AND issued_at <= ${stuckCutoff}))::int AS stuck,
            COALESCE(SUM(total_amount), 0::numeric) AS total_amount
          FROM fiscal_documents
          WHERE ${universe}
        `,
        tx.$queryRaw<FiscalFilteredTotalSql[]>`
          SELECT ${displayedStatus} AS status,
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 'PROCESSING' AND issued_at <= ${stuckCutoff})::int AS stuck,
            COALESCE(SUM(total_amount), 0::numeric) AS total_amount
          FROM fiscal_documents
          WHERE ${filtered}
          GROUP BY GROUPING SETS ((${displayedStatus}), ())
        `,
        tx.$queryRaw<Array<DocumentRow & { vehicle_plate: string | null }>>`
          SELECT fiscal_documents.*, (
            SELECT p.vehicle_plate FROM impound_processes p
            WHERE p.tenant_id = fiscal_documents.tenant_id AND p.id = fiscal_documents.process_id
          ) AS vehicle_plate
          FROM fiscal_documents
          WHERE ${filtered}
          ORDER BY ${order}
          LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}
        `,
      ]);

      const summary = summaryRow[0];
      const filteredTotal = filteredTotals.find((row) => row.status === null);
      const filteredByStatus = emptyFiscalStatusTotals();
      for (const row of filteredTotals) {
        if (row.status !== null) {
          filteredByStatus[row.status] = { count: row.total, totalAmount: canonicalLedgerAmount(row.total_amount) };
        }
      }
      const totalItems = filteredTotal?.total ?? 0;
      const totalPages = Math.max(1, Math.ceil(totalItems / query.pageSize));

      return {
        items: rows.map((row) => toFiscalDocumentListRow(mapDocumentRow(row), query.now, row.vehicle_plate)),
        totalAmountCents: safeAmountCents(filteredTotal ? canonicalLedgerAmount(filteredTotal.total_amount) : "0.00"),
        filteredSummary: { byStatus: filteredByStatus, stuck: filteredTotal?.stuck ?? 0 },
        summary: {
          total: summary?.total ?? 0,
          byStatus: {
            DRAFT: 0,
            PROCESSING: (summary?.processing ?? 0) + (summary?.draft ?? 0) + (summary?.unknown ?? 0),
            UNKNOWN: 0,
            CONFIRMED: summary?.confirmed ?? 0,
            REJECTED: summary?.rejected ?? 0,
            CANCELLING: summary?.cancelling ?? 0,
            CANCELLED: summary?.cancelled ?? 0,
          },
          stuck: summary?.stuck ?? 0,
          totalAmount: summary ? canonicalLedgerAmount(summary.total_amount) : "0.00",
        },
        pagination: { page: query.page, pageSize: query.pageSize, totalItems, totalPages },
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async listDailyTotals(tenantId: string, query: FiscalDocumentListQuery): Promise<readonly FiscalDailyTotal[]> {
    if (query.scopeYardIds !== null && query.scopeYardIds.length === 0) return [];
    const { filtered } = fiscalListWhere(tenantId, query);
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<{ date: string; total: number; total_amount: { toFixed(scale: number): string } }[]>`
        SELECT to_char(issued_at AT TIME ZONE ${FISCAL_DAILY_TIME_ZONE}, 'YYYY-MM-DD') AS date, (COUNT(*))::int AS total, SUM(total_amount) AS total_amount
        FROM fiscal_documents
        WHERE ${filtered} AND issued_at IS NOT NULL
        GROUP BY 1 ORDER BY 1
      `;
      return rows.map((row) => ({ date: row.date, count: row.total, amountCents: safeAmountCents(canonicalLedgerAmount(row.total_amount)) }));
    });
  }

  async listByProcessIds(tenantId: string, processIds: readonly string[]): Promise<readonly FiscalDocumentProjection[]> {
    if (processIds.length === 0) return [];
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        process_id: string; current_yard_id: string | null; id: string; charge_id: string;
        document_type: string; status: string; external_id: string | null; issued_at: Date | null;
      }>>`
        SELECT d.process_id, p.yard_id AS current_yard_id, d.id, d.charge_id,
          d.document_type, d.status, d.external_id, d.issued_at
        FROM fiscal_documents d
        JOIN impound_processes p ON p.tenant_id = d.tenant_id AND p.id = d.process_id
        WHERE d.tenant_id = ${tenantId}::uuid AND d.process_id IN (${Prisma.join(processIds.map((id) => Prisma.sql`${id}::uuid`))})
        ORDER BY d.process_id, d.issued_at NULLS FIRST, d.id
      `;
      return rows.map((row) => ({
        processId: row.process_id, currentYardId: row.current_yard_id, id: row.id,
        chargeId: row.charge_id, documentType: row.document_type as FiscalDocument["documentType"],
        status: row.status as FiscalDocumentStatus, externalId: row.external_id, issuedAt: row.issued_at,
      }));
    });
  }

  async executeIssue(input: ScopedNfseIssue, write: boolean): Promise<ReserveFiscalDocumentResult | undefined> {
    const tenantId = input.actor.tenantId;
    try {
      return await withTenantRls(this.prisma, tenantId, async (tx) => {
        const scoped = this.withIssueReaders(tx, input);
        const process = await this.authorizeIssueProcess(tx, scoped, write);
        const existing = await this.readIssueAction(tx, scoped);
        if (existing) return { document: await this.replayIssue(tx, scoped, existing, !write), replayed: true };

        const session = new PrismaFiscalLinkSession(tx, scoped.actor);
        const yard = await session.yard(process.yardId!, write);
        if (!yard) throw issueProcessNotFound();
        if (write) await scoped.assertYard(yard.id);
        if (write) {
          await tx.$queryRaw`SELECT id FROM process_charges
            WHERE tenant_id = ${tenantId}::uuid AND process_id = ${scoped.processId}::uuid AND id = ${scoped.chargeId}::uuid
            FOR UPDATE`;
        }
        const charge = await this.readIssueCharge(tx, scoped);
        if (!charge) {
          if (!write) throw issueProcessNotFound();
          throw new FiscalDocumentError(404, "NOT_FOUND", "charge_not_found", "Process charge was not found.");
        }
        const context = { process, yardCityIbgeCode: yard.cityIbgeCode, charge };
        assertLedgerEligibility(context);
        const resolved = await resolveNewIssue(scoped, yard, session, charge.fiscalOrigin, write, {
          repository: new PrismaCteTransportRouteRepository(tx),
          scope: { tenantId, processId: scoped.processId },
        });
        if (!resolved) return undefined;
        const settingSelection = resolved.issuerSetting.providerCode;
        const provider = settingSelection ? null : await this.resolveReservationProvider(tx, tenantId, yard.id);
        if (!provider && !isPrivateNfseProvider(settingSelection)) await assertIssueMunicipality(scoped.nationalMunicipality, resolved);
        if (!write) return undefined;
        const documents = await tx.fiscalDocument.findMany({
          where: { tenant_id: tenantId, charge_id: scoped.chargeId, document_type: FISCAL_DOCUMENT_TYPE },
          select: { id: true, status: true, created_at: true, archived_at: true },
        });
        assertChargeAcceptsNewDocument(
          documents.map((row) => ({ id: row.id, status: row.status as FiscalDocumentStatus, createdAt: row.created_at, archivedAt: row.archived_at })),
          resolved.reissue === true,
        );
        const record = buildFiscalDocumentRecord(resolved, context, true);
        const document = await this.persistReservation(tx, resolved, record, provider);
        return { document, replayed: false };
      });
    } catch (error) {
      if (!write || !isUniqueViolation(error)) throw error;
      return withTenantRls(this.prisma, tenantId, async (tx) => {
        const scoped = this.withIssueReaders(tx, input);
        await this.authorizeIssueProcess(tx, scoped, true);
        const winner = await this.readIssueAction(tx, scoped);
        if (winner) return { document: await this.replayIssue(tx, scoped, winner, false), replayed: true };
        const live = await tx.fiscalDocument.findFirst({
          where: { tenant_id: tenantId, process_id: input.processId, charge_id: input.chargeId,
            document_type: FISCAL_DOCUMENT_TYPE, status: { in: [...FISCAL_DOCUMENT_LIVE_STATUSES] } },
          select: { id: true },
        });
        if (live) throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "document_exists", "An NFS-e document already exists for this charge.");
        throw error;
      });
    }
  }

  private withIssueReaders<T extends Pick<ScopedNfseIssue, "actor" | "processId" | "findRecipient" | "resolveSettings">>(
    tx: Prisma.TransactionClient, input: T,
  ): T {
    const roles = new PrismaProcessPartyRoleRepository(tx);
    return {
      ...input,
      findRecipient: async (role) => mostRecentRecipient(
        await roles.findActiveByRole(input.actor.tenantId, input.processId, role),
      ),
      resolveSettings: async (yardId, now) => input.resolveSettings(
        yardId, now, await listFiscalConfigurationInTransaction(tx, input.actor.tenantId, fiscalMembershipDay(now), false),
      ),
    };
  }

  private async authorizeIssueProcess(tx: Prisma.TransactionClient, input: ScopedNfseIssue, lock: boolean) {
    const rows = await tx.$queryRaw<Array<{ status: string; yardId: string | null; removalDocumentNumber: string | null }>>`
      SELECT status, yard_id AS "yardId", removal_document_number AS "removalDocumentNumber"
      FROM impound_processes
      WHERE tenant_id = ${input.actor.tenantId}::uuid AND id = ${input.processId}::uuid
      ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
    `;
    const process = rows[0];
    if (!process) throw issueProcessNotFound();
    await input.assertYard(process.yardId);
    return process;
  }

  private async readIssueAction(tx: Prisma.TransactionClient, input: ScopedNfseIssue) {
    if (!input.attempt) return undefined;
    const row = await tx.fiscalDocument.findFirst({
      where: { tenant_id: input.actor.tenantId, actor_id: input.actor.userId, client_action_id: input.attempt.clientActionId },
    });
    return row ? mapDocumentRow(row) : undefined;
  }

  private replayIssue(tx: Prisma.TransactionClient, input: ScopedNfseIssue, document: FiscalDocument, recovery: boolean) {
    return findIssueReplay(input, document, recovery, () => this.readIssueCharge(tx, input));
  }

  private async readIssueCharge(tx: Prisma.TransactionClient, input: ScopedNfseIssue): Promise<FiscalLedgerCharge | undefined> {
    const charge = await tx.processCharge.findFirst({
      where: { tenant_id: input.actor.tenantId, process_id: input.processId, id: input.chargeId },
      select: {
        ...INVOICE_BASIS_SELECT, description: true, ref_date: true,
        service_catalog_id: true, tariff_id: true, billing_mode: true,
      },
    });
    if (!charge) return undefined;
    return {
      id: charge.id, kind: charge.kind, totalAmount: canonicalLedgerAmount(charge.total_amount),
      currency: charge.currency, description: charge.description,
      refDate: charge.ref_date?.toISOString().slice(0, 10) ?? null,
      settledAt: await this.readInvoiceSettledAt(tx, input.actor.tenantId, input.processId, charge),
      fiscalOrigin: {
        kind: charge.kind as HistoricalCharge["kind"], serviceCatalogId: charge.service_catalog_id,
        billingMode: charge.billing_mode, tariffId: charge.tariff_id,
      },
    };
  }

  /** Só o ajuste manual precisa do encargo que ele corrige e dos outros ajustes dele; as demais linhas têm carimbo próprio. */
  private async readInvoiceSettledAt(
    tx: Prisma.TransactionClient, tenantId: string, processId: string, charge: Parameters<typeof toInvoiceBasisLine>[0],
  ): Promise<Date | null> {
    const targetId = charge.adjustment_of_charge_id;
    const line = toInvoiceBasisLine(charge);
    if (!isManualAdjustment(line) || !targetId) return invoiceBasisOf(line, []).settledAt;
    const book = await tx.processCharge.findMany({
      where: { tenant_id: tenantId, process_id: processId, OR: [{ id: targetId }, { adjustment_of_charge_id: targetId }] },
      select: INVOICE_BASIS_SELECT,
    });
    return invoiceBasisOf(line, book.map(toInvoiceBasisLine)).settledAt;
  }

  private async resolveReservationProvider(tx: Prisma.TransactionClient, tenantId: string, yardId: string) {
    const environment = env.NODE_ENV === "production" ? "production" : "sandbox";
    const scope = { tenantId, yardId, kind: "invoice", environment } as const;
    const { hasAdapter, isEnabled, keys } = this.privateChannels;
    try {
      return await resolveProviderForYard(createPrismaProviderResolverReader(tx, keys, scope), scope, (provider) => {
        if (!hasAdapter(provider)) return false;
        if (!isEnabled(provider, environment)) {
          throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "private_channel_disabled", "O canal privado de emissão de nota está desligado.");
        }
        return true;
      });
    } catch (error) {
      if (!(error instanceof ProviderResolutionError)) throw error;
      if (error.code === "provider_not_configured") return null;
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", error.code, "A conexão de emissão de nota não está disponível.");
    }
  }

  private async allocateNationalDps(tx: Prisma.TransactionClient, input: ReserveFiscalDocumentInput) {
    const series = configuredSeries(input.issuerSetting);
    const [counter] = await tx.$queryRaw<Array<{ last_number: bigint }>>`
      INSERT INTO fiscal_dps_sequences (tenant_id, issuer_document, issuer_municipality_code, series, last_number)
      VALUES (${input.tenantId}::uuid, ${input.issuerSetting.issuerDocument}, ${input.issuerSetting.issuerMunicipalityCode}, ${series}, 1)
      ON CONFLICT (tenant_id, issuer_document, issuer_municipality_code, series)
      DO UPDATE SET last_number = fiscal_dps_sequences.last_number + 1
      RETURNING last_number
    `;
    if (!counter) throw new Error("DPS sequence allocation did not return a number.");
    return nationalDps(input.issuerSetting, series, counter.last_number);
  }

  private async persistReservation(
    tx: Prisma.TransactionClient,
    input: ReserveFiscalDocumentInput,
    record: FiscalDocument,
    initialProvider: InvoiceProvider | null,
  ): Promise<FiscalDocument> {
    assertPrivateNfseReservation(input.issuerSetting, input.tenantId, env.NFSE_PRIVATE_PROVIDERS_ENABLED, input.privateCredentialVerified === true, input.classification.nationalServiceCode);
    const changed = () => new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "provider_changed", "O provedor de nota mudou durante a reserva.");
    const provider = await (input.issuerSetting.providerCode ? Promise.resolve(null) : this.resolveReservationProvider(tx, record.tenantId, record.yardId)).catch((error: unknown) => {
      if (error instanceof FiscalDocumentError && error.code === "FISCAL_DOCUMENT_PENDING") throw changed();
      throw error;
    });
    if (provider?.connectionId !== initialProvider?.connectionId || provider?.source !== initialProvider?.source ||
        provider?.provider !== initialProvider?.provider || provider?.environment !== initialProvider?.environment) throw changed();
    const privateNumber = isPrivateNfseProvider(input.issuerSetting.providerCode) && input.issuerSetting.providerRoute === "national"
      ? await this.allocateNationalDps(tx, input) : undefined;
    const identity = isPrivateNfseProvider(input.issuerSetting.providerCode) ? {
      providerCode: input.issuerSetting.providerCode,
      providerContractVersion: input.issuerSetting.providerContractVersion,
      dpsId: undefined, dpsSeries: privateNumber?.dpsSeries, dpsNumber: privateNumber?.dpsNumber,
    } : provider ? {
      providerCode: provider.provider,
      providerConnectionId: provider.connectionId,
      provider: provider.provider,
      providerSource: provider.source,
    } : await this.allocateNationalDps(tx, input);
    await tx.fiscalDocument.create({
      data: {
        id: record.id,
        tenant_id: record.tenantId,
        process_id: record.processId,
        charge_id: record.chargeId,
        yard_id: record.yardId,
        document_type: record.documentType,
        status: record.status,
        total_amount: new Prisma.Decimal(record.totalAmount),
        currency: record.currency,
        recipient_role: record.recipientRole,
        recipient_snapshot: record.recipientSnapshot as unknown as Prisma.InputJsonValue,
        classification_id: record.classificationId,
        provider_code: identity.providerCode,
        ...("providerConnectionId" in identity ? {
          provider_connection_id: identity.providerConnectionId,
          provider: identity.provider,
          provider_source: identity.providerSource,
        } : {
          provider_contract_version: identity.providerContractVersion,
          dps_id: identity.dpsId,
          dps_series: identity.dpsSeries,
          dps_number: identity.dpsNumber === undefined ? undefined : BigInt(identity.dpsNumber),
        }),
        tax_rule_id: record.taxRuleId,
        issuer_setting_id: record.issuerSettingId,
        service_snapshot: record.serviceSnapshot as unknown as Prisma.InputJsonValue,
        actor_id: record.actorId,
        client_action_id: record.clientActionId,
        payload_digest: record.payloadDigest,
        issue_identity_version: record.issueIdentityVersion,
        issue_reissue: record.issueReissue,
        dispatch_state: record.dispatchState,
        // O instante da reserva é GRAVADO (paridade com o repositório em memória): a reserva devolve
        // record.createdAt e a releitura do banco devolve o MESMO instante — a dhEmi da DPS nacional
        // não pode mudar entre a reserva e a releitura do mesmo documento (junta j1dpsxml-2712, G1).
        created_at: record.createdAt,
        created_by: record.actorId,
        updated_by: record.actorId,
      },
    });
    return { ...record, ...identity };
  }

  async reserve(input: ReserveFiscalDocumentInput): Promise<ReserveFiscalDocumentResult> {
    const digest = computePayloadDigest(input);
    try {
      return await withTenantRls(this.prisma, input.tenantId, async (tx) => {
        const processRows = await tx.$queryRaw<Array<{ status: string; yard_id: string | null; removal_document_number: string | null }>>`
          SELECT status, yard_id, removal_document_number
          FROM impound_processes
          WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.processId}::uuid
          FOR UPDATE /* D7_PROCESS_LOCK */
        `;
        // READ COMMITTED: uma reserva concorrente pode ter confirmado durante a espera da trava.
        const existingByKey = await tx.fiscalDocument.findFirst({
          where: { tenant_id: input.tenantId, actor_id: input.actorId, client_action_id: input.clientActionId },
        });
        if (existingByKey) {
          const document = mapDocumentRow(existingByKey);
          if (existingByKey.payload_digest === digest || matchesDpsRequest(document, input.processId, input.chargeId, input.recipient.role)) {
            return { document, replayed: true };
          }
          throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "idempotency_conflict", "The client action id was already used with a different payload.");
        }
        const process = processRows[0];
        if (!process) {
          throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
        }
        const charge = await tx.processCharge.findFirst({
          where: { tenant_id: input.tenantId, process_id: input.processId, id: input.chargeId },
          select: { ...INVOICE_BASIS_SELECT, description: true, ref_date: true },
        });
        if (!charge) {
          throw new FiscalDocumentError(404, "NOT_FOUND", "charge_not_found", "Process charge was not found.");
        }
        const settledAt = await this.readInvoiceSettledAt(tx, input.tenantId, input.processId, charge);
        const yard = process.yard_id
          ? await tx.yard.findFirst({ where: { tenant_id: input.tenantId, id: process.yard_id }, select: { city_ibge_code: true } })
          : null;
        assertLedgerEligibility({
          process: { status: process.status, yardId: process.yard_id, removalDocumentNumber: process.removal_document_number },
          yardCityIbgeCode: yard?.city_ibge_code ?? null,
          charge: {
            id: charge.id,
            kind: charge.kind,
            totalAmount: canonicalLedgerAmount(charge.total_amount),
            currency: charge.currency,
            description: charge.description ?? null,
            refDate: charge.ref_date ? new Date(charge.ref_date).toISOString().slice(0, 10) : null,
            settledAt,
          },
        });
        const provider = await this.resolveReservationProvider(tx, input.tenantId, process.yard_id!);
        // Uma leitura só (B-NFSE-TELA F5, G-1): notas novas do serviço esperam a trava do processo acima, e nota encerrada não
        // volta a ser viva; então o que esta leitura mostra encerrado continua encerrado até o fim desta transação.
        const chargeDocuments = await tx.fiscalDocument.findMany({
          where: { tenant_id: input.tenantId, charge_id: input.chargeId, document_type: FISCAL_DOCUMENT_TYPE },
          select: { id: true, status: true, created_at: true, archived_at: true },
        });
        assertChargeAcceptsNewDocument(
          chargeDocuments.map((row) => ({ id: row.id, status: row.status as FiscalDocumentStatus, createdAt: row.created_at, archivedAt: row.archived_at })),
          input.reissue === true,
        );
        const record = buildFiscalDocumentRecord(input, {
          process: { status: process.status, yardId: process.yard_id, removalDocumentNumber: process.removal_document_number },
          yardCityIbgeCode: yard!.city_ibge_code!,
          charge: {
            id: charge.id,
            kind: charge.kind,
            totalAmount: canonicalLedgerAmount(charge.total_amount),
            currency: charge.currency,
            description: charge.description ?? null,
            refDate: charge.ref_date ? new Date(charge.ref_date).toISOString().slice(0, 10) : null,
            settledAt,
          },
        });
        const document = await this.persistReservation(tx, input, record, provider);
        return { document, replayed: false };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.reconcileUniqueViolation(input, digest);
    }
  }

  private async reconcileUniqueViolation(input: ReserveFiscalDocumentInput, digest: string): Promise<ReserveFiscalDocumentResult> {
    return withTenantRls(this.prisma, input.tenantId, async (tx) => {
      const existingByKey = await tx.fiscalDocument.findFirst({
        where: { tenant_id: input.tenantId, actor_id: input.actorId, client_action_id: input.clientActionId },
      });
      if (existingByKey) {
        const document = mapDocumentRow(existingByKey);
        if (existingByKey.payload_digest === digest || matchesDpsRequest(document, input.processId, input.chargeId, input.recipient.role)) {
          return { document, replayed: true };
        }
        throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "idempotency_conflict", "The client action id was already used with a different payload.");
      }
      const existingByCharge = await tx.fiscalDocument.findFirst({
        where: { tenant_id: input.tenantId, charge_id: input.chargeId, document_type: FISCAL_DOCUMENT_TYPE, status: { in: [...FISCAL_DOCUMENT_LIVE_STATUSES] } },
        select: { id: true },
      });
      if (existingByCharge) {
        throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "document_exists", "An NFS-e document already exists for this charge.");
      }
      throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "idempotency_conflict", "The client action id was already used with a different payload.");
    });
  }

  async findByCharge(tenantId: string, processId: string, chargeId: string): Promise<FiscalDocument | undefined> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const row = await tx.fiscalDocument.findFirst({
        where: { tenant_id: tenantId, process_id: processId, charge_id: chargeId, document_type: FISCAL_DOCUMENT_TYPE, status: { in: [...FISCAL_DOCUMENT_LIVE_STATUSES] } },
      });
      return row ? mapDocumentRow(row) : undefined;
    });
  }

  async findLatestTerminalByCharge(tenantId: string, processId: string, chargeId: string): Promise<FiscalDocument | undefined> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const row = await tx.fiscalDocument.findFirst({
        where: { tenant_id: tenantId, process_id: processId, charge_id: chargeId, document_type: FISCAL_DOCUMENT_TYPE, status: { notIn: [...FISCAL_DOCUMENT_LIVE_STATUSES] } },
        orderBy: [{ cancelled_at: { sort: "desc", nulls: "last" } }, { confirmed_at: { sort: "desc", nulls: "last" } }, { issued_at: { sort: "desc", nulls: "last" } }, { updated_at: "desc" }, { id: "desc" }],
      });
      return row ? mapDocumentRow(row) : undefined;
    });
  }

  async leaseNextPending(tenantId: string, now: Date, leaseMs: number, providerCode?: "NATIONAL"): Promise<FiscalDocument | undefined> {
    return this.lease(tenantId, now, leaseMs, Prisma.sql`created_at ASC`, providerCode, "PENDING");
  }

  async leaseForResolution(tenantId: string, now: Date, leaseMs: number, providerCode?: "NATIONAL"): Promise<FiscalDocument | undefined> {
    return this.lease(tenantId, now, leaseMs, Prisma.sql`updated_at ASC, created_at ASC, id ASC`, providerCode, "SENT", "UNKNOWN");
  }

  private async lease(
    tenantId: string, now: Date, leaseMs: number, orderBy: Prisma.Sql, providerCode: "NATIONAL" | undefined, ...states: string[]
  ): Promise<FiscalDocument | undefined> {
    const until = new Date(now.getTime() + leaseMs);
    const providerFilter = providerCode === undefined ? Prisma.empty : Prisma.sql`AND ${nationalDpsFilter}`;
    const rows = await withTenantRls(this.prisma, tenantId, (tx) =>
      tx.$queryRaw<DocumentRow[]>`
        UPDATE fiscal_documents
           SET dispatch_state = 'LEASED', dispatch_lease_until = ${until}, dispatch_generation = dispatch_generation + 1, updated_at = now()
         WHERE id = (
           SELECT id FROM fiscal_documents
            WHERE tenant_id = ${tenantId}::uuid
              ${providerFilter}
              AND dispatch_state IN (${Prisma.join(states)})
              AND (dispatch_state <> 'PENDING' OR (
                jsonb_typeof(service_snapshot->'municipalServiceCode') = 'string'
                AND NULLIF(btrim(service_snapshot->>'municipalServiceCode'), '') IS NOT NULL
              ))
              AND status IN ('DRAFT','PROCESSING','UNKNOWN')
              AND refresh_lease_until IS NULL
              AND (dispatch_lease_until IS NULL OR dispatch_lease_until <= ${now})
            ORDER BY ${orderBy}
            LIMIT 1
            FOR UPDATE SKIP LOCKED
         )
        RETURNING *`,
    );
    return rows[0] ? mapDocumentRow(rows[0]) : undefined;
  }

  async markSent(tenantId: string, documentId: string, now: Date, leaseMs: number, expectedGeneration: number): Promise<boolean> {
    const until = new Date(now.getTime() + leaseMs);
    const count = await withTenantRls(this.prisma, tenantId, (tx) =>
      tx.$executeRaw`
        UPDATE fiscal_documents
           SET dispatch_state = 'SENT', dispatch_lease_until = ${until}, updated_at = now()
         WHERE tenant_id = ${tenantId}::uuid AND id = ${documentId}::uuid
           AND status IN ('DRAFT','PROCESSING','UNKNOWN') AND dispatch_state = 'LEASED'
           AND dispatch_generation = ${expectedGeneration} AND refresh_lease_until IS NULL`,
    );
    return count === 1;
  }

  async markProcessing(tenantId: string, documentId: string, externalId: string, at: Date, expectedGeneration: number): Promise<FiscalDocument | undefined> {
    const rows = await withTenantRls(this.prisma, tenantId, (tx) =>
      tx.$queryRaw<DocumentRow[]>`
        UPDATE fiscal_documents
           SET status = 'PROCESSING', dispatch_state = 'DONE', dispatch_lease_until = NULL,
               external_id = ${externalId}, issued_at = ${at}, failure_code = NULL, dispatch_generation = dispatch_generation + 1, updated_at = ${at}
         WHERE tenant_id = ${tenantId}::uuid AND id = ${documentId}::uuid
           AND ${canApplyDispatchOutcome(expectedGeneration)}
        RETURNING *`,
    );
    return rows[0] ? mapDocumentRow(rows[0]) : undefined;
  }

  async markNationalConfirmed(
    tenantId: string,
    documentId: string,
    { expectedGeneration, expectedDpsId, accessKey, number, xml, at }: NationalFiscalDocumentConfirmation,
  ): Promise<FiscalDocument | undefined> {
    const bytes = new TextEncoder().encode(xml);
    const digest = createHash("sha256").update(bytes).digest("hex");
    try {
      return await withTenantRls(this.prisma, tenantId, async (tx) => {
        const [previous] = await tx.$queryRaw<Array<Pick<DocumentRow, "status" | "issued_at">>>`
          SELECT status, issued_at
            FROM fiscal_documents
           WHERE tenant_id = ${tenantId}::uuid AND id = ${documentId}::uuid
             AND ${nationalDpsFilter} AND dps_id = ${expectedDpsId}
             AND dispatch_lease_until IS NOT NULL
             AND ${canApplyDispatchOutcome(expectedGeneration)}
           FOR UPDATE`;
        if (!previous) return undefined;

        const confirmed = await tx.fiscalDocument.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: documentId } },
          data: {
            status: "CONFIRMED",
            provider_code: "NATIONAL",
            provider_contract_version: CONTRACT_VERSION,
            dispatch_state: "DONE",
            dispatch_lease_until: null,
            dispatch_generation: { increment: 1 },
            access_key: accessKey,
            number,
            provider_xml: bytes,
            provider_xml_sha256: digest,
            issued_at: previous.issued_at ?? at,
            confirmed_at: at,
            updated_at: at,
            next_refresh_at: null,
            failure_code: null,
            rejection_message: null,
          },
          omit: { provider_xml: true, provider_xml_sha256: true },
        });
        await tx.fiscalDocumentEvent.create({
          data: {
            tenant_id: tenantId,
            document_id: documentId,
            action: "national_confirmation",
            from_status: previous.status,
            to_status: "CONFIRMED",
            occurred_at: at,
          },
        });
        return mapDocumentRow(confirmed);
      });
    } catch {
      // Erros do banco podem incluir valores da linha. Não propagar detalhes do XML.
      throw new Error("Falha ao persistir a confirmação da NFS-e nacional.");
    }
  }

  async markRejected(tenantId: string, documentId: string, code: string, at: Date, expectedGeneration: number): Promise<FiscalDocument | undefined> {
    const message = code === "private_provider_rejected" ? PRIVATE_NFSE_REJECTION_MESSAGE : null;
    const rows = await withTenantRls(this.prisma, tenantId, (tx) =>
      tx.$queryRaw<DocumentRow[]>`
        UPDATE fiscal_documents
           SET status = 'REJECTED', dispatch_state = 'REJECTED', dispatch_lease_until = NULL,
               failure_code = ${code}, rejection_message = COALESCE(${message}, rejection_message), dispatch_generation = dispatch_generation + 1, updated_at = ${at}
         WHERE tenant_id = ${tenantId}::uuid AND id = ${documentId}::uuid
           AND ${canApplyDispatchOutcome(expectedGeneration)}
        RETURNING *`,
    );
    return rows[0] ? mapDocumentRow(rows[0]) : undefined;
  }

  async markUnknown(tenantId: string, documentId: string, at: Date, expectedGeneration: number, retryAt?: Date): Promise<FiscalDocument | undefined> {
    const rows = await withTenantRls(this.prisma, tenantId, (tx) =>
      tx.$queryRaw<DocumentRow[]>`
        UPDATE fiscal_documents
           SET status = 'UNKNOWN', dispatch_state = 'UNKNOWN', dispatch_lease_until = ${retryAt ?? null}, dispatch_generation = dispatch_generation + 1, updated_at = ${at}
         WHERE tenant_id = ${tenantId}::uuid AND id = ${documentId}::uuid
           AND ${canApplyDispatchOutcome(expectedGeneration)}
        RETURNING *`,
    );
    return rows[0] ? mapDocumentRow(rows[0]) : undefined;
  }

  async releaseLease(tenantId: string, documentId: string, expectedGeneration: number, knownNoSend = false, retryAt?: Date): Promise<void> {
    await withTenantRls(this.prisma, tenantId, (tx) =>
      tx.$executeRaw`
        UPDATE fiscal_documents
           SET dispatch_state = CASE WHEN ${knownNoSend} OR dispatch_state = 'LEASED' THEN 'PENDING' ELSE 'UNKNOWN' END,
               dispatch_lease_until = ${retryAt ?? null}, dispatch_generation = dispatch_generation + 1, updated_at = now()
         WHERE tenant_id = ${tenantId}::uuid AND id = ${documentId}::uuid
           AND dispatch_state IN ('LEASED','SENT') AND status IN ('DRAFT','PROCESSING','UNKNOWN')
           AND dispatch_generation = ${expectedGeneration} AND refresh_lease_until IS NULL`,
    );
  }

  async readNfseForProcess(input: NfseReadInput) {
    const { actor, processId, yardId } = input;
    const tenantId = actor.tenantId;
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const process = await tx.impoundProcess.findFirst({
        where: { tenant_id: tenantId, id: processId, yard_id: yardId },
        select: { status: true },
      });
      if (!process) return undefined;

      const [ledger, release, rows, releasePending] = await Promise.all([
        tx.processCharge.findMany({
          where: { tenant_id: tenantId, process_id: processId },
          orderBy: [{ kind: "asc" }, { period_seq: "asc" }, { created_at: "asc" }, { id: "asc" }],
          select: {
            ...INVOICE_BASIS_SELECT, description: true, ref_date: true,
            service_catalog_id: true, tariff_id: true, billing_mode: true,
          },
        }),
        tx.impoundRelease.findFirst({
          where: { tenant_id: tenantId, process_id: processId },
          orderBy: [{ created_at: "desc" }, { id: "desc" }],
          select: { status: true, released_at: true, settled_total: true },
        }),
        tx.fiscalDocument.findMany({
          where: { tenant_id: tenantId, process_id: processId, document_type: FISCAL_DOCUMENT_TYPE },
          select: {
            id: true, charge_id: true, status: true, dispatch_state: true, issued_at: true, archived_at: true,
            created_at: true, recipient_role: true, number: true, confirmed_at: true, rejection_message: true,
            cancel_requested_at: true, service_snapshot: true,
            events: {
              where: { tenant_id: tenantId, to_status: "UNKNOWN", from_status: { not: "UNKNOWN" } },
              orderBy: { occurred_at: "desc" },
              take: 1,
              select: { occurred_at: true },
            },
          },
        }),
        process.status === "RELEASED" ? readNfseReleasePending(tx, {
          tenantId, yardIds: [yardId], processIds: [processId],
        }, input.now) : null,
      ]);
      const book = ledger.map(toInvoiceBasisLine);
      const charges: FiscalLedgerCharge[] = ledger.map((charge) => ({
        id: charge.id, kind: charge.kind, totalAmount: canonicalLedgerAmount(charge.total_amount),
        currency: charge.currency, description: charge.description,
        refDate: charge.ref_date?.toISOString().slice(0, 10) ?? null,
        settledAt: invoiceBasisOf(toInvoiceBasisLine(charge), book).settledAt,
        fiscalOrigin: {
          kind: charge.kind as HistoricalCharge["kind"], serviceCatalogId: charge.service_catalog_id,
          billingMode: charge.billing_mode, tariffId: charge.tariff_id,
        },
      }));
      const documents: NfseReadDocument[] = rows.map((row) => ({
        id: row.id, chargeId: row.charge_id, status: row.status as FiscalDocumentStatus,
        dispatchState: row.dispatch_state as FiscalDocumentDispatchState, issuedAt: row.issued_at,
        archivedAt: row.archived_at, createdAt: row.created_at, recipientRole: row.recipient_role as FiscalDocument["recipientRole"],
        number: row.number, confirmedAt: row.confirmed_at, rejectionMessage: row.rejection_message,
        cancelRequestedAt: row.cancel_requested_at,
        competence: (row.service_snapshot as Partial<FiscalDocumentServiceSnapshot> | null)?.competence ?? null,
        unknownAt: row.events[0]?.occurred_at ?? null,
      }));
      const completed = release?.status === "COMPLETED" ? release : undefined;
      return resolveNfseReadContext(this.withIssueReaders(tx, input), {
        status: process.status, releasedAt: completed?.released_at ?? null,
        settledTotal: completed?.settled_total?.toFixed(2) ?? null,
        charges, documents,
        pendingChargeIds: new Set(releasePending?.pending.map(({ chargeId }) => chargeId)),
      }, new PrismaFiscalLinkSession(tx, actor));
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async readNfseSummary(input: NfseSummaryInput): Promise<NfseSummarySource> {
    const { actor, scope, yardId, now, list } = input;
    const tenantId = actor.tenantId;
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const yards = await tx.yard.findMany({
        where: {
          tenant_id: tenantId,
          id: yardId,
          AND: scope.organizationWide ? undefined : { id: { in: [...scope.yardIds] } },
        },
        select: { id: true, name: true, branch_id: true, city_ibge_code: true, active: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      });
      if (!list) assertNfseSummaryYard(input, yards);
      if (yards.length === 0) return { yards: [], processes: [], pending: [], lockedYards: 0 };

      const yardsById = new Map(yards.map((yard) => [yard.id, yard]));
      const yardIds = [...yardsById.keys()];
      const processScope = {
        tenant_id: tenantId, yard_id: { in: yardIds }, status: "RELEASED",
        ...(list?.processIds === undefined ? {} : { id: { in: [...list.processIds] } }),
      } as const;
      const { pending } = await readNfseReleasePending(tx, { tenantId, yardIds }, now);
      const [processRows, documentRows, lockCandidates] = await Promise.all([
        tx.impoundProcess.findMany({
          where: processScope,
          select: {
            id: true, yard_id: true,
            charges: {
              where: { tenant_id: tenantId },
              select: {
                ...INVOICE_BASIS_SELECT, description: !!list,
                service_catalog_id: true, billing_mode: true, tariff_id: true,
              },
            },
            releases: !list && {
              where: { tenant_id: tenantId },
              orderBy: [{ created_at: "desc" }, { id: "desc" }],
              take: 1,
              select: { status: true, released_at: true },
            },
          },
        }),
        tx.fiscalDocument.findMany({
          where: { tenant_id: tenantId, document_type: FISCAL_DOCUMENT_TYPE, process: processScope },
          select: {
            id: true, process_id: true, charge_id: true, status: true, dispatch_state: true,
            issued_at: true, archived_at: true, created_at: true, confirmed_at: true,
            number: !!list, rejection_message: !!list,
          },
        }),
        list ? [] : tx.fiscalDocument.findMany({
          where: {
            tenant_id: tenantId, yard_id: { in: yardIds }, document_type: FISCAL_DOCUMENT_TYPE,
            status: "PROCESSING", archived_at: null,
          },
          select: { yard_id: true, issued_at: true },
        }),
      ]);
      const events = list ? null : await loadNfseHistoryEvents(tx, tenantId, documentRows.map(({ id }) => id));
      const documentsByProcess = new Map<string, NfseSummaryDocument[]>();
      for (const row of documentRows) {
        const documents = documentsByProcess.get(row.process_id) ?? [];
        documents.push({
          id: row.id, chargeId: row.charge_id, status: row.status as FiscalDocumentStatus,
          dispatchState: row.dispatch_state as FiscalDocumentDispatchState, issuedAt: row.issued_at,
          archivedAt: row.archived_at, createdAt: row.created_at, confirmedAt: row.confirmed_at,
          events: events?.get(row.id) ?? null,
          ...(list ? { number: row.number, rejectionMessage: row.rejection_message } : {}),
        });
        documentsByProcess.set(row.process_id, documents);
      }

      const classify = resolveNfseChargeClassifications(new PrismaFiscalLinkSession(tx, actor), now);
      const processes = await Promise.all(processRows.map(async (process) => {
        const yard = yardsById.get(process.yard_id!)!;
        const book = process.charges.map(toInvoiceBasisLine);
        const charges = process.charges.map((charge) => ({
          id: charge.id, kind: charge.kind, totalAmount: canonicalLedgerAmount(charge.total_amount),
          settledAt: invoiceBasisOf(toInvoiceBasisLine(charge), book).settledAt,
          ...(list ? { description: charge.description } : {}),
          fiscalOrigin: {
            kind: charge.kind as HistoricalCharge["kind"], serviceCatalogId: charge.service_catalog_id,
            billingMode: charge.billing_mode, tariffId: charge.tariff_id,
          },
        }));
        const classifications = await classify({
          id: yard.id, name: yard.name, branchId: yard.branch_id, cityIbgeCode: yard.city_ibge_code, active: yard.active,
        }, charges);
        const release = list ? undefined : process.releases[0];
        return {
          processId: process.id,
          yardId: yard.id,
          releasedAt: release?.status === "COMPLETED" ? release.released_at : null,
          charges: charges.map((charge, index) => ({ charge, isCte: classifications[index]!.isCte }))
            .filter(({ charge }) => pending.some((line) => line.processId === process.id && line.chargeId === charge.id)
              || documentsByProcess.get(process.id)?.some((doc) => doc.chargeId === charge.id)),
          documents: documentsByProcess.get(process.id) ?? [],
        };
      }));
      const lockedYards = new Set(lockCandidates
        .filter(({ issued_at }) => isStuckFiscalDocument("PROCESSING", issued_at, now))
        .map(({ yard_id }) => yard_id));
      return { yards: yards.map(({ id, name }) => ({ yardId: id, yardName: name })), processes, pending, lockedYards: lockedYards.size };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

}
