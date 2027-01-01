import { createHash } from "node:crypto";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";

import { env } from "../../config/env.js";
import { getMemoryChecklistRepositoryForTests } from "../checklists/checklist.service.js";
import { evaluateYardExitProof, proofInputFromRunDetails } from "../checklists/yard-exit-proof.js";
import { createMemoryChargeService } from "../charging/charge.service.js";
import { entryCorrectedNotice } from "../impound/impound-billing-entry.js";
import { reconcileRemovalToExit } from "../charging/charge.accrual.service.js";
import { ownProcessIdentifiers } from "../charging/charge.comments.js";
import { buildPrismaChargeTermItemsReader, createMemoryChargeTermItemsReader } from "../charging/charge.term-items.js";
import type { AccrueProcessResult, ReleaseChargeState } from "../charging/charge.types.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import type { ImpoundProcess } from "../impound/impound.types.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { resolveTransition, type ReleaseForRepairStartGateInput } from "../impound/impound.transitions.js";
import type { CanonicalValue } from "../impound/impound.types.js";
import type { PrismaClient } from "@prisma/client";
import { canAccessRequiredYard, canAccessScopedResource, resolveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { getMemoryBranchRepositoryForTests } from "../branches/branch.service.js";
import { RlsPrismaBranchRepository } from "../branches/branch-prisma.repository.js";
import { RlsPrismaYardRepository } from "../yard/yard-prisma.repository.js";
import { getMemoryVehicleTypeRepositoryForTests } from "../vehicle-types/vehicle-types.service.js";
import { RlsPrismaVehicleTypeRepository } from "../vehicle-types/vehicle-types-prisma.repository.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../parties/process-party.service.js";
import { RlsPrismaProcessPartyRoleRepository } from "../parties/process-party-prisma.repository.js";
import { getMemoryPartyRepositoryForTests } from "../parties/party.service.js";
import { RlsPrismaPartyRepository } from "../parties/party-prisma.repository.js";
import { RlsPrismaImpoundRepository } from "../impound/impound-prisma.repository.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { buildPartySnapshot, createMemoryProcessPartyService } from "../parties/process-party.service.js";
import { authorizationUntilIso } from "../provider-vehicles/provider-vehicle-authorization-day.js";
import { approvalProcessNotFound, parseApproval, releaseDocumentTypeFor } from "./release-approval.js";
import { isVehicleInYard, mayUndoApproval, parseUndoApproval } from "./release-approval-undo.js";
import { ALL_CONTENT, assertReleaseFresh, releaseReplacedError, versionRequiredError } from "./release-version.js";
import { createSamePersonNotice, createUndoNotice, readSamePersonAudience, type SamePersonNotice, type UndoApprovalNotice } from "./release-approval.notifications.js";
import { renajudActiveError } from "./release-renajud-guard.js";
import { InMemoryReleaseRepository, type ReleaseRepository } from "./release.repository.js";
import { isLegacyPaidInFull } from "./release-legacy-billed-period.js";
import { RELEASE_PERMISSIONS } from "./release.routes.js";
import { isAutomaticallyManagedReleaseRequirement, YARD_EXIT_INSPECTION_REQUIREMENT } from "./release-document-requirements.js";
import { yardExitReleaseError } from "./yard-exit-release-error.js";
import {
  createPrismaLegacyBilledPeriodReader,
  type LegacyBilledPeriodResult,
  type ReleaseLegacyBilledPeriodPort,
  unavailableError,
  unconfirmedError,
} from "./release-legacy-billed-period.js";
import {
  ReleaseError,
  type ApprovalUndoView,
  type CarrierCheckView,
  type ImpoundRelease,
  type InvoiceRecipientRole,
  type RecipientContactFields,
  type RecipientRelationship,
  type RecipientRegistration,
  type ReleaseApprovalView,
  type ReleasePartiesPort,
  type ReleaseRequirementCheck,
  type ReleaseView,
  type RevertAfterExitInput,
  type UndoApprovalResult,
  type ReleaseTerm,
  type ReleaseTermReaders,
  type YardExitProofPort,
} from "./release.types.js";
import {
  maskAuthorityReference,
  optionalString,
  isRecipientPhone,
  RECIPIENT_CONTACT_MAX,
  parseCarrierPlate,
  parseInvoiceRecipientRole,
  parseOptionalUuid,
  parseRecipientDocument,
  parseRecipientName,
  parseRecipientContacts,
  parseRecipientRelationship,
  parseReleaseDateInformed,
  parseRepairDeadline,
  parseRequiredUuid,
  parseRequirementCode,
  parseSatisfied,
  parseTransport,
} from "./release.validators.js";

type RawRecord = Record<string, unknown>;
type ReleaseForRepairCarrierFlags = Pick<ReleaseForRepairStartGateInput, "carrierNotRegistered" | "carrierAuthorizationMissing" | "carrierAuthorizationExpired">;

// B-LEG-M09-05 — validação local do contrato de revogação (release.validators.ts está FORA do escopo 05a).
// Motivo e referência do ato são obrigatórios; campos longos demais são 400.
const REVERT_REASON_MAX = 500;
const REVERT_REFERENCE_MAX = 120;

function parseRevertReason(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ReleaseError(400, "RELEASE_INVALID", "release_reason_required", "A reason is required to revoke the authority release.");
  }
  const trimmed = value.trim();
  if (trimmed.length > REVERT_REASON_MAX) {
    throw new ReleaseError(400, "RELEASE_INVALID", "release_reason_too_long", `The reason must be at most ${REVERT_REASON_MAX} characters.`);
  }
  return trimmed;
}

function parseRevertReference(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ReleaseError(400, "RELEASE_INVALID", "release_reference_required", "A reference to the revoked act is required.");
  }
  const trimmed = value.trim();
  if (trimmed.length > REVERT_REFERENCE_MAX) {
    throw new ReleaseError(400, "RELEASE_INVALID", "release_reference_too_long", `The reference must be at most ${REVERT_REFERENCE_MAX} characters.`);
  }
  return trimmed;
}


// Port do estado do ledger p/ o gate I5 (dono = charging). Injetado no runtime; testável por DI.
export type ReleaseChargeStatePort = (tenantId: string, processId: string, now: Date) => Promise<ReleaseChargeState | undefined>;
export type ReleaseCloseDailiesPort = (tenantId: string, processId: string, now: Date, actorId?: string) => Promise<AccrueProcessResult>;

// J-624 C1-01: só o portão 1 (legalidade) de resolveTransition, com o portão 2 neutro. Roda ANTES do fechamento
// das diárias, para que uma chamada recusada pelo estado do processo não escreva no livro.
const LEGALITY_ONLY_CONSUME_GATE = {
  reconciliationPending: false,
  chargesMissing: false,
  noChargesPosted: false,
  debtsUnsettled: false,
  requirementUnmet: false,
  authorityMissing: false,
  recipientMissing: false,
  carrierNotRegistered: false,
  carrierAuthorizationMissing: false,
  carrierAuthorizationExpired: false,
  recipientContactMissing: false,
} as const;

export class ReleaseService {
  constructor(
    private readonly repository: ReleaseRepository,
    private readonly impound: Pick<ImpoundRepository, "findProcessById">,
    private readonly chargeState: ReleaseChargeStatePort,
    private readonly closeDailies: ReleaseCloseDailiesPort,
    // B-LEG-M08-03 — pessoas do processo (opcional p/ composições existentes; o caminho por pessoa exige o port).
    private readonly parties?: ReleasePartiesPort,
    private readonly termReaders?: ReleaseTermReaders,
    private readonly yardExitProof?: YardExitProofPort,
    private readonly legacyBilledPeriod: ReleaseLegacyBilledPeriodPort | null = async () => ({
      applies: false,
      status: "not_applicable",
      checkedAt: null,
      legacyBilledThrough: null,
    }),
    private readonly noticeSamePerson?: SamePersonNotice,
    private readonly noticeUndo?: UndoApprovalNotice,
  ) {}

