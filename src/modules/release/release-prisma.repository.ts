import { recipientWasChanged } from "./release-recipient-change.js";
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { moneyToCents } from "../charging/charge.validators.js";
import { closeDailiesInReleaseTransaction, reconcileRemovalToExitInReleaseTransaction } from "../charging/charge.accrual.service.js";
import { createLockedChargeReader } from "../charging/charge-locked-reader.js";
import { evaluateYardExitProof, proofInputFromRunDetails, type YardExitProofStatus } from "../checklists/yard-exit-proof.js";
import { assertPhysicalExitAllowedTx, hasActiveRenajudTx } from "../impound/impound-renajud.js";
import { PrismaImpoundRepository } from "../impound/impound-prisma.repository.js";
import { YardTransferReader } from "../impound/impound-yard-transfer.js";
import { computeEventHash, genesisHash } from "../impound/impound.hashchain.js";
import { appendOutboxEventTx, buildOutboxPayloadFromCustodyEvent } from "../impound/impound.outbox.repository.js";
import type { CanonicalValue, CustodyEventType, ImpoundStatus } from "../impound/impound.types.js";
import { canAccessRequiredYard, resolveActorAccessScope, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { acceptedCustodyDocuments, custodyDocumentProofSelect, legacyCheckByWhere, storedCustodyDocumentWhere, type StoredCustodyDocument } from "./custody-document-proof.js";
import { approvalProcessNotFound as processNotFound, documentRequired, releaseDocumentTypeFor, secondPersonRequired } from "./release-approval.js";
import { syncCustodyDocumentReleaseRequirements } from "./release-document-requirements.prisma.js";
import { activeAuctionLotError, assertCarrierAuthorized, onlineReversalPendingError, resolveCarrierFromRows, type ReleaseRepository } from "./release.repository.js";
import { PrismaProcessPartyRoleRepository } from "../parties/process-party-prisma.repository.js";
import { ALL_CONTENT, RECIPIENT_GROUP, TRANSPORT_GROUP, assertReleaseFresh, planContentWrite, releaseReplacedError } from "./release-version.js";
import type { FieldVersionStamp, FieldVersions } from "./release.types.js";
import {
  approvalChanged,
  approvedInPortal,
  authorityMissing,
  isReleaseHalted,
  isVehicleInYard,
  mayUndoApproval,
  releaseNotActive,
  undoClientActionPayloadMismatch,
  undoNotAllowed,
  vehicleAlreadyLeft,
} from "./release-approval-undo.js";
import { assertLegacyBilledPeriodConfirmedTx, isLegacyPaidInFull } from "./release-legacy-billed-period.js";
import { assertNoActiveRenajudTx } from "./release-renajud-guard.js";
import { FiscalReversalGuard } from "../fiscal/fiscal-reversal.guard.js";
import {
  ReleaseError,
  type ApproveReleaseInput,
  type ApproveWithDocumentInput,
  type CarrierResolution,
  type ConsumeReleaseInput,
  type ExitForRepairInput,
  type ImpoundRelease,
  type RecipientRegistration,
  type RecipientRelationship,
  type ReleaseApprovalDocument,
  type ReleaseApprovalQuery,
  type ReleaseKind,
  type ReleaseAuthorityReversal,
  type ReleaseRequirementCheck,
  type ReleaseStatus,
  type ReleaseView,
  type RequirementSnapshot,
  type ReturnFromRepairInput,
  type RevertAfterExitInput,
  type RevertReleaseInput,
  type SetRecipientInput,
  type SetRequirementCheckInput,
  type SetTransportInput,
  type StartForRepairInput,
  type StartReleaseInput,
  type TransportMode,
  type UndoApprovalInput,
  type UndoApprovalResult,
} from "./release.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type LockedProcessRow = {
  readonly status: string;
  readonly yard_id: string | null;
  readonly entered_at: Date | null;
  readonly frozen_at: Date | null;
  readonly custody_seq_head: number;
  readonly custody_hash_head: string | null;
};

const ACTIVE_STATUSES = ["IN_PROGRESS", "AUTHORIZED"];

// F1 (G-02) — marcador que consumeReleaseAtomic devolve quando o reajuste do reboque é gravado mas há dívida.
// O wrapper RLS espera a transação confirmar o reajuste e SÓ ENTÃO lança release_debts_unsettled.
const REMOVAL_ADJUSTED = Symbol.for("release.removal_adjusted") as unknown as ReleaseView;

// B-LEG-M02-04b-serv (E2.6/E2.7): o portão do consume NÃO interpreta mais a saída por conta própria — monta a
// MESMA entrada que o GET de comparação e o GET derivado da liberação dão a `evaluateYardExitProof` (função
// pura única, A5) e só traduz o veredito em 409. Reasons estáveis por estado da prova.
const YARD_EXIT_GATE_REASONS: Partial<Record<YardExitProofStatus, { readonly reason: string; readonly message: string }>> = {
  missing_exit: { reason: "yard_exit_inspection_pending", message: "The current yard exit inspection must be completed before release." },
  not_final: { reason: "yard_exit_inspection_pending", message: "The current yard exit inspection must be completed before release." },
  not_bound_to_release: { reason: "yard_exit_not_bound_to_release", message: "The yard exit inspection must be performed inside this release." },
  recipient_signature_pending: { reason: "yard_exit_recipient_signature_pending", message: "The release recipient must sign (or refuse with reason and two witnesses) the yard exit inspection." },
  signature_recipient_changed: { reason: "yard_exit_signature_recipient_changed", message: "The release recipient changed after the signature; collect the signature again." },
  acknowledgement_pending: { reason: "yard_exit_acknowledgement_pending", message: "The release recipient must acknowledge the yard exit inspection." },
  recipient_mismatch: { reason: "yard_exit_acknowledgement_pending", message: "Yard exit differences require the current recipient acknowledgement and observation." },
  observation_missing: { reason: "yard_exit_acknowledgement_pending", message: "Yard exit differences require the current recipient acknowledgement and observation." },
  acknowledgement_recipient_changed: { reason: "yard_exit_acknowledgement_recipient_changed", message: "The release recipient changed after the acknowledgement; acknowledge again." },
  refusal_incomplete: { reason: "yard_exit_refusal_incomplete", message: "Yard exit refusal requires a reason and two distinct witnesses." },
};

// Repositório de baixo nível sobre um executor de tx. startReleaseAtomic/consumeReleaseAtomic rodam FOR UPDATE do
// processo + INSERT/UPDATE da liberação + append do CustodyEvent (RÉPLICA FIEL de charge-prisma:appendChargeEventTx
// reusando só as PURAS computeEventHash/genesisHash — NÃO edita o código probatório do impound) — tudo na MESMA tx.
export class PrismaReleaseRepository implements ReleaseRepository {
  private readonly fiscalRito: FiscalReversalGuard;
  constructor(private readonly client: PrismaExecutor) {
    this.fiscalRito = new FiscalReversalGuard(client);
  }

  async assertNoActiveAuctionLot(tenantId: string, processId: string): Promise<void> {
    const lot = await new PrismaImpoundRepository(this.client).findActiveAuctionLot(tenantId, processId);
    if (lot) throw activeAuctionLotError(lot.name);
  }

  private async registerRecipient(input: {
    tenantId: string; processId: string; actorId?: string; recipientRegistration?: RecipientRegistration;
  }): Promise<void> {
    const registration = input.recipientRegistration;
    if (!registration) return;
    await new PrismaProcessPartyRoleRepository(this.client).create({
      tenantId: input.tenantId,
      processId: input.processId,
      partyId: registration.partyId,
      role: "RECIPIENT",
      snapshot: registration.snapshot,
      source: registration.source,
      actorId: input.actorId,
    });
  }

  async loadReleaseRequirements(tenantId: string, processId: string): Promise<readonly RequirementSnapshot[] | undefined> {
    const rows = await this.client.$queryRaw<Array<{ release_requirements: unknown }>>`
      SELECT ip.regime_release_requirements AS release_requirements
      FROM impound_processes ip
      WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ${processId}::uuid
    `;
    if (rows.length === 0) return undefined;
    return normalizeRequirements(rows[0].release_requirements);
  }

  async getActiveReleaseView(tenantId: string, processId: string): Promise<ReleaseView | undefined> {
    const row = await this.client.impoundRelease.findFirst({
      where: { tenant_id: tenantId, process_id: processId, status: { in: ACTIVE_STATUSES } },
      orderBy: [{ created_at: "desc" }],
    });
    if (!row) return undefined;
    const checks = await this.client.releaseRequirementCheck.findMany({
      where: { tenant_id: tenantId, release_id: row.id },
      orderBy: [{ code: "asc" }],
    });
    return { release: mapRelease(row), checks: checks.map(mapCheck) };
  }

  async getReleaseViewForReading(tenantId: string, processId: string, processStatus: ImpoundStatus): Promise<ReleaseView | undefined> {
    const active = await this.getActiveReleaseView(tenantId, processId);
    if (active || processStatus !== "RELEASED") return active;
    const completed = await this.client.impoundRelease.findFirst({
      where: { tenant_id: tenantId, process_id: processId, status: "COMPLETED" },
      orderBy: [{ released_at: { sort: "desc", nulls: "last" } }, { created_at: "desc" }],
      select: { id: true, authority_reversals: { select: { id: true }, take: 1 } },
    });
    return completed && completed.authority_reversals.length === 0 ? this.releaseViewById(tenantId, completed.id) : undefined;
  }

  async hasActiveRelease(tenantId: string, processId: string): Promise<boolean> {
    const count = await this.client.impoundRelease.count({
      where: { tenant_id: tenantId, process_id: processId, status: { in: ACTIVE_STATUSES } },
    });
    return count > 0;
  }

  async hasActiveRenajud(tenantId: string, processId: string): Promise<boolean> {
    return hasActiveRenajudTx(this.client, tenantId, processId);
  }

  async findReleaseById(tenantId: string, releaseId: string): Promise<ImpoundRelease | undefined> {
    const row = await this.client.impoundRelease.findFirst({ where: { tenant_id: tenantId, id: releaseId } });
    return row ? mapRelease(row) : undefined;
  }

