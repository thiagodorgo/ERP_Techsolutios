import type { AccrualContext, CreateChargeWithItemInput } from "../charging/charge.types.js";
import type { ServiceCatalogRepository } from "../service-catalog/service-catalog.repository.js";
import type { TariffResolver } from "../tariffs/tariff-resolution.js";
import { invalid, type LegacyCatalogChargeItem } from "./legacy-billed-period-check.validators.js";
import { ReleaseError } from "./release.types.js";

export class CheckedItemPriceChangedError extends ReleaseError {
  constructor(readonly currentUnitPriceCents: number) {
    super(409, "RELEASE_LEGACY_CHECK_CONFLICT", "catalog_price_changed", "O preço da tabela mudou. Confira o valor atual antes de lançar.");
  }
}

export type CheckedItemContext = {
  readonly tenantId: string;
  readonly processId: string;
  readonly profileId: string;
  readonly context: AccrualContext;
  readonly enteredAt: Date;
  readonly actorId: string;
  readonly now: Date;
};
export type CheckedItemPorts = {
  readonly findService: ServiceCatalogRepository["findById"];
  readonly resolveTariff: TariffResolver;
};

/** Resolve dados do item somente pelas portas do servidor; não grava e não aceita valor livre. */
export async function resolveCheckedItem(item: LegacyCatalogChargeItem, input: CheckedItemContext, ports: CheckedItemPorts): Promise<CreateChargeWithItemInput> {
  const service = await ports.findService(input.tenantId, item.serviceCatalogId);
  if (!service || service.tenantId !== input.tenantId || service.id !== item.serviceCatalogId || !service.isActive || service.status !== "active") {
    throw new ReleaseError(404, "RELEASE_LEGACY_CHECK_NOT_FOUND", "service_not_found", "Serviço não encontrado.");
  }
  const tariff = await ports.resolveTariff({
    tenantId: input.tenantId, serviceCatalogId: service.id, scope: input.context.scope,
    branchId: input.context.entryBranchId === undefined ? input.context.branchId : input.context.entryBranchId ?? undefined,
    vehicleCategory: input.context.vehicleCategory, date: input.enteredAt,
  });
  if (!tariff) throw invalid("no_current_tariff", "Não há tarifa para o serviço na data de entrada.");
  const mode = tariff.billingMode;
  if (mode !== "UNIT" && mode !== "DISTANCE" && mode !== "HOURLY") {
    throw invalid("billing_mode_not_allowed", "A modalidade do serviço não pode ser lançada na conferência.");
  }
  if (mode === "UNIT" && Number(item.quantity) !== 1) throw invalid("unit_quantity_invalid", "Serviço unitário exige quantidade um.");
  if (tariff.currency !== "BRL" || !Number.isFinite(tariff.unitPrice) || tariff.unitPrice < 0) throw invalid("invalid_catalog_price", "Preço da tabela inválido.");
  const unitAmount = tariff.unitPrice.toFixed(2);
  const [whole, cents] = unitAmount.split(".");
  const currentCents = Number(BigInt(whole!) * 100n + BigInt(cents!));
  if (!Number.isSafeInteger(currentCents)) throw invalid("invalid_catalog_price", "Preço da tabela inválido.");
  if (item.seenUnitPriceCents !== currentCents) throw new CheckedItemPriceChangedError(currentCents);
  return {
    tenantId: input.tenantId, processId: input.processId,
    kind: service.custodyProfileId === input.profileId ? "REMOVAL" : "ADDITIONAL",
    serviceCatalogId: service.id, tariffId: tariff.id, billingMode: mode,
    informedQuantity: item.quantity, franchise: service.freeAllowance ?? null, itemCap: service.quantityCap ?? null,
    unitAmount, currency: tariff.currency, description: service.name,
    actorId: input.actorId, occurredAt: input.now,
  };
}
