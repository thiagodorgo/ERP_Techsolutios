import type { Prisma, PrismaClient } from "@prisma/client";

import { deriveBusinessDate } from "../../config/business-time.js";
import { env } from "../../config/env.js";
import {
  resolveReadableBranchResourceScope,
  RlsYardBranchReader,
  type ReadableBranchResourceScope,
  type YardBranchReader,
} from "../core-saas/access-scope/branch-resource-scope.js";
import {
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { resolveCanonicalUserAccessScopes, RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import {
  InMemoryProviderVehicleRepository,
  type ProviderVehicleRepository,
} from "./provider-vehicle.repository.js";
import { PrismaProviderVehicleRepository, RlsPrismaProviderVehicleRepository } from "./provider-vehicle-prisma.repository.js";
import type {
  ProviderVehicle,
  ProviderVehicleActorContext,
  ListProviderVehicleInput,
  ListProviderVehicleResult,
  UpdateProviderVehicleInput,
} from "./provider-vehicle.types.js";
import { authorizationDayOf } from "./provider-vehicle-authorization-day.js";
import { ProviderVehicleError, addBusinessDays, authorizationChangedError, authorizationUntilOf } from "./provider-vehicle.types.js";
import {
  assertAuthorizationUntilInRange,
  authorizationOutOfRangeError,
  hasAuthorizedUntilField,
  hasExpectedAuthorizedUntilField,
  optionalString,
  parseAuthorizationFilter,
  parseAuthorizedUntilChange,
  parseExpectedAuthorizedUntil,
  parseKind,
  parseLimit,
  parseOffset,
  parseOptionalAuthorizedUntil,
  parseOptionalSearch,
  parseOptionalUuid,
  parsePlate,
  parseRenewAuthorization,
  parseRequiredUuid,
  parseTextChange,
  parseTrailerPlateChange,
  readOptionalBoolean,
} from "./provider-vehicle.validators.js";

type RawRecord = Record<string, unknown>;

// "Renovar por 7 dias": a validade passa a ser o fim do dia de negócio de hoje + 7 dias de calendário.
const AUTHORIZATION_RENEWAL_DAYS = 7;

// B-SEG-RECORTE-PATIO F10a — o leitor de alcance efetivo (pessoa → filiais/pátios), injetado no serviço; sem ele a
// operação falha fechada (503) antes de delegar ao repositório. O recorte legível soma a filial real dos pátios.
export type ProviderVehicleScopeReader = UserAccessScopeReader & {
  readEffectiveReachForTenant?(userId: string, tenantId: string): Promise<EffectiveUserAccessScope>;
};

type ProviderVehicleReach = { readonly scope: EffectiveUserAccessScope; readonly readable: ReadableBranchResourceScope };

const trailerPlateOf = (body: RawRecord): unknown => (body.trailer_plate === undefined ? body.trailerPlate : body.trailer_plate);

export class ProviderVehicleService {
  // `now` é injetável: a situação da validade e a renovação medem o dia de negócio com ele. `scopeReader`/`yardBranches`
  // também: o modo memória nasce com a organização inteira (não há concessão persistida), o Prisma com o leitor RLS.
  constructor(
    private readonly repository: ProviderVehicleRepository,
    private readonly now: () => Date = () => new Date(),
    scopeReader?: ProviderVehicleScopeReader,
    private readonly yardBranches?: YardBranchReader,
  ) {
    this.scopeReader = scopeReader ?? (repository instanceof InMemoryProviderVehicleRepository ? memoryOrganizationScopeReader : undefined);
  }

  private readonly scopeReader: ProviderVehicleScopeReader | undefined;

  /** O instante com que este serviço mede a validade (para os DTOs calcularem a situação no mesmo relógio). */
  currentTime(): Date {
    return this.now();
  }

  async list(actor: ProviderVehicleActorContext, query: RawRecord): Promise<ListProviderVehicleResult> {
    const { scope, readable } = await this.resolveReach(actor);
    const input: ListProviderVehicleInput = {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      supplierId: parseOptionalUuid(query.supplier_id ?? query.supplierId, "supplierId"),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      kind: query.kind !== undefined && query.kind !== "" ? parseKind(query.kind) : undefined,
      search: parseOptionalSearch(query.search),
      authorization: query.authorization === "CURRENT" ? "CURRENT" : parseAuthorizationFilter(query.authorization),
      now: this.now(),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
      actorReach: scope,
      readable,
    };
    return this.repository.list(input);
  }

  async findCurrentTransportAuthorizations(actor: ProviderVehicleActorContext, partyId: string, now: Date): Promise<ListProviderVehicleResult> {
    const { scope, readable } = await this.resolveReach(actor);
    return this.repository.list({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      transporterPartyId: partyId,
      authorization: "CURRENT",
      now,
      limit: 2,
      offset: 0,
      actorReach: scope,
      readable,
    });
  }

  async create(actor: ProviderVehicleActorContext, body: RawRecord): Promise<ProviderVehicle> {
    const { scope, readable } = await this.resolveReach(actor);
    const plate = parsePlate(body.plate);
    const kind = parseKind(body.kind);
    const supplierId = parseOptionalUuid(body.supplier_id ?? body.supplierId, "supplierId");
    const yardId = parseOptionalUuid(body.yard_id ?? body.yardId, "yardId");
    const authorizedUntil = parseOptionalAuthorizedUntil(body.authorized_until ?? body.authorizedUntil);

    // Linha 14 da tabela do dono: prestador, pátio e validade explícita são obrigatórios no cadastro.
    const missing: string[] = [];
    if (!supplierId) missing.push("fornecedor");
    if (!yardId) missing.push("pátio");
    if (!authorizedUntil) missing.push("validade");
    if (missing.length > 0) {
      throw new ProviderVehicleError(
        422,
        "PROVIDER_VEHICLE_UNPROCESSABLE",
        "provider_vehicle_incomplete",
        `Reboque incompleto. Informe: ${missing.join(", ")}.`,
      );
    }

    return this.repository.create({
      tenantId: actor.tenantId,
      plate,
      transporterPartyId: parseTransporterChange(body),
      kind,
      supplierId: supplierId as string,
      yardId: yardId as string,
      branchId: parseOptionalUuid(body.branch_id ?? body.branchId, "branchId"),
      authorizedUntil: authorizedUntil as Date,
      brand: parseTextChange(body.brand, "brand") ?? undefined,
      model: parseTextChange(body.model, "model") ?? undefined,
      trailerPlate: parseTrailerPlateChange(trailerPlateOf(body)) ?? undefined,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
      actorUserId: actor.userId,
      actorReach: scope,
      readable,
    });
  }

  async get(actor: ProviderVehicleActorContext, vehicleId: string): Promise<ProviderVehicle> {
    return (await this.findReadable(actor, vehicleId)).vehicle;
  }

  async update(actor: ProviderVehicleActorContext, vehicleId: string, body: RawRecord): Promise<ProviderVehicle> {
    const { scope, readable, vehicle: existing } = await this.findReadable(actor, vehicleId);
    const renew = parseRenewAuthorization(body);
    if (renew && hasAuthorizedUntilField(body)) {
      throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "renewal_conflicting_fields", "renewAuthorization cannot be combined with authorizedUntil.");
    }
    // B-LIBERACAO-VERSAO (F2): a validade lida não combina com renovação (esta já tem a própria comparação no UPDATE).
    const presentExpectedUntil = hasExpectedAuthorizedUntilField(body);
    if (renew && presentExpectedUntil) {
      throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "renewal_conflicting_fields", "renewAuthorization cannot be combined with expectedAuthorizedUntil.");
    }
    // Fornecedor e pátio já informados não podem ser retirados (nulo/vazio era ignorado com 200). O antigo que nunca
    // teve segue editável.
    const missing: string[] = [];
    if (existing.supplierId && isCleared(body, "supplier_id", "supplierId")) missing.push("fornecedor");
    if (existing.yardId && isCleared(body, "yard_id", "yardId")) missing.push("pátio");
    if (missing.length > 0) {
      throw new ProviderVehicleError(
        422,
        "PROVIDER_VEHICLE_UNPROCESSABLE",
        "provider_vehicle_incomplete",
        `Não é possível retirar do reboque: ${missing.join(", ")}. Escolha outro.`,
      );
    }

    // Renovar: lê a validade atual e só grava se ela ainda for essa (comparação no próprio UPDATE).
    let authorizedUntil: Date | null | undefined;
    let expectedAuthorizedUntil: Date | null | undefined;
    if (renew) {
      const current = existing;
      if (!current.isActive) {
        throw new ProviderVehicleError(422, "PROVIDER_VEHICLE_UNPROCESSABLE", "renewal_vehicle_inactive", "Um reboque inativo não pode ser renovado.");
      }
      if (!current.authorizedUntil) {
        throw new ProviderVehicleError(422, "PROVIDER_VEHICLE_UNPROCESSABLE", "renewal_without_authorization", "Reboque sem autorização cadastrada. Informe a data em Autorizado até.");
      }
      const renewedDay = addBusinessDays(deriveBusinessDate(this.now()), AUTHORIZATION_RENEWAL_DAYS);
      // hoje + 7 além do ano 9999: o dia já não tem 4 dígitos (recusa antes de qualquer conta com ele).
      if (!/^\d{4}-\d{2}-\d{2}$/.test(renewedDay)) throw authorizationOutOfRangeError();
      // Por dia, nunca por instante: uma validade antiga em meia-noite UTC de hoje + 8 é MENOR, por instante, que o
      // fim do dia de hoje + 7, e a renovação a encurtaria.
      if (authorizationDayOf(current.authorizedUntil) > renewedDay) {
        throw new ProviderVehicleError(422, "PROVIDER_VEHICLE_UNPROCESSABLE", "renewal_not_due", "A validade atual já passa de 7 dias; a renovação a encurtaria.");
      }
      authorizedUntil = authorizationUntilOf(renewedDay);
      assertAuthorizationUntilInRange(authorizedUntil);
      expectedAuthorizedUntil = current.authorizedUntil;
    } else {
      authorizedUntil = parseAuthorizedUntilChange(body);
      // B-LIBERACAO-VERSAO (F2) — comparação POR DIA (nunca por instante): a validade lida era de outro dia, ou
      // "sem data" contra data, → 409 sem gravar; a data do outro fica. Igual, passa a ATUAL (exata) ao UPDATE.
      if (presentExpectedUntil) {
        const dayKey = (value: Date | null | undefined): string | null => (value ? authorizationDayOf(value) : null);
        const expectedDay = parseExpectedAuthorizedUntil(body);
        if (dayKey(existing.authorizedUntil) !== dayKey(expectedDay)) throw authorizationChangedError();
        expectedAuthorizedUntil = existing.authorizedUntil ?? null;
      }
    }

    const input: UpdateProviderVehicleInput = {
      tenantId: actor.tenantId,
      vehicleId: existing.id,
      transporterPartyId: parseTransporterChange(body),
      plate: body.plate !== undefined ? parsePlate(body.plate) : undefined,
      kind: body.kind !== undefined ? parseKind(body.kind) : undefined,
      brand: parseTextChange(body.brand, "brand"),
      model: parseTextChange(body.model, "model"),
      trailerPlate: parseTrailerPlateChange(trailerPlateOf(body)),
      supplierId: body.supplier_id !== undefined || body.supplierId !== undefined
        ? parseOptionalUuid(body.supplier_id ?? body.supplierId, "supplierId")
        : undefined,
      branchId: body.branch_id !== undefined || body.branchId !== undefined
        ? parseOptionalUuid(body.branch_id ?? body.branchId, "branchId")
        : undefined,
      yardId: body.yard_id !== undefined || body.yardId !== undefined
        ? parseOptionalUuid(body.yard_id ?? body.yardId, "yardId")
        : undefined,
      authorizedUntil,
      expectedAuthorizedUntil,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
      actorUserId: actor.userId,
      actorReach: scope,
      readable,
    };

    const updated = await this.repository.update(input);
    if (!updated && renew) {
      throw new ProviderVehicleError(409, "PROVIDER_VEHICLE_CONFLICT", "renewal_stale", "A validade deste reboque mudou enquanto você renovava. Confira a data atual e tente de novo.");
    }
    // F2: o UPDATE não casou com a validade lida (mudou entre a conferência e a gravação) → 409, nunca 404.
    if (!updated && presentExpectedUntil) throw authorizationChangedError();
    if (!updated) {
      throw new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "not_found", "Provider vehicle was not found.");
    }
    return updated;
  }

  // Detalhe por ator: o repositório confere a visibilidade do prestador E o recorte de filial, na mesma transação.
  private async findReadable(
    actor: ProviderVehicleActorContext,
    vehicleId: string,
  ): Promise<ProviderVehicleReach & { readonly vehicle: ProviderVehicle }> {
    const reach = await this.resolveReach(actor);
    const vehicle = await this.repository.findVisibleById(
      { tenantId: actor.tenantId, userId: actor.userId },
      parseRequiredUuid(vehicleId, "vehicleId"),
      reach.scope,
      reach.readable,
    );
    if (!vehicle) {
      throw new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "not_found", "Provider vehicle was not found.");
    }
    return { ...reach, vehicle };
  }

  private async resolveReach(actor: ProviderVehicleActorContext): Promise<ProviderVehicleReach> {
    if (!this.scopeReader) throw scopeReaderUnavailable();
    const scope = this.scopeReader.readEffectiveReachForTenant
      ? await this.scopeReader.readEffectiveReachForTenant(actor.userId, actor.tenantId)
      : await resolveActorAccessScope(this.scopeReader, actor);
    if (scope.organizationWide) {
      return { scope, readable: { organizationWide: true, branchIds: new Set(), includesGlobal: true } };
    }
    if (!this.yardBranches) throw scopeReaderUnavailable();
    return { scope, readable: await resolveReadableBranchResourceScope(scope, this.yardBranches, actor.tenantId) };
  }
}