  async findLatestReleaseByProcess(tenantId: string, processId: string): Promise<ImpoundRelease | undefined> {
    // B-LEG-M01-06a (T-01): última liberação do processo independente do status — o setTransport da rota
    // precisa do id da COMPLETED para o 409 release_completed sair do próprio repositório.
    const row = await this.client.impoundRelease.findFirst({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: [{ created_at: "desc" }],
    });
    return row ? mapRelease(row) : undefined;
  }

  async findReversalByClientAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<ReleaseAuthorityReversal | undefined> {
    const row = await this.client.releaseAuthorityReversal.findFirst({
      where: { tenant_id: tenantId, actor_user_id: actorUserId, client_action_id: clientActionId },
    });
    return row ? mapReleaseReversal(row) : undefined;
  }

  async startReleaseAtomic(input: StartReleaseInput): Promise<ReleaseView> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    await new YardTransferReader(this.client).assertNoOpen(input.tenantId, input.processId);
    await assertLegacyBilledPeriodConfirmedTx(this.client, input.tenantId, input.processId, "start");
    await assertNoActiveRenajudTx(this.client, input.tenantId, input.processId, "start");
    if (locked.status !== input.expectedFrom) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    // A inclusão em lote trava esta mesma linha do processo.
    await this.assertNoActiveAuctionLot(input.tenantId, input.processId);
    const chargeBasis = input.prepareChargeBasis
      ? await input.prepareChargeBasis({
        closeDailies: () => closeDailiesInReleaseTransaction(input, this.client),
        readState: () => createLockedChargeReader(this.client).getReleaseChargeState(input.tenantId, input.processId, input.occurredAt),
      })
      : input.chargeBasis;
    const startEffectiveFrozenAt = locked.frozen_at ?? input.occurredAt;
    if (!sameChargeBasis(locked, startEffectiveFrozenAt, chargeBasis)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const startDailyCountRows = await this.client.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n
      FROM process_charges
      WHERE tenant_id = ${input.tenantId}::uuid
        AND process_id = ${input.processId}::uuid
        AND kind = 'DAILY'
    `;
    const startDailyCount = startDailyCountRows[0]?.n ?? 0;
    if (startDailyCount < chargeBasis.expectedDailyCount) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_daily_charges_missing", "Required daily charges are still missing from the ledger.");
    }
    // As diárias podem ter avançado a cabeça da cadeia dentro desta mesma transação.
    const startHead = input.prepareChargeBasis ? (await this.lockProcess(input.tenantId, input.processId))! : locked;
    let releaseRow;
    try {
      releaseRow = await this.client.impoundRelease.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          kind: input.kind,
          status: "IN_PROGRESS",
          recipient_name: input.recipientName ?? null,
          recipient_document: input.recipientDocument ?? null,
          recipient_relationship: input.recipientRelationship ?? null,
          recipient_party_id: input.recipientPartyId ?? null,
          invoice_recipient_role: input.invoiceRecipientRole ?? null,
          recipient_phone: input.recipientPhone ?? null,
          recipient_postal_code: input.recipientPostalCode ?? null,
          recipient_street: input.recipientStreet ?? null,
          recipient_number: input.recipientNumber ?? null,
          recipient_complement: input.recipientComplement ?? null,
          recipient_neighborhood: input.recipientNeighborhood ?? null,
          recipient_city: input.recipientCity ?? null,
          recipient_state: input.recipientState ?? null,
          created_by: input.actorId ?? null,
          updated_by: input.actorId ?? null,
        },
      });
    } catch (error) {
      // Backstop de DB: o partial-unique impound_releases_active_release_key barra a 2ª liberação em curso.
      if (isUniqueViolation(error)) {
        throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_in_progress", "A release is already in progress for this process.");
      }
      throw error;
    }
    for (const requirement of input.requirements) {
      await this.client.releaseRequirementCheck.create({
        data: {
          tenant_id: input.tenantId,
          release_id: releaseRow.id,
          code: requirement.code,
          label: requirement.label,
          required: requirement.required,
          satisfied: false,
        },
      });
    }
    await this.registerRecipient(input);
    // Documento anexado ANTES da abertura conta no snapshot recém-criado. O lock do processo serializa
    // este nascimento com upload/remoção de custody_document no repositório de anexos.
    await syncCustodyDocumentReleaseRequirements(this.client, {
      tenantId: input.tenantId,
      processId: input.processId,
      releaseId: releaseRow.id,
    });
    // Salto A: freeze T_stop (só se ainda não congelado) + status RELEASE_IN_PROGRESS + STATUS_CHANGE na cadeia.
    await this.client.impoundProcess.update({
      where: { id: input.processId },
      data: {
        status: "RELEASE_IN_PROGRESS",
        ...(locked.frozen_at ? {} : { frozen_at: input.occurredAt }),
      },
    });
    await this.appendEventTx(input.tenantId, input.processId, startHead, {
      type: "STATUS_CHANGE",
      payload: { from: input.expectedFrom, to: "RELEASE_IN_PROGRESS", reason: "release_started" },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    await reconcileRemovalToExitInReleaseTransaction({
      tenantId: input.tenantId,
      processId: input.processId,
      releaseId: releaseRow.id,
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    }, this.client);
    const checks = await this.client.releaseRequirementCheck.findMany({
      where: { tenant_id: input.tenantId, release_id: releaseRow.id },
      orderBy: [{ code: "asc" }],
    });
    return { release: mapRelease(releaseRow), checks: checks.map(mapCheck) };
  }

  async setRecipient(input: SetRecipientInput): Promise<ImpoundRelease> {
    // Impasse com a conclusão: o terceiro toca a linha do processo (FK). Travar o PROCESSO primeiro, depois a liberação.
    const target = { processId: input.processId, releaseId: input.releaseId };
    const lockedProcess = await this.lockProcess(input.tenantId, target.processId); // processo antes da liberação
    if (!lockedProcess) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const current = await this.lockRelease(input.tenantId, target.releaseId); // recipiente: processo travado antes
    if (!current) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    if (!ACTIVE_STATUSES.includes(current.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    const patch: Record<string, unknown> = {
      recipientPartyId: input.recipientPartyId,
      recipientName: input.recipientName,
      recipientDocument: input.recipientDocument,
      recipientRelationship: input.recipientRelationship,
      invoiceRecipientRole: input.invoiceRecipientRole,
      releaseDateInformed: input.releaseDateInformed,
      recipientPhone: input.recipientPhone,
      recipientPostalCode: input.recipientPostalCode,
      recipientStreet: input.recipientStreet,
      recipientNumber: input.recipientNumber,
      recipientComplement: input.recipientComplement,
      recipientNeighborhood: input.recipientNeighborhood,
      recipientCity: input.recipientCity,
      recipientState: input.recipientState,
    };
    const plan = planContentWrite(current, patch, input.expectedVersion, RECIPIENT_GROUP, {
      id: input.actorId,
      readsPersonal: input.readsPersonal === true,
    });
    if (!plan) {
      return { ...current, recipientVersion: await this.readRecipientVersion(input.tenantId, input.processId, input.releaseId) };
    }
    // Terceiro registrado NO PROCESSO dentro da MESMA transação, depois da conferência da versão.
    await this.registerRecipient(input);
    // B-LEG-M02-04b-serv (E2.10): informar pessoa SEM terceiro desvincula o terceiro anterior (o retrato de
    // texto nunca herda o vínculo de quem foi trocado); fora do grupo de pessoa, o vínculo não se toca.
    const informsPerson = input.recipientPartyId !== undefined || input.recipientName !== undefined || input.recipientDocument !== undefined;
    const recipientPartyIdPatch = informsPerson ? (input.recipientPartyId ?? null) : undefined;
    const recipientChanged = recipientWasChanged(current, input);
    const updated = await this.client.impoundRelease.update({
      where: { id: input.releaseId },
      data: {
        recipient_name: input.recipientName,
        recipient_document: input.recipientDocument,
        recipient_relationship: input.recipientRelationship,
        recipient_party_id: recipientPartyIdPatch,
        invoice_recipient_role: input.invoiceRecipientRole,
        release_date_informed: input.releaseDateInformed,
        recipient_phone: input.recipientPhone,
        recipient_postal_code: input.recipientPostalCode,
        recipient_street: input.recipientStreet,
        recipient_number: input.recipientNumber,
        recipient_complement: input.recipientComplement,
        recipient_neighborhood: input.recipientNeighborhood,
        recipient_city: input.recipientCity,
        recipient_state: input.recipientState,
        content_version: plan.contentVersion,
        field_versions: plan.fieldVersions as Prisma.InputJsonValue,
        updated_by: input.actorId,
      },
    });
    // A troca do retirante MARCA a cadeia de custódia na mesma transação (a versão da prova de saída vem daí).
    if (recipientChanged) await this.appendRecipientChangedEvent(input, lockedProcess);
    const recipientVersion = await this.readRecipientVersion(input.tenantId, input.processId, input.releaseId);
    return { ...mapRelease(updated), recipientVersion };
  }

  /**
   * B-LEG-M02-04b-serv (E2.10): a troca de retirante entra na cadeia de custódia com payload portando SÓ o id
   * da liberação — nome/documento nunca vão ao evento, ao hash-chain ou à auditoria (§2.8).
   */
  private async appendRecipientChangedEvent(input: SetRecipientInput, head: LockedProcessRow): Promise<void> {
    await this.appendEventTx(input.tenantId, input.processId, head, {
      type: "RELEASE_RECIPIENT_CHANGED",
      payload: { releaseId: input.releaseId },
      occurredAt: new Date(),
      actorId: input.actorId,
    });
  }

  /** E2.10: versão do retirante = seq do último RELEASE_RECIPIENT_CHANGED da liberação (0 = nunca trocou). */
  async readRecipientVersion(tenantId: string, processId: string, releaseId: string): Promise<number> {
    const rows = await this.client.$queryRaw<Array<{ n: number }>>`
      SELECT COALESCE(MAX(seq), 0)::int AS n
      FROM custody_events
      WHERE tenant_id = ${tenantId}::uuid
        AND process_id = ${processId}::uuid
        AND type = 'RELEASE_RECIPIENT_CHANGED'
        AND payload->>'releaseId' = ${releaseId}
    `;
    return rows[0]?.n ?? 0;
  }

  // B-LEG-M01-06a — POST …/release/transport: sobrescreve modo e placa numa liberação ATIVA.
  // Depois do consume → 409 release_completed (T-01; assertActiveRelease não serve aqui porque colapsaria
  // COMPLETED em release_not_active). O repositório só grava; a regra
  // THIRD_PARTY sem placa (422 carrier_plate_missing) é do service.
  async setTransport(input: SetTransportInput): Promise<ImpoundRelease> {
    const current = await this.lockRelease(input.tenantId, input.releaseId); // trava transporte
    if (!current) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    if (current.status === "COMPLETED") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_completed", "The release is already completed.");
    }
    if (!ACTIVE_STATUSES.includes(current.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    const plan = planContentWrite(current, {
      transportMode: input.transportMode,
      carrierPlate: input.carrierPlate,
    }, input.expectedVersion, TRANSPORT_GROUP, {
      id: input.actorId,
      readsPersonal: input.readsPersonal === true,
    });
    if (!plan) return current;
    const updated = await this.client.impoundRelease.update({
      where: { id: input.releaseId },
      data: {
        transport_mode: input.transportMode,
        carrier_plate: input.carrierPlate,
        content_version: plan.contentVersion,
        field_versions: plan.fieldVersions as Prisma.InputJsonValue,
        updated_by: input.actorId,
      },
    });
    return mapRelease(updated);
  }

  // F1 — lê a linha da liberação sob FOR UPDATE e relê na MESMA transação (a ordem de trava é de quem chama).
  private async lockRelease(tenantId: string, releaseId: string): Promise<ImpoundRelease | undefined> {
    await this.client.$queryRaw`SELECT id FROM impound_releases WHERE tenant_id = ${tenantId}::uuid AND id = ${releaseId}::uuid FOR UPDATE`;
    const row = await this.client.impoundRelease.findFirst({ where: { tenant_id: tenantId, id: releaseId } });
    return row ? mapRelease(row) : undefined;
  }

  // B-LEG-M01-06a — resolução do transportador autorizado: provider_vehicles com tenant_id do ATOR + placa normalizada +
  // is_active=true (âncora M1: predicado de tenant explícito, além da RLS). Entre as linhas da placa decide
  // resolveCarrierFromRows, a mesma função da impl em memória: a validade é um dia, no fuso do pátio (CA-12).
  async findAuthorizedCarrier(tenantId: string, plate: string, now: Date, timezone: string): Promise<CarrierResolution> {
    const vehicles = await this.client.providerVehicle.findMany({
      where: { tenant_id: tenantId, plate, is_active: true },
      orderBy: { id: "asc" },
      select: { id: true, authorized_until: true },
    });
    return resolveCarrierFromRows(vehicles.map((vehicle) => ({ id: vehicle.id, authorizedUntil: vehicle.authorized_until })), now, timezone);
  }

  // Fuso do pátio RE-LIDO na transação de quem chama (E3(b)); processo sem pátio usa America/Sao_Paulo.
  private async readYardTimezone(tenantId: string, yardId: string | null): Promise<string> {
    if (yardId === null) return "America/Sao_Paulo";
    const zoneRows = await this.client.$queryRaw<Array<{ timezone: string | null }>>`
      SELECT timezone FROM yards WHERE tenant_id = ${tenantId}::uuid AND id = ${yardId}::uuid
    `;
    return zoneRows[0]?.timezone ?? "America/Sao_Paulo";
  }

  async setRequirementCheck(input: SetRequirementCheckInput): Promise<ReleaseRequirementCheck> {
    await this.assertActiveRelease(input.tenantId, input.releaseId);
    const updated = await this.client.releaseRequirementCheck.updateManyAndReturn({
      where: { tenant_id: input.tenantId, release_id: input.releaseId, code: input.code },
      data: {
        satisfied: input.satisfied,
        note: input.note ?? null,
        ...(input.attachmentId === undefined ? {} : { attachment_id: input.attachmentId }),
        checked_by: input.actorId ?? null,
        checked_at: input.satisfied ? input.occurredAt : null,
      },
    });
    if (updated.length === 0) {
      throw new ReleaseError(404, "RELEASE_REQUIREMENT_NOT_FOUND", "requirement_not_found", "The requirement was not found in this release checklist.");
    }
    return mapCheck(updated[0]);
  }

  async approve(input: ApproveReleaseInput): Promise<ImpoundRelease> {
    // Idempotência: só carimba se AINDA não aprovada (WHERE authority_approved_at IS NULL). 2ª aprovação = no-op.
    const updated = await this.client.impoundRelease.updateManyAndReturn({
      where: { tenant_id: input.tenantId, id: input.releaseId, status: { in: ACTIVE_STATUSES }, authority_approved_at: null },
      data: {
        status: "AUTHORIZED",
        authority_approved_by: input.actorId ?? null,
        authority_approved_at: new Date(),
        authority_reference: input.authorityReference ?? null,
        authority_note: input.authorityNote ?? null,
        authority_credential_id: input.authorityCredentialId ?? null,
        updated_by: input.actorId ?? null,
      },
    });
    if (updated.length > 0) return mapRelease(updated[0]);
    // 0 linhas: ou já aprovada (idempotente → devolve a atual) ou inexistente/inativa (404/409).
    const current = await this.client.impoundRelease.findFirst({ where: { tenant_id: input.tenantId, id: input.releaseId } });
    if (!current) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    if (!ACTIVE_STATUSES.includes(current.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    return mapRelease(current); // já aprovada — no-op idempotente
  }

  // Autorização dada por dentro. Ordem das travas: processo, pátio, pessoa (a de `assertChargeProcessInScopeInTx`) e
  // liberação. Apagar documento de custódia e registrar conferência do antigo travam o mesmo processo: um vê o outro.
  async approveWithDocument(input: ApproveWithDocumentInput): Promise<ImpoundRelease> {
    const tx = this.client as Prisma.TransactionClient;
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) throw processNotFound();
    const scope = await this.readApproverScopeForShare(input, locked.yard_id);
    if (!canAccessRequiredYard(scope, locked.yard_id)) throw processNotFound(); // APPROVAL_OWN_YARD
    await tx.$queryRaw`
      SELECT id FROM impound_releases
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND id = ${input.releaseId}::uuid
      FOR UPDATE
    `;
    const current = await tx.impoundRelease.findFirst({
      where: { tenant_id: input.tenantId, process_id: input.processId, id: input.releaseId },
    });
    if (!current) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    if (!ACTIVE_STATUSES.includes(current.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    if (current.authority_approved_at !== null) return mapRelease(current); // quem autorizou primeiro fica

    const checks = await tx.releaseRequirementCheck.findMany({
      where: { tenant_id: input.tenantId, release_id: input.releaseId },
      select: { code: true },
    });
    const [document] = await this.readProofDocuments({ ...input, types: [releaseDocumentTypeFor(checks)] });
    if (!document) throw documentRequired(); // APPROVAL_NEEDS_DOCUMENT
    const checkedLegacy = await this.hasLegacyCheckBy({ ...input, userId: input.actorId }); // APPROVER_CHECKED_LEGACY
    if (checkedLegacy && !input.samePersonReason) throw secondPersonRequired(); // SAME_PERSON_NEEDS_REASON

    const approved = await tx.impoundRelease.update({
      where: { id: input.releaseId },
      data: {
        status: "AUTHORIZED",
        authority_approved_by: input.actorId,
        authority_approved_at: new Date(),
        authority_reference: input.reference,
        authority_note: input.note ?? null,
        authority_document_id: document.id,
        authority_same_person_reason: checkedLegacy ? input.samePersonReason : null,
        updated_by: input.actorId,
      },
    });
    return mapRelease(approved);
  }

  async readApproval(input: ReleaseApprovalQuery): Promise<{ readonly documents: readonly ReleaseApprovalDocument[]; readonly checkedLegacy: boolean }> {
    const documents = await this.readProofDocuments({ tenantId: input.tenantId, processId: input.processId, types: [input.documentType] });
    const uploaders = [...new Set(documents.flatMap((document) => (document.uploadedBy ? [document.uploadedBy] : [])))];
    const users = uploaders.length === 0
      ? []
      : await this.client.user.findMany({ where: { tenant_id: input.tenantId, id: { in: uploaders } }, select: { id: true, name: true } });
    const names = new Map(users.map((user) => [user.id, user.name]));
    return {
      documents: documents.map(({ uploadedBy, ...document }) => ({ ...document, uploadedByName: uploadedBy ? names.get(uploadedBy) : undefined })),
      checkedLegacy: await this.hasLegacyCheckBy(input),
    };
  }

  private async readProofDocuments(input: Parameters<typeof storedCustodyDocumentWhere>[0]): Promise<readonly StoredCustodyDocument[]> {
    const rows = await this.client.attachment.findMany({
      where: storedCustodyDocumentWhere(input),
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      select: custodyDocumentProofSelect,
    });
    return acceptedCustodyDocuments(rows, input);
  }

  private async hasLegacyCheckBy(input: Parameters<typeof legacyCheckByWhere>[0]): Promise<boolean> {
    return (await this.client.legacyBilledPeriodCheck.findFirst({ where: legacyCheckByWhere(input), select: { id: true } })) !== null;
  }

  // Relido sob a trava: a concessão pode ter mudado entre o portão da rota e a gravação.
  private async readApproverScopeForShare(
    input: Pick<ApproveWithDocumentInput, "tenantId" | "actorId">,
    yardId: string | null,
  ): Promise<EffectiveUserAccessScope> {
    if (yardId) {
      await this.client.$queryRaw`SELECT id FROM yards WHERE tenant_id = ${input.tenantId}::uuid AND id = ${yardId}::uuid FOR SHARE`;
    }
    const users = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.actorId}::uuid FOR SHARE
    `;
    if (users.length === 0) throw processNotFound();
    return resolveActorAccessScope(
      { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(this.client as Prisma.TransactionClient, userId, tenantId) },
      { tenantId: input.tenantId, userId: input.actorId },
    );
  }

