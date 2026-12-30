// B-LEG-M07-02a — serviço do documento fiscal NFS-e. Orquestra: escopo de pátio, tomador (papel do processo),
// configuração fiscal (classificação/regra/emissor — M07-01) e a reserva atômica com idempotência. Dinheiro vem
// SOMENTE do ledger persistido (ProcessCharge.total_amount); o body nunca decide valor. Com P1/P2/P3 sem
// resposta do dono (plano §11): estrangeiro ⇒ 422 revisão fiscal; nenhum grant novo (rota fail-closed pela
// permissão). O vínculo explícito do encargo determina a classificação. O emissor de produção permanece FECHADO.
import { env } from "../../config/env.js";
import { composeVaultPrivateNfseIssuer } from "./providers/private/private-nfse.vault.js";
import { createPrivateNfseTransport } from "./providers/private/private-nfse.http.js";
import { EnvVaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import { assertPrivateNfseDocumentBinding, isPrivateNfseProvider, privateNfseBinding } from "./providers/private/private-nfse.selection.js";
import { handlePrivateNfseWebhook } from "./providers/private/private-nfse.webhook.js";
import type { NfseWebhookRequest, PrivateNfseBinding } from "./providers/private/private-nfse.contract.js";
import { buildFiscalDailySummary, fiscalDailyWindow, type FiscalDailySummary } from "./fiscal-document-daily.js";
import { prismaCteTransportRouteWork, type CteTransportRouteAction, type CteTransportRouteWork } from "./cte-transport-route.repository.js";
import { confirmCteTransportRoute, CTE_TRANSPORT_PERMISSIONS, resolveLatestCteTransportRoute, sameMunicipality } from "./cte-transport-route.js";
import { ClosedCTeIssuer } from "./cte-issuer.port.js";
import { InMemoryCteCancelRepository, type CteDocument, type CteProcessDocument } from "./cte-cancel.repository.js";
import { PrismaCteCancelRepository } from "./cte-cancel-prisma.repository.js";
import { CteCancellationService, type CteCancelResult } from "./cte-cancel.service.js";
import { buildNfseProcessRead, buildNfseSummary } from "./nfse-read.service.js";
import { sniffMimeType } from "../evidence/content-sniff.js";
import type { VerifiedFileToSend } from "../evidence/serve-verified-file.js";
import type { ProcessPartyRoleRepository } from "../parties/process-party.repository.js";
import { RlsPrismaProcessPartyRoleRepository } from "../parties/process-party-prisma.repository.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../parties/process-party.service.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import {
  InMemoryFiscalDocumentRepository,
  isoBusinessDateUtc,
  type FiscalDocumentListPage,
  type FiscalDocumentListSort,
  type FiscalDocumentRepository,
} from "./fiscal-document.repository.js";
import { PrismaFiscalDocumentRepository } from "./fiscal-document-prisma.repository.js";
import { buildRecipientFromRole, parseCteCancelBody, parseCteIssueBody, parseCteTransportConfirmationBody, parseFiscalArchiveBody, parseFiscalCancelBody, parseNfseIssueBody, parseNfseIssuePreview } from "./fiscal-document.validators.js";
import {
  mostRecentRecipient, type NationalMunicipalityEvidence, type NfseIssueAttempt, type ScopedNfseIssue,
} from "./fiscal-nfse-issue.js";
import { InMemoryFiscalDocumentActionRepository, type FiscalDocumentActionRepository } from "./fiscal-document-action.repository.js";
import { PrismaFiscalDocumentActionRepository } from "./fiscal-document-action-prisma.repository.js";
import {
  dispatchNextPendingNfse,
  readProviderStamp,
  resolveStalledNfseDispatch,
  type NfseDispatchOptions,
  type NfseDispatchRunResult,
} from "./nfse-dispatch.jobs.js";
import { refreshNextFiscalDocument, type FiscalStatusJobOptions, type FiscalStatusJobResult } from "./fiscal-status.jobs.js";
import { resolveStalledNfseCancel, type FiscalCancelJobOptions, type FiscalCancelJobResult } from "./fiscal-cancel.jobs.js";
import { ClosedNfseIssuer, NfseDispatchClosedError, type AssertNfseChannelOpen, type NfseIssueRequest, type NfseIssuerPort, type NfseStatusResult, type NfseStatusTarget } from "./nfse-issuer.port.js";
import { renderNationalDanfsePdf } from "./providers/national/national-danfse.renderer.js";
import { isNationalCancellationEventId } from "./providers/national/national-nfse.cancel-evidence.js";
import { isNationalCancellationReason } from "./providers/national/national-nfse.cancel-envelope.js";
import { applyFiscalCancellationStatus } from "./providers/national/national-nfse.contract.js";
import {
  FISCAL_DOCUMENT_STATUSES,
  FiscalDocumentError,
  fiscalStatusTarget,
  PRINTABLE_FISCAL_DOCUMENT_STATUSES,
  readMunicipalServiceCode,
  stableNfseDispatchKey,
  type FiscalDocument,
  type FiscalDocumentProjection,
  type FiscalDocumentStatus,
} from "./fiscal-document.types.js";
import {
  AllowMemoryFiscalOrgAuthorizer,
  createDefaultFiscalService,
  createMemoryFiscalService,
  PrismaFiscalOrgAuthorizer,
  PrismaFiscalYardAuthorizer,
  selectFiscalIssuerSetting,
  type FiscalOrgAuthorizer,
  type FiscalService,
  type FiscalYardAuthorizer,
} from "./fiscal.service.js";
import { FiscalError, type FiscalActor, type FiscalTaxRule, type TenantFiscalSetting } from "./fiscal.types.js";

const MAX_FISCAL_PDF_BYTES = 10_485_760;
const MAX_SUMMARY_PROCESS_IDS = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNIFORM_READ_NOT_FOUND_REASONS: ReadonlySet<string> = new Set(["not_found", "yard_required"]);

function uniformReadNotFound(error: unknown): never {
  if (error instanceof FiscalDocumentError && UNIFORM_READ_NOT_FOUND_REASONS.has(error.reason)) {
    throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
  }
  throw error;
}

function processNotFound(): FiscalDocumentError {
  return new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
}

function printable(row: Pick<FiscalDocumentProjection, "status" | "externalId">): boolean {
  return (PRINTABLE_FISCAL_DOCUMENT_STATUSES as readonly string[]).includes(row.status) && !!row.externalId?.trim();
}

export type FiscalDocumentListItem = FiscalDocumentProjection & { readonly canOpen: boolean };

// A query da tela é um objeto de strings (query params do Express). Tudo inválido converge em 422
// `list_query_invalid` — a mutação M-04 tenta injetar um campo proibido e é rejeitada aqui/na allowlist,
// nunca transportada ao banco.
type ParsedFiscalDocumentListQuery = { page: number; pageSize: number; status?: FiscalDocumentStatus; yardId?: string; branchId?: string; profileId?: string; processId?: string; archived?: boolean; issuedFrom?: Date; issuedTo?: Date; q?: string; sort?: FiscalDocumentListSort };

