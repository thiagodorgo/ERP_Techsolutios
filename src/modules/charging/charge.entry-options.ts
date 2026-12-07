import type { ServiceCatalogRepository } from "../service-catalog/service-catalog.repository.js";
import type { TariffResolver } from "../tariffs/tariff-resolution.js";
import { ImpoundError, type ImpoundActorContext } from "../impound/impound.types.js";
import type { ChargeRepository } from "./charge.repository.js";
import { ChargeError, type ChargeActorContext, type ServiceCatalogMetaResolver } from "./charge.types.js";
import { parseRequiredUuid } from "./charge.validators.js";

export type EntryChargeOption = {
  readonly serviceCatalogId: string;
  readonly serviceCatalogName: string;
  readonly billingMode: "UNIT" | "DISTANCE" | "HOURLY" | "AMOUNT";
  readonly freeAllowance: string | null;
  readonly quantityCap: string | null;
};

export type EntryChargeOptionPorts = {
  readonly getProcess: (actor: ImpoundActorContext, processId: string) => Promise<unknown>;
  readonly repository: Pick<ChargeRepository, "loadAccrualContext">;
  readonly catalog: Pick<ServiceCatalogRepository, "list">;
  readonly resolveCatalogMeta: ServiceCatalogMetaResolver;
  readonly resolveTariff: TariffResolver;
};

function decimal(value: number | undefined): string | null {
  if (value === undefined) return null;
  return value.toFixed(6).replace(/\.?0+$/, "");
}

export async function listEntryChargeOptions(
  actor: ChargeActorContext,
  processId: string,
  ports: EntryChargeOptionPorts,
): Promise<{ readonly items: readonly EntryChargeOption[] }> {
  const id = parseRequiredUuid(processId, "processId");
  try {
    await ports.getProcess(actor, id);
  } catch (error) {
    if (error instanceof ImpoundError && error.statusCode === 404 && error.code === "IMPOUND_NOT_FOUND") {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    throw error;
  }
  const ctx = await ports.repository.loadAccrualContext(actor.tenantId, id);
  if (!ctx) {
    throw new ChargeError(
      404,
      "CHARGE_PROCESS_NOT_FOUND",
      "process_not_found",
      "Custody process was not found.",
    );
  }
  const now = new Date();
  const items: EntryChargeOption[] = [];
  let offset = 0;
  for (;;) {
    const page = await ports.catalog.list({ tenantId: actor.tenantId, isActive: true, limit: 100, offset });
    for (const service of page.items) {
      if (!service.isActive || service.status !== "active") continue;
      const terms = await ports.resolveCatalogMeta({ tenantId: actor.tenantId, serviceCatalogId: service.id });
      if (!terms || (terms.freeAllowance !== null && !Number.isFinite(terms.freeAllowance)) ||
          (terms.quantityCap !== null && !Number.isFinite(terms.quantityCap))) continue;
      const tariff = await ports.resolveTariff({
        tenantId: actor.tenantId,
        serviceCatalogId: service.id,
        scope: ctx.scope,
        branchId: ctx.branchId,
        vehicleCategory: ctx.vehicleCategory,
        date: ctx.enteredAt ?? now,
      });
      if (!tariff || !tariff.billingMode || tariff.billingMode === "DAILY") continue;
      items.push({
        serviceCatalogId: service.id,
        serviceCatalogName: service.name,
        billingMode: tariff.billingMode,
        freeAllowance: decimal(terms.freeAllowance ?? undefined),
        quantityCap: decimal(terms.quantityCap ?? undefined),
      });
    }
    offset += page.items.length;
    if (page.items.length === 0 || offset >= page.total) break;
  }
  items.sort((a, b) => a.serviceCatalogName.localeCompare(b.serviceCatalogName, "pt-BR") || a.serviceCatalogId.localeCompare(b.serviceCatalogId));
  return { items };
}
