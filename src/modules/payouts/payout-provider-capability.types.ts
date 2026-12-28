const requiredPayoutCapabilities = [
  "splitAtCharge",
  "holdTransfer",
  "individualSettlement",
  "partialHeldUntilFull",
  "proportionalReversal",
] as const;

type PayoutProviderCapability = (typeof requiredPayoutCapabilities)[number];

export type PayoutProviderCapabilities = Readonly<Record<PayoutProviderCapability, boolean>>;

export class PayoutProviderCapabilityError extends Error {
  readonly code = "PAYOUT_PROVIDER_CAPABILITIES_REQUIRED";

  constructor(readonly missingCapabilities: readonly PayoutProviderCapability[]) {
    super(`Native payout requires provider capabilities: ${missingCapabilities.join(", ")}`);
    this.name = "PayoutProviderCapabilityError";
  }
}

export function assertPayoutCapabilities(
  capabilities: Partial<PayoutProviderCapabilities> | undefined,
): asserts capabilities is PayoutProviderCapabilities {
  const missingCapabilities = requiredPayoutCapabilities.filter(
    (capability) => capabilities?.[capability] !== true,
  );

  if (missingCapabilities.length > 0) {
    throw new PayoutProviderCapabilityError(missingCapabilities);
  }
}

/** Valida o split nativo antes do despacho. A escrituração ERP do MVP Stripe segue fluxo próprio. */
export function dispatchNativePayout<Result>(
  connection: { readonly capabilities?: Partial<PayoutProviderCapabilities> },
  dispatch: () => Result,
): Result {
  assertPayoutCapabilities(connection.capabilities);
  return dispatch();
}