  // B-GRV-RELEASE-FAIL-CLOSED — a alçada é obrigatória: sem o leitor injetado a operação recusa com 503 próprio
  // (nunca vira alcance irrestrito). Roda na entrada de cada operação escopada, antes de qualquer repositório.
  private async requireScope(actor: { tenantId: string; userId?: string }): Promise<EffectiveUserAccessScope> {
    if (!this.termReaders?.accessScopes) {
      throw new ReleaseError(503, "RELEASE_SCOPE_UNAVAILABLE", "access_scope_unavailable", "Release access scope is unavailable.");
    }
    return resolveActorAccessScope(this.termReaders.accessScopes, { tenantId: actor.tenantId, userId: actor.userId ?? "anonymous" });
  }

  // Único predicado de recorte (pátio/autoridade); fora da alçada é 404 uniforme (anti-oráculo).
  private assertScopedToProcess(
    scope: EffectiveUserAccessScope,
    resource: { yardId?: string | null; authorityId?: string | null },
  ): void {
    if (!canAccessScopedResource(scope, resource)) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
  }

  // Antes de qualquer efeito (diária, conciliação, dossiê). A reverificação sob a trava do processo é do repositório.
  private async assertNoActiveRenajud(tenantId: string, processId: string): Promise<void> {
    if (await this.repository.hasActiveRenajud(tenantId, processId)) throw renajudActiveError();
  }

  private async readLegacyBilledPeriod(tenantId: string, processId: string): Promise<LegacyBilledPeriodResult> {
    if (!this.legacyBilledPeriod) throw unavailableError();
    try {
      return await this.legacyBilledPeriod(tenantId, processId);
    } catch (error) {
      if (error instanceof ReleaseError) throw error;
      throw unavailableError();
    }
  }

  private async assertLegacyBilledPeriodConfirmed(tenantId: string, processId: string): Promise<void> {
    const result = await this.readLegacyBilledPeriod(tenantId, processId);
    if (result.applies && result.status !== "confirmed") throw unconfirmedError();
  }

  async getLegacyBilledPeriod(
    actor: { tenantId: string; userId?: string },
    processId: string,
  ): Promise<LegacyBilledPeriodResult> {
    const scope = await this.requireScope(actor);
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    this.assertScopedToProcess(scope, { yardId: process.yardId, authorityId: process.profileId });
    return this.readLegacyBilledPeriod(actor.tenantId, normalizedId);
  }

