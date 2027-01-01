import type { Prisma, PrismaClient } from "@prisma/client";

import { BUSINESS_TIMEZONE, parseBusinessDate } from "../../config/business-time.js";
import { withTenantRls } from "../../database/rls.js";
import { authorizationToday } from "./provider-vehicle-authorization-day.js";
import type {
  ProviderVehicle,
  CreateProviderVehicleInput,
  ListProviderVehicleInput,
  ListProviderVehicleResult,
  UpdateProviderVehicleInput,
} from "./provider-vehicle.types.js";
import {
  AUTHORIZATION_EXPIRING_DAYS,
  AUTHORIZATION_MAX_UNTIL_MS,
  ProviderVehicleError,
  addBusinessDays,
  providerVehicleNotFoundError,
  supplierNotVisibleError,
  transporterNotFoundError,
  yardNotFoundError,
} from "./provider-vehicle.types.js";
import type { ChildActor, ProviderVehicleRepository } from "./provider-vehicle.repository.js";
import { resolveSupplierActorAccessInTx, resolveSupplierChildParentWhereInTx } from "../suppliers/supplier-access-scope.repository.js";
import { buildSupplierChildParentWhere, type SupplierActorAccess } from "../suppliers/supplier-access-scope.js";
import { canReadBranchResource, canWriteBranchResourcesInTx, type ReadableBranchResourceScope } from "../core-saas/access-scope/branch-resource-scope.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

// O wrapper RLS abre a transação para o cliente raiz e fornece o executor das escritas.
export class PrismaProviderVehicleRepository implements ProviderVehicleRepository {
  constructor(private readonly client: Prisma.TransactionClient) {}

