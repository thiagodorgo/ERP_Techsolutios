import type { PrismaClient } from "@prisma/client";

import type {
  CreateProviderTariff,
  ProviderTariff,
  ProviderTariffDimensions,
  ProviderTariffRepository,
} from "./provider-tariff.repository.js";

export class PrismaProviderTariffRepository implements ProviderTariffRepository {
  constructor(private readonly prisma: Pick<PrismaClient, "billingProviderTariff">) {}

  async list(provider: string): Promise<readonly ProviderTariff[]> {
    const rows = await this.prisma.billingProviderTariff.findMany({ where: { provider }, orderBy: [{ effective_from: "desc" }, { id: "asc" }] });
    return rows.map(mapRow);
  }

  async create(input: CreateProviderTariff): Promise<ProviderTariff> {
    return mapRow(await this.prisma.billingProviderTariff.create({ data: toData(input) }));
  }

  async findEffective(dimensions: ProviderTariffDimensions, businessAt: Date): Promise<ProviderTariff | null> {
    const row = await this.prisma.billingProviderTariff.findFirst({
      where: {
        provider: dimensions.provider,
        currency: dimensions.currency,
        payment_method: dimensions.paymentMethod,
        card_region: dimensions.cardRegion,
        installment_count: dimensions.installmentCount,
        effective_from: { lte: businessAt },
      },
      orderBy: { effective_from: "desc" },
    });
    return row ? mapRow(row) : null;
  }
}

type TariffRow = Awaited<ReturnType<PrismaClient["billingProviderTariff"]["create"]>>;

function mapRow(row: TariffRow): ProviderTariff {
  return {
    id: row.id,
    provider: "stripe",
    currency: "BRL",
    paymentMethod: row.payment_method as ProviderTariff["paymentMethod"],
    cardRegion: row.card_region as ProviderTariff["cardRegion"],
    installmentCount: row.installment_count,
    fixedFeeCents: row.fixed_fee_cents,
    percentageRateMicros: Number(row.percentage_rate_micros),
    calculationRule: "gross_up_minimum_net_v1",
    effectiveFrom: row.effective_from,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

function toData(input: CreateProviderTariff) {
  return {
    provider: input.provider,
    currency: input.currency,
    payment_method: input.paymentMethod,
    card_region: input.cardRegion,
    installment_count: input.installmentCount,
    fixed_fee_cents: input.fixedFeeCents,
    percentage_rate_micros: BigInt(input.percentageRateMicros),
    calculation_rule: input.calculationRule,
    effective_from: input.effectiveFrom,
    created_by: input.createdBy,
  };
}
