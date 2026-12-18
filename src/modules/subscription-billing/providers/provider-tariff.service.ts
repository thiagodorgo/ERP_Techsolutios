const RATE_DENOMINATOR = 100_000_000n;

export class ProviderTariffError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ProviderTariffError";
    this.code = code;
  }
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