  async create(input: CreateProviderVehicleInput): Promise<ProviderVehicle> {
    try {
      // Prestador e pátio obrigatórios: o pátio precisa existir na MESMA organização; a filial vem do pátio.
      const actor = { tenantId: input.tenantId, userId: input.actorUserId };
      let branchId: string | null = null;
      const allowed = await canWriteBranchResourcesInTx(this.client, actor, async () => {
        const yards = await this.lockActiveYards(input.tenantId, [input.yardId]);
        const yard = yards.get(input.yardId);
        if (!yard || !canAccessRequiredYard(input.actorReach, input.yardId)) throw yardNotFoundError();
        branchId = yard.branch_id;
        return {
          branchIds: [branchId],
          assertYardReach: (scope) => {
            if (!canAccessRequiredYard(scope, input.yardId)) throw yardNotFoundError();
          },
        };
      });
      if (!allowed) throw branchWriteForbidden(); // segrecorte:F10a:create predicate
      await this.assertSupplierVisible(actor, input.supplierId);
      await this.assertTransporter(input.tenantId, input.transporterPartyId);

      // #1182: a filial vem do pátio, SEMPRE — filial enviada diferente é recusada (não é gravada).
      if (input.branchId !== undefined && input.branchId !== branchId) throw branchYardMismatchError();

      // Placa única por organização. O índice único parcial garante a CORRIDA no banco; a pré-checagem dá o erro amigável.
      // #1182: duplicata INATIVA também recusa, com mensagem de reativar (memória e banco fazem igual).
      const duplicates = await this.findByPlateInTenant(input.tenantId, input.plate);
      if (duplicates.some((v) => v.isActive)) throw duplicatePlateError();
      if (duplicates.length > 0) throw inactiveDuplicatePlateError();

      const vehicle = await this.client.providerVehicle.create({
        data: {
          tenant_id: input.tenantId,
          branch_id: branchId,
          supplier_id: input.supplierId,
          transporter_party_id: input.transporterPartyId ?? null,
          yard_id: input.yardId,
          plate: input.plate,
          kind: input.kind,
          brand: input.brand ?? null,
          model: input.model ?? null,
          trailer_plate: input.trailerPlate ?? null,
          is_active: input.isActive ?? true,
          authorized_until: input.authorizedUntil,
          plate_duplicate_exempt: false,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      return mapVehicleRecord(vehicle);
    } catch (error) {
      throw translateVehicleWriteError(error);
    }
  }

  async list(input: ListProviderVehicleInput): Promise<ListProviderVehicleResult> {
    // B-LEG-M09-03a-v (462 §3): visibilidade do prestador pai pela relação, em adição aos filtros próprios — e o
    // recorte de filial novo (B-SEG-RECORTE-PATIO F10a) dentro da MESMA consulta, antes de busca/total/paginação.
    const actor = { tenantId: input.tenantId, userId: input.actorUserId };
    const access = await resolveSupplierActorAccessInTx(this.client as Prisma.TransactionClient, actor);
    const where: Prisma.ProviderVehicleWhereInput = {
      AND: [buildWhere(input), ...this.supplierYardWhere(actor, access, input.actorReach), ...this.branchReadWhere(access, input.readable)],
    };
    const [items, total] = await Promise.all([
      this.client.providerVehicle.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.providerVehicle.count({ where }),
    ]);
    return { items: items.map(mapVehicleRecord), total, limit: input.limit, offset: input.offset };
  }

  async findById(tenantId: string, vehicleId: string): Promise<ProviderVehicle | undefined> {
    const vehicle = await this.client.providerVehicle.findFirst({ where: { tenant_id: tenantId, id: vehicleId } });
    return vehicle ? mapVehicleRecord(vehicle) : undefined;
  }

  async findVisibleById(actor: ChildActor, vehicleId: string, reach: EffectiveUserAccessScope, readable: ReadableBranchResourceScope): Promise<ProviderVehicle | undefined> {
    const access = await resolveSupplierActorAccessInTx(this.client as Prisma.TransactionClient, actor);
    const vehicle = await this.client.providerVehicle.findFirst({
      where: { AND: [{ tenant_id: actor.tenantId, id: vehicleId }, ...this.supplierYardWhere(actor, access, reach)] },
    });
    if (!vehicle) return undefined;
    // Recorte de filial no detalhe: fora da filial alcançada = o mesmo "não encontrado". Motorista vinculado segue só o prestador.
    if (!access.isLinkedDriver && !canReadBranchResource(readable, vehicle.branch_id ?? null)) return undefined; // segrecorte:F10a:get predicate
    return mapVehicleRecord(vehicle);
  }

  async findByPlateInTenant(tenantId: string, plate: string): Promise<ProviderVehicle[]> {
    const records = await this.client.providerVehicle.findMany({
      where: { tenant_id: tenantId, plate },
      orderBy: [{ created_at: "desc" }],
    });
    return records.map(mapVehicleRecord);
  }

  async update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined> {
    try {
      // A leitura inicial só identifica o pátio a travar antes do registro.
      const initial = await this.findById(input.tenantId, input.vehicleId);
      if (!initial) return undefined;

      const actor = { tenantId: input.tenantId, userId: input.actorUserId };
      const prepared = { current: initial as ProviderVehicle | undefined, derivedBranch: undefined as string | null | undefined };
      const allowed = await canWriteBranchResourcesInTx(this.client, actor, async () => {
        const currentYardId = initial.yardId;
        const yardIds = [currentYardId, input.yardId].filter((id): id is string => id !== undefined);
        const yards = await this.lockActiveYards(input.tenantId, yardIds);
        if (currentYardId && !canAccessRequiredYard(input.actorReach, currentYardId)) throw providerVehicleNotFoundError();
        if (currentYardId && !yards.has(currentYardId)) throw yardNotFoundError();
        if (input.yardId !== undefined) {
          const target = yards.get(input.yardId);
          if (!target || !canAccessRequiredYard(input.actorReach, input.yardId)) throw yardNotFoundError();
          if (input.branchId !== undefined && input.branchId !== target.branch_id) throw branchYardMismatchError();
          prepared.derivedBranch = target.branch_id;
        } else if (input.branchId !== undefined && currentYardId && input.branchId !== yards.get(currentYardId)?.branch_id) {
          throw branchYardMismatchError();
        }

        const locked = await this.client.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM provider_vehicles
          WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.vehicleId}::uuid
            AND yard_id IS NOT DISTINCT FROM ${currentYardId ?? null}::uuid
          FOR UPDATE`;
        prepared.current = locked.length ? await this.findById(input.tenantId, input.vehicleId) : undefined;
        if (!prepared.current) return { branchIds: [] };
        if (input.supplierId !== undefined && input.supplierId !== prepared.current.supplierId) {
          await this.assertSupplierVisible(actor, input.supplierId);
        }

        const currentBranchId = prepared.current.branchId ?? null;
        const targetBranchId = input.yardId !== undefined ? prepared.derivedBranch : input.branchId;
        return {
          branchIds: [currentBranchId, targetBranchId === undefined ? currentBranchId : targetBranchId],
          assertYardReach: (scope) => {
            if (currentYardId && !canAccessRequiredYard(scope, currentYardId)) throw providerVehicleNotFoundError();
            if (input.yardId && !canAccessRequiredYard(scope, input.yardId)) throw yardNotFoundError();
          },
        };
      });
      if (!allowed) throw branchWriteForbidden(); // segrecorte:F10a:update predicate
      const { current, derivedBranch } = prepared;
      if (!current) return undefined;

      await this.assertTransporter(input.tenantId, input.transporterPartyId);

      // Placa única por organização: pré-checagem (o índice único parcial garante a corrida). Só conta o que mudou:
      // reenviar a mesma placa não trava o antigo repetido.
      const plateChanged = input.plate !== undefined && input.plate !== current.plate;
      const reactivating = input.isActive === true && !current.isActive;
      if (plateChanged || reactivating) {
        const duplicates = await this.findByPlateInTenant(input.tenantId, input.plate ?? current.plate);
        const others = duplicates.filter((v) => v.id !== input.vehicleId);
        if (others.some((v) => v.isActive)) throw duplicatePlateError();
        // Trocar a placa: recusa QUALQUER duplicata (ativa ou inativa); reativar, só uma ATIVA colide.
        if (plateChanged && others.length > 0) throw inactiveDuplicatePlateError();
      }

      const updated = await this.client.providerVehicle.updateManyAndReturn({
        // Sem atropelar: a validade lida entra no WHERE do próprio UPDATE (janela de 1 ms: a coluna guarda
        // microssegundos e o Date do JS, milissegundos). Se outra pessoa mudou ou retirou a data, nenhuma linha casa.
        // F2: "sem data" lida → authorized_until IS NULL, sem janela de instante.
        where: {
          tenant_id: input.tenantId,
          id: input.vehicleId,
          ...(input.expectedAuthorizedUntil === undefined
            ? {}
            : input.expectedAuthorizedUntil === null
              ? { authorized_until: null }
              : { authorized_until: { gte: input.expectedAuthorizedUntil, lt: new Date(input.expectedAuthorizedUntil.getTime() + 1) } }),
        },
        data: compactRecord({
          plate: input.plate,
          // Placa nova sai da isenção do legado repetido: a trava única volta a valer para a linha.
          plate_duplicate_exempt: plateChanged ? false : undefined,
          kind: input.kind,
          brand: input.brand,
          model: input.model,
          trailer_plate: input.trailerPlate,
          supplier_id: nullable(input.supplierId),
          transporter_party_id: input.transporterPartyId,
          branch_id: input.yardId !== undefined ? derivedBranch : (input.branchId !== undefined ? nullable(input.branchId) : undefined),
          yard_id: nullable(input.yardId),
          authorized_until: input.authorizedUntil,
          is_active: input.isActive,
          updated_by: nullable(input.updatedBy),
        }),
      });
      return updated[0] ? mapVehicleRecord(updated[0]) : undefined;
    } catch (error) {
      throw translateVehicleWriteError(error);
    }
  }

  private async lockActiveYards(tenantId: string, yardIds: readonly string[]) {
    if (yardIds.length === 0) return new Map<string, { branch_id: string | null }>();
    const rows = await this.client.$queryRaw<Array<{ id: string; branch_id: string | null }>>`
      SELECT id, branch_id FROM yards
      WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${yardIds}::uuid[]) AND active
      ORDER BY id FOR SHARE`;
    return new Map(rows.map((row) => [row.id, row]));
  }

  private async assertSupplierVisible(actor: ChildActor, supplierId: string): Promise<void> {
    const parent = await resolveSupplierChildParentWhereInTx(this.client as Prisma.TransactionClient, actor);
    const supplier = await this.client.supplier.findFirst({
      where: { AND: [{ tenant_id: actor.tenantId, id: supplierId }, ...(parent ? [parent] : [])] },
      select: { id: true },
    });
    if (!supplier) throw supplierNotVisibleError();
  }

  private async assertTransporter(tenantId: string, transporterPartyId: string | null | undefined): Promise<void> {
    if (!transporterPartyId) return;
    // P-1230-CORRIDA-PAPEL: trava a LINHA da pessoa ANTES de conferir o papel. O update de pessoa
    // (encerrar papéis) começa travando a MESMA linha (lockParty em party-prisma.repository.ts); sem
    // esta trava, o papel podia ser encerrado entre a checagem e a gravação do vínculo — e o reboque
    // nascia vinculado a transportador com o papel já encerrado.
    const locked = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT p.id FROM parties p
      WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ${transporterPartyId}::uuid AND p.canonical_party_id IS NULL
      FOR UPDATE`;
    if (!locked[0]) throw transporterNotFoundError();
    const party = await this.client.party.findFirst({
      where: { tenant_id: tenantId, id: transporterPartyId, canonical_party_id: null,
        kinds: { some: { kind: "AUTHORIZED_TRANSPORTER", ended_at: null } } },
      select: { id: true },
    });
    if (!party) throw transporterNotFoundError();
  }

  // Leitura: visibilidade do prestador pai (462 §3) com o alcance efetivo já resolvido no serviço e, para quem NÃO é
  // motorista vinculado, o recorte de filial novo (B-SEG-RECORTE-PATIO F10a): vê a filial dos próprios pátios e as gerais,
  // nunca a filial alheia. O motorista vinculado segue vendo só o próprio prestador (decisoes-dono.md:550).
  private supplierYardWhere(actor: ChildActor, access: SupplierActorAccess, reach: EffectiveUserAccessScope): Prisma.ProviderVehicleWhereInput[] {
    const parent = buildSupplierChildParentWhere(actor, access);
    const where: Prisma.ProviderVehicleWhereInput[] = parent ? [{ supplier: { is: parent } }] : [];
    // O vínculo de motorista restringe o prestador, mas não substitui o alcance de pátio.
    if (!reach.organizationWide) where.push({ yard_id: { in: [...reach.yardIds] } });
    return where;
  }

  private branchReadWhere(access: SupplierActorAccess, readable: ReadableBranchResourceScope): Prisma.ProviderVehicleWhereInput[] {
    if (access.isLinkedDriver) return [];
    return [readableBranchWhere(readable)]; // segrecorte:F10a:list predicate
  }
}

export class RlsPrismaProviderVehicleRepository implements ProviderVehicleRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateProviderVehicleInput): Promise<ProviderVehicle> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaProviderVehicleRepository(tx).create(input));
  }

