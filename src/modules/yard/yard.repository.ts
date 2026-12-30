import { randomUUID } from "node:crypto";

import type {
  AllocateSpotInput,
  CreateYardAreaInput,
  CreateYardInput,
  CreateYardSpotInput,
  ListYardAreaInput,
  ListYardInput,
  ListYardResult,
  ListYardSpotByYardInput,
  ListYardSpotInput,
  MoveSpotInput,
  UpdateYardAreaInput,
  UpdateYardInput,
  UpdateYardSpotInput,
  VacateSpotInput,
  Yard,
  YardArea,
  YardBranchRef,
  YardSharedAccountDetails,
  YardSpot,
} from "./yard.types.js";
import { spotProcessMismatchError, YardError } from "./yard.types.js";

/** 409 da conta que já é de outro pátio: pede confirmação (conta e pátio são N:N, dividir é permitido). */
export function sharedAccountError(details: YardSharedAccountDetails): YardError {
  return new YardError(
    409,
    "YARD_ACCOUNT_SHARED",
    "shared_account_confirmation_required",
    "The financial account already serves another yard; confirm to share it.",
    details,
  );
}

export function yardAccountInUseByOnlinePayment(): YardError {
  return new YardError(409, "YARD_ACCOUNT_IN_USE", "yard_account_in_use", "A conta do pátio está em uso por um pagamento on-line.");
}

export function assertYardAccountOnUpdate(
  current: Pick<Yard, "active" | "financialAccountId">,
  active: UpdateYardInput["active"],
  financialAccountId: UpdateYardInput["financialAccountId"],
): void {
  const removingFromActive = financialAccountId === null && (active ?? current.active);
  const reactivatingWithoutAccount = active === true && !current.active && financialAccountId === undefined && !current.financialAccountId;
  if (removingFromActive || reactivatingWithoutAccount) {
    throw new YardError(422, "YARD_INCOMPLETE", "yard_incomplete", "financial_account_id is required.");
  }
}

const memoryYardLocks = new Map<string, Promise<unknown>>();

export async function withMemoryYardLock<T>(tenantId: string, yardId: string, work: () => Promise<T>): Promise<T> {
  const key = `${tenantId}:${yardId}`;
  const previous = memoryYardLocks.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(work);
  memoryYardLocks.set(key, run);
  try {
    return await run;
  } finally {
    if (memoryYardLocks.get(key) === run) memoryYardLocks.delete(key);
  }
}

export interface YardRepository {
  createYard(input: CreateYardInput): Promise<Yard>;
  listYards(input: ListYardInput): Promise<ListYardResult>;
  findYardById(tenantId: string, yardId: string): Promise<Yard | undefined>;
  updateYard(input: UpdateYardInput): Promise<Yard | undefined>;
  // B-PATIO-FILIAL-OBRIGATORIA — lê tipo e situação da filial DA organização (sob RLS no Prisma); sem dados da filial.
  findBranchForYard(tenantId: string, branchId: string): Promise<YardBranchRef | undefined>;

  createArea(input: CreateYardAreaInput): Promise<YardArea>;
  listAreasByYard(input: ListYardAreaInput): Promise<readonly YardArea[]>;
  findAreaById(tenantId: string, areaId: string): Promise<YardArea | undefined>;
  updateArea(input: UpdateYardAreaInput): Promise<YardArea | undefined>;

  createSpot(input: CreateYardSpotInput): Promise<YardSpot>;
  listSpotsByArea(input: ListYardSpotInput): Promise<readonly YardSpot[]>;
  listSpotsByYard(input: ListYardSpotByYardInput): Promise<readonly YardSpot[]>;
  findSpotById(tenantId: string, spotId: string): Promise<YardSpot | undefined>;
  updateSpot(input: UpdateYardSpotInput): Promise<YardSpot | undefined>;

  // Ocupação (I1) — 1-para-1 vaga×processo.
  allocate(input: AllocateSpotInput): Promise<YardSpot>;
  vacate(input: VacateSpotInput): Promise<YardSpot>;
  move(input: MoveSpotInput): Promise<YardSpot>;