  async revertReleaseAtomic(input: RevertReleaseInput): Promise<ReleaseView> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const existingReversal = await this.client.releaseAuthorityReversal.findFirst({
      where: { tenant_id: input.tenantId, actor_user_id: input.actorUserId ?? null, client_action_id: input.clientActionId },
    });
    if (existingReversal) {
      const replayRelease = await this.client.impoundRelease.findFirst({
        where: { tenant_id: input.tenantId, id: existingReversal.release_id },
        select: { process_id: true },
      });
      if (existingReversal.request_hash !== input.requestHash || replayRelease?.process_id !== input.processId) {
        throw new ReleaseError(409, "RELEASE_CONFLICT", "revert_client_action_payload_mismatch", "The client action was already used with different data.");
      }
      return this.releaseViewById(input.tenantId, existingReversal.release_id);
    }
    if (locked.status !== input.expectedFrom) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    await this.fiscalRito.assertFiscalRitoBeforeReversal(input.tenantId, input.processId); // D7_RELEASE_REVERT
    const releaseRows = await this.client.$queryRaw<Array<{ status: string; authority_approved_at: Date | null; authority_approved_by: string | null; authority_credential_id: string | null }>>`
      SELECT status, authority_approved_at, authority_approved_by, authority_credential_id FROM impound_releases
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.releaseId}::uuid
      FOR UPDATE
    `;
    const release = releaseRows[0];
    if (!release || !ACTIVE_STATUSES.includes(release.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    if (release.authority_approved_at === null) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_authority_missing", "The authority release must be registered before it can be revoked.");
    }
    if (input.actorUserId && release.authority_approved_by === input.actorUserId) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_authority_self_revert", "The same authority that approved cannot revoke its own act.");
    }
    if (input.actorCredentialId && release.authority_credential_id === input.actorCredentialId) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_authority_self_revert", "The same authority that approved cannot revoke its own act.");
    }
    const decisionRows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM release_authority_decisions
      WHERE tenant_id = ${input.tenantId}::uuid AND release_id = ${input.releaseId}::uuid AND decision = 'APPROVED'
      ORDER BY created_at ASC, id ASC
      LIMIT 1
    `;
    const decisionId = decisionRows[0]?.id;
    if (!decisionId) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_authority_decision_missing", "No registerable authority decision exists for this release.");
    }
    const existingRows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM release_authority_reversals
      WHERE tenant_id = ${input.tenantId}::uuid AND reverses_decision_id = ${decisionId}::uuid
      LIMIT 1
    `;
    if (existingRows[0]) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_revoked", "This authority decision has already been revoked.");
    }
    try {
      await this.client.$executeRaw`
        INSERT INTO release_authority_reversals (tenant_id, release_id, reverses_decision_id, decision, actor_credential_id, actor_user_id, client_action_id, request_hash, reason, reference, decided_at)
        VALUES (${input.tenantId}::uuid, ${input.releaseId}::uuid, ${decisionId}::uuid, 'REVOKED', ${input.actorCredentialId ?? null}::uuid, ${input.actorUserId ?? null}::uuid, ${input.clientActionId}::uuid, ${input.requestHash}, ${input.reason}, ${input.reference}, ${input.occurredAt})
      `;
    } catch (error) {
      if (isActorActionUniqueViolation(error)) throw new ReleaseError(409, "RELEASE_CONFLICT", "revert_client_action_payload_mismatch", "The client action was already used with different data.");
      if (isUniqueViolation(error)) {
        throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_revoked", "This authority decision has already been revoked.");
      }
      throw error;
    }
    // Projeção preserva authority_approved_at/by/credential_id; só o estado vira REVOKED.
    const updated = await this.client.impoundRelease.update({
      where: { id: input.releaseId },
      data: { status: "REVOKED", updated_by: input.actorUserId ?? null },
    });
    // O período entre a abertura da liberação e a revogação não gera diária.
    // Registrar o intervalo antes de descongelar mantém a projeção anterior e permite só as diárias futuras.
    if (locked.frozen_at) {
      await this.client.impoundDailySuspension.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          started_at: locked.frozen_at,
          ended_at: input.occurredAt,
          reason: "RELEASE_REVOCATION",
        },
      });
    }
    await this.client.impoundProcess.update({
      where: { id: input.processId },
      data: { status: "ACTIVE_CUSTODY", frozen_at: null },
    });
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "STATUS_CHANGE",
      payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "release_authority_revoked" },
      occurredAt: input.occurredAt,
      actorId: input.actorUserId,
    });
    const checks = await this.client.releaseRequirementCheck.findMany({
      where: { tenant_id: input.tenantId, release_id: input.releaseId },
      orderBy: [{ code: "asc" }],
    });
    return { release: mapRelease(updated), checks: checks.map(mapCheck) };
  }

  // B-LEG-M09-05 (05b) — revogação DEPOIS da saída. Nasce a linha REVOKED e o processo de retorno, na mesma transação. A
  // liberação continua COMPLETED: cobrança, título, lançamento, nota e saída não mudam, e por isso a D7 (rito fiscal,
  // que protege estorno e reabertura) não se aplica. O vínculo entre os dois atos é (organização, ator, client_action_id).
  async revertAfterExitAtomic(input: RevertAfterExitInput): Promise<ReleaseView> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const existing = await this.client.releaseAuthorityReversal.findFirst({
      where: { tenant_id: input.tenantId, actor_user_id: input.actorUserId, client_action_id: input.clientActionId },
    });
    if (existing) {
      const revoked = await this.findReleaseById(input.tenantId, existing.release_id);
      if (existing.request_hash !== input.requestHash || revoked?.processId !== input.processId) {
        throw new ReleaseError(409, "RELEASE_CONFLICT", "revert_client_action_payload_mismatch", "The client action was already used with different data.");
      }
      const view = await this.releaseViewById(input.tenantId, revoked.id);
      if (revoked.status !== "COMPLETED") return view; // revogação de antes da saída: nada nasceu, nada nasce agora
      const reentry = await this.client.impoundReentry.findFirst({
        where: {
          tenant_id: input.tenantId, actor_id: input.actorUserId, client_action_id: input.clientActionId,
          origin_process_id: input.processId,
        },
        select: { new_process_id: true },
      });
      return reentry ? { ...view, returnProcessId: reentry.new_process_id } : view;
    }
    if (locked.status !== "RELEASED") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const releaseRows = await this.client.$queryRaw<Array<{ id: string; authority_approved_at: Date | null; authority_approved_by: string | null }>>`
      SELECT id, authority_approved_at, authority_approved_by FROM impound_releases
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND status = 'COMPLETED'
      ORDER BY released_at DESC NULLS LAST, created_at DESC, id ASC
      LIMIT 1
      FOR UPDATE
    `;
    const completed = releaseRows[0];
    if (!completed) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    if (completed.authority_approved_at === null) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_authority_missing", "The authority release must be registered before it can be revoked.");
    }
    if (completed.authority_approved_by === input.actorUserId) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_authority_self_revert", "The same authority that approved cannot revoke its own act.");
    }
    const decisionRows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM release_authority_decisions
      WHERE tenant_id = ${input.tenantId}::uuid AND release_id = ${completed.id}::uuid AND decision = 'APPROVED'
      ORDER BY created_at ASC, id ASC
      LIMIT 1
    `;
    const decisionId = decisionRows[0]?.id;
    if (!decisionId) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_authority_decision_missing", "No registerable authority decision exists for this release.");
    }
    const alreadyRevoked = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM release_authority_reversals
      WHERE tenant_id = ${input.tenantId}::uuid AND reverses_decision_id = ${decisionId}::uuid
      LIMIT 1
    `;
    if (alreadyRevoked[0]) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_revoked", "This authority decision has already been revoked.");
    }
    try {
      await this.client.$executeRaw`
        INSERT INTO release_authority_reversals (tenant_id, release_id, reverses_decision_id, decision, actor_user_id, client_action_id, request_hash, reason, reference, decided_at)
        VALUES (${input.tenantId}::uuid, ${completed.id}::uuid, ${decisionId}::uuid, 'REVOKED', ${input.actorUserId}::uuid, ${input.clientActionId}::uuid, ${input.requestHash}, ${input.reason}, ${input.reference}, ${input.occurredAt})
      `;
    } catch (error) {
      if (isActorActionUniqueViolation(error)) throw new ReleaseError(409, "RELEASE_CONFLICT", "revert_client_action_payload_mismatch", "The client action was already used with different data.");
      if (isUniqueViolation(error)) {
        throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_revoked", "This authority decision has already been revoked.");
      }
      throw error;
    }
    const impound = new PrismaImpoundRepository(this.client);
    const reentryInput = {
      tenantId: input.tenantId,
      originProcessId: input.processId,
      actorId: input.actorUserId,
      yardId: input.yardId,
      clientActionId: input.clientActionId,
      requestHash: input.requestHash,
      reason: "ERROR_CORRECTION",
      occurredAt: input.occurredAt,
      entryOnArrival: true,
    } as const;
    const returned = await impound.reenterProcessAtomic(reentryInput);
    return { ...(await this.releaseViewById(input.tenantId, completed.id)), returnProcessId: returned.process.id };
  }

  private async releaseViewById(tenantId: string, releaseId: string): Promise<ReleaseView> {
    const [release, checks] = await Promise.all([
      this.client.impoundRelease.findFirst({ where: { tenant_id: tenantId, id: releaseId } }),
      this.client.releaseRequirementCheck.findMany({ where: { tenant_id: tenantId, release_id: releaseId }, orderBy: [{ code: "asc" }] }),
    ]);
    if (!release) throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    return { release: mapRelease(release), checks: checks.map(mapCheck) };
  }

  // B-AUTORIZACAO-INTERNA-DESFAZER — só a autorização cai: a liberação segue aberta e nada de dinheiro, prazo ou nota muda.
  // Mesma ordem de travas de `approveWithDocument`; sair, sair para reparo e apagar documento travam o mesmo processo.
  async undoInternalApproval(input: UndoApprovalInput): Promise<UndoApprovalResult> {
    const tx = this.client as Prisma.TransactionClient;
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) throw processNotFound();
    const scope = await this.readApproverScopeForShare(input, locked.yard_id);
    if (!canAccessRequiredYard(scope, locked.yard_id)) throw processNotFound(); // UNDO_OWN_YARD
    const replay = await tx.releaseInternalApprovalUndo.findFirst({
      where: { tenant_id: input.tenantId, undone_by: input.actorId, client_action_id: input.clientActionId },
      select: { id: true, release_id: true, approved_by: true, request_hash: true, release: { select: { process_id: true } } },
    });
    if (replay) {
      if (replay.request_hash !== input.requestHash || replay.release.process_id !== input.processId) throw undoClientActionPayloadMismatch();
      const view = await this.releaseViewById(input.tenantId, replay.release_id);
      return { view, undoId: replay.id, ownAct: replay.approved_by === input.actorId, replayed: true };
    }
    await tx.$queryRaw`
      SELECT id FROM impound_releases
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND status IN ('IN_PROGRESS', 'AUTHORIZED')
      FOR UPDATE
    `;
    const row = await tx.impoundRelease.findFirst({
      where: { tenant_id: input.tenantId, process_id: input.processId, status: { in: ACTIVE_STATUSES } },
      orderBy: [{ created_at: "desc" }],
    });
    if (!row) throw releaseNotActive();
    const current = { ...row, kind: row.kind as ReleaseKind };
    const status = locked.status as ImpoundStatus;
    if (isReleaseHalted(current.kind, status)) throw releaseNotActive();
    if (!isVehicleInYard(current.kind, status)) throw vehicleAlreadyLeft(); // UNDO_BEFORE_EXIT
    if (current.authority_approved_at === null) throw authorityMissing();
    if (current.authority_credential_id !== null) throw approvedInPortal(); // PORTAL_ACT_STAYS
    if (current.authority_approved_at.getTime() !== input.approvedAt.getTime()) throw approvalChanged(); // SAME_APPROVAL_SEEN
    if (!mayUndoApproval({ approvedBy: current.authority_approved_by ?? undefined, actorId: input.actorId, permissions: input.permissions })) throw undoNotAllowed();

    const undo = await tx.releaseInternalApprovalUndo.create({
      data: {
        tenant_id: input.tenantId,
        release_id: current.id,
        approved_by: current.authority_approved_by,
        approved_at: current.authority_approved_at,
        authority_reference: current.authority_reference,
        authority_note: current.authority_note,
        document_id: current.authority_document_id, // HISTORY_COPIES_THE_DOCUMENT
        same_person_reason: current.authority_same_person_reason,
        undone_by: input.actorId,
        undone_at: input.occurredAt,
        reason: input.reason,
        client_action_id: input.clientActionId,
        request_hash: input.requestHash,
      },
      select: { id: true },
    });
    await tx.impoundRelease.update({
      where: { id: current.id },
      data: {
        status: "IN_PROGRESS", // RELEASE_STAYS_OPEN
        authority_approved_by: null,
        authority_approved_at: null,
        authority_reference: null,
        authority_note: null,
        authority_document_id: null,
        authority_same_person_reason: null,
        updated_by: input.actorId,
      },
    });
    // A cadeia não se corrige nunca: só referências, nada de motivo, número ou nome.
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "RELEASE_APPROVAL_UNDONE",
      payload: { releaseId: current.id, undoId: undo.id },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return {
      view: await this.releaseViewById(input.tenantId, current.id),
      undoId: undo.id,
      ownAct: current.authority_approved_by === input.actorId,
      replayed: false,
    };
  }

  async consumeReleaseAtomic(input: ConsumeReleaseInput): Promise<ReleaseView> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const legacyBilledPeriod = await assertLegacyBilledPeriodConfirmedTx(this.client, input.tenantId, input.processId, "consume");
    // Anti-dupla-liberação + anti-corrida: sob FOR UPDATE, o processo tem de estar AINDA em RELEASE_IN_PROGRESS.
    if (locked.status !== input.expectedFrom) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const consumeFrozenAt = locked.frozen_at;
    if (!consumeFrozenAt) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    if (!sameChargeBasis(locked, consumeFrozenAt, input.chargeBasis)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    // RE-VERIFICAÇÃO ATÔMICA do gate I5 sob o lock (fecha TOCTOU — invariante financeiro/probatório).
    const releaseRows = await this.client.$queryRaw<Array<{ status: string; recipient_name: string | null; recipient_party_id: string | null; authority_approved_at: Date | null; transport_mode: string | null; carrier_plate: string | null; recipient_phone: string | null; recipient_street: string | null; contentVersion: number; fieldVersions: FieldVersions }>>`
      SELECT status, recipient_name, recipient_party_id, authority_approved_at, transport_mode, carrier_plate, recipient_phone, recipient_street,
             content_version AS "contentVersion", field_versions AS "fieldVersions"
      FROM impound_releases
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.releaseId}::uuid
      FOR UPDATE
    `;
    const release = releaseRows[0];
    if (!release || !ACTIVE_STATUSES.includes(release.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    const current = {
      id: input.releaseId,
      contentVersion: release.contentVersion,
      fieldVersions: release.fieldVersions,
    };
    assertReleaseFresh(current, input.expectedVersion, ALL_CONTENT); // versão consume prisma
    if (release.authority_approved_at === null) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_authority_missing", "The authority release must be registered before release.");
    }
    if (release.recipient_name === null) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_recipient_missing", "The person receiving the vehicle must be identified before release.");
    }
    // B-LEG-M01-06a (E3, C3 passo 6) — rechecagem ATÔMICA de carrier e contato sob o MESMO lock: o
    // carrier do THIRD_PARTY é RE-RESOLVIDO dentro da tx pelo MESMO findAuthorizedCarrier (filtro
    // único, âncora M1) e o fuso do pátio é RE-LIDO na tx (yard_id NULL → America/Sao_Paulo, E3(b));
    // NUNCA recebe objeto "autorizado" pronto do service (TOCTOU — T-17). O retrato (E3(e)) é da linha
    // RE-LIDA sob lock. Mesmos reasons e código da camada pura (A2/A3).
    let carrierVehicleId: string | null = null;
    let carrierAuthorizedUntil: Date | null = null;
    if (release.transport_mode === "THIRD_PARTY") {
      if (!release.carrier_plate) {
        // Defensivo: a regra de rota (422 carrier_plate_missing) e o CHECK do banco já impedem.
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_not_registered", "Transportador não autorizado");
      }
      const zone = await this.readYardTimezone(input.tenantId, locked.yard_id);
      const carrier = await this.findAuthorizedCarrier(input.tenantId, release.carrier_plate, input.occurredAt, zone);
      assertCarrierAuthorized(carrier);
      carrierVehicleId = carrier.vehicleId;
      carrierAuthorizedUntil = carrier.authorizedUntil;
    }
    // A6 (EM-M01-06a OPÇÃO A): telefone e rua do recebedor re-checados sob o MESMO lock (T-18), em TODO release.
    if (!release.recipient_phone || !release.recipient_street) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "recipient_contact_missing", "The recipient phone and street must be informed before release.");
    }
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: "RELEASE_IN_PROGRESS" }, to: { status: "RELEASED" } }, new YardTransferReader(this.client)); // renajud consume prisma
    // A reversão on-line usa o mesmo FOR UPDATE do processo antes de gravar os fatos do recebimento.
    const blockingReceipt = await this.client.impoundPaymentReceipt.findFirst({
      where: {
        tenant_id: input.tenantId,
        intent: { tenant_id: input.tenantId, process_id: input.processId },
        OR: [
          { pending_code: { not: null } },
          { dispute_id: { not: null }, dispute_result: null },
        ],
      },
      select: { id: true },
    });
    if (blockingReceipt) throw onlineReversalPendingError();
    // F1 (G-02) — o reajuste do reboque é gravado DENTRO da transação, DEPOIS das recusas de autorização/contato/
    // reboque/Renajud e ANTES do fechamento das diárias. Com diferença, devolve um marcador: a transação confirma SÓ
    // o reajuste e o erro release_debts_unsettled sai depois da confirmação (no wrapper RLS que espera a transação).
    const removalExit = await reconcileRemovalToExitInReleaseTransaction({
      tenantId: input.tenantId,
      processId: input.processId,
      releaseId: input.releaseId,
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    }, this.client);
    if (removalExit.deltaCents > 0) return REMOVAL_ADJUSTED;
    if (input.closeDailiesInsideTransaction) {
      const closing = await closeDailiesInReleaseTransaction(input, this.client);
      if (closing.errors > 0) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_daily_charges_unpostable", "Could not post required daily charges due to missing service or active tariff.");
      }
    }
    await this.assertYardExitInsideTransaction(input);
    const unmet = await this.client.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM release_requirement_checks
      WHERE tenant_id = ${input.tenantId}::uuid AND release_id = ${input.releaseId}::uuid
        AND required = true AND satisfied = false AND code <> 'YARD_EXIT_INSPECTION'
    `;
    if ((unmet[0]?.n ?? 0) > 0) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_requirement_unmet", "All required release checklist items must be satisfied.");
    }
    for (const dailyId of input.overAccruedDailyIds) {
      // M1 (invariante financeiro, anti-TOCTOU): a reconciliação é por VALOR — o LÍQUIDO da DAILY (total + Σ dos
      // ADJUSTMENTs que a apontam, somado em Decimal EXATO no Postgres) tem de ser 0. Um ADJUSTMENT PARCIAL
      // pré-existente (−0,01) deixa líquido≠0 → NÃO libera (fecha o gate por-existência que soltaria acima do teto).
      const netRows = await this.client.$queryRaw<Array<{ net: string }>>`
        SELECT COALESCE(SUM(total_amount), 0)::text AS net FROM process_charges
        WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
          AND (id = ${dailyId}::uuid OR (kind = 'ADJUSTMENT' AND adjustment_of_charge_id = ${dailyId}::uuid))
      `;
      if (moneyToCents(netRows[0]?.net ?? "0") !== 0) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_reconciliation_pending", "Over-accrued daily charges must be reconciled before release.");
      }
    }
    const counters = await this.client.$queryRaw<Array<{ daily_n: number; exigible_n: number; unsettled_n: number }>>`
      SELECT
        count(*) FILTER (WHERE kind = 'DAILY')::int AS daily_n,
        count(*) FILTER (WHERE kind <> 'ADJUSTMENT' OR client_action_id IS NOT NULL)::int AS exigible_n,
        count(*) FILTER (WHERE (kind <> 'ADJUSTMENT' OR client_action_id IS NOT NULL) AND settled_at IS NULL)::int AS unsettled_n
      FROM process_charges
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
    `;
    const consumeDailyCount = counters[0]?.daily_n ?? 0;
    const consumeExigibleCount = counters[0]?.exigible_n ?? 0;
    const unsettledCount = counters[0]?.unsettled_n ?? 0;
    if (consumeDailyCount < input.chargeBasis.expectedDailyCount) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_daily_charges_missing", "Required daily charges are still missing from the ledger.");
    }
    // Quem pagou tudo no sistema antigo e sai no mesmo dia tem zero cobrança no ERP: é o único caso que sai assim.
    const legacyPaidInFull = isLegacyPaidInFull(legacyBilledPeriod, input.chargeBasis.expectedDailyCount);
    if (consumeExigibleCount === 0 && !legacyPaidInFull) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_no_charges_posted", "At least one charge must be posted before releasing the vehicle.");
    }
    if (unsettledCount > 0) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_debts_unsettled", "All chargeable debts must be settled before release.");
    }
    // Efeito atômico: RELEASE na cadeia + status=RELEASED + release COMPLETED + vacate da vaga (MESMA tx).
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "RELEASED" } });
    const appended = await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "RELEASE",
      payload: input.eventPayload,
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    // Ω5P PR-20 — captura de interop na MESMA tx do marco RELEASED (I5/I2 marco de origem). Nunca chama Sivec real.
    await appendOutboxEventTx(this.client, {
      tenantId: input.tenantId,
      processId: input.processId,
      eventType: "STATUS_CHANGE_RELEASED",
      payload: buildOutboxPayloadFromCustodyEvent(appended),
      occurredAt: input.occurredAt,
    });
    const completed = await this.client.impoundRelease.update({
      where: { id: input.releaseId },
      data: {
        status: "COMPLETED",
        released_at: input.occurredAt,
        settled_total: input.settledTotal,
        updated_by: input.actorId ?? null,
        // B-LEG-M01-06a (E3(e)): retrato da autorização usada — da linha RE-LIDA sob lock (null fora do THIRD_PARTY).
        carrier_vehicle_id: carrierVehicleId,
        carrier_authorized_until: carrierAuthorizedUntil,
      },
    });
    await this.vacateProcessSpot(input.tenantId, input.processId, locked.yard_id, input.actorId);
    const checks = await this.client.releaseRequirementCheck.findMany({
      where: { tenant_id: input.tenantId, release_id: input.releaseId },
      orderBy: [{ code: "asc" }],
    });
    return { release: mapRelease(completed), checks: checks.map(mapCheck) };
  }

  private async assertYardExitInsideTransaction(
    input: ConsumeReleaseInput,
  ): Promise<void> {
    const required = await this.client.$queryRaw<Array<{ required: boolean }>>`
      SELECT required FROM release_requirement_checks
      WHERE tenant_id = ${input.tenantId}::uuid
        AND release_id = ${input.releaseId}::uuid
        AND code = 'YARD_EXIT_INSPECTION'
      LIMIT 1
    `;
    if (required[0]?.required !== true) return;

    // B-LEG-M02-04b-serv (E2.1 a E2.4, E2.10): a leitura ÚNICA da prova, sob o MESMO lock da saída
    // (`FOR UPDATE OF locked_run`) — run vigente (status + abertura), liberação (abertura + retirante),
    // versão do retirante (cadeia de eventos), assinatura `responsible` com a imagem na própria run e no
    // próprio componente, e a última ciência. Quem decide é a função pura compartilhada com as outras portas.
    const rows = await this.client.$queryRaw<Array<{
      id: string;
      status: string;
      started_at: Date;
      release_created_at: Date;
      release_recipient_party_id: string | null;
      recipient_version: number;
    }>>`
      WITH RECURSIVE exit_versions AS (
        SELECT cr.id, cr.status, cr.created_at, cr.started_at, 0 AS depth
        FROM impound_process_checklist_links AS pcl
        JOIN checklist_runs AS cr
          ON cr.tenant_id = pcl.tenant_id AND cr.id = pcl.checklist_run_id
        WHERE pcl.tenant_id = ${input.tenantId}::uuid
          AND pcl.process_id = ${input.processId}::uuid
          AND cr.tenant_id = ${input.tenantId}::uuid
          AND cr.role = 'custody_exit'
        UNION ALL
        SELECT successor.id, successor.status, successor.created_at, successor.started_at, current.depth + 1
        FROM checklist_runs AS successor
        JOIN exit_versions AS current ON successor.reopened_from_run_id = current.id
        WHERE successor.tenant_id = ${input.tenantId}::uuid
      ), current_exit AS (
        SELECT version.id, version.status, version.started_at
        FROM exit_versions AS version
        WHERE NOT EXISTS (
          SELECT 1 FROM checklist_runs AS successor
          WHERE successor.tenant_id = ${input.tenantId}::uuid
            AND successor.reopened_from_run_id = version.id
        )
        ORDER BY version.depth DESC, version.created_at DESC
        LIMIT 1
      )
      SELECT current_exit.id, current_exit.status, current_exit.started_at,
             rel.created_at AS release_created_at,
             rel.recipient_party_id AS release_recipient_party_id,
             COALESCE((
               SELECT MAX(event.seq) FROM custody_events AS event
               WHERE event.tenant_id = ${input.tenantId}::uuid
                 AND event.process_id = ${input.processId}::uuid
                 AND event.type = 'RELEASE_RECIPIENT_CHANGED'
                 AND event.payload->>'releaseId' = rel.id::text
             ), 0)::int AS recipient_version
      FROM current_exit
      JOIN checklist_runs AS locked_run
        ON locked_run.tenant_id = ${input.tenantId}::uuid AND locked_run.id = current_exit.id
      JOIN impound_releases AS rel
        ON rel.tenant_id = ${input.tenantId}::uuid AND rel.id = ${input.releaseId}::uuid
      FOR UPDATE OF locked_run
    `;
    const exitRun = rows[0];
    if (!exitRun) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "yard_exit_inspection_pending", "The current yard exit inspection must be completed before release.");
    }
    // Respostas, anexos e ciências saem do MESMO leitor que a comparação e a liberação usam (A5): a assinatura
    // gravada como texto JSON (formato do app) vale como a gravada como objeto; texto inválido é assinatura ausente.
    const { PrismaChecklistRepository } = await import("../checklists/checklist-prisma.repository.js");
    const details = await new PrismaChecklistRepository(
      this.client as unknown as ConstructorParameters<typeof PrismaChecklistRepository>[0],
    ).getRun(input.tenantId, exitRun.id);
    if (!details) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "yard_exit_inspection_pending", "The current yard exit inspection must be completed before release.");
    }
    const proof = evaluateYardExitProof(proofInputFromRunDetails(details, {
      id: input.releaseId,
      createdAt: exitRun.release_created_at,
      recipientPartyId: exitRun.release_recipient_party_id,
      recipientVersion: exitRun.recipient_version,
    }));
    if (proof.satisfied) return;
    const gate = YARD_EXIT_GATE_REASONS[proof.status] ?? {
      reason: "yard_exit_inspection_pending",
      message: "The current yard exit inspection must be completed before release.",
    };
    throw new ReleaseError(409, "RELEASE_GUARD_FAILED", gate.reason, gate.message);
  }

  // Ω5P PR-10b — MONTAR o dossiê FOR_REPAIR (IN_PROGRESS) sob lock do processo (defensivo: só a partir de
  // ACTIVE_CUSTODY, evita dossiê órfão) SEM transicionar/congelar. Sem checklist. O partial-unique
  // impound_releases_active_release_key barra a 2ª liberação em curso (23505 → 409).
  async startForRepairDossier(input: StartForRepairInput): Promise<ReleaseView> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (locked.status !== input.expectedStatus) {
      throw new ReleaseError(409, "RELEASE_TRANSITION_INVALID", "invalid_transition", `Cannot start a repair release from status ${locked.status}.`);
    }
    await assertNoActiveRenajudTx(this.client, input.tenantId, input.processId, "repair_dossier");
    await this.assertNoActiveAuctionLot(input.tenantId, input.processId);
    let releaseRow;
    try {
      releaseRow = await this.client.impoundRelease.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          kind: "FOR_REPAIR",
          status: "IN_PROGRESS",
          recipient_name: input.recipientName ?? null,
          recipient_document: input.recipientDocument ?? null,
          recipient_relationship: input.recipientRelationship ?? null,
          recipient_party_id: input.recipientPartyId ?? null,
          invoice_recipient_role: input.invoiceRecipientRole ?? null,
          repair_deadline: input.repairDeadline,
          release_date_informed: input.releaseDateInformed ?? null,
          transport_mode: input.transportMode ?? null,
          carrier_plate: input.carrierPlate ?? null,
          recipient_phone: input.recipientPhone ?? null,
          recipient_postal_code: input.recipientPostalCode ?? null,
          recipient_street: input.recipientStreet ?? null,
          recipient_number: input.recipientNumber ?? null,
          recipient_complement: input.recipientComplement ?? null,
          recipient_neighborhood: input.recipientNeighborhood ?? null,
          recipient_city: input.recipientCity ?? null,
          recipient_state: input.recipientState ?? null,
          created_by: input.actorId ?? null,
          updated_by: input.actorId ?? null,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_in_progress", "A release is already in progress for this process.");
      }
      throw error;
    }
    await this.registerRecipient(input);
    return { release: mapRelease(releaseRow), checks: [] };
  }

  // Ω5P PR-10b — SAÍDA atômica p/ reparo (art. 271 §2º). FOR UPDATE do processo (expectedFrom ACTIVE_CUSTODY) +
  // FOR UPDATE do dossiê + re-verifica aprovação+recipient+deadline sob lock (anti-TOCTOU) + status=RELEASED_FOR_REPAIR
  // SEM tocar frozen_at (D-Ω5P-REL-07: a diária segue correndo) + STATUS_CHANGE na cadeia + vacate — tudo na MESMA tx.
  async exitForRepairAtomic(input: ExitForRepairInput): Promise<ReleaseView> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const releaseRows = await this.client.$queryRaw<Array<{ status: string; kind: string; recipient_name: string | null; authority_approved_at: Date | null; repair_deadline: Date | null; transport_mode: string | null; carrier_plate: string | null; contentVersion: number; fieldVersions: FieldVersions }>>`
      SELECT status, kind, recipient_name, authority_approved_at, repair_deadline, transport_mode, carrier_plate,
             content_version AS "contentVersion", field_versions AS "fieldVersions"
      FROM impound_releases
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.releaseId}::uuid
      FOR UPDATE
    `;
    const release = releaseRows[0];
    if (!release) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    if (input.expectedVersion !== undefined && !ACTIVE_STATUSES.includes(release.status)) throw releaseReplacedError();
    assertReleaseFresh({
      id: input.releaseId,
      contentVersion: release.contentVersion,
      fieldVersions: release.fieldVersions,
    }, input.expectedVersion, ALL_CONTENT); // versão do reparo
    if (!ACTIVE_STATUSES.includes(release.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    if (release.kind !== "FOR_REPAIR") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_kind_mismatch", "This release is not a for-repair release.");
    }
    if (release.repair_deadline === null) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "repair_deadline_invalid", "A valid repair deadline is required to release the vehicle for repair.");
    }
    if (release.authority_approved_at === null) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_authority_missing", "The authority release must be registered before releasing the vehicle for repair.");
    }
    if (release.recipient_name === null) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_recipient_missing", "The person transporting the vehicle must be identified before releasing it for repair.");
    }
    // B-LEG-M01-06a (P-06-1=A, E3 espelho p/ SAÍDA-para-reparo, C3 passo 7) — rechecagem ATÔMICA do carrier sob o
    // MESMO lock: o THIRD_PARTY é RE-RESOLVIDO dentro da tx pelo MESMO findAuthorizedCarrier (filtro único, âncora
    // M1) e o fuso do pátio é RE-LIDO na tx (yard_id NULL → America/Sao_Paulo, E3(b)); NUNCA recebe objeto
    // "autorizado" pronto do service (TOCTOU — padrão T-17). NÃO escreve retrato (E3(e) é do consume) e NÃO exige
    // quitação nem contato do recebedor (só consume — A6/T-10). Âncora da mutação M15 (T-19).
    if (release.transport_mode === "THIRD_PARTY") {
      if (!release.carrier_plate) {
        // Defensivo: a regra de rota (422 carrier_plate_missing) e o CHECK do banco já impedem.
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_not_registered", "Transportador não autorizado");
      }
      const zone = await this.readYardTimezone(input.tenantId, locked.yard_id);
      const carrier = await this.findAuthorizedCarrier(input.tenantId, release.carrier_plate, input.occurredAt, zone);
      assertCarrierAuthorized(carrier);
    }
    await this.assertNoActiveAuctionLot(input.tenantId, input.processId);
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: "ACTIVE_CUSTODY" }, to: { status: "RELEASED_FOR_REPAIR" } }, new YardTransferReader(this.client)); // renajud repair prisma
    // status=RELEASED_FOR_REPAIR SEM tocar frozen_at (custódia jurídica ativa; T_stop só no RELEASED final).
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "RELEASED_FOR_REPAIR" } });
    // B-SAIDA-SEM-AUTORIZACAO (avisos) — a saída para reparo cria a obrigação de reapresentação com o prazo da
    // liberação, reusando a inserção existente (não duplica quando já existe a da mesma liberação).
    const { PrismaPresentationRepository } = await import("../impound/impound.presentation-prisma.repository.js");
    await new PrismaPresentationRepository(this.client).createFromForRepairRelease({ tenantId: input.tenantId, processId: input.processId, actorId: input.actorId }); // REPAIR_EXIT_CREATES_OBLIGATION
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "STATUS_CHANGE",
      payload: { from: input.expectedFrom, to: "RELEASED_FOR_REPAIR", reason: "released_for_repair" },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    const updated = await this.client.impoundRelease.update({
      where: { id: input.releaseId },
      data: { updated_by: input.actorId ?? null },
    });
    await this.vacateProcessSpot(input.tenantId, input.processId, locked.yard_id, input.actorId);
    const checks = await this.client.releaseRequirementCheck.findMany({
      where: { tenant_id: input.tenantId, release_id: input.releaseId },
      orderBy: [{ code: "asc" }],
    });
    return { release: mapRelease(updated), checks: checks.map(mapCheck) };
  }

  // Ω5P PR-10b — RETORNO atômico do reparo. FOR UPDATE (expectedFrom RELEASED_FOR_REPAIR) + status=ACTIVE_CUSTODY
  // (NÃO congela) + STATUS_CHANGE + dossiê→RETURNED (libera o partial-unique). Realocação de vaga = endpoint EXISTENTE.
  async returnFromRepairAtomic(input: ReturnFromRepairInput): Promise<ReleaseView> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const releaseRows = await this.client.$queryRaw<Array<{ status: string; kind: string }>>`
      SELECT status, kind FROM impound_releases
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.releaseId}::uuid
      FOR UPDATE
    `;
    const release = releaseRows[0];
    if (!release || !ACTIVE_STATUSES.includes(release.status) || release.kind !== "FOR_REPAIR") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_for_repair_not_active", "No active for-repair release exists for this process.");
    }
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "ACTIVE_CUSTODY" } });
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "STATUS_CHANGE",
      payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "returned_from_repair" },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    const returned = await this.client.impoundRelease.update({
      where: { id: input.releaseId },
      data: { status: "RETURNED", updated_by: input.actorId ?? null },
    });
    // B-SAIDA-SEM-AUTORIZACAO (avisos) — a volta fecha a obrigação ainda aberta da liberação; 0 linhas não lança erro.
    const { PrismaPresentationRepository } = await import("../impound/impound.presentation-prisma.repository.js");
    await new PrismaPresentationRepository(this.client).closeOpenForRelease({ tenantId: input.tenantId, releaseId: input.releaseId, presentedAt: input.occurredAt, actorId: input.actorId }); // REPAIR_RETURN_CLOSES_OBLIGATION
    const checks = await this.client.releaseRequirementCheck.findMany({
      where: { tenant_id: input.tenantId, release_id: input.releaseId },
      orderBy: [{ code: "asc" }],
    });
    return { release: mapRelease(returned), checks: checks.map(mapCheck) };
  }

  // ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────
  private async lockProcess(tenantId: string, processId: string): Promise<LockedProcessRow | undefined> {
    const rows = await this.client.$queryRaw<LockedProcessRow[]>`
      SELECT status, yard_id, entered_at, frozen_at, custody_seq_head, custody_hash_head
      FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
      FOR UPDATE
    `;
    return rows[0];
  }

  private async assertActiveRelease(tenantId: string, releaseId: string): Promise<void> {
    const current = await this.client.impoundRelease.findFirst({ where: { tenant_id: tenantId, id: releaseId }, select: { status: true } });
    if (!current) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    if (!ACTIVE_STATUSES.includes(current.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
  }

  private async vacateProcessSpot(tenantId: string, processId: string, yardId: string | null, actorId?: string): Promise<void> {
    if (!yardId) return;
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM yard_spots WHERE tenant_id = ${tenantId}::uuid AND current_process_id = ${processId}::uuid FOR UPDATE
    `;
    const spot = rows[0];
    if (!spot) return;
    const { PrismaYardRepository } = await import("../yard/yard-prisma.repository.js");
    await new PrismaYardRepository(this.client).vacate({ tenantId, spotId: spot.id, actorId, expectedProcessId: processId });
  }

  // RÉPLICA FIEL de charge-prisma.repository.ts:appendChargeEventTx (reusa as PURAS): computa seq/prev/hash, INSERE
  // o custody_event (P2002 no seq → 409), atualiza a âncora custody_seq_head/custody_hash_head e grava o cross-anchor
  // em audit_logs (MESMA action/entity/metadata do impound → o verifyChain reconcilia e continua `valid`).
  private async appendEventTx(
    tenantId: string,
    processId: string,
    head: LockedProcessRow,
    draft: { readonly type: CustodyEventType; readonly payload: CanonicalValue; readonly occurredAt: Date; readonly actorId?: string },
  ): Promise<{ readonly id: string; readonly seq: number; readonly hash: string; readonly payload: CanonicalValue }> {
    const seq = head.custody_seq_head + 1;
    const prevHash = head.custody_hash_head ?? genesisHash(tenantId, processId);
    const hash = computeEventHash({
      prevHash,
      seq,
      type: draft.type,
      payload: draft.payload,
      occurredAt: draft.occurredAt,
      actorId: draft.actorId ?? null,
    });
    let eventRow;
    try {
      eventRow = await this.client.custodyEvent.create({
        data: {
          tenant_id: tenantId,
          process_id: processId,
          seq,
          type: draft.type,
          payload: draft.payload as Prisma.InputJsonValue,
          occurred_at: draft.occurredAt,
          actor_id: draft.actorId ?? null,
          prev_hash: prevHash,
          hash,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "A concurrent custody append raced this one; retry.");
      }
      throw error;
    }
    await this.client.impoundProcess.update({ where: { id: processId }, data: { custody_seq_head: seq, custody_hash_head: hash } });
    await this.client.auditLog.create({
      data: {
        tenant_id: tenantId,
        actor_user_id: draft.actorId ?? null,
        action: "impound.custody_event.appended",
        entity: "custody_event",
        entity_id: eventRow.id,
        metadata: { processId, seq, hash },
      },
    });
    return { id: eventRow.id, seq, hash, payload: draft.payload };
  }
}

