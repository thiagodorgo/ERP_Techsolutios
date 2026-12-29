import { env } from "../../config/env.js";
import { canAccessRequiredYard, canAccessScopedResource, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { YardRepository } from "../yard/yard.repository.js";
import { ImpoundError } from "./impound.types.js";

// B-FECHA-RECEPCAO-TELA F0 — o que a tela "Novo processo" precisa LER para abrir a entrada, sob `impound:create`: os cinco
// perfis de pátio abrem o processo, mas não têm (nem devem ter) `yard:read`, `jurisdiction:read` e `vehicle_types:read`,
// que abrem o cadastro inteiro. Daqui saem só id e nome.

export type EntryOption = { readonly id: string; readonly name: string };

export type EntryOptions = {
  readonly yards: readonly EntryOption[];
  readonly profiles: readonly EntryOption[];
  readonly vehicleTypes: readonly EntryOption[];
};

// Item de cobrança sugerido, SEM quantia: nem valor, nem moeda, nem diária, nem aviso.
export type EntryChargeSuggestion = {
  readonly items: ReadonlyArray<{
    readonly tariffId: string;
    readonly serviceCatalogId: string;
    readonly serviceCatalogName: string;
    readonly kind: "REMOVAL";
    readonly kindLabel: string;
    readonly quantity: string;
  }>;
};

type OptionPage = { readonly items: readonly EntryOption[]; readonly total: number };
type OptionPageReader = (tenantId: string, page: { readonly limit: number; readonly offset: number }) => Promise<OptionPage>;

// Cada leitor devolve só cadastro ATIVO da organização pedida.
export type EntryOptionReaders = {
  readonly yards: OptionPageReader;
  readonly profiles: OptionPageReader;
  readonly vehicleTypes: OptionPageReader;
};

const ENTRY_OPTION_PAGE = 500;
const ENTRY_OPTION_MAX_PAGES = 20;

async function readAll(reader: OptionPageReader, tenantId: string): Promise<EntryOption[]> {
  const rows = new Map<string, EntryOption>();
  for (let page = 0; page < ENTRY_OPTION_MAX_PAGES; page += 1) {
    const result = await reader(tenantId, { limit: ENTRY_OPTION_PAGE, offset: page * ENTRY_OPTION_PAGE });
    for (const item of result.items) rows.set(item.id, { id: item.id, name: item.name });
    if (result.items.length < ENTRY_OPTION_PAGE || (page + 1) * ENTRY_OPTION_PAGE >= result.total) break;
  }
  return [...rows.values()].sort((left, right) => left.name.localeCompare(right.name, "pt-BR"));
}

/**
 * Pátios que a própria criação aceita (o recorte de PÁTIO do usuário; recorte de autoridade não libera pátio), perfis
 * normativos e tipos de veículo ativos. Sem nenhum pátio no recorte, os perfis também não saem.
 */
export async function loadEntryOptions(tenantId: string, scope: EffectiveUserAccessScope, readers: EntryOptionReaders): Promise<EntryOptions> {
  const [allYards, profiles, vehicleTypes] = await Promise.all([
    readAll(readers.yards, tenantId),
    readAll(readers.profiles, tenantId),
    readAll(readers.vehicleTypes, tenantId),
  ]);
  const yards = allYards.filter((yard) => canAccessScopedResource(scope, { yardId: yard.id }));
  return { yards, profiles: yards.length > 0 ? profiles : [], vehicleTypes };
}

export async function loadSpotOptions(tenantId: string, scope: EffectiveUserAccessScope, yardId?: string) {
  const repository = await createSpotOptionRepository();
  const yards = (await readAll(
    (id, page) => repository.listYards({ tenantId: id, active: true, ...page }),
    tenantId,
  )).filter((yard) => canAccessRequiredYard(scope, yard.id));
  if (!yardId) return { yards, spots: [] };
  if (!yards.some((yard) => yard.id === yardId)) {
    throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Pátio não encontrado.");
  }
  const spots = (await repository.listSpotsByYard({ tenantId, yardId }))
    .filter((spot) => spot.status === "FREE" && !spot.currentProcessId)
    .map(({ id, code, vehicleClass, covered }) => ({ id, code, vehicleClass, covered }));
  return { yards, spots };
}

async function createSpotOptionRepository(): Promise<Pick<YardRepository, "listYards" | "listSpotsByYard">> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
    return getMemoryYardRepositoryForTests();
  }
  const { createPrismaYardRepository } = await import("../yard/yard-prisma.repository.js");
  return createPrismaYardRepository();
}

export async function createDefaultEntryOptionReaders(): Promise<EntryOptionReaders> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const [yard, jurisdiction, vehicleType] = await Promise.all([
      import("../yard/yard.service.js"),
      import("../jurisdiction/jurisdiction.service.js"),
      import("../vehicle-types/vehicle-types.service.js"),
    ]);
    return entryOptionReadersFrom(
      yard.getMemoryYardRepositoryForTests(),
      jurisdiction.getMemoryJurisdictionRepositoryForTests(),
      vehicleType.getMemoryVehicleTypeRepositoryForTests(),
    );
  }
  const [{ prisma }, yard, jurisdiction, vehicleType] = await Promise.all([
    import("../../database/prisma.js"),
    import("../yard/yard-prisma.repository.js"),
    import("../jurisdiction/jurisdiction-prisma.repository.js"),
    import("../vehicle-types/vehicle-types-prisma.repository.js"),
  ]);
  return entryOptionReadersFrom(
    await yard.createPrismaYardRepository(),
    jurisdiction.createPrismaJurisdictionRepository(prisma),
    await vehicleType.createPrismaVehicleTypeRepository(),
  );
}

function entryOptionReadersFrom(
  yards: Pick<import("../yard/yard.repository.js").YardRepository, "listYards">,
  profiles: Pick<import("../jurisdiction/jurisdiction.repository.js").JurisdictionRepository, "listProfiles">,
  vehicleTypes: Pick<import("../vehicle-types/vehicle-types.repository.js").VehicleTypeRepository, "list">,
): EntryOptionReaders {
  return {
    yards: (tenantId, page) => yards.listYards({ tenantId, active: true, ...page }),
    profiles: (tenantId, page) => profiles.listProfiles({ tenantId, active: true, ...page }),
    vehicleTypes: (tenantId, page) => vehicleTypes.list({ tenantId, isActive: true, ...page }),
  };
}

function toEntryOptionDto(option: EntryOption) {
  return { id: option.id, name: option.name };
}

export function toEntryOptionsDto(options: EntryOptions) {
  return {
    yards: options.yards.map(toEntryOptionDto),
    profiles: options.profiles.map(toEntryOptionDto),
    vehicleTypes: options.vehicleTypes.map(toEntryOptionDto),
  };
}

export function toEntryChargeSuggestionDto(suggestion: EntryChargeSuggestion) {
  return {
    items: suggestion.items.map((item) => ({
      tariffId: item.tariffId,
      serviceCatalogId: item.serviceCatalogId,
      serviceCatalogName: item.serviceCatalogName,
      kind: item.kind,
      kindLabel: item.kindLabel,
      quantity: item.quantity,
    })),
  };
}