function invalidListQuery(): FiscalDocumentError {
  return new FiscalDocumentError(422, "INVALID_QUERY", "list_query_invalid", "Invalid list query.");
}

function parseListIntegerParam(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  if (Array.isArray(value)) throw invalidListQuery();
  const text = String(value);
  if (!/^\d+$/.test(text)) throw invalidListQuery();
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw invalidListQuery();
  return parsed;
}

function parseOptionalListStatus(value: unknown): FiscalDocumentStatus | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !(FISCAL_DOCUMENT_STATUSES as readonly string[]).includes(value)) throw invalidListQuery();
  return value as FiscalDocumentStatus;
}

function parseOptionalListUuid(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !UUID.test(value)) throw invalidListQuery();
  return value;
}

// B-NFSE-TELA F5 — `archived=true` mostra só as arquivadas; ausente, as arquivadas ficam fora. Qualquer outro valor: 422.
function parseOptionalListArchived(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value !== "true") throw invalidListQuery();
  return true;
}

function parseFiscalDocumentListQuery(rawQuery: unknown): ParsedFiscalDocumentListQuery {
  const raw = (rawQuery ?? {}) as Record<string, unknown>;
  if (raw.q !== undefined && (typeof raw.q !== "string" || raw.q.length > 100)) throw invalidListQuery();
  if (raw.sort !== undefined && (typeof raw.sort !== "string" || !/^(issued_at|number|amount_cents|status):(asc|desc)$/.test(raw.sort))) throw invalidListQuery();
  const q = typeof raw.q === "string" ? raw.q.trim() : "";
  const sort = raw.sort as FiscalDocumentListSort | undefined;
  if ((raw.yard_id !== undefined && raw.yardId !== undefined) ||
      (raw.page_size !== undefined && raw.pageSize !== undefined)) throw invalidListQuery();
  const status = parseOptionalListStatus(raw.status);
  const yardId = parseOptionalListUuid(raw.yard_id ?? raw.yardId);
  const branchId = parseOptionalListUuid(raw.branch_id);
  const profileId = parseOptionalListUuid(raw.jurisdiction_profile_id);
  const processId = parseOptionalListUuid(raw.processId);
  const archived = parseOptionalListArchived(raw.archived);
  const from = raw.issued_from;
  const to = raw.issued_to;
  if ((from === undefined) !== (to === undefined)) throw invalidListQuery();
  let issuedFrom: Date | undefined;
  let issuedTo: Date | undefined;
  if (from !== undefined || to !== undefined) {
    if (typeof from !== "string" || typeof to !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(from) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(to)) throw invalidListQuery();
    issuedFrom = new Date(from);
    issuedTo = new Date(to);
    const canonical = (value: string) => value.replace(/(?:\.(\d{1,3}))?Z$/, (_, fraction: string | undefined) => `.${(fraction ?? "").padEnd(3, "0")}Z`);
    if (!Number.isFinite(issuedFrom.getTime()) || !Number.isFinite(issuedTo.getTime()) ||
      issuedFrom.toISOString() !== canonical(from) || issuedTo.toISOString() !== canonical(to) || issuedFrom > issuedTo) throw invalidListQuery();
  }
  return {
    page: parseListIntegerParam(raw.page, 1, 1, Number.MAX_SAFE_INTEGER),
    pageSize: parseListIntegerParam(raw.page_size ?? raw.pageSize, 12, 1, 100),
    ...(q ? { q } : {}),
    ...(sort ? { sort } : {}),
    ...(status ? { status } : {}),
    ...(yardId ? { yardId } : {}),
    ...(branchId ? { branchId } : {}),
    ...(profileId ? { profileId } : {}),
    ...(processId ? { processId } : {}),
    ...(archived ? { archived } : {}),
    ...(issuedFrom && issuedTo ? { issuedFrom, issuedTo } : {}),
  };
}

export type NfseIssueTarget = {
  readonly processId: string;
  readonly chargeId: string;
};

export type IssueNfseResult = {
  readonly document: FiscalDocument;
  readonly replayed: boolean;
};

function fiscalDocumentNotFound(): FiscalDocumentError {
  return new FiscalDocumentError(404, "NOT_FOUND", "not_found", "Impound process was not found.");
}

// Memória = dev/teste: o escopo persistido (user_access_scopes) não existe; quem decide é o modo Prisma com o
// autorizador real (PrismaFiscalYardAuthorizer, fail-closed).
export class AllowMemoryFiscalYardAuthorizer implements FiscalYardAuthorizer {
  async assertAccess(): Promise<void> {}

  async resolveAccessScope(): Promise<EffectiveUserAccessScope> {
    return { organizationWide: true, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set() };
  }
}

export class FiscalPersonalYardScope {
  constructor(private readonly scopes: UserAccessScopeReader) {}

  async canActInYard(actor: FiscalActor, yardId: string): Promise<boolean> {
    return canAccessScopedResource(await resolveActorAccessScope(this.scopes, actor), { yardId });
  }
}

type FiscalActionYardScope = Pick<FiscalPersonalYardScope, "canActInYard">;

export class FiscalDocumentService {
  constructor(
    private readonly documents: FiscalDocumentRepository,
    private readonly fiscal: FiscalService,
    private readonly partyRoles: ProcessPartyRoleRepository,
    private readonly yardAuthorizer: FiscalYardAuthorizer,
    private readonly issuer: NfseIssuerPort = new ClosedNfseIssuer(),
    private readonly actions: FiscalDocumentActionRepository = new InMemoryFiscalDocumentActionRepository(documents as InMemoryFiscalDocumentRepository),
    private readonly personalYardScope: FiscalActionYardScope = {
      canActInYard: async (actor, yardId) => {
        try { await yardAuthorizer.assertAccess(actor, yardId); return true; } catch { return false; }
      },
    },
    private readonly orgAuthorizer: FiscalOrgAuthorizer = new AllowMemoryFiscalOrgAuthorizer(),
    private readonly cteCancellation?: CteCancellationService,
    private readonly nationalMunicipality?: NationalMunicipalityEvidence | null,
    private readonly cteTransport?: CteTransportRouteWork,
  ) {}

  async read(actor: FiscalActor, documentId: string): Promise<FiscalDocument> {
    return this.loadDocumentInScope(actor, documentId, "read");
  }

  async readCapabilities(actor: FiscalActor, document: FiscalDocument): Promise<{
    readonly canRefresh: boolean;
    readonly canCancel: boolean;
    readonly canArchive: boolean;
  }> {
    const inPersonalYard = !!document.yardId && await this.personalYardScope.canActInYard(actor, document.yardId);
    return {
      canRefresh: inPersonalYard && actor.permissions.includes("fiscal_documents:refresh") &&
        !document.archivedAt && document.status !== "REJECTED" && document.status !== "CANCELLED" &&
        hasExternalDispatch(document) && !dispatchInFlight(document.dispatchState),
      canCancel: inPersonalYard && actor.permissions.includes("fiscal_documents:cancel") &&
        !document.archivedAt && document.status === "CONFIRMED" && hasExternalDispatch(document),
      canArchive: inPersonalYard && actor.permissions.includes("fiscal_documents:archive_rejected") &&
        !document.archivedAt && document.status === "REJECTED",
    };
  }