  list(input: ListProviderVehicleInput): Promise<ListProviderVehicleResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaProviderVehicleRepository(tx).list(input));
  }

  findById(tenantId: string, vehicleId: string): Promise<ProviderVehicle | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaProviderVehicleRepository(tx).findById(tenantId, vehicleId));
  }

  findVisibleById(actor: ChildActor, vehicleId: string, reach: EffectiveUserAccessScope, readable: ReadableBranchResourceScope): Promise<ProviderVehicle | undefined> {
    return withTenantRls(this.prismaClient, actor.tenantId, (tx) => new PrismaProviderVehicleRepository(tx).findVisibleById(actor, vehicleId, reach, readable));
  }

  findByPlateInTenant(tenantId: string, plate: string): Promise<ProviderVehicle[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaProviderVehicleRepository(tx).findByPlateInTenant(tenantId, plate));
  }

  update(input: UpdateProviderVehicleInput): Promise<ProviderVehicle | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaProviderVehicleRepository(tx).update(input));
  }
}

export async function createPrismaProviderVehicleRepository(): Promise<RlsPrismaProviderVehicleRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaProviderVehicleRepository(prisma);
}

function buildWhere(input: ListProviderVehicleInput): Prisma.ProviderVehicleWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.supplierId !== undefined ? { supplier_id: input.supplierId } : {}),
    ...(input.transporterPartyId !== undefined ? { transporter_party_id: input.transporterPartyId } : {}),
    ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    // Cada condição composta fica no seu próprio AND: nenhuma chave `OR` sobrescreve a outra.
    AND: [
      authorizationWhere(input),
      ...(input.authorization === "CURRENT" ? [{
        is_active: true,
        transporter_party: { is: { is_active: true, canonical_party_id: null, kinds: { some: { kind: "AUTHORIZED_TRANSPORTER" } } } },
      }] : []),
      ...(input.search
        ? [
            {
              OR: [
                { plate: { contains: input.search, mode: "insensitive" as const } },
                { kind: { contains: input.search, mode: "insensitive" as const } },
              ],
            },
          ]
        : []),
    ],
  };
}