function isCleared(body: RawRecord, snake: string, camel: string): boolean {
  if (body[snake] === undefined && body[camel] === undefined) return false;
  return !optionalString(body[snake] ?? body[camel]);
}

function parseTransporterChange(body: RawRecord): string | null | undefined {
  const hasCamel = body.transporterPartyId !== undefined;
  const hasSnake = body.transporter_party_id !== undefined;
  if (!hasCamel && !hasSnake) return undefined;
  const parseOne = (value: unknown): string | null => (value === null ? null : parseRequiredUuid(value, "transporterPartyId"));
  // d1vinculoreboque-2712 (F3b, contrato de entrada): transporterPartyId e transporter_party_id são DOIS NOMES da
  // MESMA instrução. Com as duas chaves presentes, só instruções equivalentes depois do parser habitual são aceitas;
  // a divergente é recusada com 400 ANTES de persistir, e o vínculo atual permanece no cadastro. Campo ausente
  // preserva o vínculo e null explícito continua removendo.
  if (hasCamel && hasSnake) {
    const camel = parseOne(body.transporterPartyId);
    const snake = parseOne(body.transporter_party_id);
    if (camel !== snake) {
      throw new ProviderVehicleError(
        400,
        "PROVIDER_VEHICLE_INVALID",
        "transporter_conflicting_fields",
        "transporterPartyId e transporter_party_id são a mesma instrução e precisam trazer valores equivalentes.",
      );
    }
    return camel;
  }
  return parseOne(hasCamel ? body.transporterPartyId : body.transporter_party_id);
}