  async listFiscalDocuments(actor: FiscalActor, rawQuery: unknown): Promise<FiscalDocumentListPage> {
    const query = parseFiscalDocumentListQuery(rawQuery);
    const scope = await this.yardAuthorizer.resolveAccessScope(actor);
    const scopeYardIds = scope.organizationWide ? null : [...scope.yardIds];
    return this.documents.listPaginated(actor.tenantId, { ...query, searchPersonalName: actor.permissions.includes("parties:read_personal"), scopeYardIds, now: new Date() });
  }

  async reportFiscalDocuments(actor: FiscalActor, rawQuery: unknown): Promise<FiscalDocumentListPage & {
    readonly selectedYardId?: string;
  }> {
    const query = parseFiscalDocumentListQuery(rawQuery);
    const scope = await this.yardAuthorizer.resolveAccessScope(actor);
    const result = await this.documents.listPaginated(actor.tenantId, {
      ...query, searchPersonalName: actor.permissions.includes("parties:read_personal"), page: 1, pageSize: 100, scopeYardIds: scope.organizationWide ? null : [...scope.yardIds], now: new Date(),
    });
    if (result.pagination.totalItems > 100) {
      throw new FiscalDocumentError(422, "REPORT_LIMIT_EXCEEDED", "report_limit_exceeded", "Fiscal report exceeds the 100 document limit.");
    }
    const requestedYardId = query.yardId?.toLowerCase();
    const selectedYardId = requestedYardId && (scope.organizationWide || scope.yardIds.has(requestedYardId))
      ? requestedYardId
      : undefined;
    return { ...result, selectedYardId };
  }

  /** As notas da lista por dia de emissão. Mesmo recorte e filtros; só o período tem padrão e teto próprios. */
  async dailyFiscalDocuments(actor: FiscalActor, rawQuery: unknown): Promise<FiscalDailySummary> {
    const query = parseFiscalDocumentListQuery(rawQuery);
    const now = new Date();
    const window = fiscalDailyWindow(query, now);
    if (!window) throw new FiscalDocumentError(422, "LIST_QUERY_INVALID", "daily_period_too_long", "Daily summary accepts at most 92 days.");
    const scope = await this.yardAuthorizer.resolveAccessScope(actor);
    const totals = await this.documents.listDailyTotals(actor.tenantId, {
      ...query, issuedFrom: window.issuedFrom, issuedTo: window.issuedTo,
      searchPersonalName: actor.permissions.includes("parties:read_personal"), scopeYardIds: scope.organizationWide ? null : [...scope.yardIds], now,
    });
    return buildFiscalDailySummary(window, totals);
  }

  async cancel(actor: FiscalActor, documentId: string, body: unknown): Promise<{ document: FiscalDocument; replayed: boolean } | CteCancelResult> {
    const document = await this.documents.findById(actor.tenantId, documentId);
    if (!document) {
      const cancellation = this.cteCancellation;
      if (!cancellation || !UUID.test(documentId)) throw fiscalDocumentNotFound();
      const cte = await cancellation.repository.findById(actor.tenantId, documentId);
      if (!cte) throw fiscalDocumentNotFound();
      return this.cancelCte(actor, cte, body, cancellation);
    }
    await this.assertDocumentActionScope(actor, document);
    const parsed = parseFiscalCancelBody(body);
    const national = document.providerCode === "NATIONAL";
    if (national && !isNationalCancellationReason(parsed.reason)) {
      throw new FiscalDocumentError(422, "INVALID_FISCAL_ACTION", "national_cancel_reason_invalid",
        "National NFS-e requires a cancellation reason of 15 to 255 characters on one line.");
    }
    if (!hasExternalDispatch(document)) {
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_NOT_EXTERNAL", "fiscal_document_not_external", "This fiscal document has no external dispatch.");
    }
    const intent = await this.actions.reserveAction({ tenantId: actor.tenantId, actorId: actor.userId,
      documentId, clientActionId: parsed.clientActionId, action: "cancel", reason: parsed.reason,
      now: new Date(), leaseMs: 30_000 });
    if (intent.replayed) return { document: intent.document, replayed: true };
    let externalContacted = false;
    try {
      const context = await this.resolveProviderIssuerContext(actor.tenantId, intent.document);
      if (!this.issuer.cancel) throw new NfseDispatchClosedError();
      externalContacted = !national;
      const outcome = await this.issuer.cancel({ issuer: context,
        target: fiscalStatusTarget(intent.document),
        stableKey: intent.action.stableKey!, reason: intent.action.reason!,
        ...(national && { onConnected: () => { externalContacted = true; } }),
      });
      if (!externalContacted) throw new NfseDispatchClosedError();
      const updated = await this.actions.completeAction({ tenantId: actor.tenantId, actionId: intent.action.id,
        generation: intent.action.generation, outcome: outcome.kind,
        code: outcome.kind === "rejected" ? outcome.code : undefined,
        providerEventId: outcome.kind === "accepted" ? outcome.providerEventId : undefined, now: new Date() });
      return { document: updated ?? (await this.documents.findById(actor.tenantId, documentId)) ?? intent.document, replayed: false };
    } catch (error) {
      if (national ? !externalContacted : error instanceof NfseDispatchClosedError) {
        await this.actions.undoClosedIntent(actor.tenantId, intent.action.id, intent.action.generation);
        throw new FiscalDocumentError(503, "FISCAL_ISSUER_CLOSED", "nfse_dispatch_closed", "The fiscal issuer is not available.");
      }
      if (!externalContacted) {
        await this.actions.undoClosedIntent(actor.tenantId, intent.action.id, intent.action.generation);
        throw error;
      }
      // A porta pode ter aceitado o pedido antes de falhar; conservar o intento para lookup pela chave estável.
      await this.actions.completeAction({ tenantId: actor.tenantId, actionId: intent.action.id,
        generation: intent.action.generation, outcome: "unknown", now: new Date() });
      return { document: (await this.documents.findById(actor.tenantId, documentId)) ?? intent.document, replayed: false };
    }
  }

  private async cancelCte(actor: FiscalActor, cte: CteDocument, body: unknown, cancellation: CteCancellationService): Promise<CteCancelResult> {
    if (!(await this.personalYardScope.canActInYard(actor, cte.yard_id))) throw fiscalDocumentNotFound(); // CTE_CANCEL_YARD
    const { clientActionId, reason } = parseCteCancelBody(body);
    return cancellation.cancel({
      tenant_id: actor.tenantId, document_id: cte.id, actor_id: actor.userId, client_action_id: clientActionId, reason,
    });
  }

