import { randomUUID } from "node:crypto";

import { getMemorySupplierRepositoryForTests } from "../suppliers/supplier.service.js";

import type {
  ProviderVehicle,
  CreateProviderVehicleInput,
  ListProviderVehicleInput,
  ListProviderVehicleResult,
  UpdateProviderVehicleInput,
  ProviderVehicleKind,
} from "./provider-vehicle.types.js";
import {
  ProviderVehicleError,
  authorizationStatusOf,
  providerVehicleNotFoundError,
  supplierNotVisibleError,
  transporterNotFoundError,
  yardNotFoundError,
} from "./provider-vehicle.types.js";
import type { ReadableBranchResourceScope } from "../core-saas/access-scope/branch-resource-scope.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

export interface ProviderVehicleRepository {
  create(input: CreateProviderVehicleInput): Promise<ProviderVehicle>;
  list(input: ListProviderVehicleInput): Promise<ListProviderVehicleResult>;
  findById(tenantId: string, vehicleId: string): Promise<ProviderVehicle | undefined>;
  // B-LEG-M09-03a-v: detalhe por ator, com a visibilidade do prestador pai (462 §3), e o recorte de filial
  // (B-SEG-RECORTE-PATIO F10a) já resolvido no serviço (reach/readable).
  findVisibleById(actor: ChildActor, vehicleId: string, reach: EffectiveUserAccessScope, readable: ReadableBranchResourceScope): Promise<ProviderVehicle | undefined>;
  findByPlateInTenant(tenantId: string, plate: string): Promise<ProviderVehicle[]>;
  update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined>;
  reset?(): void;
}

export type ChildActor = { readonly tenantId: string; readonly userId: string };
export type SupplierParentFilterResolver = (actor: ChildActor) => Promise<(supplierId: string | undefined) => boolean>;

// Memória: o filtro do pai vem do cadastro de prestador em memória (mesmo construtor; fail-closed, R4).
const memorySupplierParentFilter: SupplierParentFilterResolver = (actor) =>
  getMemorySupplierRepositoryForTests().childParentFilter(actor);

const memoryTransporterIsValid = async (tenantId: string, partyId: string): Promise<boolean> => {
  const { getMemoryPartyRepositoryForTests } = await import("../parties/party.service.js");
  const party = await getMemoryPartyRepositoryForTests().findById(tenantId, partyId);
  return !!party && !party.canonicalPartyId && party.kinds.includes("AUTHORIZED_TRANSPORTER");
};

export class InMemoryProviderVehicleRepository implements ProviderVehicleRepository {
  private readonly vehicles = new Map<string, ProviderVehicle>();

  constructor(
    private readonly parentFilter: SupplierParentFilterResolver = memorySupplierParentFilter,
    private readonly transporterIsValid: (tenantId: string, partyId: string) => Promise<boolean> = memoryTransporterIsValid,
  ) {}