// Recorte de filial (B-SEG-RECORTE-PATIO F10a) — o alcance entra em `AND` porque a busca textual já ocupa o OR do
// mesmo objeto. Sem alcance nenhum, o filtro é impossível: `{ OR: [] }` dentro de `AND` pode casar todas as linhas no Prisma.
function readableBranchWhere(readable: ReadableBranchResourceScope): Prisma.ProviderVehicleWhereInput {
  if (readable.organizationWide) return {};
  const reachable: Prisma.ProviderVehicleWhereInput[] = [];
  if (readable.branchIds.size > 0) reachable.push({ branch_id: { in: [...readable.branchIds] } });
  if (readable.includesGlobal) reachable.push({ branch_id: null });
  if (reachable.length === 0) return { id: { in: [] } }; // segrecorte:F10a:empty predicate
  return { OR: reachable };
}

// "Dia anterior a D" na coluna: antes da meia-noite UTC de D, ou entre a meia-noite UTC e a meia-noite de São Paulo de D
// (esse intervalo é o dia anterior em São Paulo). A própria meia-noite UTC de D é a data pura de D e NÃO é anterior.
// É a mesma regra de `authorizationDayOf`, em duas comparações de instante que o índice entende.
function beforeDay(day: string): Prisma.ProviderVehicleWhereInput {
  const utcMidnight = new Date(`${day}T00:00:00.000Z`);
  const businessMidnight = parseBusinessDate(day);
  return { OR: [{ authorized_until: { lt: utcMidnight } }, { authorized_until: { gt: utcMidnight, lt: businessMidnight } }] };
}