  async resolveStalledCteCancel(tenantId: string, now = new Date(), limit = 20): Promise<{ processed: number; pending: number }> {
    return this.cteCancellation?.reconcile(tenantId, now, limit) ?? { processed: 0, pending: 0 };
  }

  async archiveRejected(actor: FiscalActor, documentId: string, body: unknown): Promise<{ document: FiscalDocument; replayed: boolean }> {
    await this.loadDocumentInScope(actor, documentId, "action");
    const parsed = parseFiscalArchiveBody(body);
    const result = await this.actions.reserveAction({ tenantId: actor.tenantId, actorId: actor.userId,
      documentId, clientActionId: parsed.clientActionId, action: "archive", reason: null,
      now: new Date(), leaseMs: 0 });
    return { document: result.document, replayed: result.replayed };
  }

  resolveStalledCancel(tenantId: string, options: FiscalCancelJobOptions = {}): Promise<FiscalCancelJobResult> {
    return resolveStalledNfseCancel(tenantId, { actions: this.actions, fiscal: this.fiscal, issuer: this.issuer, documents: this.documents }, options);
  }

  async reconcileNextNationalCancel(tenantId: string): Promise<FiscalCancelJobResult> {
    // A porta padrão lança em lookupCancel. Com ela fechada, não devemos tocar no lease.
    if (this.issuer instanceof ClosedNfseIssuer || !this.issuer.lookupCancel) return { outcome: "idle" };
    return this.resolveStalledCancel(tenantId, { providerCode: "NATIONAL" });
  }

