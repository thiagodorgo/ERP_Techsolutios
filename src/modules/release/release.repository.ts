import { randomUUID } from "node:crypto";

import type { ImpoundRepository } from "../impound/impound.repository.js";
import type { YardRepository } from "../yard/yard.repository.js";
import {
  CUSTODY_DOCUMENT_TYPES,
} from "../attachments/attachment.types.js";
import type { CustodyDocumentMutation } from "../attachments/attachment.repository.js";
import type { Attachment } from "../attachments/attachment.types.js";
import { custodyDocumentRequirementRule } from "./release-document-requirements.js";
import { assertMemoryFiscalRito } from "../fiscal/fiscal-reversal.guard.js";
import {
  decideLegacyBilledPeriod,
  type LegacyBilledPeriodResult,
  unconfirmedError,
} from "./release-legacy-billed-period.js";
import {
  ReleaseError,
  type ApproveReleaseInput,
  type CarrierResolution,
  type ConsumeReleaseInput,
  type ExitForRepairInput,
  type ImpoundRelease,
  type ReleaseRequirementCheck,
  type ReleaseView,
  type RequirementSnapshot,
  type ReleaseAuthorityReversal,
  type ReturnFromRepairInput,
  type RevertReleaseInput,
  type SetRecipientInput,
  type SetRequirementCheckInput,
  type SetTransportInput,
  type StartForRepairInput,
  type StartReleaseInput,
} from "./release.types.js";

// Deps compostas (release DEPENDE de impound+yard; jamais o contrário). Só os métodos usados — sem acoplar o resto.
export type ReleaseImpoundDep = Pick<ImpoundRepository, "findProcessById" | "applyTransition">;
// B-LEG-M01-06a (E3 espelho): findYardById entra no dep para RE-LER o fuso do pátio na rechecagem do consume.
// Aditivo ao Pick — todo chamador passa o repo de pátios em memória completo (que implementa findYardById).
export type ReleaseYardDep = Pick<YardRepository, "listSpotsByYard" | "vacate" | "findYardById">;

export interface ReleaseRepository {
  // Requisitos do perfil (para o SNAPSHOT no start — I9). Prisma lê jurisdiction_profiles; InMemory injeta por teste.
  loadReleaseRequirements(tenantId: string, processId: string): Promise<readonly RequirementSnapshot[] | undefined>;
  // Liberação EM CURSO (IN_PROGRESS|AUTHORIZED) do processo + seus checks.
  getActiveReleaseView(tenantId: string, processId: string): Promise<ReleaseView | undefined>;
  hasActiveRelease(tenantId: string, processId: string): Promise<boolean>;
  findReleaseById(tenantId: string, releaseId: string): Promise<ImpoundRelease | undefined>;
  // B-LEG-M01-06a — última liberação do processo INDEPENDENTE do status (inclui COMPLETED pós-consume):
  // setTransport pela rota precisa do releaseId para o repositório emitir o 409 release_completed (T-01),
  // e getActiveReleaseView só resolve liberação ATIVA.
  findLatestReleaseByProcess(tenantId: string, processId: string): Promise<ImpoundRelease | undefined>;
  findReversalByClientAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<ReleaseAuthorityReversal | undefined>;
  // Salto A ATÔMICO: cria a liberação (IN_PROGRESS) + snapshot dos checks + transiciona o processo
  // (ACTIVE_CUSTODY→RELEASE_IN_PROGRESS, setFrozenAt=T_stop) + STATUS_CHANGE na cadeia — tudo numa operação.
  startReleaseAtomic(input: StartReleaseInput): Promise<ReleaseView>;
  setRecipient(input: SetRecipientInput): Promise<ImpoundRelease>;
  // B-LEG-M01-06a — POST …/release/transport: grava modo/placa/data informada/contato no release ATIVO.
  // Após o consume → 409 release_completed (T-01). O repositório só GRAVA; a regra merged-state
  // THIRD_PARTY-sem-placa efetiva (422 carrier_plate_missing) vive no service.
  setTransport(input: SetTransportInput): Promise<ImpoundRelease>;
  // B-LEG-M01-06a — resolução do transportador autorizado: provider_vehicles pelo tenant do ATOR + placa
  // normalizada + is_active=true; a vigente MAIS DISTANTE vence (NULL = sem expiração = mais distante).
  // Validade por DATA calendária no fuso do pátio (A2/T-05). `plate` chega já normalizada pelo chamador.
  findAuthorizedCarrier(tenantId: string, plate: string, now: Date, timezone: string): Promise<CarrierResolution>;
  setRequirementCheck(input: SetRequirementCheckInput): Promise<ReleaseRequirementCheck>;
  approve(input: ApproveReleaseInput): Promise<ImpoundRelease>;
  // Salto B ATÔMICO: RE-VERIFICA o gate I5 sob lock + append RELEASE + status=RELEASED + release COMPLETED + vacate.
  consumeReleaseAtomic(input: ConsumeReleaseInput): Promise<ReleaseView>;
  // B-LEG-M09-05 — revogação PRÉ-SAÍDA atômica: lock do processo/release + decisão vigente + INSERT da linha
  // REVOKED + projeção→REVOKED + STATUS_CHANGE de volta à custódia, tudo numa tx.
  revertReleaseAtomic(input: RevertReleaseInput): Promise<ReleaseView>;
  // Ω5P PR-10b — SAÍDA p/ reparo (art. 271 §2º). Cria o dossiê FOR_REPAIR (IN_PROGRESS) SEM transicionar (montar).
  startForRepairDossier(input: StartForRepairInput): Promise<ReleaseView>;
  // Ω5P PR-10b — SAÍDA atômica: lock + re-verifica (aprovação+recipient+deadline) + status=RELEASED_FOR_REPAIR
  // (frozen_at INTACTO — D-Ω5P-REL-07) + STATUS_CHANGE + vacate. Dossiê permanece AUTHORIZED (ativo até o retorno).
  exitForRepairAtomic(input: ExitForRepairInput): Promise<ReleaseView>;
  // Ω5P PR-10b — RETORNO atômico: lock + status=ACTIVE_CUSTODY (não congela) + STATUS_CHANGE + dossiê→RETURNED.
  returnFromRepairAtomic(input: ReturnFromRepairInput): Promise<ReleaseView>;
  reset?(): void;
}