  // B-LEG-M01-06a: devolve o processo além de assertar — setTransport/carrier-check precisam do
  // yardId para o fuso do pátio (validação de data e resolução do transportador). Chamadores
  // anteriores ignoram o retorno.
  private async assertWriteScope(scope: EffectiveUserAccessScope, actor: { tenantId: string }, processId: string): Promise<ImpoundProcess> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    this.assertScopedToProcess(scope, { yardId: process.yardId, authorityId: process.profileId });
    return process;
  }

  async getTerm(actor: { tenantId: string; userId: string; permissions: readonly string[] }, processId: string): Promise<ReleaseTerm> {
    const termReaders = this.termReaders;
    if (!termReaders) {
      throw new ReleaseError(503, "RELEASE_TERM_UNAVAILABLE", "term_unavailable", "Release term is unavailable.");
    }
    if (!actor.permissions.includes(RELEASE_PERMISSIONS.process)) {
      throw new ReleaseError(403, "FORBIDDEN", "permission_required", "Release processing permission is required.");
    }
    const termTenantId = actor.tenantId;
    const normalizedId = parseRequiredUuid(processId, "processId");
    const scope = await this.requireScope(actor);
    const process = await this.impound.findProcessById(termTenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    this.assertScopedToProcess(scope, { yardId: process.yardId, authorityId: process.profileId });
    const view = await this.repository.getReleaseViewForReading(termTenantId, normalizedId, process.status);
    if (!view) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "No release in progress for this process.");
    }
    const yard = process.yardId ? await termReaders.yards.findYardById(termTenantId, process.yardId) : undefined;
    if (!yard) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const branch = yard.branchId ? await termReaders.branches.findById(termTenantId, yard.branchId) : undefined;
    if (yard.branchId && !branch) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const [vehicleType, roles, legalParty, events, recipientParty] = await Promise.all([
      process.vehicleTypeId ? termReaders.vehicleTypes.findById(termTenantId, process.vehicleTypeId) : undefined,
      termReaders.processParties.listByProcess(termTenantId, normalizedId),
      termReaders.parties.findLegalParty(termTenantId, { type: "ORGANIZATION" }),
      termReaders.events.listEvents(termTenantId, normalizedId),
      view.release.recipientPartyId ? termReaders.parties.findById(termTenantId, view.release.recipientPartyId) : undefined,
    ]);
    // B-LEG-IMPRESSOS-F2c-srv (P-F2c-2 = A) — os itens cobrados: depois dos três portões e das leituras acima, pela
    // organização do ator (termTenantId), e antes do registro de acesso a dado pessoal (o 409 de livro que não fecha
    // não registra acesso nem devolve dado).
    const charges = await termReaders.chargeTermItems(termTenantId, normalizedId, new Date(), ownProcessIdentifiers(process));
    if (!charges) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const owner = roles.find((row) => row.role === "OWNER" && !row.endedAt);
    const ownerDocument = owner?.snapshot.documentKey ?? "";
    const personalDataRead = actor.permissions.includes("parties:read_personal");
    if (personalDataRead) { // release-term-log-access
      const partyId = owner?.partyId ?? view.release.recipientPartyId;
      if (partyId) {
        await termReaders.parties.logAccess({ tenantId: termTenantId, partyId, actorId: actor.userId, fieldClass: "PERSONAL_DATA", purpose: "termo de liberação" });
      }
    }
    const issuerDocument = legalParty?.documentKey ?? "";
    const source = branch ?? yard;
    const titleVariant = branch ? branch.termTemplate : yard.termTemplate;
    const address = branch
      ? joinAddress(branch.street, branch.number, branch.district, branch.city, branch.state)
      : joinAddress(yard.street, yard.addressNumber, yard.addressNeighborhood, yard.addressCity, yard.addressState);
    const city = yard.addressCity ?? "";
    const state = yard.addressState ?? "";
    const settlement = [...events].filter((event) => event.type === "SETTLEMENT").sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0];
    // A saída temporária não é uma liberação consumada. A data já está na custódia, inclusive nas saídas antigas.
    const repairExit = view.release.kind === "FOR_REPAIR" && process.status === "RELEASED_FOR_REPAIR"
      ? events.filter((event) => event.type === "STATUS_CHANGE"
        && event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload)
        && "to" in event.payload && event.payload.to === "RELEASED_FOR_REPAIR"
        && event.occurredAt >= view.release.createdAt).sort((a, b) => b.seq - a.seq)[0]
      : undefined;
    const releasedAt = repairExit?.occurredAt ?? view.release.releasedAt;
    const entered = process.enteredAt;
    const zone = yard.timezone;
    const entryNotice = entryCorrectedNotice(process);
    return {
      kind: view.release.kind,
      titleVariant,
      issuer: { legalName: legalParty?.displayName ?? "", document: issuerDocument, configured: Boolean(legalParty) },
      letterhead: { source: branch ? "BRANCH" : "YARD", branchId: branch?.id ?? null, hasLogo: Boolean(branch?.logoAttachmentId), address, phone: source.phone ?? "", email: branch ? branch.companyEmail ?? "" : yard.email ?? "" },
      vehicle: { enteredDate: entered ? new Intl.DateTimeFormat("pt-BR", { timeZone: zone, day: "2-digit", month: "2-digit", year: "numeric" }).format(entered) : "", enteredTime: entered ? new Intl.DateTimeFormat("pt-BR", { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false }).format(entered) : "", origin: process.originAuthority, removalDocumentNumber: process.removalDocumentNumber ?? "", typeName: vehicleType?.name ?? "", plate: process.vehiclePlate ?? "", brand: process.vehicleBrand ?? "", model: process.vehicleModel ?? "", color: process.vehicleColor ?? "", chassis: process.vehicleChassis ?? "", renavam: process.vehicleRenavam ?? "", ownerName: process.ownerName ?? "", ownerDocument },
      recipient: { name: view.release.recipientName ?? "", document: view.release.recipientDocument ?? "", documentKind: recipientParty?.documentType === "FOREIGN" ? "FOREIGN" : "CPF_CNPJ", phone: recipientParty?.contacts.find((contact) => contact.kind === "PHONE" && contact.isCurrent)?.phone ?? view.release.recipientPhone ?? "" },
      yard: { addressLine: yard.address, neighborhood: yard.addressNeighborhood ?? "", cityState: city && state ? `${city} - ${state}` : city || state, city, timeZone: zone },
      amount: { receivedTotal: view.release.settledTotal ?? "", paidAt: settlement?.occurredAt.toISOString() ?? null, releasedAt: releasedAt?.toISOString() ?? null },
      charges: entryNotice
        ? { ...charges, observation: [charges.observation, entryNotice].filter(Boolean).join(" ") }
        : charges,
      personalDataRead,
    };
  }

  // B-LEG-M08-03 — quem retira: pessoa do processo (papel ativo deriva a relação; ATTORNEY exige procuração no
  // retrato) ou terceiro com autorização explícita (vira papel RECIPIENT com a autorização no retrato). Os campos
  // de texto seguem como retrato, preenchidos da pessoa escolhida. Quem recebe a nota exige papel ativo correspondente.
  private async resolveRecipientFields(
    actor: { tenantId: string; userId?: string },
    processId: string,
    body: RawRecord,
  ): Promise<{
    recipientName?: string;
    recipientDocument?: string;
    recipientRelationship?: RecipientRelationship;
    recipientPartyId?: string;
    invoiceRecipientRole?: InvoiceRecipientRole;
    recipientRegistration?: RecipientRegistration;
  }> {
    const invoiceRecipientRole = parseInvoiceRecipientRole(body.invoice_recipient ?? body.invoiceRecipient);
    const recipientPartyId = parseOptionalUuid(body.recipient_party_id ?? body.recipientPartyId, "recipientPartyId");
    if ((invoiceRecipientRole || recipientPartyId) && !this.parties) {
      throw new ReleaseError(409, "RELEASE_PARTIES_UNAVAILABLE", "parties_unavailable", "Process people are not available in this runtime.");
    }
    if (invoiceRecipientRole && !(await this.parties!.hasActiveRole(actor.tenantId, processId, invoiceRecipientRole))) {
      throw new ReleaseError(422, "RELEASE_INVALID", "invoice_recipient_role_missing", "The invoice recipient must be an active person of this process.");
    }
    if (!recipientPartyId) {
      return {
        recipientName: parseRecipientName(body.recipient_name ?? body.recipientName),
        recipientDocument: parseRecipientDocument(body.recipient_document ?? body.recipientDocument),
        recipientRelationship: parseRecipientRelationship(body.recipient_relationship ?? body.recipientRelationship),
        invoiceRecipientRole,
      };
    }
    const party = await this.parties!.findParty(actor.tenantId, recipientPartyId);
    if (!party) {
      throw new ReleaseError(404, "RELEASE_PARTY_NOT_FOUND", "recipient_party_not_found", "The chosen person was not found in this organization.");
    }
    const roles = await this.parties!.activeRolesForParty(actor.tenantId, processId, recipientPartyId);
    let relationship: RecipientRelationship;
    const attorney = roles.find((r) => r.role === "ATTORNEY");
    if (roles.some((r) => r.role === "OWNER")) {
      relationship = "OWNER";
    } else if (attorney) {
      if (!attorney.snapshot.procuracaoReference) {
        throw new ReleaseError(422, "RELEASE_INVALID", "procuracao_required", "An attorney recipient requires the power of attorney reference.");
      }
      relationship = "ATTORNEY";
    } else if (roles.some((r) => r.role === "DRIVER")) {
      relationship = "DRIVER";
    } else if (roles.length > 0) {
      relationship = "THIRD_PARTY";
    } else {
      const authorization = optionalString(body.recipient_authorization ?? body.recipientAuthorization, 200);
      if (!authorization) {
        throw new ReleaseError(422, "RELEASE_INVALID", "third_party_authorization_required", "A recipient outside the process people requires an explicit authorization.");
      }
      // O serviço entrega pessoa, retrato e origem. A gravação vincula o terceiro após as guardas do ato.
      relationship = "THIRD_PARTY";
      return {
        recipientName: party.displayName,
        recipientDocument: party.documentKey,
        recipientRelationship: relationship,
        recipientPartyId,
        invoiceRecipientRole,
        recipientRegistration: { partyId: party.id, processId, snapshot: buildPartySnapshot(party, { authorization }), source: "release" },
      };
    }
    return { recipientName: party.displayName, recipientDocument: party.documentKey, recipientRelationship: relationship, recipientPartyId, invoiceRecipientRole };
  }

  // A abertura padrão, a edição do retirador e a montagem do dossiê de reparo gravam os contatos resolvidos aqui.
  // Com pessoa escolhida na organização, os contatos atuais (PHONE e ADDRESS) completam o retrato campo a campo.
  // O corpo explícito prevalece. Do cadastro, entram apenas telefone válido e valores que cabem nas colunas.
  // Na troca de pessoa, null sinaliza contato ausente. setRecipient recusa se isso remover um contato obrigatório já gravado.
  private async resolveRecipientContacts(
    tenantId: string,
    explicit: RecipientContactFields,
    partyId: string | undefined,
    changedParty: boolean,
  ): Promise<RecipientContactFields> {
    if (!partyId) return explicit;
    const party = await this.parties!.findParty(tenantId, partyId);
    const current = (kind: "PHONE" | "ADDRESS") => party?.contacts.find((contact) => contact.isCurrent && contact.kind === kind);
    const phone = current("PHONE")?.phone;
    const address = current("ADDRESS");
    const fromParty: RecipientContactFields = {
      recipientPhone: isRecipientPhone(phone) ? phone : undefined,
      recipientPostalCode: address?.postalCode,
      recipientStreet: address?.street,
      recipientNumber: address?.number,
      recipientComplement: address?.complement,
      recipientNeighborhood: address?.neighborhood,
      recipientCity: address?.city,
      recipientState: address?.state,
    };
    return Object.fromEntries(
      (Object.keys(RECIPIENT_CONTACT_MAX) as Array<keyof RecipientContactFields>).map((field) => {
        const value = fromParty[field];
        const fits = value && value.length <= RECIPIENT_CONTACT_MAX[field] ? value : undefined;
        return [field, explicit[field] ?? fits ?? (changedParty ? null : undefined)];
      }),
    );
  }

  // GET /impound-processes/:id/release — a liberação em curso, ou a que já saiu, + checklist (impound:read).
  async get(actor: { tenantId: string; userId?: string; permissions?: readonly string[] }, processId: string): Promise<ReleaseView> {
    const scope = await this.requireScope(actor);
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    this.assertScopedToProcess(scope, { yardId: process.yardId, authorityId: process.profileId });
    const view = await this.repository.getReleaseViewForReading(actor.tenantId, normalizedId, process.status);
    if (!view) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "No release in progress for this process.");
    }
    const derived = await this.withDerivedYardExit(view);
    const approves = actor.permissions?.includes(RELEASE_PERMISSIONS.approve) && canAccessRequiredYard(scope, process.yardId);
    const approval = approves && actor.userId ? await this.readApproval(actor.tenantId, actor.userId, derived) : undefined;
    // A guia vazia só atende à guarda no caso integralmente pago no antigo, sem diárias esperadas no ERP.
    let legacyPaidInFull: boolean | undefined;
    if (actor.permissions?.includes("charging:read") && view.release.kind === "STANDARD" && process.status === "RELEASE_IN_PROGRESS") {
      const legacy = await this.readLegacyBilledPeriod(actor.tenantId, normalizedId);
      if (isLegacyPaidInFull(legacy, 0)) {
        const charges = await this.chargeState(actor.tenantId, normalizedId, new Date());
        legacyPaidInFull = charges !== undefined && isLegacyPaidInFull(legacy, charges.nAccrueAtFreeze);
      }
    }
    return { ...derived, approval, legacyPaidInFull, approvalUndo: this.approvalUndoFor(scope, process, derived.release, actor) };
  }

  // Autorização dada pelo portal ou ausente: vazio. A regra é a mesma da gravação, com o pátio e o veículo ainda dentro.
  private approvalUndoFor(
    scope: EffectiveUserAccessScope,
    process: ImpoundProcess,
    release: ImpoundRelease,
    actor: { userId?: string; permissions?: readonly string[] },
  ): ApprovalUndoView | undefined {
    if (!release.authorityApprovedAt || release.authorityCredentialId) return undefined;
    const allowed = Boolean(actor.userId)
      && canAccessRequiredYard(scope, process.yardId)
      && isVehicleInYard(release.kind, process.status)
      && mayUndoApproval({ approvedBy: release.authorityApprovedBy, actorId: actor.userId!, permissions: actor.permissions ?? [] });
    return { allowed };
  }

  // O que a tela precisa para autorizar: o documento pedido, os que servem e se a pessoa conferiu o sistema antigo.
  private async readApproval(tenantId: string, userId: string, view: ReleaseView): Promise<ReleaseApprovalView> {
    const documentType = releaseDocumentTypeFor(view.checks);
    if (view.release.authorityApprovedAt) {
      return { documentType, documents: [], checkedLegacy: false, samePersonReason: view.release.authoritySamePersonReason };
    }
    return { documentType, ...(await this.repository.readApproval({ tenantId, processId: view.release.processId, documentType, userId })) };
  }

  private async resolveActiveReleaseView(actor: { tenantId: string }, processId: string): Promise<ReleaseView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const view = await this.repository.getActiveReleaseView(actor.tenantId, normalizedId);
    if (!view) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "No release in progress for this process.");
    }
    return this.withDerivedYardExit(view);
  }

  private async readYardExitProof(release: ImpoundRelease) {
    return this.yardExitProof?.(release.tenantId, release.processId, {
      id: release.id,
      createdAt: release.createdAt,
      recipientPartyId: release.recipientPartyId ?? null,
      recipientVersion: release.recipientVersion ?? 0,
    }) ?? "missing_exit";
  }

  private async withDerivedYardExit(view: ReleaseView): Promise<ReleaseView> {
    if (!view.checks.some((check) => check.code === YARD_EXIT_INSPECTION_REQUIREMENT)) return view;
    const satisfied = (await this.readYardExitProof(view.release)) === "satisfied";
    return {
      ...view,
      checks: view.checks.map((check) =>
        check.code === YARD_EXIT_INSPECTION_REQUIREMENT ? { ...check, satisfied } : check,
      ),
    };
  }


  // POST /impound-processes/:id/release/start — SALTO A (release:process): abre a liberação + freeze T_stop.
  // Snapshot dos requisitos do perfil (I9). Gate-start: sem liberação em curso + freeze NÃO-retroativo.
  async start(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<ReleaseView> {
    const scope = await this.requireScope(actor);
    const normalizedId = parseRequiredUuid(processId, "processId");
    const occurredAt = new Date();
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    this.assertScopedToProcess(scope, { yardId: process.yardId, authorityId: process.profileId });
    // Checagem app do anti-dupla-liberação ANTES da FSM (o partial-unique é o backstop de DB sob corrida). Fica
    // aqui — e não só na guarda — porque, aberta uma liberação, o processo já é RELEASE_IN_PROGRESS e o portão 1
    // (legalidade) barraria com invalid_transition antes da guarda ver o alreadyInProgress. Reason correto p/ a UI.
    const alreadyInProgress = await this.repository.hasActiveRelease(actor.tenantId, normalizedId);
    if (alreadyInProgress) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_in_progress", "A release is already in progress for this process.");
    }
    const decision = resolveTransition(process, "RELEASE_IN_PROGRESS", { releaseStart: { alreadyInProgress, freezeRetroactive: false } });
    await this.assertNoActiveRenajud(actor.tenantId, normalizedId); // start
    await this.assertLegacyBilledPeriodConfirmed(actor.tenantId, normalizedId);
    await this.repository.assertNoActiveAuctionLot(actor.tenantId, normalizedId);
    const resolved = await this.resolveRecipientFields(actor, normalizedId, body);
    const contacts = await this.resolveRecipientContacts(actor.tenantId, parseRecipientContacts(body), resolved.recipientPartyId, false);
    const required = {
      recipient_name: resolved.recipientName,
      recipient_phone: contacts.recipientPhone,
      recipient_street: contacts.recipientStreet,
      recipient_number: contacts.recipientNumber,
      recipient_city: contacts.recipientCity,
      recipient_state: contacts.recipientState,
    };
    const missing = Object.entries(required).filter(([, value]) => !value?.trim()).map(([name]) => name);
    try {
      assertCreationRequirements("impoundRelease", required);
    } catch (error) {
      if (missing.length) throw new ReleaseError(422, "RELEASE_INVALID", "release_recipient_incomplete", `Required recipient fields: ${missing.join(", ")}.`);
      throw error;
    }
    const requirements = (await this.repository.loadReleaseRequirements(actor.tenantId, normalizedId)) ?? [];
    return this.repository.startReleaseAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      kind: "STANDARD", // PR-10a: caminho padrão. FOR_REPAIR = PR-10b.
      requirements,
      ...resolved,
      ...contacts,
      actorId: actor.userId,
      occurredAt,
      prepareChargeBasis: async (operations) => {
        const closing = await (operations
          ? operations.closeDailies()
          : this.closeDailies(actor.tenantId, normalizedId, occurredAt, actor.userId));
        if (closing.errors > 0) {
          throw new ReleaseError(
            409,
            "RELEASE_GUARD_FAILED",
            "release_daily_charges_unpostable",
            "Could not post required daily charges due to missing service or active tariff.",
          );
        }
        const chargeState = await (operations
          ? operations.readState()
          : this.chargeState(actor.tenantId, normalizedId, occurredAt));
        if (!chargeState) {
          throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_gate_unresolved", "Release gate state could not be resolved.");
        }
        // Congelar agora não pode deixar diárias já acumuladas cujo período termina depois de agora.
        const freezeRetroactive = chargeState.nDueNow < chargeState.persistedDailyCount;
        resolveTransition(process, "RELEASE_IN_PROGRESS", { releaseStart: { alreadyInProgress, freezeRetroactive } });
        return {
          expectedDailyCount: chargeState.nAccrueAtFreeze,
          enteredAt: process.enteredAt ?? null,
          frozenAt: process.frozenAt ?? occurredAt,
        };
      },
    });
  }

  // POST /impound-processes/:id/release/recipient — quem retira (release:process).
  async setRecipient(actor: { tenantId: string; userId?: string; permissions?: readonly string[] }, processId: string, body: RawRecord, expectedVersion?: string): Promise<ImpoundRelease> {
    const scope = await this.requireScope(actor);
    const process = await this.assertWriteScope(scope, actor, processId);
    const view = await this.resolveActiveReleaseView(actor, processId);
    // O corpo inteiro é validado antes; o terceiro é VALIDADO aqui, mas só REGISTRADO na transação da gravação.
    const requiredKeys = [
      ["recipient_name", "recipientName"], ["recipient_phone", "recipientPhone"],
      ["recipient_street", "recipientStreet"], ["recipient_number", "recipientNumber"],
      ["recipient_city", "recipientCity"], ["recipient_state", "recipientState"],
    ] as const;
    const removed = requiredKeys.filter(([snake, camel]) => {
      const key = Object.hasOwn(body, snake) ? snake : Object.hasOwn(body, camel) ? camel : undefined;
      return key !== undefined && (body[key] == null || (typeof body[key] === "string" && !(body[key] as string).trim()));
    }).map(([snake]) => snake);
    if (removed.length) throw new ReleaseError(422, "RELEASE_INVALID", "release_recipient_incomplete", `Required recipient fields: ${removed.join(", ")}.`);
    const explicit = parseRecipientContacts(body);
    const releaseDateInformed = await this.resolveReleaseDateInformed(actor.tenantId, process.yardId, body);
    const fields = await this.resolveRecipientFields(actor, view.release.processId, body);
    const { recipientRegistration, ...recipient } = fields;
    const partyId = recipient.recipientPartyId;
    const contacts = await this.resolveRecipientContacts(actor.tenantId, explicit, partyId, partyId !== view.release.recipientPartyId);
    const removedContacts = requiredKeys.slice(1).filter(([, camel]) => {
      const key = camel as keyof RecipientContactFields;
      return !!view.release[key] && contacts[key] === null;
    }).map(([snake]) => snake);
    if (removedContacts.length) throw new ReleaseError(422, "RELEASE_INVALID", "release_recipient_incomplete", `Required recipient fields: ${removedContacts.join(", ")}.`);
    return this.repository.setRecipient({
      tenantId: actor.tenantId,
      processId: view.release.processId,
      releaseId: view.release.id,
      ...recipient,
      ...contacts,
      releaseDateInformed,
      expectedVersion,
      readsPersonal: actor.permissions?.includes("parties:read_personal") ?? false,
      recipientRegistration, // gravado na transação
      actorId: actor.userId,
    });
  }

  // POST /impound-processes/:id/release/transport — modo de transporte + placa do transportador (release:process).
  // B-LEG-M01-06a (§1 item 3, T-01): sobrescreve a declaração enquanto a liberação está ativa e devolve a situação do
  // transportador; a trava é do consume. Ordem do precedente de setRecipient: escopo e processo PRIMEIRO (404 uniforme),
  // depois o corpo. findLatestReleaseByProcess acha também a liberação COMPLETED, para o 409 release_completed.
  async setTransport(
    actor: { tenantId: string; userId?: string; permissions?: readonly string[] },
    processId: string,
    body: RawRecord,
    expectedVersion?: string,
  ): Promise<{ readonly release: ImpoundRelease; readonly carrierCheck: CarrierCheckView | null }> {
    const scope = await this.requireScope(actor);
    const process = await this.assertWriteScope(scope, actor, processId);
    const latest = await this.repository.findLatestReleaseByProcess(actor.tenantId, process.id);
    if (!latest) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "No release in progress for this process.");
    }
    const { transportMode, carrierPlate } = parseTransport(body);
    if (!transportMode) {
      throw new ReleaseError(400, "RELEASE_INVALID", "invalid_transport_mode", "transport_mode is required.");
    }
    const release = await this.repository.setTransport({
      tenantId: actor.tenantId,
      releaseId: latest.id,
      transportMode,
      carrierPlate: carrierPlate ?? null,
      expectedVersion,
      readsPersonal: actor.permissions?.includes("parties:read_personal") ?? false,
      actorId: actor.userId,
    });
    const carrierCheck = transportMode === "THIRD_PARTY"
      ? await this.checkCarrier(actor.tenantId, process.yardId, carrierPlate!)
      : null;
    return { release, carrierCheck };
  }

  // As 3 flags de transportador do gate, iguais no consume e na saída para reparo (P-06-1=A). Só THIRD_PARTY exige
  // cadastro; sem placa (defensivo: rota e CHECK do banco já barram) conta como não cadastrado.
  private async resolveCarrierFlags(
    release: ImpoundRelease,
    yardId: string | undefined,
    occurredAt: Date,
  ): Promise<ReleaseForRepairCarrierFlags> {
    const none = { carrierNotRegistered: false, carrierAuthorizationMissing: false, carrierAuthorizationExpired: false };
    if (release.transportMode !== "THIRD_PARTY") return none;
    if (!release.carrierPlate) return { ...none, carrierNotRegistered: true };
    const zone = await this.resolveProcessTimezone(release.tenantId, yardId);
    const carrier = await this.repository.findAuthorizedCarrier(release.tenantId, release.carrierPlate, occurredAt, zone);
    return {
      carrierNotRegistered: carrier.denial === "not_registered",
      carrierAuthorizationMissing: carrier.denial === "authorization_missing",
      carrierAuthorizationExpired: carrier.denial === "authorization_expired",
    };
  }

  private async resolveReleaseDateInformed(tenantId: string, yardId: string | undefined, body: RawRecord): Promise<Date | undefined> {
    const value = body.release_date_informed ?? body.releaseDateInformed;
    return value === undefined ? undefined : parseReleaseDateInformed(value, new Date(), await this.resolveProcessTimezone(tenantId, yardId));
  }

  private async checkCarrier(tenantId: string, yardId: string | undefined, plate: string): Promise<CarrierCheckView> {
    const zone = await this.resolveProcessTimezone(tenantId, yardId);
    const resolution = await this.repository.findAuthorizedCarrier(tenantId, plate, new Date(), zone);
    return {
      registered: resolution.registered,
      authorized: resolution.authorized,
      authorizedUntil: resolution.authorizedUntil ? authorizationUntilIso(resolution.authorizedUntil) : null,
      reason: resolution.denial,
    };
  }

  // Fuso do pátio do processo para validação de data (parseReleaseDateInformed) e resolução do
  // transportador (findAuthorizedCarrier). Sem pátio ou sem leitor de pátios: America/Sao_Paulo —
  // mesmo fallback do consume sob lock (E3(b)).
  private async resolveProcessTimezone(tenantId: string, yardId: string | null | undefined): Promise<string> {
    const yard = yardId && this.termReaders ? await this.termReaders.yards.findYardById(tenantId, yardId) : undefined;
    return yard?.timezone ?? "America/Sao_Paulo";
  }

  // GET /impound-processes/:id/release/carrier-check?plate=… — consulta o transportador autorizado
  // (release:process). B-LEG-M01-06a (T-02): escopo e processo PRIMEIRO (404 uniforme anti-oráculo:
  // não revela placa/validade/existência fora do pátio do ator). A busca é tenant-scoped (tenant do
  // ator + withTenantRls); a placa da query NUNCA escolhe o tenant (A8). Não exige liberação em
  // curso (decisão de dev): a consulta serve ao preenchimento do transporte do processo.
  async carrierCheck(actor: { tenantId: string; userId?: string }, processId: string, query: RawRecord): Promise<CarrierCheckView> {
    const scope = await this.requireScope(actor);
    const process = await this.assertWriteScope(scope, actor, processId);
    const plate = parseCarrierPlate(query.plate);
    if (!plate) {
      throw new ReleaseError(400, "RELEASE_INVALID", "invalid_carrier_plate", "carrier_plate must be 7 alphanumeric characters (Brazilian plate format).");
    }
    return this.checkCarrier(actor.tenantId, process.yardId, plate);
  }

  // POST /impound-processes/:id/release/checks — marca UM requisito do checklist (release:process).
  async setRequirement(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<ReleaseRequirementCheck> {
    const scope = await this.requireScope(actor);
    // Validação pura do corpo (sem I/O e sem depender do processo): o 422 de requisito derivado não revela nada do
    // processo e vem antes da leitura do impound, como já vinha quando o recorte era pulado.
    const code = parseRequirementCode(body.code);
    if (isAutomaticallyManagedReleaseRequirement(code)) {
      throw new ReleaseError(
        422,
        "RELEASE_REQUIREMENT_AUTOMATIC",
        "requirement_automatic",
        "This release requirement is derived from custody documents and cannot be changed by the client.",
      );
    }
    await this.assertWriteScope(scope, actor, processId);
    const view = await this.resolveActiveReleaseView(actor, processId);
    return this.repository.setRequirementCheck({
      tenantId: actor.tenantId,
      releaseId: view.release.id,
      code,
      satisfied: parseSatisfied(body.satisfied),
      note: optionalString(body.note, 500),
      attachmentId: parseOptionalUuid(body.attachment_id ?? body.attachmentId, "attachmentId"),
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  // POST /impound-processes/:id/release/approve — autorização dada por dentro (release:approve). A mesma regra para todos:
  // documento guardado desta passagem, número dele, pátio que a pessoa alcança e duas pessoas (ou motivo). Idempotente.
  async approve(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<ImpoundRelease> {
    const scope = await this.requireScope(actor);
    const process = await this.assertWriteScope(scope, actor, processId);
    // Autoriza quem alcança o PÁTIO: o recorte por autoridade lê o processo, mas não autoriza a saída dele.
    if (!canAccessRequiredYard(scope, process.yardId)) throw approvalProcessNotFound();
    if (!actor.userId) throw new ReleaseError(403, "RELEASE_FORBIDDEN", "actor_required", "An authenticated user is required.");
    const view = await this.resolveActiveReleaseView(actor, processId);
    const release = await this.repository.approveWithDocument({
      tenantId: actor.tenantId,
      processId: process.id,
      releaseId: view.release.id,
      actorId: actor.userId,
      ...parseApproval(body),
    });
    if (release.authoritySamePersonReason && release.authorityApprovedBy && release.authorityApprovedAt) {
      await this.noticeSamePerson?.({ tenantId: actor.tenantId, processId: process.id, releaseId: release.id, approverId: release.authorityApprovedBy, approvedAt: release.authorityApprovedAt });
    }
    return release;
  }

  // POST /impound-processes/:id/release/revert — B-LEG-M09-05 (release:revert + impound:transition).
  async revert(
    actor: { tenantId: string; userId?: string; permissions?: readonly string[] },
    processId: string,
    body: RawRecord,
  ): Promise<ReleaseView> {
    const scope = await this.requireScope(actor);
    const normalizedId = parseRequiredUuid(processId, "processId");
    const occurredAt = new Date();
    await this.assertWriteScope(scope, actor, normalizedId);
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const reason = parseRevertReason(body.reason ?? body.reason_text ?? body.reasonText);
    const reference = parseRevertReference(body.reference ?? body.authority_reference ?? body.authorityReference);
    let clientActionId: string;
    try {
      clientActionId = parseRequiredUuid(body.client_action_id ?? body.clientActionId, "clientActionId");
    } catch {
      throw new ReleaseError(400, "RELEASE_INVALID", "invalid_client_action_id", "client_action_id must be a valid UUID.");
    }
    if (!actor.userId) throw new ReleaseError(403, "RELEASE_FORBIDDEN", "actor_required", "An authenticated user is required.");
    const requestHash = createHash("sha256").update(JSON.stringify({ reason, reference })).digest("hex");
    const returnProcessRequired = process.status === "RELEASED";
    if (returnProcessRequired) {
      return this.revertAfterExit(actor, scope, process, {
        tenantId: actor.tenantId, processId: normalizedId, reason, reference, actorUserId: actor.userId, clientActionId, requestHash, occurredAt,
      });
    }
    const replay = await this.repository.findReversalByClientAction(actor.tenantId, actor.userId, clientActionId);
    const view = replay
      ? { release: await this.repository.findReleaseById(actor.tenantId, replay.releaseId) }
      : await this.resolveActiveReleaseView(actor, normalizedId);
    if (!view.release) throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    if (!replay) {
      // Portão 1 + guarda de revogação RESOLVIDA pelo release.service (nunca pelo endpoint genérico de transição).
      resolveTransition(process, "ACTIVE_CUSTODY", { releaseRevert: { active: true } });
    }
    return this.repository.revertReleaseAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      releaseId: view.release.id,
      expectedFrom: "RELEASE_IN_PROGRESS",
      reason,
      reference,
      actorUserId: actor.userId,
      clientActionId,
      requestHash,
      occurredAt,
    });
  }

  // Depois da saída a revogação abre custódia no pátio: pede o alcance e a permissão da reentrada (rota /reentry).
  private async revertAfterExit(
    actor: { permissions?: readonly string[] },
    scope: EffectiveUserAccessScope,
    process: ImpoundProcess,
    input: Omit<RevertAfterExitInput, "yardId">,
  ): Promise<ReleaseView> {
    if (!canAccessRequiredYard(scope, process.yardId)) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (!actor.permissions?.includes("impound:create")) {
      throw new ReleaseError(403, "RELEASE_FORBIDDEN", "return_process_forbidden", "Revoking after the exit opens a new custody process and requires permission to create it.");
    }
    return this.repository.revertAfterExitAtomic({ ...input, yardId: process.yardId as string });
  }

  // POST /impound-processes/:id/release/approve/undo — B-AUTORIZACAO-INTERNA-DESFAZER. Quem pode, e sobre qual autorização,
  // decide-se sob a trava: aqui só o pedido e o pátio.
  async undoApproval(
    actor: { tenantId: string; userId?: string; permissions?: readonly string[] },
    processId: string,
    body: RawRecord,
  ): Promise<UndoApprovalResult> {
    const request = parseUndoApproval(body);
    const scope = await this.requireScope(actor);
    const process = await this.assertWriteScope(scope, actor, processId);
    if (!canAccessRequiredYard(scope, process.yardId)) throw approvalProcessNotFound(); // o recorte por autoridade só lê
    if (!actor.userId) throw new ReleaseError(403, "RELEASE_FORBIDDEN", "actor_required", "An authenticated user is required.");
    const result = await this.repository.undoInternalApproval({
      tenantId: actor.tenantId,
      processId: process.id,
      actorId: actor.userId,
      permissions: actor.permissions ?? [],
      ...request,
      requestHash: createHash("sha256").update(JSON.stringify({ reason: request.reason, approvedAt: request.approvedAt.toISOString() })).digest("hex"),
      occurredAt: new Date(),
    });
    if (!result.replayed) {
      await this.noticeUndo?.({
        tenantId: actor.tenantId, processId: process.id, releaseId: result.view.release.id, undoId: result.undoId, undoneById: actor.userId,
      });
    }
    return result;
  }

  // POST /impound-processes/:id/release/consume — SALTO B (impound:transition): consuma a liberação (I5 real).
  // As 5 pré-condições viram flags; resolveTransition (guardReleaseGate PURA) lança o 409 DISTINTO; a consumação
  // RE-VERIFICA sob lock e aplica o efeito atômico (RELEASE + release COMPLETED + vacate).
  async consume(actor: { tenantId: string; userId?: string }, processId: string, expectedVersion?: string): Promise<ReleaseView> {
    const scope = await this.requireScope(actor);
    const normalizedId = parseRequiredUuid(processId, "processId");
    const occurredAt = new Date();
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    this.assertScopedToProcess(scope, { yardId: process.yardId, authorityId: process.profileId });
    const view = await this.repository.getActiveReleaseView(actor.tenantId, normalizedId);
    if (!view) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "No release in progress for this process.");
    }
    await this.assertNoActiveRenajud(actor.tenantId, normalizedId); // consume
    await this.assertLegacyBilledPeriodConfirmed(actor.tenantId, normalizedId);
    // Conferência antecipada, sem efeito: "outra liberação" (revogada e reaberta) não pode aparecer como
    // "falta autorização". Quem decide é a da transação (consumeReleaseAtomic).
    assertReleaseFresh(view.release, expectedVersion, ALL_CONTENT); // versão antes dos portões
    resolveTransition(process, "RELEASED", { releaseGate: LEGALITY_ONLY_CONSUME_GATE });
    const chargeState = await this.chargeState(actor.tenantId, normalizedId, occurredAt);
    const consumeChargeState = chargeState;
    if (!consumeChargeState) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_gate_unresolved", "Release gate state could not be resolved.");
    }

    // O livro é fechado e estes quatro portões são reavaliados dentro de consumeReleaseAtomic. Usar o
    // snapshot anterior aqui recriaria o TOCTOU e impediria que a própria transação lançasse a diária faltante.
    const chargesMissing = false;
    const noChargesPosted = false;
    const debtsUnsettled = false;
    const reconciliationPending = false;
    const requirementUnmet = view.checks.some((check) =>
      check.required && !check.satisfied && check.code !== YARD_EXIT_INSPECTION_REQUIREMENT,
    );
    const authorityMissing = view.release.authorityApprovedAt === undefined;
    const recipientMissing = !view.release.recipientName;

    // B-LEG-M01-06a (R2): o gate do carrier vive no SERVIÇO — o guard puro não lê transport_mode. CONVENIADO/NULL
    // injetam false nas duas flags; THIRD_PARTY resolve o cadastro pelo MESMO método do carrier-check
    // (findAuthorizedCarrier, mesmo tenant e fuso do pátio) — o consume recusa third-party irregular mesmo sem
    // carrier-check chamado (A4/CA-04), e a revogação que correr entre aqui e o efeito é re-verificada sob
    // FOR UPDATE dentro de consumeReleaseAtomic (E3, mesmos reasons em RELEASE_GUARD_FAILED).
    const carrierFlags = await this.resolveCarrierFlags(view.release, process.yardId, occurredAt);
    // A6 (EM-M01-06a OPÇÃO A): telefone e rua do recebedor são exigidos em TODO consume — não só em third-party.
    const recipientContactMissing = !view.release.recipientPhone || !view.release.recipientStreet;

    // O Prisma torna a conferir a prova sob trava antes de consumar.
    if (!requirementUnmet && view.checks.some((check) => check.required && check.code === YARD_EXIT_INSPECTION_REQUIREMENT)) {
      const status = await this.readYardExitProof(view.release);
      if (status !== "satisfied") throw yardExitReleaseError(status);
    }

    // resolveTransition = portão 1 (RELEASE_IN_PROGRESS→RELEASED) + guardReleaseGate (PURA; reasons distintos).
    const decision = resolveTransition(process, "RELEASED", {
      releaseGate: { reconciliationPending, chargesMissing, noChargesPosted, debtsUnsettled, requirementUnmet, authorityMissing, recipientMissing, ...carrierFlags, recipientContactMissing },
    });

    const settledTotal = consumeChargeState.settledTotal;
    // Snapshot RELEASE §2.8: só refs/hashes/valores-string. ZERO CPF/nome/token do proprietário.
    const eventPayload: CanonicalValue = {
      event: "RELEASE",
      releaseId: view.release.id,
      authorityApprovalRef: maskAuthorityReference(view.release.authorityReference),
      settledTotal,
      requirementCodes: view.checks.filter((check) => check.required).map((check) => check.code).sort(),
      enteredAt: process.enteredAt ? process.enteredAt.toISOString() : null,
      releasedAt: occurredAt.toISOString(),
    };
    return this.repository.consumeReleaseAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      releaseId: view.release.id,
      expectedFrom: decision.from,
      settledTotal,
      overAccruedDailyIds: chargeState.overAccruedDailyIds,
      eventPayload,
      actorId: actor.userId,
      occurredAt,
      chargeBasis: {
        expectedDailyCount: chargeState.nAccrueAtFreeze,
        enteredAt: chargeState.enteredAt ?? null,
        frozenAt: chargeState.frozenAt ?? null,
      },
      closeDailiesInsideTransaction: true,
      expectedVersion,
    });
  }

  // POST /impound-processes/:id/release/for-repair/start (impound:transition) — SAÍDA p/ reparo (CTB art. 271 §2º /
  // Res. 1025 art. 23 §1º / D-Ω5P-13). Idempotente-para-frente: (1) sem dossiê FOR_REPAIR ativo → MONTA o dossiê
  // (IN_PROGRESS, sem transição/congelamento) e devolve 201 p/ o operador registrar recipient (release/recipient) e a
  // aprovação da autoridade (release/approve, release:approve); (2) com o dossiê FOR_REPAIR ativo → dispara a SAÍDA
  // (ACTIVE_CUSTODY→RELEASED_FOR_REPAIR), libera a vaga e suspende as diárias. Os débitos anteriores ficam abertos.
  async startForRepair(
    actor: { tenantId: string; userId?: string },
    processId: string,
    body: RawRecord,
    expectedVersion?: string,
    options: { readonly versionRequired?: boolean } = {},
  ): Promise<{ readonly view: ReleaseView; readonly transitioned: boolean }> {
    const scope = await this.requireScope(actor);
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    this.assertScopedToProcess(scope, { yardId: process.yardId, authorityId: process.profileId });
    await this.assertNoActiveRenajud(actor.tenantId, normalizedId); // repair
    const existing = await this.repository.getActiveReleaseView(actor.tenantId, normalizedId);

    // (1) MONTAR: sem liberação em curso ⇒ cria o dossiê FOR_REPAIR (deadline validado ≤60d) SEM transicionar.
    if (!existing) {
      if (expectedVersion !== undefined) throw releaseReplacedError();
      // Só a partir de ACTIVE_CUSTODY se pode preparar a saída — evita dossiê órfão (reason FSM invalid_transition).
      if (process.status !== "ACTIVE_CUSTODY") {
        throw new ReleaseError(409, "RELEASE_TRANSITION_INVALID", "invalid_transition", `Cannot start a repair release from status ${process.status}.`);
      }
      await this.repository.assertNoActiveAuctionLot(actor.tenantId, normalizedId);
      const timezone = await this.resolveProcessTimezone(actor.tenantId, process.yardId);
      const repairDeadline = parseRepairDeadline(body.repair_deadline ?? body.repairDeadline, new Date(), timezone);
      const transport = parseTransport(body);
      const explicit = parseRecipientContacts(body);
      const releaseDateInformed = await this.resolveReleaseDateInformed(actor.tenantId, process.yardId, body);
      const fields = await this.resolveRecipientFields(actor, normalizedId, body);
      const view = await this.repository.startForRepairDossier({
        tenantId: actor.tenantId,
        processId: normalizedId,
        expectedStatus: "ACTIVE_CUSTODY",
        repairDeadline,
        ...transport,
        releaseDateInformed,
        ...fields,
        ...(await this.resolveRecipientContacts(actor.tenantId, explicit, fields.recipientPartyId, false)),
        actorId: actor.userId,
      });
      return { view, transitioned: false };
    }

    assertReleaseFresh(existing.release, expectedVersion, ALL_CONTENT);
    // Há liberação em curso: só a FOR_REPAIR habilita a SAÍDA.
    if (existing.release.kind !== "FOR_REPAIR") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_in_progress", "A standard release is already in progress for this process.");
    }
    // F1 — a SAÍDA exige a versão (na MONTAGEM não há versão).
    if (options.versionRequired && expectedVersion === undefined) throw versionRequiredError();

    // (2) SAÍDA: gate PURO (deadline presente + autoridade + quem-transporta). resolveTransition barra a dupla-saída
    // (processo já RELEASED_FOR_REPAIR ⇒ from===to ⇒ 409 invalid_transition).
    const repairDeadlineValid = existing.release.repairDeadline !== undefined;
    const authorityMissing = existing.release.authorityApprovedAt === undefined;
    const recipientMissing = !existing.release.recipientName;
    // B-LEG-M01-06a (P-06-1=A, C3 passo 7): paridade de carrier com o consume — mesma resolução do serviço
    // (findAuthorizedCarrier, mesmo tenant e fuso do pátio); CONVENIADO/NULL não exigem cadastro (A14). A
    // revogação que correr entre aqui e o efeito é re-verificada sob FOR UPDATE dentro de exitForRepairAtomic
    // (E3 espelho, mesmos reasons em RELEASE_GUARD_FAILED — T-19/M15). recipientContactMissing NÃO se aplica
    // à saída para reparo (só ao consume — A6/T-10).
    const occurredAt = new Date();
    const carrierFlags = await this.resolveCarrierFlags(existing.release, process.yardId, occurredAt);
    const decision = resolveTransition(process, "RELEASED_FOR_REPAIR", {
      releaseForRepair: { repairDeadlineValid, authorityMissing, recipientMissing, ...carrierFlags },
    });
    const view = await this.repository.exitForRepairAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      releaseId: existing.release.id,
      expectedFrom: decision.from,
      expectedVersion,
      actorId: actor.userId,
      occurredAt,
    });
    return { view, transitioned: true };
  }

  // POST /impound-processes/:id/release/for-repair/return (impound:transition) — RETORNO do reparo
  // (RELEASED_FOR_REPAIR→ACTIVE_CUSTODY). Guarda LEVE (só legalidade + dossiê FOR_REPAIR ativo). Marca o dossiê
  // RETURNED (libera o partial-unique p/ a restituição definitiva pelo caminho padrão do PR-10a). NÃO congela.
  async returnFromRepair(actor: { tenantId: string; userId?: string }, processId: string): Promise<ReleaseView> {
    const scope = await this.requireScope(actor);
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    this.assertScopedToProcess(scope, { yardId: process.yardId, authorityId: process.profileId });
    const existing = await this.repository.getActiveReleaseView(actor.tenantId, normalizedId);
    const forRepairActive = existing !== undefined && existing.release.kind === "FOR_REPAIR";
    // resolveTransition: portão 1 (RELEASED_FOR_REPAIR→ACTIVE_CUSTODY) + guardReleaseForRepairReturn (forRepairActive).
    const decision = resolveTransition(process, "ACTIVE_CUSTODY", {
      releaseForRepairReturn: { forRepairActive },
    });
    return this.repository.returnFromRepairAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      releaseId: existing!.release.id,
      expectedFrom: decision.from,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }
}

