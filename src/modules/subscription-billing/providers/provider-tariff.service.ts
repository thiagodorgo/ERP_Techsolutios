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

// Vigência da tarifa (D-DONO-1612-M05-11-TARIFA-STRIPE): só timestamp ISO 8601 com fuso explícito
// (Z ou ±HH:MM). `new Date(value)` direto é frouxo: aceita "12/01/2026" como 1º de dezembro no fuso
// do servidor (ambíguo DD/MM vs MM/DD e dependente do TZ do host) e rola "2026-02-30" para 02/03,
// gravando versão vigente num instante que ninguém pediu. Dinheiro: a vigência seleciona a tarifa
// cobrada, então a data civil tem de ser real e o instante, inequívoco, ANTES de qualquer conversão.
const ISO_TIMESTAMP_EXPLICIT_ZONE =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.(?<fraction>\d+))?(?<zone>Z|(?<sign>[+-])(?<offsetHour>\d{2}):(?<offsetMinute>\d{2}))$/;

function date(value: unknown, field: string): Date {
  const groups = typeof value === "string" ? ISO_TIMESTAMP_EXPLICIT_ZONE.exec(value)?.groups : undefined;
  if (!groups) throw new ProviderTariffError("provider_tariff_invalid", `${field} must be an ISO 8601 timestamp with an explicit timezone (Z or ±HH:MM).`);
  const year = Number(groups.year);
  const month = Number(groups.month);
  const day = Number(groups.day);
  const hour = Number(groups.hour);
  const minute = Number(groups.minute);
  const second = Number(groups.second);
  // Fuso civil real (G1): minuto de fuso acima de 59 não existe ("+00:60" não é 1 h de deslocamento,
  // é fuso fabricado) e o deslocamento total fica na faixa ISO 8601/UTC -12:00..+14:00. Dinheiro: um
  // fuso inválido desloca a vigência gravada (o voto mediu +00:60 → 23:00Z do dia anterior) e troca
  // a tarifa selecionada no corte.
  const offsetMinute = groups.zone === "Z" ? 0 : Number(groups.offsetMinute);
  const offsetMinutes = groups.zone === "Z" ? 0 : (groups.sign === "-" ? -1 : 1) * (Number(groups.offsetHour) * 60 + offsetMinute);
  if (hour > 23 || minute > 59 || second > 59 || offsetMinute > 59 || offsetMinutes < -12 * 60 || offsetMinutes > 14 * 60) {
    throw new ProviderTariffError("provider_tariff_invalid", `${field} has an out-of-range time or timezone offset.`);
  }
  // Data civil real: Date.UTC normaliza excedentes (30/02 vira 02/03); o round-trip dos componentes recusa.
  // Precisão representável (ms): dígitos fracionários além de 3 são truncados, como no parser ISO do JS.
  const civil = new Date(Date.UTC(year, month - 1, day, hour, minute, second, groups.fraction ? Number(groups.fraction.padEnd(3, "0").slice(0, 3)) : 0));
  civil.setUTCFullYear(year); // Date.UTC mapeia anos 0..99 para 1900..1999
  if (civil.getUTCFullYear() !== year || civil.getUTCMonth() !== month - 1 || civil.getUTCDate() !== day) {
    throw new ProviderTariffError("provider_tariff_invalid", `${field} is not a real calendar date.`);
  }
  // Preserva o instante: UTC = tempo civil informado − fuso explícito ("…T00:00:00-03:00" → "…T03:00:00Z").
  return new Date(civil.getTime() - offsetMinutes * 60_000);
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

// Todo centavo do bruto tem destino: a base ou a tarifa. Diferença aqui é defeito nosso, nunca dado do pedido.
export function assertGrossUpIdentity(baseCents: bigint, providerFeeCents: bigint, amountCents: bigint): void {
  if (amountCents - baseCents !== providerFeeCents) {
    throw new ProviderTariffError("gross_up_identity_broken", "The gross amount does not match the base plus the provider fee.", 500);
  }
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
  // Menor bruto que paga a tarifa e ainda deixa a base inteira. A tarifa percentual arredonda para cima.
  const amountCents = ceilDiv((baseCents + fixedFeeCents) * RATE_DENOMINATOR, RATE_DENOMINATOR - percentageRateMicros);
  const providerFeeCents = fixedFeeCents + ceilDiv(amountCents * percentageRateMicros, RATE_DENOMINATOR);
  assertGrossUpIdentity(baseCents, providerFeeCents, amountCents);
  if (amountCents > BigInt(Number.MAX_SAFE_INTEGER) || providerFeeCents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ProviderTariffError("provider_tariff_overflow", "The tariff result exceeds Number.MAX_SAFE_INTEGER.");
  }
  return {
    baseCents: Number(baseCents),
    providerFeeCents: Number(providerFeeCents),
    amountCents: Number(amountCents),
  };
}