  /** Só na memória: guarda estas vagas como estão e devolve quem as repõe (no banco, a transação desfaz). */
  snapshotSpots?(tenantId: string, spotIds: readonly string[]): () => void;
  reset?(): void;
}

export class InMemoryYardRepository implements YardRepository {
  private readonly yards = new Map<string, Yard>();
  private readonly areas = new Map<string, YardArea>();
  private readonly spots = new Map<string, YardSpot>();
  private readonly branches = new Map<string, { readonly tenantId: string; readonly branch: YardBranchRef }>();

  constructor(
    private readonly hasOutstandingPayment: (tenantId: string, yardId: string) => Promise<boolean> = async (tenantId, yardId) => {
      const { getMemoryImpoundPaymentRepositoryForTests } = await import("../impound-payments/impound-payment.service.js");
      return getMemoryImpoundPaymentRepositoryForTests().hasOutstandingForYard(tenantId, yardId);
    },
  ) {}

  /** Teste: registra uma filial que o serviço do pátio enxerga no modo memória. */
  registerBranchForTests(tenantId: string, branch: YardBranchRef): void {
    this.branches.set(branch.id, { tenantId, branch });
  }

  async findBranchForYard(tenantId: string, branchId: string): Promise<YardBranchRef | undefined> {
    const registered = this.branches.get(branchId);
    if (registered) return registered.tenantId === tenantId ? registered.branch : undefined;
    // Modo memória do servidor: as filiais criadas por POST /branches vivem no repositório em memória das filiais.
    // Import preguiçoso para não criar ciclo de módulo entre `yard` e `branches`.
    const { getMemoryBranchRepositoryForTests } = await import("../branches/branch.service.js");
    const branch = await getMemoryBranchRepositoryForTests().findById(tenantId, branchId);
    return branch ? { id: branch.id, kind: branch.kind, status: branch.status } : undefined;
  }