// ── runtime (env-gate memory×prisma), espelha charge.service.ts / impound.notifications.service.ts ──────────────
const memoryChargeService = createMemoryChargeService();
const memoryReleaseRepository = new InMemoryReleaseRepository(
  getMemoryImpoundRepositoryForTests(),
  getMemoryYardRepositoryForTests(),
  async (tenantId, processId) => {
    const { getMemoryAttachmentRepositoryForTests } = await import("../attachments/attachment.service.js");
    return getMemoryAttachmentRepositoryForTests().listAttachments(
      tenantId,
      "custody_document",
      processId,
    );
  },
  (input) => memoryChargeService.accrueProcess(input.tenantId, input.processId, input.occurredAt, input.actorId),
  (tenantId, processId) => memoryChargeService.getReleaseChargeState(tenantId, processId, new Date()),
  (input) => memoryChargeService.reconcileRemovalToExit(input),
  async (input) => {
    const { getMemoryPresentationRepositoryForTests } = await import("../impound/impound.presentation.service.js");
    const repo = getMemoryPresentationRepositoryForTests();
    repo.registerForRepairReleaseForTests({ id: input.releaseId, tenantId: input.tenantId, processId: input.processId, kind: "FOR_REPAIR", status: "AUTHORIZED", repairDeadline: input.repairDeadline });
    await repo.createFromForRepairRelease({ tenantId: input.tenantId, processId: input.processId, actorId: input.actorId });
  },
  async (input) => {
    const { getMemoryPresentationRepositoryForTests } = await import("../impound/impound.presentation.service.js");
    await getMemoryPresentationRepositoryForTests().closeOpenForRelease({ tenantId: input.tenantId, releaseId: input.releaseId, presentedAt: input.presentedAt, actorId: input.actorId });
  },
  // F1 — o terceiro entra NO PROCESSO dentro da "transação" da gravação; memória: single-thread, mesmo repositório singleton.
  (input) => createMemoryProcessPartyService().registerRecipient(input),
);
let defaultReleaseServicePromise: Promise<ReleaseService> | undefined;
let memoryTermAccessScopes: UserAccessScopeReader | undefined;