  async refresh(actor: FiscalActor, documentId: string): Promise<FiscalDocument> {
    const document = await this.loadDocumentInScope(actor, documentId, "action");
    if (document.archivedAt || document.status === "REJECTED" || document.status === "CANCELLED") {
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_INVALID_STATE", "refresh_invalid_state", "This fiscal document cannot be refreshed.");
    }
    if (!hasExternalDispatch(document)) {
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_NOT_EXTERNAL", "fiscal_document_not_external", "This fiscal document has no external dispatch.");
    }
    if (dispatchInFlight(document.dispatchState)) {
      throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "dispatch_in_flight", "Fiscal document dispatch is in progress.");
    }
    const claimed = await this.documents.claimRefresh(actor.tenantId, document.id, new Date(), 30_000);
    if (!claimed) throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "refresh_in_progress", "Fiscal document refresh is in progress.");
    return this.refreshClaimed(actor.tenantId, claimed, actor.userId);
  }

  refreshNextDue(tenantId: string, options: FiscalStatusJobOptions = {}): Promise<FiscalStatusJobResult> {
    return refreshNextFiscalDocument(tenantId, {
      repository: this.documents,
      refreshClaimed: (claimed) => this.refreshClaimed(tenantId, claimed, null, options.assertChannelOpen),
    }, options);
  }

  /** Chamador interno resolve a conexão pela rota opaca antes de fornecer a seleção. */
  async receivePrivateWebhook(selection: PrivateNfseBinding, input: NfseWebhookRequest) {
    if (!this.issuer.verifyWebhook) return "unauthorized" as const;
    return handlePrivateNfseWebhook(selection, input, {
      verify: (request) => this.issuer.verifyWebhook!(request),
      find: (tenantId, id) => this.documents.findById(tenantId, id),
      claim: (tenantId, id) => this.documents.claimRefresh(tenantId, id, new Date(), 30_000),
      refresh: async (tenantId, document) => { await this.refreshClaimed(tenantId, document, null); },
    });
  }

  async refreshClaimed(tenantId: string, claimed: FiscalDocument, actorId: string | null, assertChannelOpen?: AssertNfseChannelOpen): Promise<FiscalDocument> {
    const generation = claimed.refreshGeneration!;
    try {
      const context = await this.resolveProviderIssuerContext(tenantId, claimed);
      const national = claimed.providerCode === "NATIONAL";
      const target: NfseStatusTarget = fiscalStatusTarget(claimed);
      if (!this.issuer.queryStatus) throw new NfseDispatchClosedError();
      if (assertChannelOpen) await assertChannelOpen();
      const providerStatus = await this.issuer.queryStatus(national ? { ...context, tenantId } : context, target, assertChannelOpen);
      const now = new Date();
      const next = this.applyIssuerStatus(claimed, providerStatus, now);
      const changed = next.status !== claimed.status || next.failureCode !== claimed.failureCode || next.cancelFailureCode !== claimed.cancelFailureCode;
      const stored = await this.documents.finishRefresh(tenantId, claimed.id, generation, next, changed ? {
        action: "refresh", actorId, fromStatus: claimed.status, toStatus: next.status,
        reasonCode: providerStatus.kind,
        providerReference: providerStatus.kind === "cancelled" && national
          ? providerStatus.providerEventId ?? null : claimed.externalId ?? null,
        occurredAt: now,
      } : null);
      if (!stored) throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "refresh_superseded", "Fiscal document refresh was superseded.");
      return stored;
    } catch (error) {
      await this.documents.releaseRefresh(tenantId, claimed.id, generation);
      if (error instanceof NfseDispatchClosedError) {
        throw new FiscalDocumentError(503, "FISCAL_ISSUER_CLOSED", "nfse_dispatch_closed", "The fiscal issuer is not available.");
      }
      throw error;
    }
  }

  private applyIssuerStatus(document: FiscalDocument, providerStatus: NfseStatusResult, now: Date): FiscalDocument {
    if (document.providerCode === "NATIONAL") {
      if (providerStatus.kind === "cancelled" &&
          isNationalCancellationEventId(document.accessKey, providerStatus.providerEventId)) {
        if (document.status === "CONFIRMED") return { ...document, status: "CANCELLED", cancelledAt: now, updatedAt: now };
        return applyFiscalCancellationStatus(document, providerStatus, now);
      }
      if (providerStatus.kind === "cancel_refused") {
        return applyFiscalCancellationStatus(document, providerStatus, now);
      }
      // A consulta da nota sozinha não conclui o cancelamento, nem substitui a confirmação atômica da DPS.
      return document;
    }
    if (document.status === "CONFIRMED" && providerStatus.kind !== "cancelled") {
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_INVALID_STATE", "refresh_invalid_state", "A confirmed fiscal document can only be refreshed to cancelled.");
    }
    if (document.status === "CANCELLING") {
      // A confirmação descreve a nota. Só a confirmação explícita do cancelamento libera o encargo.
      if (providerStatus.kind === "confirmed") return document;
      return applyFiscalCancellationStatus(document, providerStatus, now);
    }
    switch (providerStatus.kind) {
      case "processing": return keepCurrentFiscalStatus(document);
      case "confirmed": return confirmFiscalStatus(document, providerStatus, now);
      case "rejected": return { ...document, status: "REJECTED", rejectionMessage: providerStatus.message, failureCode: providerStatus.code ?? "provider_rejected", updatedAt: now };
      case "cancelled": return { ...document, status: "CANCELLED", cancelledAt: now, updatedAt: now };
      case "cancel_refused": return { ...document, status: "UNKNOWN", failureCode: providerStatus.code, updatedAt: now };
      case "other": return { ...document, status: "UNKNOWN", failureCode: providerStatus.text, updatedAt: now };
    }
  }

  private async loadDocumentInScope(actor: FiscalActor, documentId: string, scope: "read" | "action"): Promise<FiscalDocument> {
    const document = await this.documents.findById(actor.tenantId, documentId);
    if (!document) throw fiscalDocumentNotFound();
    if (scope === "read") await this.assertYardScope(actor, document.yardId, fiscalDocumentNotFound);
    if (scope === "action") await this.assertDocumentActionScope(actor, document);
    return document;
  }

  private async assertDocumentActionScope(actor: FiscalActor, document: FiscalDocument): Promise<void> {
    if (!document.yardId || !(await this.personalYardScope.canActInYard(actor, document.yardId))) {
      throw fiscalDocumentNotFound();
    }
  }

  async issue(actor: FiscalActor, target: NfseIssueTarget, body: unknown): Promise<IssueNfseResult> {
    const input = this.scopedIssue(actor, target, parseNfseIssueBody(body));
    const result = await this.documents.executeIssue(input, true);
    if (!result) throw new Error("NFS-e reservation did not return a document.");
    return result;
  }

  async issueEligibility(actor: FiscalActor, target: NfseIssueTarget, query: Record<string, unknown>) {
    const attempt = parseNfseIssuePreview(query);
    const input = this.scopedIssue(actor, target, attempt);
    let currentYard: string | undefined;
    const scoped: ScopedNfseIssue = {
      ...input,
      assertYard: async (yardId) => {
        await input.assertYard(yardId);
        currentYard ??= yardId ?? undefined;
      },
    };
    const canManageSelectedYard = async () => {
      if (!currentYard || !actor.permissions.includes("fiscal_config:manage")) return false;
      try { return await this.personalYardScope.canActInYard(actor, currentYard); } catch { return false; }
    };
    try {
      const result = await this.documents.executeIssue(scoped, false);
      const canManage = await canManageSelectedYard();
      return result
        ? { status: "reserved" as const, document: result.document, canManageSelectedYard: canManage }
        : { status: "ready" as const, canManageSelectedYard: canManage };
    } catch (error) {
      if (!(error instanceof FiscalDocumentError) || error.reason !== "fiscal_charge_service_required") throw error;
      return { status: "pending" as const, error, canManageSelectedYard: await canManageSelectedYard() };
    }
  }

  private scopedIssue(actor: FiscalActor, target: NfseIssueTarget, attempt?: NfseIssueAttempt): ScopedNfseIssue {
    return {
      actor,
      ...target,
      attempt,
      assertYard: (yardId) => this.assertYardScope(actor, yardId, processNotFound),
      nationalMunicipality: this.nationalMunicipality,
      isPrivateProviderReady: async (setting) => {
        if (!this.issuer.assertReady) return false;
        const binding = privateNfseBinding(setting, actor.tenantId);
        if (!binding) return false;
        try { await this.issuer.assertReady(binding); return true; } catch { return false; }
      },
      ...this.nfseIssueReaders(actor, target.processId),
    };
  }

  private nfseIssueReaders(actor: FiscalActor, processId: string): Pick<ScopedNfseIssue, "findRecipient" | "resolveSettings"> {
    return {
      findRecipient: async (role) => mostRecentRecipient(await this.partyRoles.findActiveByRole(actor.tenantId, processId, role)),
      resolveSettings: async (yardId, now, inTransaction) => {
        const configuration = inTransaction ?? await this.fiscal.list(actor);
        const businessDate = isoBusinessDateUtc(now);
        const taxRule = resolveTaxRule(configuration.taxRules, yardId, businessDate);
        const issuerSetting = this.assertActiveIssuer(selectFiscalIssuerSetting(configuration.issuerSettings), businessDate);
        return { taxRule, issuerSetting };
      },
    };
  }

  async status(actor: FiscalActor, target: NfseIssueTarget): Promise<FiscalDocument> {
    const context = await this.documents.loadProcessContext(actor.tenantId, target.processId);
    if (!context) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
    }
    await this.assertYardScope(actor, context.yardId, processNotFound);
    const document = await this.documents.findByCharge(actor.tenantId, target.processId, target.chargeId);
    if (!document) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "document_not_found", "No NFS-e document exists for this charge.");
    }
    return document;
  }

  // Impressão (M07-06) resolve o documento do encargo para impressão: a nota viva (findByCharge) quando
  // existe, senão a terminal mais recente (REJECTED/CANCELLED) do histórico — a viva deixou de cobrir os
  // estados terminais desde a 04a (§2.4). A checagem de imprimível fica no fetchPdf: existente mas não
  // imprimível (DRAFT/PROCESSING/UNKNOWN/REJECTED) ⇒ 409; inexistente ⇒ 404.
  private async loadDocumentForPrint(actor: FiscalActor, target: NfseIssueTarget): Promise<FiscalDocument> {
    const context = await this.documents.loadProcessContext(actor.tenantId, target.processId);
    if (!context) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
    }
    await this.assertYardScope(actor, context.yardId, processNotFound);
    const live = await this.documents.findByCharge(actor.tenantId, target.processId, target.chargeId);
    if (live) return live;
    const terminal = await this.documents.findLatestTerminalByCharge(actor.tenantId, target.processId, target.chargeId);
    if (!terminal) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "document_not_found", "No NFS-e document exists for this charge.");
    }
    return terminal;
  }

  async fetchPdf(actor: FiscalActor, target: NfseIssueTarget): Promise<{ document: FiscalDocument; file: VerifiedFileToSend }> {
    if (!UUID.test(target.processId) || !UUID.test(target.chargeId)) throw processNotFound();
    const document = await this.loadDocumentForPrint(actor, target).catch(uniformReadNotFound);
    return this.renderDocumentPdf(actor, document);
  }

  async fetchPdfById(actor: FiscalActor, documentId: string): Promise<{ document: FiscalDocument; file: VerifiedFileToSend }> {
    if (!UUID.test(documentId)) throw fiscalDocumentNotFound();
    const document = await this.loadDocumentInScope(actor, documentId, "read").catch(uniformReadNotFound);
    return this.renderDocumentPdf(actor, document);
  }

  private async renderDocumentPdf(actor: FiscalActor, document: FiscalDocument): Promise<{ document: FiscalDocument; file: VerifiedFileToSend }> {
    if (!(PRINTABLE_FISCAL_DOCUMENT_STATUSES as readonly string[]).includes(document.status)) {
      throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "document_not_printable", "The fiscal document is not printable.");
    }
    let bytes: Uint8Array | undefined;
    let printedDocument = document;
    if (document.providerCode === "NATIONAL") {
      try {
        const source = await this.documents.readNationalDanfseSource(document);
        if (source) {
          bytes = renderNationalDanfsePdf(source);
          printedDocument = { ...document, status: source.status };
        }
      } catch {
        throw pdfIssuerUnavailable();
      }
    } else {
      const externalId = document.externalId?.trim() ?? "";
      if (externalId.length === 0) {
        throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "document_not_available", "The fiscal document has no issuer reference.");
      }
      try {
        const providerStamp = await readProviderStamp(this.documents, document);
        const providerSelection = isPrivateNfseProvider(document.providerCode)
          ? (await this.resolveProviderIssuerContext(actor.tenantId, document)).providerSelection : undefined;
        bytes = (await this.issuer.fetchPdf({
          ...(providerStamp ? { providerStamp } : {}),
          ...(providerSelection ? { providerSelection } : {}),
          tenantId: actor.tenantId, externalId, issuerSettingId: document.issuerSettingId, yardId: document.yardId,
        })).bytes;
      } catch (error) {
        if (error instanceof NfseDispatchClosedError) throw pdfIssuerClosed();
        throw pdfIssuerUnavailable();
      }
    }
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_FISCAL_PDF_BYTES || sniffMimeType(bytes) !== "application/pdf") {
      throw pdfIssuerUnavailable();
    }
    return { document: printedDocument, file: { body: Buffer.from(bytes), fileName: `nfse-${document.id}.pdf`, sizeBytes: bytes.byteLength } };
  }

  private async listReadableCtes(actor: FiscalActor, processId: string, currentYardId: string) {
    if (!this.cteCancellation) return [];
    const rows = await this.cteCancellation.repository.listForProcess(actor.tenantId, processId, currentYardId);
    if (rows.length === 0) return [];

    // A transferência altera o pátio do processo, mas preserva o pátio fiscal de cada CT-e.
    const documentYardIds = [...new Set(rows.map((row) => row.yardId))];
    if (this.yardAuthorizer.accessibleYardIds) {
      const allowed = await this.yardAuthorizer.accessibleYardIds(actor, documentYardIds).catch(uniformReadNotFound);
      return rows.filter((row) => allowed.has(row.yardId));
    }

    const allowed = new Set(await Promise.all(documentYardIds.map((yardId) =>
      this.assertYardScope(actor, yardId, processNotFound).then(() => yardId, () => null),
    )));
    return rows.filter((row) => allowed.has(row.yardId));
  }

  private withCteTransport<T>(actor: FiscalActor, processId: string, write: boolean, action: CteTransportRouteAction<T>) {
    if (!CTE_TRANSPORT_PERMISSIONS.every((permission) => actor.permissions.includes(permission))) {
      throw new FiscalDocumentError(403, "FORBIDDEN", "permission_required", "Seu perfil não pode confirmar o trajeto.");
    }
    if (!UUID.test(processId)) throw processNotFound();
    if (!this.cteTransport) {
      throw new FiscalDocumentError(503, "CTE_TRANSPORT_UNAVAILABLE", "cte_transport_unavailable", "A confirmação do trajeto está indisponível.");
    }
    return this.cteTransport({ tenantId: actor.tenantId, processId }, actor.userId, write, action);
  }

  async issueCte(actor: FiscalActor, processId: string, body: unknown): Promise<never> {
    const scope = { tenantId: actor.tenantId, processId };
    const input = await this.withCteTransport(actor, processId, false, async (repository) => {
      const parsed = parseCteIssueBody(body);
      const { expectedVersion } = parseCteTransportConfirmationBody({
        ...parsed, expectedVersion: (body as Record<string, unknown>).confirmationVersion,
      });
      const { route, documentType } = await resolveLatestCteTransportRoute(repository, scope, String(expectedVersion));
      if (!sameMunicipality(route.origin, parsed.origin) || !sameMunicipality(route.destination, parsed.destination)) {
        throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "cte_route_confirmation_mismatch",
          "Confira o trajeto vigente antes de solicitar a emissão.");
      }
      if (documentType !== "CTE") {
        throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "cte_route_requires_nfse",
          "O transporte no mesmo município segue a emissão de NFS-e.");
      }
      return parsed;
    });

    const role = mostRecentRecipient(await this.partyRoles.findActiveByRole(actor.tenantId, processId, input.recipientRole));
    if (!role) {
      throw new FiscalDocumentError(422, "FISCAL_RECIPIENT_MISSING", "recipient_missing", "Cadastre o tomador na ficha do processo.");
    }
    buildRecipientFromRole(role, input);
    throw new FiscalDocumentError(503, "CTE_DISPATCH_CLOSED", "cte_dispatch_closed", "A emissão de CT-e está indisponível.");
  }

  async readCteTransport(actor: FiscalActor, processId: string) {
    return this.withCteTransport(actor, processId, false, async (repository) => {
      const current = await repository.findLatest({ tenantId: actor.tenantId, processId });
      return current && { version: current.version, origin: current.origin, destination: current.destination };
    });
  }

  async confirmCteTransport(actor: FiscalActor, processId: string, body: unknown) {
    return this.withCteTransport(actor, processId, true, async (repository) => {
      const { expectedVersion, origin, destination } = parseCteTransportConfirmationBody(body);
      const { route, documentType } = await confirmCteTransportRoute(repository, {
        tenantId: actor.tenantId, processId, confirmedByUserId: actor.userId, confirmedAt: new Date(),
        origin, destination,
      }, expectedVersion);
      return { version: Number(route.confirmationVersion), origin: route.origin, destination: route.destination, documentType };
    });
  }

  async listCteForProcess(actor: FiscalActor, processId: string) {
    if (!UUID.test(processId)) throw processNotFound();
    const process = await this.documents.loadProcessContext(actor.tenantId, processId);
    if (!process?.yardId) throw processNotFound();
    const yardId = process.yardId;
    await this.assertYardScope(actor, yardId, processNotFound);
    const rows = await this.listReadableCtes(actor, processId, yardId);
    const canCancel = actor.permissions.includes("fiscal_documents:cancel");
    return Promise.all(rows.map(async ({ id, documentType, number, status, issuedAt, details, yardId: documentYardId }) => ({
      id, documentType, number, status, issuedAt, details,
      canCancel: canCancel && status === "CONFIRMED"
        && await this.personalYardScope.canActInYard(actor, documentYardId),
    })));
  }

  async listForProcess(actor: FiscalActor, processId: string): Promise<readonly (FiscalDocumentListItem | CteProcessDocument)[]> {
    if (!UUID.test(processId)) throw processNotFound();
    const listContext = await this.documents.loadProcessContext(actor.tenantId, processId);
    if (!listContext) throw processNotFound();
    await this.assertYardScope(actor, listContext.yardId, processNotFound).catch(uniformReadNotFound);
    const rows = await this.documents.listByProcessIds(actor.tenantId, [processId]);
    const currentYardId = rows[0]?.currentYardId;
    if (rows.length > 0 && currentYardId !== listContext.yardId) {
      await this.assertYardScope(actor, currentYardId, processNotFound).catch(uniformReadNotFound);
    }
    const nfse = rows.map((row) => ({ ...row, canOpen: printable(row) }));
    const yardId = rows.length > 0 ? currentYardId : listContext.yardId;
    if (!yardId) return nfse;
    const ctes = await this.listReadableCtes(actor, processId, yardId);
    return [...nfse, ...ctes.map(({ id, documentType, number, status, issuedAt, chargeId, canOpen }) => ({
      id, documentType, number, status, issuedAt, chargeId, canOpen,
    }))];
  }

  async summarizeForProcesses(actor: FiscalActor, rawProcessIds: readonly string[]) {
    if (rawProcessIds.length > MAX_SUMMARY_PROCESS_IDS) {
      throw new FiscalDocumentError(400, "VALIDATION_ERROR", "process_ids_invalid", "processIds must contain 1 to 100 UUIDs.");
    }
    if (rawProcessIds.length === 0 || rawProcessIds.some((id) => !UUID.test(id))) {
      throw new FiscalDocumentError(400, "VALIDATION_ERROR", "process_ids_invalid", "processIds must contain 1 to 100 UUIDs.");
    }
    const ids = [...new Set(rawProcessIds)];
    const rows = await this.documents.listByProcessIds(actor.tenantId, ids);
    const allowedYardIds = new Set<string>();
    const checkedYardIds = new Set<string>();
    for (const row of rows) {
      if (!row.currentYardId || checkedYardIds.has(row.currentYardId)) continue;
      checkedYardIds.add(row.currentYardId);
      try {
        await this.yardAuthorizer.assertAccess(actor, row.currentYardId);
        allowedYardIds.add(row.currentYardId);
      } catch (error) {
        if (!(error instanceof FiscalError && error.reason === "yard_scope_forbidden")) throw error;
      }
    }
    const grouped = new Map<string, { processId: string; documentTypes: string[]; canOpen: boolean }>();
    for (const row of rows) {
      if (!row.currentYardId) continue;
      if (!allowedYardIds.has(row.currentYardId)) continue;
      const item = grouped.get(row.processId) ?? { processId: row.processId, documentTypes: [], canOpen: false };
      if (!item.documentTypes.includes(row.documentType)) item.documentTypes.push(row.documentType);
      item.canOpen ||= printable(row);
      grouped.set(row.processId, item);
    }
    return [...grouped.values()].sort((left, right) => left.processId.localeCompare(right.processId));
  }

  dispatchNextPending(tenantId: string, options?: NfseDispatchOptions): Promise<NfseDispatchRunResult> {
    return dispatchNextPendingNfse(tenantId, this.dispatchDependencies(), options);
  }

  resolveStalledDispatch(tenantId: string, options?: NfseDispatchOptions): Promise<NfseDispatchRunResult> {
    return resolveStalledNfseDispatch(tenantId, this.dispatchDependencies(), options);
  }

  async buildIssueRequest(tenantId: string, document: FiscalDocument): Promise<NfseIssueRequest> {
    if (document.tenantId !== tenantId) throw new NfseDispatchClosedError();
    // Despacho e reserva exigem o mesmo predicado: ACTIVE + vigente + referência de credencial,
    // antes de markSent e de qualquer chamada externa (422 issuer_setting_not_active).
    const { chargeKind: _chargeKind, chargeServiceCatalogId: _chargeServiceCatalogId, ...serviceSnapshot } = document.serviceSnapshot;
    const municipalServiceCode = readMunicipalServiceCode(serviceSnapshot);
    if (!municipalServiceCode) {
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "municipal_service_code_required",
        "O retrato fiscal não contém código municipal para despacho.");
    }
    const setting = await this.fiscal.resolveDocumentIssuer(tenantId, document.issuerSettingId, true);
    if (isPrivateNfseProvider(document.providerCode)) assertPrivateNfseDocumentBinding(document, setting.providerSelection);
    return {
      ...(setting.providerSelection ? { providerSelection: setting.providerSelection } : {}),
      stableKey: stableNfseDispatchKey(document.id),
      issuer: {
        document: setting.document,
        municipalityCode: setting.municipalityCode,
        credentialSecretRef: setting.credentialSecretRef,
      },
      recipient: document.recipientSnapshot,
      service: { ...serviceSnapshot, municipalServiceCode },
    };
  }

  private async resolveProviderIssuerContext(tenantId: string, document: FiscalDocument) {
    const context = await this.fiscal.resolveDocumentIssuer(tenantId, document.issuerSettingId);
    if (isPrivateNfseProvider(document.providerCode)) {
      assertPrivateNfseDocumentBinding(document, context.providerSelection);
      return { ...context, tenantId };
    }
    if (document.providerCode === "NATIONAL") return { ...context, tenantId };
    const providerStamp = await readProviderStamp(this.documents, document);
    return providerStamp ? { ...context, providerStamp } : context;
  }

  private dispatchDependencies() {
    return {
      repository: this.documents,
      issuer: this.issuer,
      buildRequest: (document: FiscalDocument) => this.buildIssueRequest(document.tenantId, document),
    };
  }

  // Outro tenant ou fora do escopo de pátio ⇒ 404 uniforme (não vaza existência).
  // B-SEG-FISCAL-ESCOPO-ANTES-DO-422: o escopo vem antes do 422. Processo sem pátio só existe, para fins de
  // alcance, para quem tem a organização inteira (PrismaFiscalOrgAuthorizer); o restrito recebe o 404 de quem
  // chamou, igual ao do objeto desconhecido, e qualquer erro ao ler o escopo também vira esse 404 (fail-closed).
  private async assertYardScope(actor: FiscalActor, yardId: string | null, notFound: () => FiscalDocumentError): Promise<void> {
    if (!yardId) {
      try { await this.orgAuthorizer.assertOrganizationWide(actor); } catch { throw notFound(); } // sem pátio: só a organização inteira
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "yard_required", "The impound process has no yard; NFS-e requires the provision municipality."); // 422 só para a organização inteira
    }
    try { await this.yardAuthorizer.assertAccess(actor, yardId); } catch {
      throw notFound(); // pátio fora do escopo
    }
  }

  private assertActiveIssuer(setting: TenantFiscalSetting, businessDate: string): TenantFiscalSetting {
    const effective = (!setting.effectiveFrom || setting.effectiveFrom <= businessDate) && (!setting.effectiveTo || setting.effectiveTo > businessDate);
    if (setting.status !== "ACTIVE" || !effective || !setting.credentialSecretRef) {
      throw new FiscalDocumentError(422, "FISCAL_SETTING_PENDING", "issuer_setting_not_active", "An ACTIVE, effective issuer setting with a credential reference is required.");
    }
    return setting;
  }

  async readNfseForProcess(actor: FiscalActor, processId: string) {
    if (!UUID.test(processId)) throw processNotFound();
    const process = await this.documents.loadProcessContext(actor.tenantId, processId);
    if (!process) throw processNotFound();
    if (!process.yardId) throw processNotFound();
    await this.assertYardScope(actor, process.yardId, processNotFound);

    const now = new Date();
    const source = await this.documents.readNfseForProcess({
      ...this.nfseIssueReaders(actor, processId),
      actor,
      processId,
      yardId: process.yardId,
      now,
      providerConfigured: !(this.issuer instanceof ClosedNfseIssuer),
    });
    if (!source) throw processNotFound();
    return buildNfseProcessRead(source, now);
  }

  async readNfseSummary(actor: FiscalActor, requestedYard: unknown) {
    if (requestedYard !== undefined && (typeof requestedYard !== "string" || !UUID.test(requestedYard))) {
      throw new FiscalDocumentError(400, "FISCAL_DOCUMENT_INVALID", "invalid_yard_id", "yard_id must be a UUID.");
    }
    const yardId = requestedYard?.toLowerCase();
    const scope = await this.yardAuthorizer.resolveAccessScope(actor);
    const now = new Date();
    const source = await this.documents.readNfseSummary({ actor, scope, yardId, now });
    return buildNfseSummary(source, now);
  }

  async readNfseForImpoundList(actor: FiscalActor, yardId: string | undefined, now: Date, processIds?: readonly string[]) {
    if (processIds?.length === 0) return [];
    const scope = await this.yardAuthorizer.resolveAccessScope(actor);
    const { processes } = await this.documents.readNfseSummary({ actor, scope, yardId, now, list: { processIds } });
    return processes;
  }
}

