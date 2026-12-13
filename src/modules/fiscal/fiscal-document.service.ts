// B-LEG-M07-02a — serviço do documento fiscal NFS-e. Orquestra: escopo de pátio, tomador (papel do processo),
// configuração fiscal (classificação/regra/emissor — M07-01) e a reserva atômica com idempotência. Dinheiro vem
// SOMENTE do ledger persistido (ProcessCharge.total_amount); o body nunca decide valor. Com P1/P2/P3 sem
// resposta do dono (plano §11): estrangeiro ⇒ 422 revisão fiscal; nenhum grant novo (rota fail-closed pela
// permissão); vínculo encargo→serviço só pela classificação ACTIVE única e inequívoca — nada de inferir por
// descrição — e o emissor de produção permanece FECHADO (despacho parado).
import { env } from "../../config/env.js";
import { sniffMimeType } from "../evidence/content-sniff.js";
import type { VerifiedFileToSend } from "../evidence/serve-verified-file.js";
import type { ProcessPartyRoleRepository } from "../parties/process-party.repository.js";
import { RlsPrismaProcessPartyRoleRepository } from "../parties/process-party-prisma.repository.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../parties/process-party.service.js";
import {
  InMemoryFiscalDocumentRepository,
  isoBusinessDateUtc,
  type FiscalDocumentRepository,
} from "./fiscal-document.repository.js";
import { PrismaFiscalDocumentRepository } from "./fiscal-document-prisma.repository.js";
import { buildRecipientFromRole, parseNfseIssueBody } from "./fiscal-document.validators.js";
import {
  dispatchNextPendingNfse,
  resolveStalledNfseDispatch,
  type NfseDispatchOptions,
  type NfseDispatchRunResult,
} from "./nfse-dispatch.jobs.js";
import { ClosedNfseIssuer, NfseDispatchClosedError, type NfseIssueRequest, type NfseIssuerPort } from "./nfse-issuer.port.js";
import {
  FiscalDocumentError,
  PRINTABLE_FISCAL_DOCUMENT_STATUSES,
  stableNfseDispatchKey,
  type FiscalDocument,
  type FiscalDocumentProjection,
  type FiscalDocumentRecipient,
} from "./fiscal-document.types.js";
import {
  createDefaultFiscalService,
  createMemoryFiscalService,
  PrismaFiscalYardAuthorizer,
  type FiscalService,
  type FiscalYardAuthorizer,
} from "./fiscal.service.js";
import { FiscalError, type FiscalActor, type FiscalServiceClassification, type FiscalTaxRule, type TenantFiscalSetting } from "./fiscal.types.js";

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

export type NfseIssueTarget = {
  readonly processId: string;
  readonly chargeId: string;
};

export type IssueNfseResult = {
  readonly document: FiscalDocument;
  readonly replayed: boolean;
};

// Memória = dev/teste: o escopo persistido (user_access_scopes) não existe; quem decide é o modo Prisma com o
// autorizador real (PrismaFiscalYardAuthorizer, fail-closed).
export class AllowMemoryFiscalYardAuthorizer implements FiscalYardAuthorizer {
  async assertAccess(): Promise<void> {}
}

export class FiscalDocumentService {
  constructor(
    private readonly documents: FiscalDocumentRepository,
    private readonly fiscal: FiscalService,
    private readonly partyRoles: ProcessPartyRoleRepository,
    private readonly yardAuthorizer: FiscalYardAuthorizer,
    private readonly issuer: NfseIssuerPort = new ClosedNfseIssuer(),
  ) {}

