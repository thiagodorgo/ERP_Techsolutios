import { entryExemptionEventReference } from "../charging/charge.entry.js";
import type { EntryExemptionReference } from "../charging/charge.types.js";
import { recipientWasChanged } from "./release-recipient-change.js";
import { randomUUID } from "node:crypto";

import { isActiveRenajud } from "../impound/impound-renajud.js";
import type { ImpoundRepository, InMemoryImpoundRepository } from "../impound/impound.repository.js";
import { REPAIR_DAILY_SUSPENSION, type ImpoundStatus, type CanonicalValue } from "../impound/impound.types.js";
import type { YardRepository } from "../yard/yard.repository.js";
import {
  CUSTODY_DOCUMENT_TYPES,
} from "../attachments/attachment.types.js";
import type { CustodyDocumentMutation } from "../attachments/attachment.repository.js";
import type { Attachment, CustodyDocumentType } from "../attachments/attachment.types.js";
import { selectStoredCustodyDocuments } from "./custody-document-proof.js";
import { approvalProcessNotFound, documentRequired, releaseDocumentTypeFor, secondPersonRequired } from "./release-approval.js";
import { custodyDocumentRequirementRule } from "./release-document-requirements.js";
import { assertMemoryFiscalRito } from "../fiscal/fiscal-reversal.guard.js";
import { withFinancialMemoryTenantMutex } from "../financial-uow/financial-memory-tenant-mutex.js";
import {
  decideLegacyBilledPeriod,
  isLegacyPaidInFull,
  type LegacyBilledPeriodResult,
  unconfirmedError,
} from "./release-legacy-billed-period.js";
import { authorizationDayOf, isAuthorizationExpired } from "../provider-vehicles/provider-vehicle-authorization-day.js";
import { renajudActiveError } from "./release-renajud-guard.js";
import { ALL_CONTENT, RECIPIENT_GROUP, TRANSPORT_GROUP, assertReleaseFresh, planContentWrite, releaseReplacedError } from "./release-version.js";
import type { PartyRoleSnapshot, ProcessPartyRole } from "../parties/process-party.types.js";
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
import {
  ReleaseError,
  type ApproveReleaseInput,
  type ApproveWithDocumentInput,
  type CarrierResolution,
  type ConsumeReleaseInput,
  type ExitForRepairInput,
  type ImpoundRelease,
  type ReleaseApprovalDocument,
  type ReleaseApprovalQuery,
  type ReleaseRequirementCheck,
  type ReleaseView,
  type RequirementSnapshot,
  type RecipientContactFields,
  type RecipientRegistration,
  type ReleaseAuthorityReversal,
  type ReleaseInternalApprovalUndo,
  type ReturnFromRepairInput,
  type RevertAfterExitInput,
  type RevertReleaseInput,
  type SetRecipientInput,
  type SetRequirementCheckInput,
  type SetTransportInput,
  type StartForRepairInput,
  type StartReleaseInput,
  type UndoApprovalInput,
  type UndoApprovalResult,
} from "./release.types.js";

// Deps compostas (release DEPENDE de impound+yard; jamais o contrário). Só os métodos usados — sem acoplar o resto.
export type ReleaseImpoundDep = Pick<ImpoundRepository, "findProcessById" | "applyTransition" | "appendEvent" | "reenterProcessAtomic">
  & Partial<Pick<ImpoundRepository, "listLegalRestrictions" | "listEvents">>
  & Pick<InMemoryImpoundRepository, "openDailySuspension" | "closeDailySuspension">
  & Partial<Pick<InMemoryImpoundRepository, "assertNoOpenYardTransfer">>;
// B-LEG-M01-06a (E3 espelho): findYardById entra no dep para RE-LER o fuso do pátio na rechecagem do consume.
// Aditivo ao Pick — todo chamador passa o repo de pátios em memória completo (que implementa findYardById).
export type ReleaseYardDep = Pick<YardRepository, "listSpotsByYard" | "vacate" | "findYardById">;

export function activeAuctionLotError(eventName: string): ReleaseError {
  return new ReleaseError(
    409,
    "RELEASE_GUARD_FAILED",
    "release_active_auction_lot",
    `O veículo está vinculado a um lote ativo do evento “${eventName}”. Retire o lote do evento antes de prosseguir.`,
  );
}

