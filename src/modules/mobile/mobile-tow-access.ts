// B-LEG-M10-01p (parte A) — resolvedor PURO do bloco `access.tow` do bootstrap mobile.
//
// Sem import de Prisma. Recebe `ctx { tenantId, userId }` (o ATOR autenticado) e um objeto de leitores
// injetáveis (`deps`) — motorista, prestador e viatura — e devolve um resultado discriminado:
//   · 0 vínculo ativo        → { kind: "not_linked" }  → tow null + reason "tow_driver_not_linked";
//   · 2+ vínculos ativos     → { kind: "ambiguous" }   → tow null + reason "tow_driver_ambiguous"
//                                (defesa de leitura: nunca escolhe um — o fail-closed do §01p.B);
//   · 1 vínculo ativo        → { kind: "linked", driver, provider|null, vehicle|null }.
//
// TUDO é org-bound e fail-closed: motorista, prestador e viatura só são aceitos se o `tenant_id` da linha
// for o do ator. Uma linha de OUTRA organização nunca aparece no campo correspondente (fica null); o
// bootstrap omite dado, não vaza nem inventa 404.
//
// §2.8 (allowlist): o bloco `tow` só expõe id/name (driver), id/name (provider) e id/plate/kind (vehicle).
// Nada de CPF, telefone, e-mail, documento ou `tenant_id` de outra organização.

export const MOBILE_TOW_DRIVER_AMBIGUOUS_REASON = "tow_driver_ambiguous";
export const MOBILE_TOW_DRIVER_NOT_LINKED_REASON = "tow_driver_not_linked";

export type MobileTowDriverRef = {
  readonly id: string;
  // [EM2-A6]: nome opcional vira null, nunca é inventado.
  readonly name: string | null;
};

export type MobileTowProviderRef = {
  readonly id: string;
  readonly name: string;
};

export type MobileTowVehicleRef = {
  readonly id: string;
  readonly plate: string;
  readonly kind: string;
};

export type MobileTowAccess = {
  readonly driver: MobileTowDriverRef;
  readonly provider: MobileTowProviderRef | null;
  readonly vehicle: MobileTowVehicleRef | null;
};

export type MobileTowLink = MobileTowAccess & {
  readonly kind: "linked";
};

export type MobileTowResult =
  | MobileTowLink
  | { readonly kind: "ambiguous" }
  | { readonly kind: "not_linked" };

// Linhas que o resolvedor exige de cada leitor — só os campos da allowlist e o tenant para a checagem
// org-bound. O resolvedor aceita qualquer leitor estruturalmente compatível (TowDriver, Supplier,
// ProviderVehicle satisfazem).
export type TowDriverRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly fullName?: string;
  readonly supplierId?: string;
  readonly usualVehicleId?: string;
};

export type SupplierRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
};

export type VehicleRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly plate: string;
  readonly kind: string;
};

export type MobileTowDeps = {
  readonly findActiveDrivers: (tenantId: string, userId: string) => Promise<readonly TowDriverRow[]>;
  readonly findSupplier: (tenantId: string, supplierId: string) => Promise<SupplierRow | undefined>;
  readonly findVehicle: (tenantId: string, vehicleId: string) => Promise<VehicleRow | undefined>;
};

// Razão do canal para cada resultado (consumida por buildMobileAccess). `linked` não carrega razão.
// `as const` preserva os literais para fechar o tipo `MobileAccessChannelReason` sem alargar para string.
export const MOBILE_TOW_RESULT_REASONS = {
  linked: null,
  ambiguous: MOBILE_TOW_DRIVER_AMBIGUOUS_REASON,
  not_linked: MOBILE_TOW_DRIVER_NOT_LINKED_REASON,
} as const;

export async function resolveMobileTowAccess(
  ctx: { readonly tenantId: string; readonly userId: string },
  deps: MobileTowDeps,
): Promise<MobileTowResult> {
  const drivers = (await deps.findActiveDrivers(ctx.tenantId, ctx.userId)).filter((row) =>
    ownTenant(row, ctx.tenantId),
  );

  if (drivers.length > 1) {
    return { kind: "ambiguous" };
  }

  const driver = drivers[0];
  if (!driver) {
    return { kind: "not_linked" };
  }

  const [providerRow, vehicleRow] = await Promise.all([
    driver.supplierId ? deps.findSupplier(ctx.tenantId, driver.supplierId) : undefined,
    driver.usualVehicleId ? deps.findVehicle(ctx.tenantId, driver.usualVehicleId) : undefined,
  ]);

  return {
    kind: "linked",
    driver: { id: driver.id, name: driver.fullName ?? null },
    provider: ownTenant(providerRow, ctx.tenantId)
      ? { id: providerRow.id, name: providerRow.name }
      : null,
    vehicle: ownTenant(vehicleRow, ctx.tenantId)
      ? { id: vehicleRow.id, plate: vehicleRow.plate, kind: vehicleRow.kind }
      : null,
  };
}

// ÚNICA checagem de organização do resolvedor: filtrar vínculos ativos e aceitar prestador/viatura.
// Concentrar a checagem aqui mantém a mutação MT-3 numa única edição literal. O type-guard também
// faz o TypeScript estreitar `row` para `T` nos ternários de provider/vehicle.
function ownTenant<T extends { readonly tenantId: string }>(
  row: T | undefined,
  tenantId: string,
): row is T {
  return row?.tenantId === tenantId;
}