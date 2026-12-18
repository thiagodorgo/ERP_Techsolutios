import { env } from "../../../config/env.js";
import {
  InMemoryProviderTariffRepository,
  type CreateProviderTariff,
  type ProviderTariff,
  type ProviderTariffDimensions,
  type ProviderTariffRepository,
} from "./provider-tariff.repository.js";

const RATE_DENOMINATOR = 100_000_000n;

export class ProviderTariffError extends Error {
  readonly code: string;
  readonly reason: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 422) {
    super(message);
    this.name = "ProviderTariffError";
    this.code = code;
    this.reason = code;
    this.statusCode = statusCode;
  }
}

export class ProviderTariffService {
  constructor(private readonly repository: ProviderTariffRepository) {}

  list(provider: string): Promise<readonly ProviderTariff[]> {
    this.assertProvider(provider);
    return this.repository.list(provider);
  }

  create(provider: string, raw: unknown, actorId: string | null): Promise<ProviderTariff> {
    this.assertProvider(provider);
    return this.repository.create(parseTariff(raw, actorId));
  }

  async resolve(dimensions: ProviderTariffDimensions, businessAt: Date): Promise<ProviderTariff> {
    validateDimensions(dimensions);
    const row = await this.repository.findEffective(dimensions, businessAt);
    if (!row) throw new ProviderTariffError("provider_tariff_not_configured", "No provider tariff is effective for these dimensions.");
    return row;
  }

  private assertProvider(provider: string): asserts provider is "stripe" {
    if (provider !== "stripe") throw new ProviderTariffError("provider_not_found", "Unknown billing provider.", 404);
  }
}

function parseTariff(raw: unknown, actorId: string | null): CreateProviderTariff {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const input: CreateProviderTariff = {
    provider: "stripe",
    currency: body.currency === "BRL" ? "BRL" : "BRL",
    paymentMethod: body.paymentMethod as CreateProviderTariff["paymentMethod"],
    cardRegion: body.cardRegion as CreateProviderTariff["cardRegion"],
    installmentCount: integer(body.installmentCount, "installmentCount"),
    fixedFeeCents: integer(body.fixedFeeCents, "fixedFeeCents"),
    percentageRateMicros: integer(body.percentageRateMicros, "percentageRateMicros"),
    calculationRule: body.calculationRule as CreateProviderTariff["calculationRule"],
    effectiveFrom: date(body.effectiveFrom, "effectiveFrom"),
    createdBy: actorId,
  };
  validateDimensions(input);
  if (body.currency !== "BRL" || input.calculationRule !== "gross_up_minimum_net_v1" || input.fixedFeeCents < 0
    || input.percentageRateMicros < 0 || input.percentageRateMicros >= Number(RATE_DENOMINATOR)) {
    throw new ProviderTariffError("provider_tariff_invalid", "The tariff payload is invalid.");
  }
  return input;
}

function validateDimensions(input: ProviderTariffDimensions): void {
  const direct = input.paymentMethod === "pix" || input.paymentMethod === "boleto";
  const card = input.paymentMethod === "credit_card";
  if ((direct && (input.cardRegion !== "not_applicable" || input.installmentCount !== 0))
    || (card && (!(["domestic", "international"] as const).includes(input.cardRegion as "domestic" | "international")
      || input.installmentCount < 1 || input.installmentCount > 12))
    || (!direct && !card)) {
    throw new ProviderTariffError("provider_tariff_dimensions_unresolved", "The provider tariff dimensions are invalid.");
  }
}

function integer(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value)) throw new ProviderTariffError("provider_tariff_invalid", `${field} must be a safe integer.`);
  return value as number;
}

function date(value: unknown, field: string): Date {
  const parsed = typeof value === "string" ? new Date(value) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) throw new ProviderTariffError("provider_tariff_invalid", `${field} must be an ISO timestamp.`);
  return parsed;
}

let memoryRepository = new InMemoryProviderTariffRepository();
let prismaService: Promise<ProviderTariffService> | undefined;

export function resetProviderTariffRuntimeForTests(): void {
  memoryRepository = new InMemoryProviderTariffRepository();
  prismaService = undefined;
}

export async function createDefaultProviderTariffService(): Promise<ProviderTariffService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new ProviderTariffService(memoryRepository);
  prismaService ??= Promise.all([
    import("../../../database/prisma.js"),
    import("./provider-tariff.prisma.js"),
  ]).then(([database, repository]) => new ProviderTariffService(new repository.PrismaProviderTariffRepository(database.prisma)));
  return prismaService;
}

export type StripeGrossUpInput = Readonly<{
  serviceDueCents: number;
  platformMarginCents: number;
  fixedFeeCents: number;
  percentageRateMicros: number;
}>;

export type StripeGrossUp = Readonly<{
  baseCents: number;
  providerFeeCents: number;
  amountCents: number;
}>;

function safeNonNegative(value: number, field: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ProviderTariffError("provider_tariff_invalid", `${field} must be a non-negative safe integer.`);
  }
  return BigInt(value);
}

function ceilDiv(value: bigint, denominator: bigint): bigint {
  return value === 0n ? 0n : (value + denominator - 1n) / denominator;
}

export function calculateStripeGrossUp(input: StripeGrossUpInput): StripeGrossUp {
  const serviceDueCents = safeNonNegative(input.serviceDueCents, "serviceDueCents");
  const platformMarginCents = safeNonNegative(input.platformMarginCents, "platformMarginCents");
  const fixedFeeCents = safeNonNegative(input.fixedFeeCents, "fixedFeeCents");
  const percentageRateMicros = safeNonNegative(input.percentageRateMicros, "percentageRateMicros");
  if (percentageRateMicros >= RATE_DENOMINATOR) {
    throw new ProviderTariffError("provider_tariff_invalid", "percentageRateMicros must be below 100 percent.");
  }
  const baseCents = serviceDueCents + platformMarginCents;
  if (baseCents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ProviderTariffError("provider_tariff_overflow", "The tariff base exceeds Number.MAX_SAFE_INTEGER.");
  }
  const tariffFee = (gross: bigint) => fixedFeeCents + ceilDiv(gross * percentageRateMicros, RATE_DENOMINATOR);
  const net = (gross: bigint) => gross - tariffFee(gross);
  let low = baseCents;
  let high = baseCents + fixedFeeCents + 1n;
  while (net(high) < baseCents) {
    high *= 2n;
    if (high > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ProviderTariffError("provider_tariff_overflow", "The gross amount exceeds Number.MAX_SAFE_INTEGER.");
    }
  }
  while (low < high) {
    const middle = (low + high) / 2n;
    if (net(middle) >= baseCents) high = middle;
    else low = middle + 1n;
  }
  const amountCents = low;
  const providerFeeCents = amountCents - baseCents;
  if (amountCents > BigInt(Number.MAX_SAFE_INTEGER) || providerFeeCents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ProviderTariffError("provider_tariff_overflow", "The tariff result exceeds Number.MAX_SAFE_INTEGER.");
  }
  return {
    baseCents: Number(baseCents),
    providerFeeCents: Number(providerFeeCents),
    amountCents: Number(amountCents),
  };
}