export interface ReleaseRepository {
  assertNoActiveAuctionLot(tenantId: string, processId: string): Promise<void>;
  // Requisitos do perfil (para o SNAPSHOT no start — I9). Prisma lê jurisdiction_profiles; InMemory injeta por teste.
  loadReleaseRequirements(tenantId: string, processId: string): Promise<readonly RequirementSnapshot[] | undefined>;
  // Liberação EM CURSO (IN_PROGRESS|AUTHORIZED) do processo + seus checks.
  getActiveReleaseView(tenantId: string, processId: string): Promise<ReleaseView | undefined>;
  // SÓ CONSULTA (ficha e termo): a liberação em curso ou, com o processo FORA do pátio agora (RELEASED), a saída vigente:
  // a última concluída, se não foi revogada. Processo que voltou à custódia não tem saída vigente, e uma revogada nunca
  // cede o lugar à anterior. Escrita, autoridade, pagamento e documento de saída seguem em getActiveReleaseView.
  getReleaseViewForReading(tenantId: string, processId: string, processStatus: ImpoundStatus): Promise<ReleaseView | undefined>;
  hasActiveRelease(tenantId: string, processId: string): Promise<boolean>;
  hasActiveRenajud(tenantId: string, processId: string): Promise<boolean>;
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
  // B-LEG-M01-06a — POST …/release/transport: sobrescreve modo e placa no release ATIVO. Após o consume → 409
  // release_completed (T-01). O repositório só GRAVA; THIRD_PARTY sem placa (422) é regra do service.
  setTransport(input: SetTransportInput): Promise<ImpoundRelease>;
  // B-LEG-M01-06a — resolução do transportador autorizado: provider_vehicles pelo tenant do ATOR + placa
  // normalizada + is_active=true; vale a linha de DIA mais distante; reboque sem data não está autorizado.
  // A validade é um dia, comparado com o "hoje" do fuso do pátio (CA-12). `plate` chega já normalizada pelo chamador.
  findAuthorizedCarrier(tenantId: string, plate: string, now: Date, timezone: string): Promise<CarrierResolution>;
  setRequirementCheck(input: SetRequirementCheckInput): Promise<ReleaseRequirementCheck>;
  /** Só o portal da autoridade usa: a autorização dada por dentro passa por `approveWithDocument`. */
  approve(input: ApproveReleaseInput): Promise<ImpoundRelease>;
  // Autorização dada por dentro: alcance, documento guardado desta passagem e segunda pessoa, conferidos na gravação.
  approveWithDocument(input: ApproveWithDocumentInput): Promise<ImpoundRelease>;
  readApproval(input: ReleaseApprovalQuery): Promise<{ readonly documents: readonly ReleaseApprovalDocument[]; readonly checkedLegacy: boolean }>;
  // Salto B ATÔMICO: RE-VERIFICA o gate I5 sob lock + append RELEASE + status=RELEASED + release COMPLETED + vacate.
  consumeReleaseAtomic(input: ConsumeReleaseInput): Promise<ReleaseView>;
  // B-LEG-M09-05 — revogação PRÉ-SAÍDA atômica: lock do processo/release + decisão vigente + INSERT da linha
  // REVOKED + projeção→REVOKED + STATUS_CHANGE de volta à custódia, tudo numa tx.
  revertReleaseAtomic(input: RevertReleaseInput): Promise<ReleaseView>;
  // B-LEG-M09-05 (05b) — revogação PÓS-SAÍDA atômica: a linha REVOKED e o processo de retorno nascem juntos; a liberação
  // continua COMPLETED e nada de dinheiro, nota ou saída é tocado.
  revertAfterExitAtomic(input: RevertAfterExitInput): Promise<ReleaseView>;
  // B-AUTORIZACAO-INTERNA-DESFAZER — copia a autorização dada por dentro para a história e reabre a liberação.
  undoInternalApproval(input: UndoApprovalInput): Promise<UndoApprovalResult>;
  // Ω5P PR-10b — SAÍDA p/ reparo (art. 271 §2º). Cria o dossiê FOR_REPAIR (IN_PROGRESS) SEM transicionar (montar).
  startForRepairDossier(input: StartForRepairInput): Promise<ReleaseView>;
  // Ω5P PR-10b — SAÍDA atômica: lock + re-verifica (aprovação+recipient+deadline) + status=RELEASED_FOR_REPAIR
  // Abre o intervalo sem diárias (D-M02-1), registra a saída e libera a vaga. Dossiê permanece AUTHORIZED.
  exitForRepairAtomic(input: ExitForRepairInput): Promise<ReleaseView>;
  // Ω5P PR-10b — RETORNO atômico: lock + status=ACTIVE_CUSTODY (não congela) + STATUS_CHANGE + dossiê→RETURNED.
  returnFromRepairAtomic(input: ReturnFromRepairInput): Promise<ReleaseView>;
  reset?(): void;
}

const ACTIVE_STATUSES = new Set(["IN_PROGRESS", "AUTHORIZED"]);

export function onlineReversalPendingError(): ReleaseError {
  return new ReleaseError(409, "RELEASE_GUARD_FAILED", "online_reversal_pending", "A pending online payment reversal or an open dispute prevents release.");
}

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

// B-LEG-M01-06a (EM-M0106-VALIDADE-DIA-2112) — escolha do transportador entre as linhas ativas da placa e validade por
// DIA no fuso do pátio. Função pura usada pelos DOIS repositórios: a conta existe uma vez só.
const NO_AUTHORIZATION_DAY = "";
type CarrierRow = { readonly id: string; readonly authorizedUntil?: Date | null };
const carrierDay = (row: CarrierRow): string => (row.authorizedUntil ? authorizationDayOf(row.authorizedUntil) : NO_AUTHORIZATION_DAY);