  async create(input: CreateProviderVehicleInput): Promise<ProviderVehicle> {
    const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
    const yard = await getMemoryYardRepositoryForTests().findYardById(input.tenantId, input.yardId);
    const actor = { tenantId: input.tenantId, userId: input.actorUserId };
    if (!yard || !canAccessRequiredYard(await memoryReach(actor), input.yardId)) throw yardNotFoundError();
    await this.assertSupplierVisible(actor, input.supplierId);
    await this.assertTransporter(input.tenantId, input.transporterPartyId);

    // #1182: a filial vem do pátio, SEMPRE — filial enviada diferente é recusada (não é gravada).
    if (input.branchId !== undefined && input.branchId !== yard.branchId) throw branchYardMismatchError();

    // #1182: placa única por organização — duplicata INATIVA também recusa, com mensagem de reativar.
    const duplicates = await this.findByPlateInTenant(input.tenantId, input.plate);
    if (duplicates.some((v) => v.isActive)) throw duplicatePlateError();
    if (duplicates.length > 0) throw inactiveDuplicatePlateError();

    const now = new Date();
    const { actorUserId: _actor, transporterPartyId, actorReach: _reach, readable: _readable, ...data } = input;
    const vehicle: ProviderVehicle = {
      ...data,
      transporterPartyId: transporterPartyId ?? undefined,
      branchId: yard.branchId,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.vehicles.set(vehicle.id, vehicle);
    return vehicle;
  }

  async list(input: ListProviderVehicleInput): Promise<ListProviderVehicleResult> {
    const actor = { tenantId: input.tenantId, userId: input.actorUserId };
    const parentVisible = await this.parentFilter(actor);
    const yardVisible = await memoryYardFilter(actor);
    const now = input.now ?? new Date();
    let filtered = this.sorted()
      .filter((v) => v.tenantId === input.tenantId)
      .filter((v) => yardVisible(v.yardId))
      .filter((v) => parentVisible(v.supplierId))
      .filter((v) => input.supplierId === undefined || v.supplierId === input.supplierId)
      .filter((v) => input.transporterPartyId === undefined || v.transporterPartyId === input.transporterPartyId)
      .filter((v) => input.isActive === undefined || v.isActive === input.isActive)
      .filter((v) => input.kind === undefined || v.kind === input.kind)
      .filter((v) => matchesSearch(v, input.search));

    if (input.authorization === "CURRENT") {
      const { getMemoryPartyRepositoryForTests } = await import("../parties/party.service.js");
      const parties = getMemoryPartyRepositoryForTests();
      const eligible: ProviderVehicle[] = [];
      for (const vehicle of filtered) {
        if (!vehicle.isActive || !vehicle.transporterPartyId) continue;
        const status = authorizationStatusOf(vehicle.authorizedUntil, now);
        if (status !== "VALID" && status !== "EXPIRING") continue;
        const party = await parties.findById(input.tenantId, vehicle.transporterPartyId);
        if (party?.isActive && !party.canonicalPartyId && party.kinds.includes("AUTHORIZED_TRANSPORTER")) eligible.push(vehicle);
      }
      filtered = eligible;
    } else if (input.authorization !== undefined) {
      filtered = filtered.filter((v) => authorizationStatusOf(v.authorizedUntil, now) === input.authorization);
    }

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findVisibleById(actor: ChildActor, vehicleId: string, _reach: EffectiveUserAccessScope, _readable: ReadableBranchResourceScope): Promise<ProviderVehicle | undefined> {
    const row = await this.findById(actor.tenantId, vehicleId);
    if (!row) return undefined;
    const parentVisible = await this.parentFilter(actor);
    const yardVisible = await memoryYardFilter(actor);
    return parentVisible(row.supplierId) && yardVisible(row.yardId) ? row : undefined;
  }

  async findById(tenantId: string, vehicleId: string): Promise<ProviderVehicle | undefined> {
    const vehicle = this.vehicles.get(vehicleId);
    return vehicle?.tenantId === tenantId ? vehicle : undefined;
  }

  async findByPlateInTenant(tenantId: string, plate: string): Promise<ProviderVehicle[]> {
    return [...this.vehicles.values()].filter(
      (v) => v.tenantId === tenantId && v.plate === plate,
    );
  }

  async update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined> {
    const current = await this.findById(input.tenantId, input.vehicleId);
    if (!current) return undefined;

    // Alcance por pátio: o atual e o de destino (fora dele, como inexistente).
    const actor = { tenantId: input.tenantId, userId: input.actorUserId };
    const reach = await memoryReach(actor);
    if (current.yardId && !canAccessRequiredYard(reach, current.yardId)) throw providerVehicleNotFoundError();
    if (input.yardId !== undefined && !canAccessRequiredYard(reach, input.yardId)) throw yardNotFoundError();
    if (input.supplierId !== undefined && input.supplierId !== current.supplierId) await this.assertSupplierVisible(actor, input.supplierId);

    // Pátio informado precisa existir na organização; a filial vem SEMPRE do pátio (diferente é recusada).
    let derivedBranch: string | undefined;
    if (input.yardId !== undefined) {
      const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
      const yard = await getMemoryYardRepositoryForTests().findYardById(input.tenantId, input.yardId);
      if (!yard) throw yardNotFoundError();
      if (input.branchId !== undefined && input.branchId !== yard.branchId) throw branchYardMismatchError();
      derivedBranch = yard.branchId;
    } else if (input.branchId !== undefined && current.yardId) {
      // Filial enviada sem pátio: precisa bater com a filial do pátio atual (o legado sem pátio pode completar).
      const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
      const yard = await getMemoryYardRepositoryForTests().findYardById(input.tenantId, current.yardId);
      if (yard && input.branchId !== yard.branchId) throw branchYardMismatchError();
    }

    await this.assertTransporter(input.tenantId, input.transporterPartyId);

    // Placa única por organização: pré-checagem (o índice único parcial garante a corrida no Prisma). Só conta o que
    // mudou: reenviar a mesma placa não trava o antigo repetido.
    const plateChanged = input.plate !== undefined && input.plate !== current.plate;
    const reactivating = input.isActive === true && !current.isActive;
    if (plateChanged || reactivating) {
      const duplicates = await this.findByPlateInTenant(input.tenantId, input.plate ?? current.plate);
      const others = duplicates.filter((v) => v.id !== input.vehicleId);
      if (others.some((v) => v.isActive)) throw duplicatePlateError();
      // Trocar a placa: recusa QUALQUER duplicata (ativa ou inativa); reativar, só uma ATIVA colide.
      if (plateChanged && others.length > 0) throw inactiveDuplicatePlateError();
    }

    // Renovação sem atropelar: relê a linha de forma síncrona e compara/grava sem nenhum `await` no meio (atômico em memória).
    const latest = this.vehicles.get(input.vehicleId);
    if (!latest || latest.tenantId !== input.tenantId) return undefined;
    if (input.expectedAuthorizedUntil !== undefined && !sameInstant(latest.authorizedUntil, input.expectedAuthorizedUntil)) {
      return undefined;
    }

    const { authorizedUntil, transporterPartyId, brand, model, trailerPlate, expectedAuthorizedUntil: _expected, actorUserId: _actor, actorReach: _reach, readable: _readable, ...rest } = input;
    const updated: ProviderVehicle = {
      ...latest,
      ...definedFields(rest),
      branchId: input.yardId !== undefined ? derivedBranch : (input.branchId !== undefined ? input.branchId : latest.branchId),
      authorizedUntil: authorizedUntil === undefined ? latest.authorizedUntil : authorizedUntil ?? undefined,
      transporterPartyId: transporterPartyId === undefined ? latest.transporterPartyId : transporterPartyId ?? undefined,
      brand: brand === undefined ? latest.brand : brand ?? undefined,
      model: model === undefined ? latest.model : model ?? undefined,
      trailerPlate: trailerPlate === undefined ? latest.trailerPlate : trailerPlate ?? undefined,
      updatedAt: new Date(),
    };
    this.vehicles.set(updated.id, updated);
    return updated;
  }

  /** Teste (forma do R3): semear reboque LEGADO no arranjo, sem a regra de completude da rota (ex.: sem prestador). */
  seedLegacyForTests(vehicle: {
    readonly tenantId: string;
    readonly plate: string;
    readonly kind: ProviderVehicleKind;
    readonly supplierId?: string;
    readonly transporterPartyId?: string;
    readonly yardId?: string;
    readonly branchId?: string;
    readonly authorizedUntil?: Date;
    readonly isActive?: boolean;
  }): ProviderVehicle {
    const now = new Date();
    const id = randomUUID();
    const row: ProviderVehicle = {
      id,
      tenantId: vehicle.tenantId,
      supplierId: vehicle.supplierId,
      transporterPartyId: vehicle.transporterPartyId,
      yardId: vehicle.yardId,
      branchId: vehicle.branchId,
      plate: vehicle.plate,
      kind: vehicle.kind,
      isActive: vehicle.isActive ?? true,
      authorizedUntil: vehicle.authorizedUntil,
      createdBy: "seed",
      updatedBy: "seed",
      createdAt: now,
      updatedAt: now,
    };
    this.vehicles.set(id, row);
    return row;
  }

  private async assertSupplierVisible(actor: ChildActor, supplierId: string): Promise<void> {
    // De outra organização ou fora do alcance: como inexistente. Quem é de um pátio só usa prestador que enxerga.
    const row = getMemorySupplierRepositoryForTests().memoryRows().suppliers.get(supplierId);
    const foreign = row !== undefined && row.tenantId !== actor.tenantId;
    if (foreign || !(await this.parentFilter(actor))(supplierId)) throw supplierNotVisibleError();
  }

  private async assertTransporter(tenantId: string, partyId: string | null | undefined): Promise<void> {
    if (partyId && !(await this.transporterIsValid(tenantId, partyId))) throw transporterNotFoundError();
  }

  reset(): void {
    this.vehicles.clear();
  }

  private sorted(): ProviderVehicle[] {
    return [...this.vehicles.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

// Alcance por pátio em memória: a mesma concessão do cadastro de prestador em memória (fail-closed), com os pátios das
// filiais da pessoa (o mesmo que o leitor canônico deriva no banco).
async function memoryReach(actor: ChildActor): Promise<EffectiveUserAccessScope> {
  const reach = getMemorySupplierRepositoryForTests().accessDirectory.canonicalScope(actor.tenantId, actor.userId);
  if (reach.organizationWide || reach.branchIds.size === 0) return reach;
  const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
  const { items } = await getMemoryYardRepositoryForTests().listYards({ tenantId: actor.tenantId, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
  const derived = items.filter((yard) => yard.branchId !== undefined && reach.branchIds.has(yard.branchId)).map((yard) => yard.id);
  return { ...reach, yardIds: new Set([...reach.yardIds, ...derived]) };
}

// Leitura: quem é de um pátio não vê reboque de outro. Motorista vinculado segue o vínculo dele com o prestador.
async function memoryYardFilter(actor: ChildActor): Promise<(yardId: string | undefined) => boolean> {
  if (await getMemorySupplierRepositoryForTests().isLinkedDriver(actor)) return () => true;
  const reach = await memoryReach(actor);
  return (yardId) => yardId === undefined || canAccessRequiredYard(reach, yardId);
}

function sameInstant(left: Date | undefined, right: Date | null): boolean {
  if (left == null && right == null) return true; // "sem data" lida contra autorização sem data
  if (left == null || right == null) return false;
  return left.getTime() === right.getTime();
}

function matchesSearch(vehicle: ProviderVehicle, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [vehicle.plate, vehicle.kind]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}

function duplicatePlateError(): ProviderVehicleError {
  return new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "duplicate_plate", "Já existe um reboque com esta placa nesta organização.");
}

function inactiveDuplicatePlateError(): ProviderVehicleError {
  return new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "inactive_plate_duplicate", "Já existe um reboque inativo com esta placa. Reative o reboque existente em vez de cadastrar outro.");
}

function branchYardMismatchError(): ProviderVehicleError {
  return new ProviderVehicleError(422, "PROVIDER_VEHICLE_UNPROCESSABLE", "branch_yard_mismatch", "A filial não corresponde ao pátio informado.");
}