function scopeReaderUnavailable(): ProviderVehicleError {
  return new ProviderVehicleError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
}

// Em memória não há concessão persistida: o leitor devolve ORGANIZATION de forma EXPLÍCITA (nunca por ausência).
const memoryOrganizationScopeReader: ProviderVehicleScopeReader = {
  listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  readEffectiveReachForTenant: async () => ({
    organizationWide: true,
    branchIds: new Set<string>(),
    yardIds: new Set<string>(),
    teamIds: new Set<string>(),
    authorityIds: new Set<string>(),
  }),
};

export function buildPrismaProviderVehicleService(client: PrismaClient): ProviderVehicleService {
  const scopeReader: ProviderVehicleScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F10a wire
  return new ProviderVehicleService(new RlsPrismaProviderVehicleRepository(client), () => new Date(), scopeReader, new RlsYardBranchReader(client));
}

export function buildTransactionalProviderVehicleService(tx: Prisma.TransactionClient, now?: () => Date): ProviderVehicleService {
  return new ProviderVehicleService(new PrismaProviderVehicleRepository(tx), now, {
    listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId),
    readEffectiveReachForTenant: (userId, tenantId) => readEffectiveReachInTx(tx, { userId, tenantId }),
  }, {
    async listYardBranches(yardIds, tenantId) {
      const yards = await tx.yard.findMany({
        where: { tenant_id: tenantId, id: { in: [...yardIds] } },
        select: { id: true, branch_id: true },
      });
      return yards.map((yard) => ({ yardId: yard.id, branchId: yard.branch_id }));
    },
  });
}

