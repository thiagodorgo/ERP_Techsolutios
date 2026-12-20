export type ProviderTariffDimensions = Readonly<{
  provider: "stripe";
  currency: "BRL";
  paymentMethod: "pix" | "boleto" | "credit_card";
  cardRegion: "not_applicable" | "domestic" | "international";
  installmentCount: number;
}>;

export type ProviderTariff = ProviderTariffDimensions & Readonly<{
  id: string;
  fixedFeeCents: number;
  percentageRateMicros: number;
  calculationRule: "gross_up_minimum_net_v1";
  effectiveFrom: Date;
  createdBy: string | null;
  createdAt: Date;
}>;

export type CreateProviderTariff = ProviderTariffDimensions & Readonly<{
  fixedFeeCents: number;
  percentageRateMicros: number;
  calculationRule: "gross_up_minimum_net_v1";
  effectiveFrom: Date;
  createdBy: string | null;
}>;

export interface ProviderTariffRepository {
  list(provider: string): Promise<readonly ProviderTariff[]>;
  create(input: CreateProviderTariff): Promise<ProviderTariff>;
  findEffective(dimensions: ProviderTariffDimensions, businessAt: Date): Promise<ProviderTariff | null>;
}

export class InMemoryProviderTariffRepository implements ProviderTariffRepository {
  readonly #rows: ProviderTariff[] = [];

  async list(provider: string): Promise<readonly ProviderTariff[]> {
    return this.#rows.filter((row) => row.provider === provider).sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime());
  }

  async create(input: CreateProviderTariff): Promise<ProviderTariff> {
    if (this.#rows.some((row) => sameDimensions(row, input) && row.effectiveFrom.getTime() === input.effectiveFrom.getTime())) {
      throw Object.assign(new Error("The tariff version already exists."), { code: "P2002" });
    }
    const row: ProviderTariff = { ...input, id: crypto.randomUUID(), createdAt: new Date() };
    this.#rows.push(row);
    return row;
  }

  async findEffective(dimensions: ProviderTariffDimensions, businessAt: Date): Promise<ProviderTariff | null> {
    return this.#rows
      .filter((row) => sameDimensions(row, dimensions) && row.effectiveFrom <= businessAt)
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0] ?? null;
  }
}

function sameDimensions(left: ProviderTariffDimensions, right: ProviderTariffDimensions): boolean {
  return left.provider === right.provider && left.currency === right.currency && left.paymentMethod === right.paymentMethod
    && left.cardRegion === right.cardRegion && left.installmentCount === right.installmentCount;
}