export function setMemoryReleaseTermAccessScopesForTests(reader: UserAccessScopeReader): void {
  memoryTermAccessScopes = reader;
}

function memoryReleaseTermReaders(): ReleaseTermReaders {
  const impound = getMemoryImpoundRepositoryForTests();
  return {
    accessScopes: memoryTermAccessScopes ?? { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    yards: getMemoryYardRepositoryForTests(),
    branches: getMemoryBranchRepositoryForTests(),
    vehicleTypes: getMemoryVehicleTypeRepositoryForTests(),
    processParties: getMemoryProcessPartyRoleRepositoryForTests(),
    parties: getMemoryPartyRepositoryForTests(),
    events: impound,
    chargeTermItems: createMemoryChargeTermItemsReader(),
  };
}

export function buildPrismaReleaseTermReaders(client: PrismaClient): ReleaseTermReaders {
  return {
    accessScopes: new RlsUserAccessScopeRepository(client),
    yards: new RlsPrismaYardRepository(client),
    branches: new RlsPrismaBranchRepository(client),
    vehicleTypes: new RlsPrismaVehicleTypeRepository(client),
    processParties: new RlsPrismaProcessPartyRoleRepository(client),
    parties: new RlsPrismaPartyRepository(client),
    events: new RlsPrismaImpoundRepository(client),
    chargeTermItems: buildPrismaChargeTermItemsReader(client),
  };
}

export function createMemoryReleaseService(): ReleaseService {
  return new ReleaseService(
    memoryReleaseRepository,
    getMemoryImpoundRepositoryForTests(),
    (tenantId, processId, now) => memoryChargeService.getReleaseChargeState(tenantId, processId, now),
    (tenantId, processId, now, actorId) => memoryChargeService.accrueProcess(tenantId, processId, now, actorId),
    createMemoryProcessPartyService(),
    memoryReleaseTermReaders(),
    // B-LEG-M02-04b-serv (E2.7/A5): espelho memória do lambda prisma — a MESMA função pura decide.
    async (tenantId, processId, release) => {
      const exit = await getMemoryChecklistRepositoryForTests().getCurrentYardExitRun({ tenantId, processId });
      if (!exit) return "missing_exit";
      return evaluateYardExitProof(proofInputFromRunDetails(exit, release)).status;
    },
    async (tenantId, processId) => memoryReleaseRepository.readLegacyBilledPeriodForTests(tenantId, processId),
  );
}

export function getMemoryReleaseRepositoryForTests(): InMemoryReleaseRepository {
  return memoryReleaseRepository;
}

export async function createDefaultReleaseService(): Promise<ReleaseService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryReleaseService();
  }
  defaultReleaseServicePromise ??= createPrismaReleaseService();
  return defaultReleaseServicePromise;
}