// Wrapper RLS: cada método abre uma tx com app.current_tenant_id. start/consume rodam TODO o fluxo (FOR UPDATE +
// insert/update + append + vacate + cross-anchor) numa só tx.
export class RlsPrismaReleaseRepository implements ReleaseRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  loadReleaseRequirements(tenantId: string, processId: string): Promise<readonly RequirementSnapshot[] | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).loadReleaseRequirements(tenantId, processId));
  }

  getActiveReleaseView(tenantId: string, processId: string): Promise<ReleaseView | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).getActiveReleaseView(tenantId, processId));
  }

  getReleaseViewForReading(tenantId: string, processId: string, processStatus: ImpoundStatus): Promise<ReleaseView | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).getReleaseViewForReading(tenantId, processId, processStatus));
  }

  hasActiveRelease(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).hasActiveRelease(tenantId, processId));
  }

  hasActiveRenajud(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).hasActiveRenajud(tenantId, processId));
  }

  findReleaseById(tenantId: string, releaseId: string): Promise<ImpoundRelease | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).findReleaseById(tenantId, releaseId));
  }

  findLatestReleaseByProcess(tenantId: string, processId: string): Promise<ImpoundRelease | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).findLatestReleaseByProcess(tenantId, processId));
  }

  findReversalByClientAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<ReleaseAuthorityReversal | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).findReversalByClientAction(tenantId, actorUserId, clientActionId));
  }

  assertNoActiveAuctionLot(tenantId: string, processId: string): Promise<void> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).assertNoActiveAuctionLot(tenantId, processId));
  }

  startReleaseAtomic(input: StartReleaseInput): Promise<ReleaseView> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).startReleaseAtomic(input));
  }

  setRecipient(input: SetRecipientInput): Promise<ImpoundRelease> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).setRecipient(input));
  }

  readRecipientVersion(tenantId: string, processId: string, releaseId: string): Promise<number> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).readRecipientVersion(tenantId, processId, releaseId));
  }

  setTransport(input: SetTransportInput): Promise<ImpoundRelease> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).setTransport(input));
  }

  findAuthorizedCarrier(tenantId: string, plate: string, now: Date, timezone: string): Promise<CarrierResolution> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaReleaseRepository(tx).findAuthorizedCarrier(tenantId, plate, now, timezone));
  }

  setRequirementCheck(input: SetRequirementCheckInput): Promise<ReleaseRequirementCheck> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).setRequirementCheck(input));
  }

  approve(input: ApproveReleaseInput): Promise<ImpoundRelease> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).approve(input));
  }

  approveWithDocument(input: ApproveWithDocumentInput): Promise<ImpoundRelease> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).approveWithDocument(input));
  }

  readApproval(input: ReleaseApprovalQuery): Promise<{ readonly documents: readonly ReleaseApprovalDocument[]; readonly checkedLegacy: boolean }> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).readApproval(input));
  }

  consumeReleaseAtomic(input: ConsumeReleaseInput): Promise<ReleaseView> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).consumeReleaseAtomic(input))
      .then((result) => {
        if ((result as unknown) === REMOVAL_ADJUSTED) {
          throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_debts_unsettled", "All chargeable debts must be settled before release.");
        }
        return result;
      });
  }
  revertReleaseAtomic(input: RevertReleaseInput): Promise<ReleaseView> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).revertReleaseAtomic(input));
  }

  revertAfterExitAtomic(input: RevertAfterExitInput): Promise<ReleaseView> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).revertAfterExitAtomic(input));
  }

  undoInternalApproval(input: UndoApprovalInput): Promise<UndoApprovalResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).undoInternalApproval(input));
  }

  startForRepairDossier(input: StartForRepairInput): Promise<ReleaseView> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).startForRepairDossier(input));
  }

  exitForRepairAtomic(input: ExitForRepairInput): Promise<ReleaseView> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).exitForRepairAtomic(input));
  }

  returnFromRepairAtomic(input: ReturnFromRepairInput): Promise<ReleaseView> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaReleaseRepository(tx).returnFromRepairAtomic(input));
  }
}