// Situação da validade como filtro (a mesma conta de `authorizationStatusOf`):
// EXPIRED = anterior a hoje · EXPIRING = não anterior a hoje e anterior a hoje + 3 · VALID = não anterior a hoje + 3 · NONE = nulo.
function authorizationWhere(input: ListProviderVehicleInput): Prisma.ProviderVehicleWhereInput {
  if (input.authorization === undefined) return {};
  if (input.authorization === "NONE") return { authorized_until: null };
  const today = authorizationToday(input.now ?? new Date(), BUSINESS_TIMEZONE);
  const beforeToday = beforeDay(today);
  const beforeAfterExpiring = beforeDay(addBusinessDays(today, AUTHORIZATION_EXPIRING_DAYS + 1));
  const hasDate: Prisma.ProviderVehicleWhereInput = { authorized_until: { not: null } };
  switch (input.authorization) {
    case "EXPIRED":
      return beforeToday;
    case "EXPIRING":
      return { AND: [hasDate, { NOT: beforeToday }, beforeAfterExpiring] };
    case "VALID":
      return { AND: [hasDate, { NOT: beforeAfterExpiring }] };
    case "CURRENT":
      return { AND: [{ authorized_until: { lte: new Date(AUTHORIZATION_MAX_UNTIL_MS) } }, { NOT: beforeToday }] };
  }
}

function mapVehicleRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly branch_id: string | null;
  readonly supplier_id: string | null;
  readonly transporter_party_id: string | null;
  readonly yard_id?: string | null;
  readonly plate: string;
  readonly kind: string;
  readonly brand?: string | null;
  readonly model?: string | null;
  readonly trailer_plate?: string | null;
  readonly is_active: boolean;
  readonly authorized_until: Date | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): ProviderVehicle {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    branchId: record.branch_id ?? undefined,
    supplierId: record.supplier_id ?? undefined,
    transporterPartyId: record.transporter_party_id ?? undefined,
    yardId: record.yard_id ?? undefined,
    plate: record.plate,
    kind: record.kind as ProviderVehicle["kind"],
    brand: record.brand ?? undefined,
    model: record.model ?? undefined,
    trailerPlate: record.trailer_plate ?? undefined,
    isActive: record.is_active,
    authorizedUntil: record.authorized_until ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === "P2002";
}

function isTransporterForeignKeyViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as {
    code?: string;
    meta?: { field_name?: unknown; driverAdapterError?: { cause?: { code?: string; originalCode?: string; constraint?: { index?: string }; originalMessage?: string } } };
    cause?: { code?: string; originalCode?: string; constraint?: { index?: string }; originalMessage?: string };
  };
  const causes = [record.meta?.driverAdapterError?.cause, record.cause];
  if (record.code !== "P2003" && !causes.some((cause) => cause?.code === "23503" || cause?.originalCode === "23503")) return false;
  const name = "provider_vehicles_transporter_party_fkey";
  return (typeof record.meta?.field_name === "string" && record.meta.field_name.includes(name)) ||
    causes.some((cause) => cause?.constraint?.index === name || cause?.originalMessage?.includes(`"${name}"`));
}

function translateVehicleWriteError(error: unknown): unknown {
  if (isUniqueViolation(error)) return duplicatePlateError();
  if (isTransporterForeignKeyViolation(error)) return transporterNotFoundError();
  return error;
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

function branchWriteForbidden(): ProviderVehicleError {
  return new ProviderVehicleError(403, "FORBIDDEN", "branch_scope_forbidden", "O ator não pode gravar viaturas desta filial.");
}

function nullable<T>(value: T | undefined): T | null | undefined {
  return value === undefined ? undefined : value ?? null;
}

function compactRecord<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