  async createYard(input: CreateYardInput): Promise<Yard> {
    this.assertSharedAccountConfirmed(input);
    const now = new Date();
    const yard: Yard = {
      id: randomUUID(),
      tenantId: input.tenantId,
      branchId: input.branchId,
      yardGroupId: input.yardGroupId,
      name: input.name,
      address: input.address,
      capacityHint: input.capacityHint,
      timezone: input.timezone,
      active: input.active ?? true,
      termTemplate: input.termTemplate ?? "DEFAULT",
      policeStationId: input.policeStationId,
      financialAccountId: input.financialAccountId,
      document: input.document,
      legalName: input.legalName,
      tradeName: input.tradeName,
      cityIbgeCode: input.cityIbgeCode,
      street: input.street,
      addressNumber: input.addressNumber,
      addressComplement: input.addressComplement,
      addressNeighborhood: input.addressNeighborhood,
      addressCity: input.addressCity,
      addressState: input.addressState,
      zipCode: input.zipCode,
      phone: input.phone,
      email: input.email,
      managerName: input.managerName,
      managerDocument: input.managerDocument,
      bankCode: input.bankCode,
      bankAgency: input.bankAgency,
      bankAgencyDigit: input.bankAgencyDigit,
      bankAccount: input.bankAccount,
      bankAccountDigit: input.bankAccountDigit,
      bankAccountType: input.bankAccountType,
      latitude: input.latitude,
      longitude: input.longitude,
      createdBy: input.createdBy,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.yards.set(yard.id, yard);
    return yard;
  }

  async listYards(input: ListYardInput): Promise<ListYardResult> {
    const filtered = [...this.yards.values()]
      .filter((yard) => yard.tenantId === input.tenantId)
      .filter((yard) => input.branchId === undefined || yard.branchId === input.branchId)
      .filter(
        (yard) =>
          input.allowedBranchIds === undefined ||
          input.allowedYardIds === undefined ||
          input.allowedYardIds.includes(yard.id) ||
          (yard.branchId !== undefined && input.allowedBranchIds.includes(yard.branchId)),
      )
      .filter((yard) => input.active === undefined || yard.active === input.active)
      .filter((yard) => input.missingFiscal !== true || isYardMissingFiscal(yard))
      .filter((yard) => input.missingComplete !== true || !yard.financialAccountId || !yard.cityIbgeCode || !yard.zipCode || !yard.timezone)
      .filter((yard) => matchesYardSearch(yard, input.search))
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findYardById(tenantId: string, yardId: string): Promise<Yard | undefined> {
    return this.findYard(tenantId, yardId);
  }

  findYard(tenantId: string, yardId: string): Yard | undefined {
    const yard = this.yards.get(yardId);
    return yard?.tenantId === tenantId ? yard : undefined;
  }

  updateYard(input: UpdateYardInput): Promise<Yard | undefined> {
    return withMemoryYardLock(input.tenantId, input.yardId, () => this.updateYardLocked(input));
  }

  private async updateYardLocked(input: UpdateYardInput): Promise<Yard | undefined> {
    const current = await this.findYardById(input.tenantId, input.yardId);
    if (!current || (input.expectedBranchId !== undefined && current.branchId !== input.expectedBranchId)) return undefined;

    assertYardAccountOnUpdate(current, input.active, input.financialAccountId);
    if (input.financialAccountId === null && current.financialAccountId && await this.hasOutstandingPayment(input.tenantId, current.id)) {
      throw yardAccountInUseByOnlinePayment();
    }
    this.assertSharedAccountConfirmed(input, current);
    const updated: Yard = {
      ...current,
      branchId: input.branchId ?? current.branchId,
      yardGroupId: input.yardGroupId ?? current.yardGroupId,
      name: input.name ?? current.name,
      address: input.address ?? current.address,
      capacityHint: input.capacityHint === undefined ? current.capacityHint : input.capacityHint ?? undefined,
      timezone: input.timezone ?? current.timezone,
      active: input.active ?? current.active,
      termTemplate: input.termTemplate ?? current.termTemplate,
      policeStationId: keepOrClear(input.policeStationId, current.policeStationId),
      financialAccountId: keepOrClear(input.financialAccountId, current.financialAccountId),
      document: keepOrClear(input.document, current.document),
      legalName: keepOrClear(input.legalName, current.legalName),
      tradeName: keepOrClear(input.tradeName, current.tradeName),
      cityIbgeCode: keepOrClear(input.cityIbgeCode, current.cityIbgeCode),
      street: keepOrClear(input.street, current.street),
      addressNumber: keepOrClear(input.addressNumber, current.addressNumber),
      addressComplement: keepOrClear(input.addressComplement, current.addressComplement),
      addressNeighborhood: keepOrClear(input.addressNeighborhood, current.addressNeighborhood),
      addressCity: keepOrClear(input.addressCity, current.addressCity),
      addressState: keepOrClear(input.addressState, current.addressState),
      zipCode: keepOrClear(input.zipCode, current.zipCode),
      phone: keepOrClear(input.phone, current.phone),
      email: keepOrClear(input.email, current.email),
      managerName: keepOrClear(input.managerName, current.managerName),
      managerDocument: keepOrClear(input.managerDocument, current.managerDocument),
      bankCode: keepOrClear(input.bankCode, current.bankCode),
      bankAgency: keepOrClear(input.bankAgency, current.bankAgency),
      bankAgencyDigit: keepOrClear(input.bankAgencyDigit, current.bankAgencyDigit),
      bankAccount: keepOrClear(input.bankAccount, current.bankAccount),
      bankAccountDigit: keepOrClear(input.bankAccountDigit, current.bankAccountDigit),
      bankAccountType: keepOrClear(input.bankAccountType, current.bankAccountType),
      latitude: keepOrClear(input.latitude, current.latitude),
      longitude: keepOrClear(input.longitude, current.longitude),
      updatedBy: input.updatedBy ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.yards.set(updated.id, updated);
    return updated;
  }

  // Modo memória: sem leitor de concessão, quem edita vê a organização inteira; só a confirmação da conta dividida vale.
  private assertSharedAccountConfirmed(input: CreateYardInput | UpdateYardInput, current?: Yard): void {
    const accountId = input.financialAccountId;
    if (!input.accountLink || !accountId || accountId === current?.financialAccountId || input.accountLink.confirmShared) return;
    const others = [...this.yards.values()].filter(
      (yard) => yard.tenantId === input.tenantId && yard.financialAccountId === accountId && yard.id !== current?.id,
    );
    if (others.length > 0) throw sharedAccountError({ yardNames: others.map((yard) => yard.name), yardCount: others.length });
  }

  async createArea(input: CreateYardAreaInput): Promise<YardArea> {
    const yard = await this.findYardById(input.tenantId, input.yardId);
    if (!yard) {
      throw new YardError(404, "YARD_NOT_FOUND", "not_found", "Yard was not found.");
    }
    if (input.parentId) {
      const parent = await this.findAreaById(input.tenantId, input.parentId);
      if (!parent || parent.yardId !== input.yardId) {
        throw new YardError(400, "YARD_INVALID", "invalid_parent", "parentId must reference an area of the same yard.");
      }
    }
    if (this.hasAreaNaturalKey(input.tenantId, input.yardId, input.parentId, input.name)) {
      throw new YardError(409, "YARD_AREA_CONFLICT", "duplicate_area", "An area with this name already exists under the same parent.");
    }

    const now = new Date();
    const area: YardArea = {
      id: randomUUID(),
      tenantId: input.tenantId,
      yardId: input.yardId,
      parentId: input.parentId,
      kind: input.kind,
      name: input.name,
      covered: input.covered ?? false,
      vehicleClass: input.vehicleClass ?? "ANY",
      createdBy: input.createdBy,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.areas.set(area.id, area);
    return area;
  }

  async listAreasByYard(input: ListYardAreaInput): Promise<readonly YardArea[]> {
    return [...this.areas.values()]
      .filter((area) => area.tenantId === input.tenantId && area.yardId === input.yardId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }

  async findAreaById(tenantId: string, areaId: string): Promise<YardArea | undefined> {
    const area = this.areas.get(areaId);
    return area?.tenantId === tenantId ? area : undefined;
  }

  async updateArea(input: UpdateYardAreaInput): Promise<YardArea | undefined> {
    const current = await this.findAreaById(input.tenantId, input.areaId);
    if (!current) return undefined;

    if (input.name !== undefined && input.name !== current.name) {
      if (this.hasAreaNaturalKey(current.tenantId, current.yardId, current.parentId, input.name)) {
        throw new YardError(409, "YARD_AREA_CONFLICT", "duplicate_area", "An area with this name already exists under the same parent.");
      }
    }

    const updated: YardArea = {
      ...current,
      name: input.name ?? current.name,
      covered: input.covered ?? current.covered,
      vehicleClass: input.vehicleClass ?? current.vehicleClass,
      updatedBy: input.updatedBy ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.areas.set(updated.id, updated);
    return updated;
  }

  async createSpot(input: CreateYardSpotInput): Promise<YardSpot> {
    const area = await this.findAreaById(input.tenantId, input.areaId);
    if (!area) {
      throw new YardError(404, "YARD_AREA_NOT_FOUND", "not_found", "Yard area was not found.");
    }
    if (this.hasSpotCode(input.tenantId, input.areaId, input.code)) {
      throw new YardError(409, "YARD_SPOT_CONFLICT", "duplicate_spot_code", "A spot with this code already exists in the area.");
    }

    const now = new Date();
    const spot: YardSpot = {
      id: randomUUID(),
      tenantId: input.tenantId,
      areaId: input.areaId,
      code: input.code,
      covered: input.covered ?? false,
      vehicleClass: input.vehicleClass ?? "ANY",
      status: "FREE",
      currentProcessId: undefined,
      createdBy: input.createdBy,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.spots.set(spot.id, spot);
    return spot;
  }

  async listSpotsByArea(input: ListYardSpotInput): Promise<readonly YardSpot[]> {
    return [...this.spots.values()]
      .filter((spot) => spot.tenantId === input.tenantId && spot.areaId === input.areaId)
      .sort((left, right) => left.code.localeCompare(right.code));
  }

  async listSpotsByYard(input: ListYardSpotByYardInput): Promise<readonly YardSpot[]> {
    const areaIds = new Set(
      [...this.areas.values()]
        .filter((area) => area.tenantId === input.tenantId && area.yardId === input.yardId)
        .map((area) => area.id),
    );
    return [...this.spots.values()]
      .filter((spot) => spot.tenantId === input.tenantId && areaIds.has(spot.areaId))
      .sort((left, right) => left.code.localeCompare(right.code));
  }

  async findSpotById(tenantId: string, spotId: string): Promise<YardSpot | undefined> {
    const spot = this.spots.get(spotId);
    return spot?.tenantId === tenantId ? spot : undefined;
  }

  async updateSpot(input: UpdateYardSpotInput): Promise<YardSpot | undefined> {
    const current = await this.findSpotById(input.tenantId, input.spotId);
    if (!current) return undefined;

    // Bloqueio operacional só sai/entra de FREE⇄BLOCKED (nunca mexe em vaga OCUPADA — I1).
    if (input.status !== undefined && current.status === "OCCUPIED") {
      throw new YardError(409, "SPOT_OCCUPIED", "spot_occupied", "Cannot change the status of an occupied spot; vacate it first.");
    }
    if (input.code !== undefined && input.code !== current.code) {
      if (this.hasSpotCode(current.tenantId, current.areaId, input.code)) {
        throw new YardError(409, "YARD_SPOT_CONFLICT", "duplicate_spot_code", "A spot with this code already exists in the area.");
      }
    }

    const updated: YardSpot = {
      ...current,
      code: input.code ?? current.code,
      covered: input.covered ?? current.covered,
      vehicleClass: input.vehicleClass ?? current.vehicleClass,
      status: input.status ?? current.status,
      updatedBy: input.updatedBy ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.spots.set(updated.id, updated);
    return updated;
  }

  // I1a (uma vaga ≤ 1 processo) — guarda de status. I1b (um processo ≤ 1 vaga) — varredura do processId.
  // Node é single-thread: o InMemory prova a LÓGICA dos guards; a corrida REAL (FOR UPDATE + partial-unique)
  // roda no teste DB-gated.
  async allocate(input: AllocateSpotInput): Promise<YardSpot> {
    const spot = await this.findSpotById(input.tenantId, input.spotId);
    if (!spot) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Yard spot was not found.");
    }
    if (spot.status !== "FREE") {
      throw new YardError(409, "SPOT_NOT_FREE", "spot_not_free", "The spot is not free.");
    }
    const alreadyParked = [...this.spots.values()].some(
      (candidate) => candidate.tenantId === input.tenantId && candidate.currentProcessId === input.processId,
    );
    if (alreadyParked) {
      throw new YardError(409, "PROCESS_ALREADY_PARKED", "process_already_parked", "The process is already parked in another spot.");
    }

    const updated: YardSpot = {
      ...spot,
      status: "OCCUPIED",
      currentProcessId: input.processId,
      updatedBy: input.actorId ?? spot.updatedBy,
      updatedAt: new Date(),
    };
    this.spots.set(updated.id, updated);
    return updated;
  }

  async vacate(input: VacateSpotInput): Promise<YardSpot> {
    const spot = await this.findSpotById(input.tenantId, input.spotId);
    if (!spot) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Yard spot was not found.");
    }
    if (spot.status !== "OCCUPIED") {
      throw new YardError(409, "SPOT_NOT_OCCUPIED", "spot_not_occupied", "The spot is not occupied.");
    }
    if (input.expectedProcessId !== undefined && spot.currentProcessId !== input.expectedProcessId) throw spotProcessMismatchError(); // vaga do processo vacate memory

    const updated: YardSpot = {
      ...spot,
      status: "FREE",
      currentProcessId: undefined,
      updatedBy: input.actorId ?? spot.updatedBy,
      updatedAt: new Date(),
    };
    this.spots.set(updated.id, updated);
    return updated;
  }

  snapshotSpots(tenantId: string, spotIds: readonly string[]): () => void {
    const before = spotIds.flatMap((id) => {
      const spot = this.spots.get(id);
      return spot?.tenantId === tenantId ? [spot] : [];
    });
    return () => before.forEach((spot) => this.spots.set(spot.id, spot));
  }

  async move(input: MoveSpotInput): Promise<YardSpot> {
    if (input.fromSpotId === input.toSpotId) {
      throw new YardError(400, "YARD_INVALID", "invalid_move", "fromSpotId and toSpotId must differ.");
    }
    const from = await this.findSpotById(input.tenantId, input.fromSpotId);
    if (!from) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Source yard spot was not found.");
    }
    const to = await this.findSpotById(input.tenantId, input.toSpotId);
    if (!to) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Destination yard spot was not found.");
    }
    if (from.status !== "OCCUPIED" || from.currentProcessId === undefined) {
      throw new YardError(409, "SPOT_NOT_OCCUPIED", "spot_not_occupied", "The source spot is not occupied.");
    }
    if (input.expectedProcessId !== undefined && from.currentProcessId !== input.expectedProcessId) throw spotProcessMismatchError(); // vaga do processo move memory
    if (to.status !== "FREE") {
      throw new YardError(409, "SPOT_NOT_FREE", "spot_not_free", "The destination spot is not free.");
    }

    const processId = from.currentProcessId;
    const now = new Date();
    // Limpa a origem ANTES de setar o destino (senão o partial-unique dispararia no meio, no Postgres).
    this.spots.set(from.id, {
      ...from,
      status: "FREE",
      currentProcessId: undefined,
      updatedBy: input.actorId ?? from.updatedBy,
      updatedAt: now,
    });
    const moved: YardSpot = {
      ...to,
      status: "OCCUPIED",
      currentProcessId: processId,
      updatedBy: input.actorId ?? to.updatedBy,
      updatedAt: now,
    };
    this.spots.set(moved.id, moved);
    return moved;
  }

  reset(): void {
    this.yards.clear();
    this.branches.clear();
    this.areas.clear();
    this.spots.clear();
  }

  // App-level natural key (espelha o índice Postgres, mas cobre TAMBÉM o topo parent=NULL — no Postgres NULLs
  // são distintos, então 2 BLOCKs de topo homônimos não colidiriam no índice; aqui o guard barra ambos).
  private hasAreaNaturalKey(tenantId: string, yardId: string, parentId: string | undefined, name: string): boolean {
    return [...this.areas.values()].some(
      (area) =>
        area.tenantId === tenantId &&
        area.yardId === yardId &&
        (area.parentId ?? null) === (parentId ?? null) &&
        area.name === name,
    );
  }

  private hasSpotCode(tenantId: string, areaId: string, code: string): boolean {
    return [...this.spots.values()].some(
      (spot) => spot.tenantId === tenantId && spot.areaId === areaId && spot.code === code,
    );
  }
}

function matchesYardSearch(yard: Yard, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [yard.name, yard.address].some((value) => value.toLowerCase().includes(normalized));
}

function keepOrClear<T>(value: T | null | undefined, current: T | undefined): T | undefined {
  return value === undefined ? current : value ?? undefined;
}

// B-LEG-M01-10 — "Pátios sem dado fiscal": sem CNPJ/CPF, sem código IBGE de município ou sem dados bancários
// (o que falta para emitir nota e receber repasse). Paridade com o bloco clicável da tela do plano.
function isYardMissingFiscal(yard: Yard): boolean {
  return !yard.document || !yard.cityIbgeCode || !yard.bankCode || !yard.bankAgency || !yard.bankAccount;
}
