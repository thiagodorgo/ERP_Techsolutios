import { deriveBusinessDate } from "../../config/business-time.js";
import { env } from "../../config/env.js";
import {
  InMemoryProviderVehicleRepository,
  type ProviderVehicleRepository,
} from "./provider-vehicle.repository.js";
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
  readOptionalBoolean,
} from "./provider-vehicle.validators.js";

type RawRecord = Record<string, unknown>;

// "Renovar por 7 dias": a validade passa a ser o fim do dia de negócio de hoje + 7 dias de calendário.
const AUTHORIZATION_RENEWAL_DAYS = 7;

export class ProviderVehicleService {
  // `now` é injetável: a situação da validade e a renovação medem o dia de negócio com ele.
  constructor(
    private readonly repository: ProviderVehicleRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** O instante com que este serviço mede a validade (para os DTOs calcularem a situação no mesmo relógio). */
  currentTime(): Date {
    return this.now();
  }

  async list(actor: ProviderVehicleActorContext, query: RawRecord): Promise<ListProviderVehicleResult> {
    const input: ListProviderVehicleInput = {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      supplierId: parseOptionalUuid(query.supplier_id ?? query.supplierId, "supplierId"),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      kind: query.kind !== undefined && query.kind !== "" ? parseKind(query.kind) : undefined,
      search: parseOptionalSearch(query.search),
      authorization: parseAuthorizationFilter(query.authorization),
      now: this.now(),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: ProviderVehicleActorContext, body: RawRecord): Promise<ProviderVehicle> {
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
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
      actorUserId: actor.userId,
    });
  }

  async get(actor: ProviderVehicleActorContext, vehicleId: string): Promise<ProviderVehicle> {
    const vehicle = await this.repository.findVisibleById({ tenantId: actor.tenantId, userId: actor.userId }, parseRequiredUuid(vehicleId, "vehicleId"));
    if (!vehicle) {
      throw new ProviderVehicleError(404, "PROVIDER_VEHICLE_NOT_FOUND", "not_found", "Provider vehicle was not found.");
    }
    return vehicle;
  }

  async update(actor: ProviderVehicleActorContext, vehicleId: string, body: RawRecord): Promise<ProviderVehicle> {
    const renew = parseRenewAuthorization(body);
    if (renew && hasAuthorizedUntilField(body)) {
      throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "renewal_conflicting_fields", "renewAuthorization cannot be combined with authorizedUntil.");
    }
    // B-LIBERACAO-VERSAO (F2): a validade lida não combina com renovação (esta já tem a própria comparação no UPDATE).
    const presentExpectedUntil = hasExpectedAuthorizedUntilField(body);
    if (renew && presentExpectedUntil) {
      throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "renewal_conflicting_fields", "renewAuthorization cannot be combined with expectedAuthorizedUntil.");
    }
    const existing = await this.get(actor, parseRequiredUuid(vehicleId, "vehicleId"));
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
}


function isCleared(body: RawRecord, snake: string, camel: string): boolean {
  if (body[snake] === undefined && body[camel] === undefined) return false;
  return !optionalString(body[snake] ?? body[camel]);
}

function parseTransporterChange(body: RawRecord): string | null | undefined {
  const value = body.transporterPartyId !== undefined ? body.transporterPartyId : body.transporter_party_id;
  if (value === undefined) return undefined;
  if (value === null) return null;
  return parseRequiredUuid(value, "transporterPartyId");
}

export function createMemoryProviderVehicleService(now?: () => Date): ProviderVehicleService {
  return new ProviderVehicleService(new InMemoryProviderVehicleRepository(), now);
}
let defaultServicePromise: Promise<ProviderVehicleService> | undefined = undefined;

export function createDefaultProviderVehicleService(): Promise<ProviderVehicleService> {
  if (!defaultServicePromise) {
    if (env.CORE_SAAS_PERSISTENCE === "prisma") {
      defaultServicePromise = createPrismaProviderVehicleService();
    } else {
      defaultServicePromise = Promise.resolve(new ProviderVehicleService(new InMemoryProviderVehicleRepository()));
    }
  }
  return defaultServicePromise;
}

export function resetDefaultProviderVehicleService(): void {
  defaultServicePromise = undefined;
}

async function createPrismaProviderVehicleService(): Promise<ProviderVehicleService> {
  const { createPrismaProviderVehicleRepository } = await import("./provider-vehicle-prisma.repository.js");
  const repository = await createPrismaProviderVehicleRepository();
  return new ProviderVehicleService(repository);
}