  async issue(actor: FiscalActor, target: NfseIssueTarget, body: unknown): Promise<IssueNfseResult> {
    const parsed = parseNfseIssueBody(body);
    const context = await this.documents.loadProcessContext(actor.tenantId, target.processId);
    if (!context) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
    }
    await this.assertYardScope(actor, context.yardId);
    const recipient = await this.resolveRecipient(actor, target.processId, parsed.recipientRole);
    const configuration = await this.fiscal.list(actor);
    const businessDate = isoBusinessDateUtc(new Date());
    const classification = resolveClassification(configuration.serviceClassifications, businessDate);
    if (classification.isCte) {
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "cte_document_not_supported", "CT-e classifications do not issue an NFS-e.");
    }
    const taxRule = resolveTaxRule(configuration.taxRules, context.yardId!, businessDate);
    const issuerSetting = await this.resolveIssuerSetting(actor, businessDate);
    return this.documents.reserve({
      tenantId: actor.tenantId,
      actorId: actor.userId,
      clientActionId: parsed.clientActionId,
      processId: target.processId,
      chargeId: target.chargeId,
      recipient,
      classification,
      taxRule,
      issuerSetting,
      now: new Date(),
    });
  }

  async status(actor: FiscalActor, target: NfseIssueTarget): Promise<FiscalDocument> {
    const context = await this.documents.loadProcessContext(actor.tenantId, target.processId);
    if (!context) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "process_not_found", "Impound process was not found.");
    }
    await this.assertYardScope(actor, context.yardId);
    const document = await this.documents.findByCharge(actor.tenantId, target.processId, target.chargeId);
    if (!document) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "document_not_found", "No NFS-e document exists for this charge.");
    }
    return document;
  }

  async fetchPdf(actor: FiscalActor, target: NfseIssueTarget): Promise<{ document: FiscalDocument; file: VerifiedFileToSend }> {
    if (!UUID.test(target.processId) || !UUID.test(target.chargeId)) throw processNotFound();
    const document = await this.status(actor, target).catch(uniformReadNotFound);
    if (!(PRINTABLE_FISCAL_DOCUMENT_STATUSES as readonly string[]).includes(document.status)) {
      throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "document_not_printable", "The fiscal document is not printable.");
    }
    const externalId = document.externalId?.trim() ?? "";
    if (externalId.length === 0) {
      throw new FiscalDocumentError(409, "FISCAL_DOCUMENT_CONFLICT", "document_not_available", "The fiscal document has no issuer reference.");
    }
    let bytes: Uint8Array;
    try {
      bytes = (await this.issuer.fetchPdf({
        tenantId: actor.tenantId, externalId, issuerSettingId: document.issuerSettingId, yardId: document.yardId,
      })).bytes;
    } catch (error) {
      if (error instanceof NfseDispatchClosedError) throw pdfIssuerClosed();
      throw pdfIssuerUnavailable();
    }
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_FISCAL_PDF_BYTES || sniffMimeType(bytes) !== "application/pdf") {
      throw pdfIssuerUnavailable();
    }
    return { document, file: { body: Buffer.from(bytes), fileName: `nfse-${document.id}.pdf`, sizeBytes: bytes.byteLength } };
  }

  async listForProcess(actor: FiscalActor, processId: string): Promise<readonly FiscalDocumentListItem[]> {
    if (!UUID.test(processId)) throw processNotFound();
    const listContext = await this.documents.loadProcessContext(actor.tenantId, processId);
    if (!listContext) throw processNotFound();
    await this.assertYardScope(actor, listContext.yardId).catch(uniformReadNotFound);
    const rows = await this.documents.listByProcessIds(actor.tenantId, [processId]);
    const currentYardId = rows[0]?.currentYardId;
    if (rows.length > 0 && currentYardId !== listContext.yardId) {
      await this.assertYardScope(actor, currentYardId).catch(uniformReadNotFound);
    }
    return rows.map((row) => ({ ...row, canOpen: printable(row) }));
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
    // Despacho e reserva exigem o mesmo predicado: ACTIVE + vigente + referência de credencial,
    // antes de markSent e de qualquer chamada externa (422 issuer_setting_not_active).
    const businessDate = isoBusinessDateUtc(new Date());
    const setting = await this.resolveIssuerSetting({ tenantId, userId: document.actorId, roles: [], permissions: [] }, businessDate);
    return {
      stableKey: stableNfseDispatchKey(document.id),
      issuer: {
        document: setting.issuerDocument,
        municipalityCode: setting.issuerMunicipalityCode,
        credentialSecretRef: setting.credentialSecretRef,
      },
      recipient: document.recipientSnapshot,
      service: document.serviceSnapshot,
    };
  }

  private dispatchDependencies() {
    return {
      repository: this.documents,
      issuer: this.issuer,
      buildRequest: (document: FiscalDocument) => this.buildIssueRequest(document.tenantId, document),
    };
  }

  // Outro tenant ou fora do escopo de pátio ⇒ 404 uniforme (não vaza existência).
  private async assertYardScope(actor: FiscalActor, yardId: string | null): Promise<void> {
    if (!yardId) {
      throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "yard_required", "The impound process has no yard; NFS-e requires the provision municipality.");
    }
    try {
      await this.yardAuthorizer.assertAccess(actor, yardId);
    } catch {
      throw new FiscalDocumentError(404, "NOT_FOUND", "not_found", "Impound process was not found.");
    }
  }

  private async resolveRecipient(actor: FiscalActor, processId: string, role: string): Promise<FiscalDocumentRecipient> {
    const roles = await this.partyRoles.findActiveByRole(actor.tenantId, processId, role);
    if (roles.length === 0) {
      throw new FiscalDocumentError(422, "FISCAL_RECIPIENT_MISSING", "recipient_missing", `No active ${role} party is registered on this process.`);
    }
    const latest = [...roles].sort((left, right) => right.effectiveAt.getTime() - left.effectiveAt.getTime())[0]!;
    return buildRecipientFromRole(latest);
  }

  private async resolveIssuerSetting(actor: FiscalActor, businessDate: string): Promise<TenantFiscalSetting> {
    const setting = await this.fiscal.resolveIssuerSetting(actor);
    const effective = (!setting.effectiveFrom || setting.effectiveFrom <= businessDate) && (!setting.effectiveTo || setting.effectiveTo > businessDate);
    if (setting.status !== "ACTIVE" || !effective || !setting.credentialSecretRef) {
      throw new FiscalDocumentError(422, "FISCAL_SETTING_PENDING", "issuer_setting_not_active", "An ACTIVE, effective issuer setting with a credential reference is required.");
    }
    return setting;
  }
}

