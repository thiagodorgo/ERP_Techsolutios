import { applyItemTerms, toHundredths } from "../charging/charge.item-terms.js";
import type { Tariff } from "../tariffs/tariff.types.js";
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
  readonly capBase?: number;
};
export type CheckedItemPorts = {
  readonly findService: ServiceCatalogRepository["findById"];
  readonly resolveTariff: TariffResolver;
  readonly lockTariff?: (tariff: Tariff) => Promise<void>;
};

/** Resolve dados do item somente pelas portas do servidor; não grava e não aceita valor livre. */
export async function resolveCheckedItem(item: LegacyCatalogChargeItem, input: CheckedItemContext, ports: CheckedItemPorts): Promise<CreateChargeWithItemInput> {
  const service = await ports.findService(input.tenantId, item.serviceCatalogId);
  if (!service || service.tenantId !== input.tenantId || service.id !== item.serviceCatalogId || !service.isActive || service.status !== "active") {
    throw new ReleaseError(404, "RELEASE_LEGACY_CHECK_NOT_FOUND", "service_not_found", "Serviço não encontrado.");
  }
  const tariffQuery = {
    tenantId: input.tenantId, serviceCatalogId: service.id, scope: input.context.scope,
    branchId: input.context.entryBranchId === undefined ? input.context.branchId : input.context.entryBranchId ?? undefined,
    vehicleCategory: input.context.vehicleCategory, date: input.enteredAt,
  };
  let tariff = await ports.resolveTariff(tariffQuery);
  if (tariff && ports.lockTariff) {
    await ports.lockTariff(tariff);
    const current = await ports.resolveTariff(tariffQuery);
    if (current && current.id !== tariff.id) {
      throw new CheckedItemPriceChangedError(Math.round(current.unitPrice * 100));
    }
    tariff = current;
  }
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
  // Calcula com a mesma franquia, teto e base da escrita, antes de tocar DECIMAL(12,2).
  try {
    const terms = applyItemTerms({ billingMode: mode, informedQuantity: item.quantity,
      franchise: service.freeAllowance ?? null, itemCap: service.quantityCap ?? null,
      unitAmount, capBase: input.capBase ?? 0 });
    if (toHundredths(terms.totalAmount) > 999999999999) throw new RangeError("total out of range");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw invalid("item_total_out_of_range", "Total do item excede o limite da coluna: 9999999999.99.");
  }
  return {
    tenantId: input.tenantId, processId: input.processId,
    kind: service.custodyProfileId === input.profileId ? "REMOVAL" : "ADDITIONAL",
    serviceCatalogId: service.id, tariffId: tariff.id, billingMode: mode,
    informedQuantity: item.quantity, franchise: service.freeAllowance ?? null, itemCap: service.quantityCap ?? null,
    unitAmount, currency: tariff.currency, description: service.name,
    actorId: input.actorId, occurredAt: input.now,
  };
}