export function resolveCarrierFromRows(rows: readonly CarrierRow[], now: Date, timezone: string): CarrierResolution {
  if (rows.length === 0) return { registered: false, authorized: false, denial: "not_registered", vehicleId: null, authorizedUntil: null };
  const selected = rows.reduce((best, row) => (carrierDay(row) > carrierDay(best) ? row : best));
  if (!selected.authorizedUntil) {
    return { registered: true, authorized: false, denial: "authorization_missing", vehicleId: selected.id, authorizedUntil: null };
  }
  const authorized = !isAuthorizationExpired(selected.authorizedUntil, now, timezone);
  return { registered: true, authorized, denial: authorized ? null : "authorization_expired", vehicleId: selected.id, authorizedUntil: selected.authorizedUntil };
}

// Começo da ausência que não foi registrada na saída: a saída ou, se veio depois, a última diária já lançada, para nada
// do que já foi cobrado mudar.
export function untrackedRepairAbsenceStart(exitAt: Date | undefined, lastDailyAt: Date | undefined, returnedAt: Date): Date | undefined {
  if (!exitAt) return undefined;
  const startedAt = lastDailyAt && lastDailyAt > exitAt ? lastDailyAt : exitAt;
  return startedAt < returnedAt ? startedAt : undefined;
}

export function assertCarrierAuthorized(carrier: CarrierResolution): void {
  if (carrier.authorized) return;
  if (carrier.denial === "authorization_missing") {
    throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_authorization_missing", "Reboque sem autorização cadastrada");
  }
  if (carrier.denial === "authorization_expired") {
    throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_authorization_expired", "Autorização do transportador vencida");
  }
  throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "carrier_not_registered", "Transportador não autorizado");
}

const CONTACT_FIELDS = [
  "recipientPhone", "recipientPostalCode", "recipientStreet", "recipientNumber",
  "recipientComplement", "recipientNeighborhood", "recipientCity", "recipientState",
] as const satisfies ReadonlyArray<keyof RecipientContactFields>;