function pdfIssuerClosed(): FiscalDocumentError {
  return new FiscalDocumentError(503, "FISCAL_ISSUER_UNAVAILABLE", "issuer_closed", "The fiscal issuer is closed.");
}

function pdfIssuerUnavailable(): FiscalDocumentError {
  return new FiscalDocumentError(503, "FISCAL_ISSUER_UNAVAILABLE", "issuer_unavailable", "The fiscal issuer cannot provide a valid PDF.");
}

// Vínculo encargo→serviço (P3 SEM resposta): só a classificação ACTIVE única e vigente configura o vínculo
// explícito; ausente ⇒ pendência, ambígua ⇒ conflito. Nunca por descrição livre.
function resolveClassification(classifications: readonly FiscalServiceClassification[], businessDate: string): FiscalServiceClassification {
  const current = classifications.filter(
    (item) => item.status === "ACTIVE" && (!item.effectiveFrom || item.effectiveFrom <= businessDate) && (!item.effectiveTo || item.effectiveTo > businessDate),
  );
  if (current.length === 0) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "service_classification_pending", "No ACTIVE service classification is configured for this organization.");
  }
  if (current.length > 1) {
    throw new FiscalDocumentError(409, "FISCAL_CONFIGURATION_AMBIGUOUS", "ambiguous_service_classification", "More than one ACTIVE service classification is configured; the charge linkage is ambiguous.");
  }
  return current[0]!;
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
  );
}

export async function createDefaultFiscalDocumentService(): Promise<FiscalDocumentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryFiscalDocumentService();
  prismaService ??= Promise.all([import("../../database/prisma.js"), createDefaultFiscalService()]).then(([{ prisma }, fiscal]) =>
    new FiscalDocumentService(
      new PrismaFiscalDocumentRepository(prisma),
      fiscal,
      new RlsPrismaProcessPartyRoleRepository(prisma),
      new PrismaFiscalYardAuthorizer(prisma),
      new ClosedNfseIssuer(),
    ),
  );
  return prismaService;
}