export function resetReleaseRuntimeForTests(): void {
  memoryReleaseRepository.reset();
  memoryTermAccessScopes = undefined;
  defaultReleaseServicePromise = undefined;
}

async function createPrismaReleaseService(): Promise<ReleaseService> {
  const { prisma } = await import("../../database/prisma.js");
  const { createPrismaReleaseRepository } = await import("./release-prisma.repository.js");
  const { createPrismaImpoundRepository } = await import("../impound/impound-prisma.repository.js");
  const { createDefaultChargeService } = await import("../charging/charge.service.js");
  const { createDefaultProcessPartyService } = await import("../parties/process-party.service.js");
  const { createPrismaChecklistRepository } = await import("../checklists/checklist-prisma.repository.js");
  const [repository, impound, chargeService, parties, checklists] = await Promise.all([
    createPrismaReleaseRepository(),
    createPrismaImpoundRepository(),
    createDefaultChargeService(),
    createDefaultProcessPartyService(),
    createPrismaChecklistRepository(),
  ]);
  return new ReleaseService(
    repository,
    impound,
    (tenantId, processId, now) => chargeService.getReleaseChargeState(tenantId, processId, now),
    (tenantId, processId, now, actorId) => chargeService.accrueProcess(tenantId, processId, now, actorId),
    parties,
    buildPrismaReleaseTermReaders(prisma),
    async (tenantId, processId, releaseRef) => {
      const exit = await checklists.getCurrentYardExitRun({ tenantId, processId });
      if (!exit) return "missing_exit";
      // E2.10: a versão do retirante mora na cadeia de eventos (sem coluna nova); o portão do consume lê a
      // MESMA fonte na sua transação — as duas portas não podem divergir (A5).
      const recipientVersion = await repository.readRecipientVersion(tenantId, processId, releaseRef.id);
      const release = { ...releaseRef, recipientVersion };
      return evaluateYardExitProof(proofInputFromRunDetails(exit, release)).status;
    },
    createPrismaLegacyBilledPeriodReader(prisma),
    createSamePersonNotice({
      readAudience: readSamePersonAudience(prisma),
      notifications: async () => (await import("../notifications/notification.service.js")).createDefaultNotificationService(),
    }),
    createUndoNotice({
      readAudience: readSamePersonAudience(prisma),
      notifications: async () => (await import("../notifications/notification.service.js")).createDefaultNotificationService(),
    }),
  );
}

function joinAddress(
  street: string | null | undefined,
  number: string | null | undefined,
  district: string | null | undefined,
  city: string | null | undefined,
  state: string | null | undefined,
): string {
  return [[street, number].filter(Boolean).join(", "), district, city, state].filter(Boolean).join(" - ");
}