const ACTIVE_STATUSES = new Set(["IN_PROGRESS", "AUTHORIZED"]);

// B-LEG-M01-06a — store em memória das linhas de provider_vehicles usadas na resolução do transportador.
// Não existe singleton aproveitável: InMemoryProviderVehicleRepository mantém Map privado e o findByPlate
// dele exige supplierId. A injeção segue o padrão setMemoryReleaseTermAccessScopesForTests
// (release.service.ts). O literal de filtro M4/M12 vive em findAuthorizedCarrier, EXATAMENTE UMA vez.
export type MemoryReleaseCarrierVehicleRow = {
  readonly tenantId: string;
  readonly id: string;
  readonly plate: string; // já normalizada (maiúscula, sem pontuação) — o chamador normaliza via parseCarrierPlate
  readonly isActive: boolean;
  readonly authorizedUntil?: Date | null;
};

let memoryReleaseCarrierVehicles: readonly MemoryReleaseCarrierVehicleRow[] = [];

export function setMemoryReleaseCarrierVehiclesForTests(rows: readonly MemoryReleaseCarrierVehicleRow[]): void {
  memoryReleaseCarrierVehicles = rows;
}

// Data calendária (yyyy-mm-dd, en-CA) no fuso; comparação de strings ≡ DATE(x AT ZONE tz) do SQL (T-05/A2).
export function formatCalendarDateInTimezone(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

// InMemory (espelha a lógica do Prisma repo 1:1; a corrida/atomicidade REAL roda no teste DB-gated). Compõe o
// impound repo de MEMÓRIA (ler o processo + transicionar/encadear a cadeia) e o yard repo de MEMÓRIA (vacate da
// vaga na consumação). Perfis/requisitos são injetados por teste.
export class InMemoryReleaseRepository implements ReleaseRepository {
  private readonly releases: ImpoundRelease[] = [];
  private readonly checks: ReleaseRequirementCheck[] = [];
  private readonly profileRequirements = new Map<string, readonly RequirementSnapshot[]>();
  private readonly regimeByProcess = new Map<string, readonly RequirementSnapshot[]>();
  private readonly authorityDecisionsByRelease = new Map<string, string>();
  private readonly reversals: ReleaseAuthorityReversal[] = [];
  private readonly legacyBilledPeriodByProcess = new Map<string, {
    legacyMapped: boolean;
    promotedFromArchive: boolean;
    latest: { status: string; checkedAt: Date; legacyBilledThrough: Date | null } | null;
  }>();

  constructor(
    private readonly impound: ReleaseImpoundDep,
    private readonly yard: ReleaseYardDep,
    private readonly listCustodyDocuments: (tenantId: string, processId: string) => Promise<readonly Attachment[]> = async () => [],
    private closeDailiesForConsume?: (input: ConsumeReleaseInput) => Promise<{ readonly errors: number }>,
    private readChargeStateForConsume?: (tenantId: string, processId: string) => Promise<{
      readonly persistedDailyCount: number;
      readonly exigibleCount: number;
      readonly debtsSettled: boolean;
      readonly reconciliationConsistent: boolean;
    } | undefined>,
    private reconcileRemovalExitForStart?: (input: {
      readonly tenantId: string;
      readonly processId: string;
      readonly releaseId: string;
      readonly occurredAt: Date;
      readonly actorId?: string;
    }) => Promise<unknown>,
  ) {}

  async loadReleaseRequirements(tenantId: string, processId: string): Promise<readonly RequirementSnapshot[] | undefined> {
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process) return undefined;
    const key = `${tenantId}:${processId}`;
    const captured = this.regimeByProcess.get(key);
    if (captured) return captured;
    const requirements = this.profileRequirements.get(`${tenantId}:${process.profileId}`) ?? [];
    this.regimeByProcess.set(key, requirements);
    return requirements;
  }

  async getActiveReleaseView(tenantId: string, processId: string): Promise<ReleaseView | undefined> {
    const release = this.releases.find(
      (item) => item.tenantId === tenantId && item.processId === processId && ACTIVE_STATUSES.has(item.status),
    );
    if (!release) return undefined;
    return { release, checks: this.checksFor(tenantId, release.id) };
  }

  async hasActiveRelease(tenantId: string, processId: string): Promise<boolean> {
    return (await this.getActiveReleaseView(tenantId, processId)) !== undefined;
  }

  async findReleaseById(tenantId: string, releaseId: string): Promise<ImpoundRelease | undefined> {
    return this.releases.find((item) => item.tenantId === tenantId && item.id === releaseId);
  }

  async findLatestReleaseByProcess(tenantId: string, processId: string): Promise<ImpoundRelease | undefined> {
    // Varredura de trás para frente: this.releases é append-only, então a última ocorrência é a mais nova.
    for (let index = this.releases.length - 1; index >= 0; index -= 1) {
      const item = this.releases[index];
      if (item && item.tenantId === tenantId && item.processId === processId) return item;
    }
    return undefined;
  }

  async startReleaseAtomic(input: StartReleaseInput): Promise<ReleaseView> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Anti-dupla-liberação (backstop app; o partial-unique é o backstop de DB no Prisma).
    if (await this.hasActiveRelease(input.tenantId, input.processId)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_in_progress", "A release is already in progress for this process.");
    }
    this.assertLegacyBilledPeriodConfirmedInMemory(input.tenantId, input.processId, "start");
    const now = new Date();
    const release: ImpoundRelease = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      kind: input.kind,
      status: "IN_PROGRESS",
      recipientName: input.recipientName,
      recipientDocument: input.recipientDocument,
      recipientRelationship: input.recipientRelationship,
      recipientPartyId: input.recipientPartyId,
      invoiceRecipientRole: input.invoiceRecipientRole,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.releases.push(release);
    for (const requirement of input.requirements) {
      this.checks.push({
        id: randomUUID(),
        tenantId: input.tenantId,
        releaseId: release.id,
        code: requirement.code,
        label: requirement.label,
        required: requirement.required,
        satisfied: false,
        createdAt: now,
        updatedAt: now,
      });
    }
    const documents = await this.listCustodyDocuments(input.tenantId, input.processId);
    for (const documentType of CUSTODY_DOCUMENT_TYPES) {
      await this.syncCustodyDocumentRequirementForTests({
        tenantId: input.tenantId,
        processId: input.processId,
        documentType,
        activeDocument: documents.find(
          (document) => document.status === "stored" && document.metadata.documentType === documentType,
        ),
      });
    }
    // Salto A: freeze T_stop + STATUS_CHANGE na cadeia (single-thread ⇒ atômico; a atomicidade REAL = 1 tx Postgres).
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "RELEASE_IN_PROGRESS",
      setEnteredAt: false,
      setFrozenAt: true,
      event: {
        type: "STATUS_CHANGE",
        payload: { from: input.expectedFrom, to: "RELEASE_IN_PROGRESS", reason: "release_started" },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    await this.reconcileRemovalExitForStart?.({
      tenantId: input.tenantId,
      processId: input.processId,
      releaseId: release.id,
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { release, checks: this.checksFor(input.tenantId, release.id) };
  }

  async setRecipient(input: SetRecipientInput): Promise<ImpoundRelease> {
    const index = this.requireActiveIndex(input.tenantId, input.releaseId);
    const current = this.releases[index];
    const apply = (field: string | undefined, patch: string | undefined): string | undefined =>
      patch === undefined ? field : patch;
    const updated: ImpoundRelease = {
      ...current,
      recipientName: apply(current.recipientName, input.recipientName),
      recipientDocument: apply(current.recipientDocument, input.recipientDocument),
      recipientRelationship: input.recipientRelationship ?? current.recipientRelationship,
      recipientPartyId: input.recipientPartyId ?? current.recipientPartyId,
      invoiceRecipientRole: input.invoiceRecipientRole ?? current.invoiceRecipientRole,
      // B-LEG-M01-06a — contato do retirador (EM-M01-06a A): o service pré-preenche dos contatos PHONE/ADDRESS
      // correntes da Party; body explícito vence o pré-preenchimento (T-10).
      recipientPhone: apply(current.recipientPhone, input.recipientPhone),
      recipientPostalCode: apply(current.recipientPostalCode, input.recipientPostalCode),
      recipientStreet: apply(current.recipientStreet, input.recipientStreet),
      recipientNumber: apply(current.recipientNumber, input.recipientNumber),
      recipientComplement: apply(current.recipientComplement, input.recipientComplement),
      recipientNeighborhood: apply(current.recipientNeighborhood, input.recipientNeighborhood),
      recipientCity: apply(current.recipientCity, input.recipientCity),
      recipientState: apply(current.recipientState, input.recipientState),
      updatedBy: input.actorId ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.releases[index] = updated;
    return updated;
  }

  async setTransport(input: SetTransportInput): Promise<ImpoundRelease> {
    // Checagem própria de status (NÃO usa requireActiveIndex): T-01 exige 409 release_completed após o
    // consume, e requireActiveIndex lança release_not_active para qualquer não-ATIVO.
    const index = this.releases.findIndex((item) => item.tenantId === input.tenantId && item.id === input.releaseId);
    if (index < 0) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    const current = this.releases[index];
    if (current.status === "COMPLETED") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_completed", "The release is already completed.");
    }
    if (!ACTIVE_STATUSES.has(current.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    const apply = (field: string | undefined, patch: string | undefined): string | undefined =>
      patch === undefined ? field : patch;
    const updated: ImpoundRelease = {
      ...current,
      transportMode: input.transportMode ?? current.transportMode,
      carrierPlate: input.carrierPlate ?? current.carrierPlate,
      releaseDateInformed: input.releaseDateInformed ?? current.releaseDateInformed,
      recipientPhone: apply(current.recipientPhone, input.recipientPhone),
      recipientPostalCode: apply(current.recipientPostalCode, input.recipientPostalCode),
      recipientStreet: apply(current.recipientStreet, input.recipientStreet),
      recipientNumber: apply(current.recipientNumber, input.recipientNumber),
      recipientComplement: apply(current.recipientComplement, input.recipientComplement),
      recipientNeighborhood: apply(current.recipientNeighborhood, input.recipientNeighborhood),
      recipientCity: apply(current.recipientCity, input.recipientCity),
      recipientState: apply(current.recipientState, input.recipientState),
      updatedBy: input.actorId ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.releases[index] = updated;
    return updated;
  }

  async findAuthorizedCarrier(tenantId: string, plate: string, now: Date, timezone: string): Promise<CarrierResolution> {
    // B-LEG-M01-06a — M4/M12: o filtro abaixo é o ANCORADOURO LITERAL de mutação, escrito EXATAMENTE UMA vez
    // neste arquivo (plano-920-1031:91). Não duplicar nem reformatar.
    const candidates = memoryReleaseCarrierVehicles.filter(
      (vehicle) => vehicle.tenantId === tenantId && vehicle.isActive === true && vehicle.plate === plate,
    );
    if (candidates.length === 0) {
      // Placa inexistente OU is_active=false → não cadastrado (A3/T-02/T-08).
      return { registered: false, authorized: false, vehicleId: null, authorizedUntil: null };
    }
    // A vigente MAIS DISTANTE vence; NULL = sem expiração = mais distante
    // (espelho do orderBy authorized_until DESC NULLS FIRST + take 1 do Prisma).
    const selected = candidates.reduce((best, vehicle) => {
      if (best.authorizedUntil === null || best.authorizedUntil === undefined) return best;
      if (vehicle.authorizedUntil === null || vehicle.authorizedUntil === undefined) return vehicle;
      return vehicle.authorizedUntil.getTime() > best.authorizedUntil.getTime() ? vehicle : best;
    });
    const authorizedUntil = selected.authorizedUntil ?? null;
    // Validade por DATA calendária no fuso do pátio — A2/T-05: vence HOJE (no fuso) ainda é vigente;
    // venceu ONTEM está vencida.
    const authorized =
      authorizedUntil === null ||
      formatCalendarDateInTimezone(authorizedUntil, timezone) >= formatCalendarDateInTimezone(now, timezone);
    return { registered: true, authorized, vehicleId: selected.id, authorizedUntil };
  }

  async setRequirementCheck(input: SetRequirementCheckInput): Promise<ReleaseRequirementCheck> {
    this.requireActiveIndex(input.tenantId, input.releaseId); // 404/409 se não existe/consumada
    const index = this.checks.findIndex(
      (check) => check.tenantId === input.tenantId && check.releaseId === input.releaseId && check.code === input.code,
    );
    if (index < 0) {
      throw new ReleaseError(404, "RELEASE_REQUIREMENT_NOT_FOUND", "requirement_not_found", "The requirement was not found in this release checklist.");
    }
    const updated: ReleaseRequirementCheck = {
      ...this.checks[index],
      satisfied: input.satisfied,
      note: input.note ?? this.checks[index].note,
      attachmentId: input.attachmentId ?? this.checks[index].attachmentId,
      checkedBy: input.actorId,
      checkedAt: input.satisfied ? input.occurredAt : undefined,
      updatedAt: new Date(),
    };
    this.checks[index] = updated;
    return updated;
  }

  async approve(input: ApproveReleaseInput): Promise<ImpoundRelease> {
    const index = this.requireActiveIndex(input.tenantId, input.releaseId);
    const current = this.releases[index];
    // Idempotência (2ª aprovação = no-op): mantém authorityApprovedAt/By ORIGINAIS (não sobrescreve, não duplica).
    if (current.authorityApprovedAt) {
      return current;
    }
    const updated: ImpoundRelease = {
      ...current,
      status: "AUTHORIZED",
      authorityApprovedBy: input.actorId,
      authorityApprovedAt: new Date(),
      authorityReference: input.authorityReference ?? current.authorityReference,
      authorityNote: input.authorityNote ?? current.authorityNote,
      authorityCredentialId: input.authorityCredentialId ?? current.authorityCredentialId,
      updatedBy: input.actorId ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.releases[index] = updated;
    return updated;
  }

  async consumeReleaseAtomic(input: ConsumeReleaseInput): Promise<ReleaseView> {
    const index = this.requireActiveIndex(input.tenantId, input.releaseId);
    const release = this.releases[index];
    this.assertLegacyBilledPeriodConfirmedInMemory(input.tenantId, input.processId, "consume");
    // RE-VERIFICAÇÃO do gate I5 sob "lock" (single-thread). O charging-side (débitos/reconciliação) foi checado
    // pelo serviço via resolveTransition imediatamente antes (single-thread ⇒ sem TOCTOU; a re-verificação
    // DB-authoritative do charging-side vive no Prisma repo). Aqui re-checa o release-side (autoridade/quem-retira/
    // requisitos) do próprio store.
    if (!release.authorityApprovedAt) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_authority_missing", "The authority release must be registered before release.");
    }
    if (!release.recipientName) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_recipient_missing", "The person receiving the vehicle must be identified before release.");
    }
    // B-LEG-M01-06a (E3 espelho, C3 passo 6) — rechecagens de carrier e contato ANTES dos efeitos, com
    // os MESMOS reasons e código da camada in-tx. Reusa findAuthorizedCarrier (filtro único, âncoras
    // M4/M12 — não duplicar) e resolve o fuso como o service/E3(b): pátio do processo, fallback
    // America/Sao_Paulo (T-17 espelho).
    let carrierVehicleId: string | null = null;
    let carrierAuthorizedUntil: Date | null = null;
    if (release.transportMode === "THIRD_PARTY") {
      if (!release.carrierPlate) {
        // Defensivo: a regra de rota (422 carrier_plate_missing) já impede THIRD_PARTY sem placa.
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_not_registered", "Transportador não autorizado");
      }
      const process = await this.impound.findProcessById(input.tenantId, input.processId);
      const yard = process?.yardId ? await this.yard.findYardById(input.tenantId, process.yardId) : undefined;
      const carrier = await this.findAuthorizedCarrier(input.tenantId, release.carrierPlate, input.occurredAt, yard?.timezone ?? "America/Sao_Paulo");
      if (!carrier.registered) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_not_registered", "Transportador não autorizado");
      }
      if (!carrier.authorized) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_authorization_expired", "Autorização do transportador vencida");
      }
      carrierVehicleId = carrier.vehicleId;
      carrierAuthorizedUntil = carrier.authorizedUntil;
    }
    // A6 (EM-M01-06a OPÇÃO A): telefone e rua do recebedor em TODO release (T-18 espelho).
    if (!release.recipientPhone || !release.recipientStreet) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "recipient_contact_missing", "The recipient phone and street must be informed before release.");
    }
    if (input.closeDailiesInsideTransaction) {
      if (!this.closeDailiesForConsume) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_daily_charges_unpostable", "Could not post required daily charges due to missing service or active tariff.");
      }
      const closing = await this.closeDailiesForConsume(input);
      if (closing.errors > 0) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_daily_charges_unpostable", "Could not post required daily charges due to missing service or active tariff.");
      }
      const chargeState = await this.readChargeStateForConsume?.(input.tenantId, input.processId);
      if (!chargeState) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_gate_unresolved", "Release gate state could not be resolved.");
      }
      if (!chargeState.reconciliationConsistent) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_reconciliation_pending", "Over-accrued daily charges must be reconciled before release.");
      }
      if (chargeState.persistedDailyCount < input.chargeBasis.expectedDailyCount) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_daily_charges_missing", "Required daily charges are still missing from the ledger.");
      }
      if (chargeState.exigibleCount === 0) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_no_charges_posted", "At least one charge must be posted before releasing the vehicle.");
      }
      if (!chargeState.debtsSettled) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_debts_unsettled", "All chargeable debts must be settled before release.");
      }
    }
    const unmet = this.checksFor(input.tenantId, release.id).some((check) => check.required && !check.satisfied);
    if (unmet) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_requirement_unmet", "All required release checklist items must be satisfied.");
    }
    // Efeito atômico (single-thread): append RELEASE + status=RELEASED (via applyTransition com event RELEASE) +
    // release COMPLETED + vacate da vaga.
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "RELEASED",
      setEnteredAt: false,
      setFrozenAt: false,
      event: { type: "RELEASE", payload: input.eventPayload, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    const completed: ImpoundRelease = {
      ...release,
      status: "COMPLETED",
      releasedAt: input.occurredAt,
      settledTotal: input.settledTotal,
      updatedBy: input.actorId ?? release.updatedBy,
      updatedAt: new Date(),
      // B-LEG-M01-06a (E3(e) espelho): retrato da autorização usada, da linha RE-LIDA na rechecagem.
      // Campos opcionais em ImpoundRelease — null vira undefined para não desrespeitar o tipo.
      carrierVehicleId: carrierVehicleId ?? undefined,
      carrierAuthorizedUntil: carrierAuthorizedUntil ?? undefined,
    };
    this.releases[index] = completed;
    await this.vacateProcessSpot(input.tenantId, input.processId, input.actorId);
    return { release: completed, checks: this.checksFor(input.tenantId, release.id) };
  }

  // Ω5P PR-10b — MONTAR o dossiê FOR_REPAIR (IN_PROGRESS) sem transicionar. Sem checklist (FOR_REPAIR não exige
  // requisitos). O partial-unique (Prisma) barra 2 liberações em curso; aqui o backstop app é hasActiveRelease.
  async startForRepairDossier(input: StartForRepairInput): Promise<ReleaseView> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (await this.hasActiveRelease(input.tenantId, input.processId)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_in_progress", "A release is already in progress for this process.");
    }
    const now = new Date();
    const release: ImpoundRelease = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      kind: "FOR_REPAIR",
      status: "IN_PROGRESS",
      recipientName: input.recipientName,
      recipientDocument: input.recipientDocument,
      recipientRelationship: input.recipientRelationship,
      recipientPartyId: input.recipientPartyId,
      invoiceRecipientRole: input.invoiceRecipientRole,
      repairDeadline: input.repairDeadline,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.releases.push(release);
    return { release, checks: [] };
  }

  // Ω5P PR-10b — SAÍDA p/ reparo (I5 parcial, art. 271 §2º). RE-VERIFICA (aprovação+recipient+deadline) sob "lock"
  // single-thread + transiciona ACTIVE_CUSTODY→RELEASED_FOR_REPAIR SEM congelar (setFrozenAt=false — D-Ω5P-REL-07:
  // a diária SEGUE correndo) + STATUS_CHANGE + vacate. NÃO exige débitos/reconciliação/checklist (diferidos ao §1º).
  async exitForRepairAtomic(input: ExitForRepairInput): Promise<ReleaseView> {
    const index = this.requireActiveIndex(input.tenantId, input.releaseId);
    const release = this.releases[index];
    if (release.kind !== "FOR_REPAIR") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_kind_mismatch", "This release is not a for-repair release.");
    }
    if (!release.repairDeadline) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "repair_deadline_invalid", "A valid repair deadline is required to release the vehicle for repair.");
    }
    if (!release.authorityApprovedAt) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_authority_missing", "The authority release must be registered before releasing the vehicle for repair.");
    }
    if (!release.recipientName) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_recipient_missing", "The person transporting the vehicle must be identified before releasing it for repair.");
    }
    // B-LEG-M01-06a (P-06-1=A, E3 espelho p/ SAÍDA-para-reparo, C3 passo 7) — rechecagem do carrier ANTES dos
    // efeitos, com os MESMOS reasons e código da camada in-tx. Reusa findAuthorizedCarrier (filtro único, âncoras
    // M4/M12 — não duplicar) e resolve o fuso como o service/E3(b): pátio do processo, fallback America/Sao_Paulo.
    // NÃO escreve retrato nem exige contato do recebedor (só consume — A6/T-10). Âncora da mutação M15 (T-19).
    if (release.transportMode === "THIRD_PARTY") {
      if (!release.carrierPlate) {
        // Defensivo: a regra de rota (422 carrier_plate_missing) já impede THIRD_PARTY sem placa.
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_not_registered", "Transportador não autorizado");
      }
      const process = await this.impound.findProcessById(input.tenantId, input.processId);
      const yard = process?.yardId ? await this.yard.findYardById(input.tenantId, process.yardId) : undefined;
      const carrier = await this.findAuthorizedCarrier(input.tenantId, release.carrierPlate, input.occurredAt, yard?.timezone ?? "America/Sao_Paulo");
      if (!carrier.registered) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_not_registered", "Transportador não autorizado");
      }
      if (!carrier.authorized) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_authorization_expired", "Autorização do transportador vencida");
      }
    }
    // Transição SEM congelamento (setFrozenAt=false). O dossiê permanece AUTHORIZED (ativo até o retorno).
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "RELEASED_FOR_REPAIR",
      setEnteredAt: false,
      setFrozenAt: false,
      event: {
        type: "STATUS_CHANGE",
        payload: { from: input.expectedFrom, to: "RELEASED_FOR_REPAIR", reason: "released_for_repair" },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    const updated: ImpoundRelease = { ...release, updatedBy: input.actorId ?? release.updatedBy, updatedAt: new Date() };
    this.releases[index] = updated;
    await this.vacateProcessSpot(input.tenantId, input.processId, input.actorId);
    return { release: updated, checks: this.checksFor(input.tenantId, release.id) };
  }

  // Ω5P PR-10b — RETORNO do reparo. Transiciona RELEASED_FOR_REPAIR→ACTIVE_CUSTODY SEM congelar + STATUS_CHANGE +
  // dossiê→RETURNED (libera o partial-unique p/ a restituição definitiva via caminho padrão). Realocação de vaga =
  // endpoint EXISTENTE (não é desta transição).
  async returnFromRepairAtomic(input: ReturnFromRepairInput): Promise<ReleaseView> {
    const index = this.requireActiveIndex(input.tenantId, input.releaseId);
    const release = this.releases[index];
    if (release.kind !== "FOR_REPAIR") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_kind_mismatch", "This release is not a for-repair release.");
    }
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "ACTIVE_CUSTODY",
      setEnteredAt: false,
      setFrozenAt: false,
      event: {
        type: "STATUS_CHANGE",
        payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "returned_from_repair" },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    const returned: ImpoundRelease = { ...release, status: "RETURNED", updatedBy: input.actorId ?? release.updatedBy, updatedAt: new Date() };
    this.releases[index] = returned;
    return { release: returned, checks: this.checksFor(input.tenantId, release.id) };
  }

  async revertReleaseAtomic(input: RevertReleaseInput): Promise<ReleaseView> {
    const existingReversal = this.reversals.find((item) => item.tenantId === input.tenantId
      && item.actorUserId === input.actorUserId && item.clientActionId === input.clientActionId);
    if (existingReversal) {
      const replayRelease = this.releases.find((item) => item.tenantId === input.tenantId && item.id === existingReversal.releaseId);
      if (existingReversal.requestHash !== input.requestHash || replayRelease?.processId !== input.processId) {
        throw new ReleaseError(409, "RELEASE_CONFLICT", "revert_client_action_payload_mismatch", "The client action was already used with different data.");
      }
      return { release: replayRelease, checks: this.checksFor(input.tenantId, existingReversal.releaseId) };
    }
    const index = this.requireActiveIndex(input.tenantId, input.releaseId);
    const release = this.releases[index];
    if (!release.authorityApprovedAt) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_authority_missing", "The authority release must be registered before it can be revoked.");
    }
    if (this.sameAuthorityActor(release, input)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_authority_self_revert", "The same authority that approved cannot revoke its own act.");
    }
    const decisionId = this.authorityDecisionsByRelease.get(`${input.tenantId}:${input.releaseId}`);
    if (!decisionId) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_authority_decision_missing", "No registerable authority decision exists for this release.");
    }
    if (this.reversals.some((rev) => rev.tenantId === input.tenantId && rev.reversesDecisionId === decisionId)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_revoked", "This authority decision has already been revoked.");
    }
    await assertMemoryFiscalRito(input.tenantId, input.processId); // D7_RELEASE_REVERT
    const concurrentReversal = this.reversals.find((item) => item.tenantId === input.tenantId
      && item.actorUserId === input.actorUserId && item.clientActionId === input.clientActionId);
    if (concurrentReversal) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "revert_client_action_payload_mismatch", "The client action was already used with different data.");
    }
    const now = new Date();
    this.reversals.push({
      id: randomUUID(),
      tenantId: input.tenantId,
      releaseId: input.releaseId,
      reversesDecisionId: decisionId,
      decision: "REVOKED",
      actorCredentialId: input.actorCredentialId,
      actorUserId: input.actorUserId,
      clientActionId: input.clientActionId,
      requestHash: input.requestHash,
      reason: input.reason,
      reference: input.reference,
      decidedAt: input.occurredAt,
      createdAt: now,
    });
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "ACTIVE_CUSTODY",
      setEnteredAt: false,
      setFrozenAt: false,
      event: {
        type: "STATUS_CHANGE",
        payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "release_authority_revoked" },
        occurredAt: input.occurredAt,
        actorId: input.actorUserId,
      },
    });
    const updated: ImpoundRelease = { ...release, status: "REVOKED", updatedBy: input.actorUserId ?? release.updatedBy, updatedAt: now };
    this.releases[index] = updated;
    return { release: updated, checks: this.checksFor(input.tenantId, release.id) };
  }

  async findReversalByClientAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<ReleaseAuthorityReversal | undefined> {
    return this.reversals.find((item) => item.tenantId === tenantId && item.actorUserId === actorUserId && item.clientActionId === clientActionId);
  }

  private sameAuthorityActor(release: ImpoundRelease, input: RevertReleaseInput): boolean {
    if (input.actorUserId && release.authorityApprovedBy === input.actorUserId) return true;
    if (input.actorCredentialId && release.authorityCredentialId === input.actorCredentialId) return true;
    return false;
  }
  // ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────
  private checksFor(tenantId: string, releaseId: string): readonly ReleaseRequirementCheck[] {
    return this.checks
      .filter((check) => check.tenantId === tenantId && check.releaseId === releaseId)
      .sort((left, right) => left.code.localeCompare(right.code));
  }

  private requireActiveIndex(tenantId: string, releaseId: string): number {
    const index = this.releases.findIndex((item) => item.tenantId === tenantId && item.id === releaseId);
    if (index < 0) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    if (!ACTIVE_STATUSES.has(this.releases[index].status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
    return index;
  }

  private async vacateProcessSpot(tenantId: string, processId: string, actorId?: string): Promise<void> {
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process?.yardId) return;
    const spots = await this.yard.listSpotsByYard({ tenantId, yardId: process.yardId });
    const parked = spots.find((spot) => spot.currentProcessId === processId);
    if (parked) {
      await this.yard.vacate({ tenantId, spotId: parked.id, actorId });
    }
  }

  // ── setters de teste ──────────────────────────────────────────────────────────────────────────────────────
  setProfileRequirementsForTests(tenantId: string, profileId: string, requirements: readonly RequirementSnapshot[]): void {
    this.profileRequirements.set(`${tenantId}:${profileId}`, requirements);
  }

  setConsumeGateForTests(
    closeDailies: (input: ConsumeReleaseInput) => Promise<{ readonly errors: number }>,
    readChargeState: (tenantId: string, processId: string) => Promise<{
      readonly persistedDailyCount: number;
      readonly exigibleCount: number;
      readonly debtsSettled: boolean;
      readonly reconciliationConsistent: boolean;
    } | undefined>,
  ): void {
    this.closeDailiesForConsume = closeDailies;
    this.readChargeStateForConsume = readChargeState;
  }

  async syncCustodyDocumentRequirementForTests(mutation: CustodyDocumentMutation): Promise<void> {
    const view = await this.getActiveReleaseView(mutation.tenantId, mutation.processId);
    if (!view) return;
    const rule = custodyDocumentRequirementRule(mutation.documentType);
    if (rule.mode === "none") return;
    const index = this.checks.findIndex(
      (check) =>
        check.tenantId === mutation.tenantId &&
        check.releaseId === view.release.id &&
        check.code === rule.requirementCode,
    );
    if (index < 0) return;
    const current = this.checks[index];
    if (rule.mode === "evidence" && current.satisfied) return;
    const activeDocument = mutation.activeDocument;
    this.checks[index] = {
      ...current,
      ...(rule.mode === "satisfies"
        ? {
            satisfied: activeDocument !== undefined,
            checkedBy: activeDocument?.uploadedBy,
            checkedAt: activeDocument?.uploadedAt,
          }
        : {}),
      attachmentId: activeDocument?.id,
      updatedAt: new Date(),
    };
  }

  seedAuthorityDecisionForTests(tenantId: string, releaseId: string, decisionId: string): void {
    this.authorityDecisionsByRelease.set(`${tenantId}:${releaseId}`, decisionId);
  }

  readReversalsForTests(): readonly ReleaseAuthorityReversal[] {
    return [...this.reversals];
  }
  reset(): void {
    // B-LEG-M01-06a — limpa também o store de módulos para veículos de um cenário anterior não vazarem.
    memoryReleaseCarrierVehicles = [];
    this.releases.length = 0;
    this.checks.length = 0;
    this.profileRequirements.clear();
    this.regimeByProcess.clear();
    this.authorityDecisionsByRelease.clear();
    this.reversals.length = 0;
    this.legacyBilledPeriodByProcess.clear();
  }

  setLegacyBilledPeriodForTests(
    tenantId: string,
    processId: string,
    input: {
      legacyMapped: boolean;
      promotedFromArchive?: boolean;
      latest?: { status: string; checkedAt: Date; legacyBilledThrough: Date | null } | null;
    },
  ): void {
    this.legacyBilledPeriodByProcess.set(`${tenantId}:${processId}`, {
      legacyMapped: input.legacyMapped,
      promotedFromArchive: input.promotedFromArchive ?? false,
      latest: input.latest ?? null,
    });
  }

  readLegacyBilledPeriodForTests(tenantId: string, processId: string): LegacyBilledPeriodResult {
    const state = this.legacyBilledPeriodByProcess.get(`${tenantId}:${processId}`) ?? {
      legacyMapped: false,
      promotedFromArchive: false,
      latest: null,
    };
    return decideLegacyBilledPeriod(state);
  }

  private assertLegacyBilledPeriodConfirmedInMemory(
    tenantId: string,
    processId: string,
    _gesture: "start" | "consume",
  ): void {
    const result = this.readLegacyBilledPeriodForTests(tenantId, processId);
    if (result.applies && result.status !== "confirmed") throw unconfirmedError();
  }
}