function hasExternalDispatch(document: FiscalDocument): boolean {
  return Boolean(document.externalId) || ["SENT", "UNKNOWN", "DONE"].includes(document.dispatchState);
}

function dispatchInFlight(dispatchState: FiscalDocument["dispatchState"]): boolean {
  return dispatchState === "PENDING" || dispatchState === "LEASED" || dispatchState === "SENT";
}

function keepCurrentFiscalStatus(document: FiscalDocument): FiscalDocument { return document; }

function confirmFiscalStatus(document: FiscalDocument, result: Extract<NfseStatusResult, { kind: "confirmed" }>, now: Date): FiscalDocument {
  if (!result.number?.trim()) throw new FiscalDocumentError(422, "FISCAL_PROVIDER_INVALID", "provider_number_required", "The provider confirmation has no fiscal number.");
  return { ...document, status: "CONFIRMED", number: result.number, accessKey: result.accessKey ?? null, confirmedAt: now, updatedAt: now };
}

function pdfIssuerClosed(): FiscalDocumentError {
  return new FiscalDocumentError(503, "FISCAL_ISSUER_UNAVAILABLE", "issuer_closed", "The fiscal issuer is closed.");
}

function pdfIssuerUnavailable(): FiscalDocumentError {
  return new FiscalDocumentError(503, "FISCAL_ISSUER_UNAVAILABLE", "issuer_unavailable", "The fiscal issuer cannot provide a valid PDF.");
}