export function createMemoryProviderVehicleService(now?: () => Date): ProviderVehicleService {
  return new ProviderVehicleService(new InMemoryProviderVehicleRepository(), now, memoryOrganizationScopeReader);
}
const memoryProviderVehicles = new InMemoryProviderVehicleRepository();
export const memoryProviderVehicleService = new ProviderVehicleService(memoryProviderVehicles);

export function getMemoryProviderVehicleRepositoryForTests(): InMemoryProviderVehicleRepository {
  return memoryProviderVehicles;
}

let defaultServicePromise: Promise<ProviderVehicleService> | undefined = undefined;

export function createDefaultProviderVehicleService(): Promise<ProviderVehicleService> {
  if (!defaultServicePromise) {
    if (env.CORE_SAAS_PERSISTENCE === "prisma") {
      defaultServicePromise = createPrismaProviderVehicleService();
    } else {
      defaultServicePromise = Promise.resolve(memoryProviderVehicleService);
    }
  }
  return defaultServicePromise;
}

export function resetDefaultProviderVehicleService(): void {
  defaultServicePromise = undefined;
  memoryProviderVehicles.reset();
}

async function createPrismaProviderVehicleService(): Promise<ProviderVehicleService> {
  const { prisma } = await import("../../database/prisma.js");
  return buildPrismaProviderVehicleService(prisma);
}