// undefined mantém o gravado; null apaga (espelho do compact + update do Prisma).
function patchContacts(current: Partial<ImpoundRelease>, input: RecipientContactFields): Pick<ImpoundRelease, (typeof CONTACT_FIELDS)[number]> {
  return Object.fromEntries(
    CONTACT_FIELDS.map((field) => [field, input[field] === undefined ? current[field] : input[field] ?? undefined]),
  );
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
  // B-AUTORIZACAO-INTERNA-DESFAZER — história de cada autorização desfeita; só inclui.
  private readonly undos: ReleaseInternalApprovalUndo[] = [];
  private readonly legacyBilledPeriodByProcess = new Map<string, {
    legacyMapped: boolean;
    promotedFromArchive: boolean;
    latest: { status: string; checkedAt: Date; legacyBilledThrough: Date | null; otherCharges: string | null } | null;
  }>();
  private readonly legacyCheckedBy = new Map<string, ReadonlySet<string>>();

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
      readonly exemption?: EntryExemptionReference;
    } | undefined>,
    private reconcileRemovalExitForStart?: (input: {
      readonly tenantId: string;
      readonly processId: string;
      readonly releaseId: string;
      readonly occurredAt: Date;
      readonly actorId?: string;
    }) => Promise<unknown>,
    // B-SAIDA-SEM-AUTORIZACAO (avisos) — a saída para reparo cria a obrigação e a volta a fecha (memória).
    private createPresentationForExit?: (input: {
      readonly tenantId: string;
      readonly processId: string;
      readonly releaseId: string;
      readonly repairDeadline: Date;
      readonly actorId?: string;
    }) => Promise<void>,
    private closePresentationForReturn?: (input: {
      readonly tenantId: string;
      readonly releaseId: string;
      readonly presentedAt: Date;
      readonly actorId?: string;
    }) => Promise<void>,
    // F1 — registro do terceiro NO PROCESSO dentro da "transação" da gravação (memória: single-thread). Sem a função
    // o repositorio recusa parties_unavailable antes de gravar papel.
    private registerRecipientForWrite?: (input: {
      readonly tenantId: string;
      readonly processId: string;
      readonly partyId: string;
      readonly snapshot: PartyRoleSnapshot;
      readonly source: string;
      readonly actorId?: string;
    }) => Promise<ProcessPartyRole>,
  ) {}

  async assertNoActiveAuctionLot(tenantId: string, processId: string): Promise<void> {
    const { getMemoryAuctionEventRepositoryForTests } = await import("../auction/auction.service.js");
    const events = getMemoryAuctionEventRepositoryForTests();
    const lot = events.activeAuctionEventFor(tenantId, processId);
    if (lot) throw activeAuctionLotError(lot.name);
  }

  private async registerRecipient(input: {
    tenantId: string; processId: string; actorId?: string; recipientRegistration?: RecipientRegistration;
  }): Promise<void> {
    const registration = input.recipientRegistration;
    if (!registration) return;
    if (!this.registerRecipientForWrite) {
      throw new ReleaseError(409, "RELEASE_PARTIES_UNAVAILABLE", "parties_unavailable", "Process people are not available in this runtime.");
    }
    await this.registerRecipientForWrite({
      tenantId: input.tenantId,
      processId: input.processId,
      partyId: registration.partyId,
      snapshot: registration.snapshot,
      source: registration.source,
      actorId: input.actorId,
    });
  }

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

  async getReleaseViewForReading(tenantId: string, processId: string, processStatus: ImpoundStatus): Promise<ReleaseView | undefined> {
    const active = await this.getActiveReleaseView(tenantId, processId);
    if (active || processStatus !== "RELEASED") return active;
    const completed = this.releases
      .filter((item) => item.tenantId === tenantId && item.processId === processId && item.status === "COMPLETED")
      .sort((left, right) => (right.releasedAt?.getTime() ?? 0) - (left.releasedAt?.getTime() ?? 0) || right.createdAt.getTime() - left.createdAt.getTime())[0];
    const revoked = this.reversals.some((reversal) => reversal.tenantId === tenantId && reversal.releaseId === completed?.id);
    return completed && !revoked ? { release: completed, checks: this.checksFor(tenantId, completed.id) } : undefined;
  }

  async hasActiveRelease(tenantId: string, processId: string): Promise<boolean> {
    return (await this.getActiveReleaseView(tenantId, processId)) !== undefined;
  }

  // Memória não roda em produção; dublê sem restrições (composição parcial de teste) não tem Renajud a consultar.
  async hasActiveRenajud(tenantId: string, processId: string): Promise<boolean> {
    const restrictions = await this.impound.listLegalRestrictions?.(tenantId, processId);
    return (restrictions ?? []).some((restriction) => isActiveRenajud(restriction, new Date()));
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
    this.impound.assertNoOpenYardTransfer?.(input.tenantId, input.processId);
    // Anti-dupla-liberação (backstop app; o partial-unique é o backstop de DB no Prisma).
    if (await this.hasActiveRelease(input.tenantId, input.processId)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_in_progress", "A release is already in progress for this process.");
    }
    this.assertLegacyBilledPeriodConfirmedInMemory(input.tenantId, input.processId, "start");
    if (await this.hasActiveRenajud(input.tenantId, input.processId)) throw renajudActiveError();
    await this.assertNoActiveAuctionLot(input.tenantId, input.processId);
    await input.prepareChargeBasis?.();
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
      recipientPhone: input.recipientPhone ?? undefined,
      recipientPostalCode: input.recipientPostalCode ?? undefined,
      recipientStreet: input.recipientStreet ?? undefined,
      recipientNumber: input.recipientNumber ?? undefined,
      recipientComplement: input.recipientComplement ?? undefined,
      recipientNeighborhood: input.recipientNeighborhood ?? undefined,
      recipientCity: input.recipientCity ?? undefined,
      recipientState: input.recipientState ?? undefined,
      contentVersion: 1,
      fieldVersions: {},
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    if (input.recipientRegistration) await this.registerRecipient(input);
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
    if (!plan) return current;
    // Terceiro registrado NO PROCESSO na mesma "operação" (memória: single-thread), depois da conferência da versão.
    if (input.recipientRegistration) await this.registerRecipient(input);
    const apply = (field: string | undefined, patchValue: string | undefined): string | undefined =>
      patchValue === undefined ? field : patchValue;
    // B-LEG-M02-04b-serv (E2.10, espelho do prisma): informar pessoa SEM terceiro desvincula o terceiro
    // anterior; trocar o retirante — inclusive só o nome — sobe a versão e marca a cadeia de custódia.
    const informsPerson = input.recipientPartyId !== undefined || input.recipientName !== undefined || input.recipientDocument !== undefined;
    const recipientPartyIdPatch = informsPerson ? (input.recipientPartyId ?? null) : undefined;
    const recipientChanged = recipientWasChanged(current, input);
    const updated: ImpoundRelease = {
      ...current,
      recipientName: apply(current.recipientName, input.recipientName),
      recipientDocument: apply(current.recipientDocument, input.recipientDocument),
      recipientRelationship: input.recipientRelationship ?? current.recipientRelationship,
      recipientPartyId: recipientPartyIdPatch === undefined ? current.recipientPartyId : (recipientPartyIdPatch ?? undefined),
      ...(recipientChanged ? { recipientVersion: (current.recipientVersion ?? 0) + 1 } : {}),
      invoiceRecipientRole: input.invoiceRecipientRole ?? current.invoiceRecipientRole,
      // B-LEG-M01-06a — contato do retirador (EM-M01-06a A): o service pré-preenche dos contatos PHONE/ADDRESS
      // correntes da Party; body explícito vence o pré-preenchimento (T-10); null apaga o da pessoa anterior.
      releaseDateInformed: input.releaseDateInformed ?? current.releaseDateInformed,
      ...patchContacts(current, input),
      contentVersion: plan.contentVersion,
      fieldVersions: plan.fieldVersions,
      updatedBy: input.actorId ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.releases[index] = updated;
    if (recipientChanged) {
      // E2.10: payload com SÓ o id da liberação — nome/documento nunca vão ao evento (§2.8).
      await this.impound.appendEvent({
        tenantId: input.tenantId,
        processId: input.processId,
        event: {
          type: "RELEASE_RECIPIENT_CHANGED",
          payload: { releaseId: input.releaseId },
          occurredAt: new Date(),
          actorId: input.actorId,
        },
      });
    }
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
    const plan = planContentWrite(current, {
      transportMode: input.transportMode,
      carrierPlate: input.carrierPlate,
    }, input.expectedVersion, TRANSPORT_GROUP, {
      id: input.actorId,
      readsPersonal: input.readsPersonal === true,
    });
    if (!plan) return current;
    const updated: ImpoundRelease = {
      ...current,
      transportMode: input.transportMode,
      carrierPlate: input.carrierPlate ?? undefined,
      contentVersion: plan.contentVersion,
      fieldVersions: plan.fieldVersions,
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
    return resolveCarrierFromRows(candidates, now, timezone);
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
      ...(input.attachmentId !== undefined
        ? { attachmentId: input.attachmentId, attachmentAutomatic: false }
        : {}),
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

  // Memória não tem trava: o alcance por pátio é o que o serviço já conferiu, e o resto segue a ordem do Prisma.
  async approveWithDocument(input: ApproveWithDocumentInput): Promise<ImpoundRelease> {
    const attachments = await this.listCustodyDocuments(input.tenantId, input.processId);
    const index = this.requireActiveIndex(input.tenantId, input.releaseId);
    const current = this.releases[index];
    if (current.authorityApprovedAt) return current;
    const document = selectStoredCustodyDocuments(
      attachments,
      { tenantId: input.tenantId, processId: input.processId, types: [releaseDocumentTypeFor(this.checksFor(input.tenantId, input.releaseId))] },
      this.documentsOfStandingApprovals(input.tenantId),
    ).find((candidate) => candidate.id === input.documentId);
    if (!document) throw documentRequired();
    const checkedLegacy = this.hasLegacyCheckBy(input.tenantId, input.processId, input.actorId);
    if (checkedLegacy && !input.samePersonReason) throw secondPersonRequired();
    const updated: ImpoundRelease = {
      ...current,
      status: "AUTHORIZED",
      authorityApprovedBy: input.actorId,
      authorityApprovedAt: new Date(),
      authorityReference: input.reference,
      authorityNote: input.note,
      authorityDocumentId: document.id,
      authoritySamePersonReason: checkedLegacy ? input.samePersonReason : undefined,
      updatedBy: input.actorId,
      updatedAt: new Date(),
    };
    this.releases[index] = updated;
    return updated;
  }

  async readApproval(input: ReleaseApprovalQuery): Promise<{ readonly documents: readonly ReleaseApprovalDocument[]; readonly checkedLegacy: boolean }> {
    const attachments = await this.listCustodyDocuments(input.tenantId, input.processId);
    return {
      documents: selectStoredCustodyDocuments(
        attachments,
        { tenantId: input.tenantId, processId: input.processId, types: [input.documentType] },
        this.documentsOfStandingApprovals(input.tenantId),
      ).map(({ id, documentType, uploadedAt }) => ({ id, documentType, uploadedAt })),
      checkedLegacy: this.hasLegacyCheckBy(input.tenantId, input.processId, input.userId),
    };
  }

  /** O que não se apaga: documento de autorização de pé ou citado pela história de uma desfeita. */
  documentsInUse(tenantId: string): ReadonlySet<string> {
    const inUse = new Set(this.documentsOfStandingApprovals(tenantId));
    for (const undo of this.undos) {
      if (undo.tenantId === tenantId && undo.documentId) inUse.add(undo.documentId); // HISTORY_KEEPS_ITS_DOCUMENT
    }
    return inUse;
  }

  hasRetainedRequirementAttachment(
    attachment: Attachment,
    recalculateType?: CustodyDocumentType,
  ): boolean {
    const { id, tenantId, entityId } = attachment;
    const rule = recalculateType && custodyDocumentRequirementRule(recalculateType);
    const active = rule && rule.mode !== "none" && this.releases.find(
      (release) => release.tenantId === tenantId && release.processId === entityId && ACTIVE_STATUSES.has(release.status),
    );
    return this.checks.some((check) =>
      check.tenantId === tenantId && check.attachmentId === id &&
      !(rule && rule.mode !== "none" && active && check.releaseId === active.id &&
        check.code === rule.requirementCode && check.attachmentAutomatic === true &&
        (rule.mode === "satisfies" || !check.satisfied)),
    );
  }

  /** O que não serve a outra saída: só o documento de uma autorização de pé. */
  documentsOfStandingApprovals(tenantId: string): ReadonlySet<string> {
    return new Set(
      this.releases.flatMap((release) =>
        release.tenantId === tenantId && release.status !== "REVOKED" && release.authorityDocumentId ? [release.authorityDocumentId] : []),
    );
  }

  private hasLegacyCheckBy(tenantId: string, processId: string, userId: string): boolean {
    return this.legacyCheckedBy.get(`${tenantId}:${processId}`)?.has(userId) ?? false;
  }

  consumeReleaseAtomic(input: ConsumeReleaseInput): Promise<ReleaseView> {
    return withFinancialMemoryTenantMutex(input.tenantId, () => this.consumeReleaseUnderLock(input));
  }

  private async consumeReleaseUnderLock(input: ConsumeReleaseInput): Promise<ReleaseView> {
    const index = this.requireActiveIndex(input.tenantId, input.releaseId);
    const release = this.releases[index];
    assertReleaseFresh(release, input.expectedVersion, ALL_CONTENT); // versão do consume em memória
    const legacyBilledPeriod = this.assertLegacyBilledPeriodConfirmedInMemory(input.tenantId, input.processId, "consume");
    // Rechecagem do gate I5 sob o mesmo mutex da unidade financeira em memória.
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
      assertCarrierAuthorized(carrier);
      carrierVehicleId = carrier.vehicleId;
      carrierAuthorizedUntil = carrier.authorizedUntil;
    }
    // A6 (EM-M01-06a OPÇÃO A): telefone e rua do recebedor em TODO release (T-18 espelho).
    if (!release.recipientPhone || !release.recipientStreet) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "recipient_contact_missing", "The recipient phone and street must be informed before release.");
    }
    const { hasPendingOnlineReversalInMemory } = await import("../charging/charge.repository.js");
    if (await hasPendingOnlineReversalInMemory(input.tenantId, input.processId)) {
      throw onlineReversalPendingError();
    }
    let releaseExemption: EntryExemptionReference | undefined;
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
      const legacyPaidInFull = isLegacyPaidInFull(legacyBilledPeriod, input.chargeBasis.expectedDailyCount);
      releaseExemption = chargeState.exigibleCount === 0 ? chargeState.exemption : undefined;
      if (chargeState.exigibleCount === 0 && !legacyPaidInFull && !releaseExemption) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_no_charges_posted", "At least one charge must be posted before releasing the vehicle.");
      }
      if (!chargeState.debtsSettled) {
        throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_debts_unsettled", "All chargeable debts must be settled before release.");
      }
    }
    // B-LEG-M02-04b-serv: espelho fiel do portão prisma (`code <> 'YARD_EXIT_INSPECTION'`): a vistoria de
    // saída não se satisfaz manualmente — quem decide é a leitura derivada do serviço (a MESMA função pura
    // do portão, A5); a re-checagem do store ignora o código como o portão do banco ignora.
    const unmet = this.checksFor(input.tenantId, release.id).some((check) => check.required && !check.satisfied && check.code !== "YARD_EXIT_INSPECTION");
    if (unmet) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_requirement_unmet", "All required release checklist items must be satisfied.");
    }
    // Efeito sob o mutex: append RELEASE + status=RELEASED (via applyTransition com event RELEASE) +
    // release COMPLETED + vacate da vaga.
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "RELEASED",
      setEnteredAt: false,
      setFrozenAt: false,
      event: { type: "RELEASE", payload: releaseExemption
        ? { ...(input.eventPayload as Record<string, CanonicalValue>), exemption: entryExemptionEventReference(releaseExemption) }
        : input.eventPayload, occurredAt: input.occurredAt, actorId: input.actorId },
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
    if (await this.hasActiveRenajud(input.tenantId, input.processId)) throw renajudActiveError();
    await this.assertNoActiveAuctionLot(input.tenantId, input.processId);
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
      releaseDateInformed: input.releaseDateInformed,
      transportMode: input.transportMode,
      carrierPlate: input.carrierPlate,
      ...patchContacts({}, input),
      repairDeadline: input.repairDeadline,
      contentVersion: 1,
      fieldVersions: {},
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    if (input.recipientRegistration) await this.registerRecipient(input);
    this.releases.push(release);
    return { release, checks: [] };
  }

  // Ω5P PR-10b — SAÍDA p/ reparo (I5 parcial, art. 271 §2º). RE-VERIFICA (aprovação+recipient+deadline) sob "lock"
  // Transiciona ACTIVE_CUSTODY→RELEASED_FOR_REPAIR e suspende as diárias. A saída não exige quitação.
  async exitForRepairAtomic(input: ExitForRepairInput): Promise<ReleaseView> {
    const index = this.releases.findIndex((item) => item.tenantId === input.tenantId && item.id === input.releaseId);
    if (index < 0) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    const release = this.releases[index];
    if (input.expectedVersion !== undefined && !ACTIVE_STATUSES.has(release.status)) throw releaseReplacedError();
    assertReleaseFresh(release, input.expectedVersion, ALL_CONTENT); // versão do reparo em memória
    if (!ACTIVE_STATUSES.has(release.status)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_not_active", "The release is no longer in progress.");
    }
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
      assertCarrierAuthorized(carrier);
    }
    await this.assertNoActiveAuctionLot(input.tenantId, input.processId);
    // O dossiê permanece AUTHORIZED. O intervalo de reparo é independente do congelamento da restituição padrão.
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
    await this.impound.openDailySuspension(input.tenantId, input.processId, input.occurredAt, REPAIR_DAILY_SUSPENSION);
    const updated: ImpoundRelease = { ...release, updatedBy: input.actorId ?? release.updatedBy, updatedAt: new Date() };
    this.releases[index] = updated;
    await this.vacateProcessSpot(input.tenantId, input.processId, input.actorId);
    await this.createPresentationForExit?.({ tenantId: input.tenantId, processId: input.processId, releaseId: release.id, repairDeadline: release.repairDeadline!, actorId: input.actorId });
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
    const closed = await this.impound.closeDailySuspension(input.tenantId, input.processId, input.occurredAt, { reason: REPAIR_DAILY_SUSPENSION });
    if (!closed) await this.recordUntrackedRepairAbsence(input);
    const returned: ImpoundRelease = { ...release, status: "RETURNED", updatedBy: input.actorId ?? release.updatedBy, updatedAt: new Date() };
    this.releases[index] = returned;
    await this.closePresentationForReturn?.({ tenantId: input.tenantId, releaseId: input.releaseId, presentedAt: input.occurredAt, actorId: input.actorId });
    return { release: returned, checks: this.checksFor(input.tenantId, release.id) };
  }

  // Espelha o Prisma: a saída sem intervalo registrado ganha o seu na volta.
  private async recordUntrackedRepairAbsence(input: ReturnFromRepairInput): Promise<void> {
    const { tenantId, processId } = input;
    const exit = (await this.impound.listEvents?.(tenantId, processId) ?? [])
      .filter(({ type, payload }) => type === "STATUS_CHANGE" && (payload as { to?: unknown }).to === "RELEASED_FOR_REPAIR").at(-1);
    const { getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const lastDaily = (await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId }))
      .filter(({ kind }) => kind === "DAILY").sort((a, b) => +a.createdAt - +b.createdAt).at(-1);
    const startedAt = untrackedRepairAbsenceStart(exit?.occurredAt, lastDaily?.createdAt, input.occurredAt);
    if (!startedAt) return;
    await this.impound.openDailySuspension(tenantId, processId, startedAt, REPAIR_DAILY_SUSPENSION);
    await this.impound.closeDailySuspension(tenantId, processId, input.occurredAt, { reason: REPAIR_DAILY_SUSPENSION });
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

  // As mesmas recusas do Prisma, na mesma ordem. A reentrada roda antes do `push`: se ela recusar, não sobra reversão.
  async revertAfterExitAtomic(input: RevertAfterExitInput): Promise<ReleaseView> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ReleaseError(404, "RELEASE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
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
    const existing = this.reversals.find((item) => item.tenantId === input.tenantId
      && item.actorUserId === input.actorUserId && item.clientActionId === input.clientActionId);
    if (existing) {
      const revoked = this.releases.find((item) => item.tenantId === input.tenantId && item.id === existing.releaseId);
      if (existing.requestHash !== input.requestHash || revoked?.processId !== input.processId) {
        throw new ReleaseError(409, "RELEASE_CONFLICT", "revert_client_action_payload_mismatch", "The client action was already used with different data.");
      }
      const view = { release: revoked, checks: this.checksFor(input.tenantId, revoked.id) };
      if (revoked.status !== "COMPLETED") return view;
      // Repetição: a reentrada com a mesma chave só devolve o processo que já nasceu.
      return { ...view, returnProcessId: (await this.impound.reenterProcessAtomic(reentryInput)).process.id };
    }
    if (process.status !== "RELEASED") {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const completed = this.releases
      .filter((item) => item.tenantId === input.tenantId && item.processId === input.processId && item.status === "COMPLETED")
      .sort((left, right) => (right.releasedAt?.getTime() ?? 0) - (left.releasedAt?.getTime() ?? 0))[0];
    if (!completed) {
      throw new ReleaseError(404, "RELEASE_NOT_FOUND", "release_not_found", "The release was not found for this tenant.");
    }
    if (!completed.authorityApprovedAt) {
      throw new ReleaseError(409, "RELEASE_GUARD_FAILED", "release_authority_missing", "The authority release must be registered before it can be revoked.");
    }
    if (completed.authorityApprovedBy === input.actorUserId) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_authority_self_revert", "The same authority that approved cannot revoke its own act.");
    }
    const decisionId = this.authorityDecisionsByRelease.get(`${input.tenantId}:${completed.id}`);
    if (!decisionId) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_authority_decision_missing", "No registerable authority decision exists for this release.");
    }
    if (this.reversals.some((item) => item.tenantId === input.tenantId && item.reversesDecisionId === decisionId)) {
      throw new ReleaseError(409, "RELEASE_CONFLICT", "release_already_revoked", "This authority decision has already been revoked.");
    }
    const returned = await this.impound.reenterProcessAtomic(reentryInput);
    this.reversals.push({
      id: randomUUID(),
      tenantId: input.tenantId,
      releaseId: completed.id,
      reversesDecisionId: decisionId,
      decision: "REVOKED",
      actorUserId: input.actorUserId,
      clientActionId: input.clientActionId,
      requestHash: input.requestHash,
      reason: input.reason,
      reference: input.reference,
      decidedAt: input.occurredAt,
      createdAt: new Date(),
    });
    return { release: completed, checks: this.checksFor(input.tenantId, completed.id), returnProcessId: returned.process.id };
  }

  async findReversalByClientAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<ReleaseAuthorityReversal | undefined> {
    return this.reversals.find((item) => item.tenantId === tenantId && item.actorUserId === actorUserId && item.clientActionId === clientActionId);
  }

  // As mesmas recusas do Prisma, na mesma ordem. Memória não tem trava: o alcance por pátio é o que o serviço já conferiu.
  async undoInternalApproval(input: UndoApprovalInput): Promise<UndoApprovalResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) throw approvalProcessNotFound();
    const replay = this.undos.find((item) =>
      item.tenantId === input.tenantId && item.undoneBy === input.actorId && item.clientActionId === input.clientActionId);
    if (replay) {
      const release = this.releases.find((item) => item.tenantId === input.tenantId && item.id === replay.releaseId)!;
      if (replay.requestHash !== input.requestHash || release.processId !== input.processId) throw undoClientActionPayloadMismatch();
      return { view: { release, checks: this.checksFor(input.tenantId, release.id) }, undoId: replay.id, ownAct: replay.approvedBy === input.actorId, replayed: true };
    }
    const index = this.releases.findIndex((item) =>
      item.tenantId === input.tenantId && item.processId === input.processId && (item.status === "IN_PROGRESS" || item.status === "AUTHORIZED"));
    const current = this.releases[index];
    if (!current || isReleaseHalted(current.kind, process.status)) throw releaseNotActive();
    if (!isVehicleInYard(current.kind, process.status)) throw vehicleAlreadyLeft();
    if (!current.authorityApprovedAt) throw authorityMissing();
    if (current.authorityCredentialId) throw approvedInPortal();
    if (current.authorityApprovedAt.getTime() !== input.approvedAt.getTime()) throw approvalChanged();
    if (!mayUndoApproval({ approvedBy: current.authorityApprovedBy, actorId: input.actorId, permissions: input.permissions })) throw undoNotAllowed();
    const now = new Date();
    const undo: ReleaseInternalApprovalUndo = {
      id: randomUUID(),
      tenantId: input.tenantId,
      releaseId: current.id,
      approvedBy: current.authorityApprovedBy,
      approvedAt: current.authorityApprovedAt,
      authorityReference: current.authorityReference,
      authorityNote: current.authorityNote,
      documentId: current.authorityDocumentId,
      samePersonReason: current.authoritySamePersonReason,
      undoneBy: input.actorId,
      undoneAt: input.occurredAt,
      reason: input.reason,
      clientActionId: input.clientActionId,
      requestHash: input.requestHash,
      createdAt: now,
    };
    this.undos.push(undo);
    const updated: ImpoundRelease = {
      ...current,
      status: "IN_PROGRESS",
      authorityApprovedBy: undefined,
      authorityApprovedAt: undefined,
      authorityReference: undefined,
      authorityNote: undefined,
      authorityDocumentId: undefined,
      authoritySamePersonReason: undefined,
      updatedBy: input.actorId,
      updatedAt: now,
    };
    this.releases[index] = updated;
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: {
        type: "RELEASE_APPROVAL_UNDONE",
        payload: { releaseId: current.id, undoId: undo.id },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return {
      view: { release: updated, checks: this.checksFor(input.tenantId, current.id) },
      undoId: undo.id,
      ownAct: undo.approvedBy === input.actorId,
      replayed: false,
    };
  }

  /** História das autorizações desfeitas nas liberações de um processo (a linha do tempo da custódia lê daqui). */
  listUndosByProcess(tenantId: string, processId: string): readonly ReleaseInternalApprovalUndo[] {
    const releaseIds = new Set(this.releases.filter((item) => item.tenantId === tenantId && item.processId === processId).map((item) => item.id));
    return this.undos.filter((undo) => undo.tenantId === tenantId && releaseIds.has(undo.releaseId));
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
      await this.yard.vacate({ tenantId, spotId: parked.id, actorId, expectedProcessId: processId });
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
      readonly exemption?: EntryExemptionReference;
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
    if (current.attachmentId && current.attachmentAutomatic !== true) return;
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
      attachmentAutomatic: activeDocument ? true : undefined,
      updatedAt: new Date(),
    };
  }

  seedAuthorityDecisionForTests(tenantId: string, releaseId: string, decisionId: string): void {
    this.authorityDecisionsByRelease.set(`${tenantId}:${releaseId}`, decisionId);
  }

  hasAuthorityRevocation(tenantId: string, releaseId: string): boolean {
    return this.reversals.some((reversal) =>
      reversal.tenantId === tenantId && reversal.releaseId === releaseId && reversal.decision === "REVOKED",
    );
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
    this.undos.length = 0;
    this.legacyBilledPeriodByProcess.clear();
    this.legacyCheckedBy.clear();
  }

  setLegacyBilledPeriodForTests(
    tenantId: string,
    processId: string,
    input: {
      legacyMapped: boolean;
      promotedFromArchive?: boolean;
      latest?: { status: string; checkedAt: Date; legacyBilledThrough: Date | null; otherCharges?: string | null } | null;
      checkedBy?: readonly string[];
    },
  ): void {
    this.legacyCheckedBy.set(`${tenantId}:${processId}`, new Set(input.checkedBy ?? []));
    this.legacyBilledPeriodByProcess.set(`${tenantId}:${processId}`, {
      legacyMapped: input.legacyMapped,
      promotedFromArchive: input.promotedFromArchive ?? false,
      latest: input.latest ? { ...input.latest, otherCharges: input.latest.otherCharges ?? null } : null,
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
  ): LegacyBilledPeriodResult {
    const result = this.readLegacyBilledPeriodForTests(tenantId, processId);
    if (result.applies && result.status !== "confirmed") throw unconfirmedError();
    return result;
  }
}