export async function createPrismaReleaseRepository(): Promise<RlsPrismaReleaseRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaReleaseRepository(prisma);
}

// ── mappers ─────────────────────────────────────────────────────────────────────────────────────────────────
type ReleaseRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly kind: string;
  readonly status: string;
  readonly authority_approved_by: string | null;
  readonly authority_approved_at: Date | null;
  readonly authority_reference: string | null;
  readonly authority_note: string | null;
  readonly authority_credential_id: string | null;
  readonly authority_document_id: string | null;
  readonly authority_same_person_reason: string | null;
  readonly recipient_name: string | null;
  readonly recipient_document: string | null;
  readonly recipient_relationship: string | null;
  readonly recipient_party_id: string | null;
  readonly invoice_recipient_role: string | null;
  readonly transport_mode: string | null;
  readonly carrier_plate: string | null;
  readonly carrier_vehicle_id: string | null;
  readonly carrier_authorized_until: Date | null;
  readonly release_date_informed: Date | null;
  readonly recipient_phone: string | null;
  readonly recipient_postal_code: string | null;
  readonly recipient_street: string | null;
  readonly recipient_number: string | null;
  readonly recipient_complement: string | null;
  readonly recipient_neighborhood: string | null;
  readonly recipient_city: string | null;
  readonly recipient_state: string | null;
  readonly released_at: Date | null;
  readonly repair_deadline: Date | null;
  readonly settled_total: Prisma.Decimal | null;
  readonly content_version: number;
  readonly field_versions: Prisma.JsonValue;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function mapReleaseReversal(row: {
  readonly id: string;
  readonly tenant_id: string;
  readonly release_id: string;
  readonly reverses_decision_id: string;
  readonly decision: string;
  readonly actor_credential_id: string | null;
  readonly actor_user_id: string | null;
  readonly client_action_id: string | null;
  readonly request_hash: string | null;
  readonly reason: string;
  readonly reference: string | null;
  readonly decided_at: Date;
  readonly created_at: Date;
}): ReleaseAuthorityReversal {
  return {
    id: row.id, tenantId: row.tenant_id, releaseId: row.release_id, reversesDecisionId: row.reverses_decision_id,
    decision: "REVOKED", actorCredentialId: row.actor_credential_id ?? undefined,
    actorUserId: row.actor_user_id ?? undefined, clientActionId: row.client_action_id ?? undefined,
    requestHash: row.request_hash ?? undefined, reason: row.reason, reference: row.reference ?? undefined,
    decidedAt: row.decided_at, createdAt: row.created_at,
  };
}