// Regra municipal aprovada e vigente: perfil do pátio vence; sem perfil, herda a regra da organização (GROUP).
function resolveTaxRule(rules: readonly FiscalTaxRule[], yardId: string, businessDate: string): FiscalTaxRule {
  const applicable = rules.filter(
    (rule) =>
      rule.taxLevel === "MUNICIPAL" &&
      rule.status === "ACTIVE" &&
      rule.approvedBy &&
      rule.approvedAt &&
      (!rule.effectiveFrom || rule.effectiveFrom <= businessDate) &&
      (!rule.effectiveTo || rule.effectiveTo > businessDate),
  );
  const yardRules = applicable.filter((rule) => rule.yardId === yardId);
  const candidates = yardRules.length > 0 ? yardRules : applicable.filter((rule) => rule.scopeType === "GROUP");
  if (candidates.length === 0) {
    throw new FiscalDocumentError(422, "FISCAL_RULE_PENDING", "approved_rule_required", "An approved ACTIVE municipal tax rule is required for the yard or the organization.");
  }
  if (candidates.length > 1) {
    throw new FiscalDocumentError(409, "FISCAL_CONFIGURATION_AMBIGUOUS", "ambiguous_tax_rule", "More than one approved ACTIVE municipal tax rule applies; the configuration is ambiguous.");
  }
  return candidates[0]!;
}