function mapRelease(record: ReleaseRecord): ImpoundRelease {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    kind: record.kind as ReleaseKind,
    status: record.status as ReleaseStatus,
    authorityApprovedBy: record.authority_approved_by ?? undefined,
    authorityApprovedAt: record.authority_approved_at ?? undefined,
    authorityReference: record.authority_reference ?? undefined,
    authorityNote: record.authority_note ?? undefined,
    authorityCredentialId: record.authority_credential_id ?? undefined,
    authorityDocumentId: record.authority_document_id ?? undefined,
    authoritySamePersonReason: record.authority_same_person_reason ?? undefined,
    recipientName: record.recipient_name ?? undefined,
    recipientDocument: record.recipient_document ?? undefined,
    recipientRelationship: (record.recipient_relationship ?? undefined) as RecipientRelationship | undefined,
    recipientPartyId: record.recipient_party_id ?? undefined,
    invoiceRecipientRole: (record.invoice_recipient_role ?? undefined) as ImpoundRelease["invoiceRecipientRole"],
    transportMode: (record.transport_mode ?? undefined) as TransportMode | undefined,
    carrierPlate: record.carrier_plate ?? undefined,
    carrierVehicleId: record.carrier_vehicle_id ?? undefined,
    carrierAuthorizedUntil: record.carrier_authorized_until ?? undefined,
    releaseDateInformed: record.release_date_informed ?? undefined,
    recipientPhone: record.recipient_phone ?? undefined,
    recipientPostalCode: record.recipient_postal_code ?? undefined,
    recipientStreet: record.recipient_street ?? undefined,
    recipientNumber: record.recipient_number ?? undefined,
    recipientComplement: record.recipient_complement ?? undefined,
    recipientNeighborhood: record.recipient_neighborhood ?? undefined,
    recipientCity: record.recipient_city ?? undefined,
    recipientState: record.recipient_state ?? undefined,
    releasedAt: record.released_at ?? undefined,
    repairDeadline: record.repair_deadline ?? undefined,
    settledTotal: record.settled_total !== null ? record.settled_total.toFixed(2) : undefined,
    contentVersion: record.content_version,
    fieldVersions: record.field_versions as unknown as Record<string, FieldVersionStamp>,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

type CheckRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly release_id: string;
  readonly code: string;
  readonly label: string;
  readonly required: boolean;
  readonly satisfied: boolean;
  readonly note: string | null;
  readonly attachment_id: string | null;
  readonly checked_by: string | null;
  readonly checked_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function mapCheck(record: CheckRecord): ReleaseRequirementCheck {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    releaseId: record.release_id,
    code: record.code,
    label: record.label,
    required: record.required,
    satisfied: record.satisfied,
    note: record.note ?? undefined,
    attachmentId: record.attachment_id ?? undefined,
    checkedBy: record.checked_by ?? undefined,
    checkedAt: record.checked_at ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function sameChargeBasis(
  locked: Pick<LockedProcessRow, "entered_at">,
  effectiveFrozenAt: Date,
  basis: { readonly enteredAt: Date | null; readonly frozenAt: Date | null },
): boolean {
  const lockedEntered = locked.entered_at ? locked.entered_at.getTime() : null;
  const basisEntered = basis.enteredAt ? basis.enteredAt.getTime() : null;
  const basisFrozen = basis.frozenAt ? basis.frozenAt.getTime() : null;
  return lockedEntered === basisEntered && effectiveFrozenAt.getTime() === basisFrozen;
}

// JurisdictionProfile.release_requirements (Json) → RequirementSnapshot[] (só entradas bem-formadas; vazio se null).
function normalizeRequirements(value: unknown): readonly RequirementSnapshot[] {
  if (!Array.isArray(value)) return [];
  const out: RequirementSnapshot[] = [];
  for (const entry of value) {
    if (entry && typeof entry === "object" && "code" in entry && "label" in entry) {
      const record = entry as { code?: unknown; label?: unknown; required?: unknown };
      const code = String(record.code ?? "").trim();
      const label = String(record.label ?? "").trim();
      if (code && label) out.push({ code, label, required: record.required !== false });
    }
  }
  return out;
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as { readonly code?: unknown; readonly meta?: Record<string, unknown>; readonly message?: unknown };
  if (record.code === "P2002") return true;
  const haystack = `${String(record.code ?? "")} ${String(record.meta?.code ?? "")} ${String(record.meta?.message ?? "")} ${String(record.message ?? "")}`.toLowerCase();
  return (
    haystack.includes("23505") ||
    haystack.includes("impound_releases_active_release_key") ||
    haystack.includes("custody_events_tenant_id_process_id_seq_key")
  );
}

function isActorActionUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as {
    readonly message?: unknown;
    readonly meta?: {
      readonly message?: unknown;
      readonly code?: unknown;
      readonly driverAdapterError?: { readonly cause?: { readonly originalMessage?: unknown } };
    };
  };
  const haystack = [
    record.message,
    record.meta?.message,
    record.meta?.code,
    record.meta?.driverAdapterError?.cause?.originalMessage,
  ].map(String).join(" ");
  return haystack.includes("release_authority_reversals_tenant_actor_action_key");
}

function compact<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