const memoryDocumentRepository = new InMemoryFiscalDocumentRepository();
export const memoryCteCancelRepository = new InMemoryCteCancelRepository();
let memoryIssuer: NfseIssuerPort = new ClosedNfseIssuer();
let prismaService: Promise<FiscalDocumentService> | undefined;

export function getMemoryFiscalDocumentRepositoryForTests(): InMemoryFiscalDocumentRepository {
  return memoryDocumentRepository;
}

export function setMemoryNfseIssuerForTests(issuer: NfseIssuerPort): void {
  memoryIssuer = issuer;
}

export function resetFiscalDocumentRuntimeForTests(): void {
  memoryDocumentRepository.reset();
  memoryCteCancelRepository.reset();
  memoryIssuer = new ClosedNfseIssuer();
  prismaService = undefined;
}

export function createMemoryFiscalDocumentService(): FiscalDocumentService {
  return new FiscalDocumentService(
    memoryDocumentRepository,
    createMemoryFiscalService(),
    getMemoryProcessPartyRoleRepositoryForTests(),
    new AllowMemoryFiscalYardAuthorizer(),
    memoryIssuer,
    undefined,
    new FiscalPersonalYardScope(getMemoryUserAccessScopeStoreForTests()),
    undefined,
    new CteCancellationService(memoryCteCancelRepository, new ClosedCTeIssuer()),
  );
}

export async function createPrismaFiscalDocumentService(
  issuer: NfseIssuerPort,
  nationalMunicipality?: NationalMunicipalityEvidence | null,
): Promise<FiscalDocumentService> {
  const [{ prisma }, fiscal] = await Promise.all([import("../../database/prisma.js"), createDefaultFiscalService()]);
  const runtimeIssuer = composeVaultPrivateNfseIssuer({
    client: prisma, national: issuer, enabled: env.NFSE_PRIVATE_PROVIDERS_ENABLED,
    keys: new EnvVaultKeyProvider(env),
    transport: createPrivateNfseTransport({ enabled: env.NFSE_PRIVATE_PROVIDERS_ENABLED }),
  });
  return new FiscalDocumentService(
    new PrismaFiscalDocumentRepository(prisma),
    fiscal,
    new RlsPrismaProcessPartyRoleRepository(prisma),
    new PrismaFiscalYardAuthorizer(prisma),
    runtimeIssuer,
    new PrismaFiscalDocumentActionRepository(prisma),
    new FiscalPersonalYardScope(new RlsUserAccessScopeRepository(prisma)),
    new PrismaFiscalOrgAuthorizer(prisma),
    new CteCancellationService(new PrismaCteCancelRepository(prisma), new ClosedCTeIssuer()),
    nationalMunicipality,
    prismaCteTransportRouteWork(prisma),
  );
}

export async function createDefaultFiscalDocumentService(): Promise<FiscalDocumentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryFiscalDocumentService();
  prismaService ??= createPrismaFiscalDocumentService(new ClosedNfseIssuer(), env.NFSE_NATIONAL_ENABLED ? null : undefined);
  return prismaService;
}
