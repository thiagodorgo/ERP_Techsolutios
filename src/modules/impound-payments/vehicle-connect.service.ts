export type VehicleConnectEnvironment = "test" | "live";
export type VehicleConnectMethod = "pix" | "boleto" | "credit" | "debit";

export type VehicleConnectScope = Readonly<{
  tenantId: string;
  environment: VehicleConnectEnvironment;
}>;

// Snapshot returned by a trusted provider port after validating the onboarding
// return against the initiating company and environment.
export type VehicleConnectAccountObservation = VehicleConnectScope & Readonly<{
  accountId: string;
  ownershipConfirmed: boolean;
  country: string;
  currency: string;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  requirementsPending: boolean;
  methods: readonly VehicleConnectMethod[];
}>;

export type VehicleConnectSnapshot = VehicleConnectScope & Readonly<{
  version: number;
  accountId: string;
  status: "confirmed" | "revoked";
  credentialVersion: string;
  enabled: boolean;
  capableMethods: readonly VehicleConnectMethod[];
  enabledMethods: readonly VehicleConnectMethod[];
}>;

export type VehicleConnectChange = Readonly<{
  expectedVersion: number;
  actorUserId: string | null;
}> & (
  | { kind: "confirm"; observation: VehicleConnectAccountObservation; credentialVersion: string }
  | { kind: "revoke" }
  | { kind: "disable" }
  | {
    kind: "enable";
    credentialVersion: string;
    platformEnabled: boolean;
    homologatedMethods: readonly VehicleConnectMethod[];
    methods: readonly VehicleConnectMethod[];
  }
);

export interface VehicleConnectBindingStore {
  read(scope: VehicleConnectScope): Promise<VehicleConnectSnapshot | null>;
  readVersion(scope: VehicleConnectScope, version: number): Promise<VehicleConnectSnapshot | null>;
  change(scope: VehicleConnectScope, change: VehicleConnectChange): Promise<VehicleConnectSnapshot>;
}

export function confirmVehicleConnectAccount(
  scope: VehicleConnectScope,
  observation: VehicleConnectAccountObservation,
) {
  if (
    observation.tenantId !== scope.tenantId || observation.environment !== scope.environment ||
    !/^acct_[A-Za-z0-9]+$/.test(observation.accountId) || observation.ownershipConfirmed !== true ||
    observation.country !== "BR" || observation.currency !== "brl" ||
    observation.chargesEnabled !== true || observation.payoutsEnabled !== true ||
    observation.requirementsPending !== false
  ) return null;

  return { accountId: observation.accountId, capableMethods: [...new Set(observation.methods)] };
}

export function resolveVehicleConnectIssuance(
  input: VehicleConnectScope & Readonly<{
    method: VehicleConnectMethod;
    platformEnabled: boolean;
    credentialVersion: string | null;
    snapshot: VehicleConnectSnapshot | null;
  }>,
): VehicleConnectSnapshot | null {
  const { snapshot, credentialVersion, method } = input;
  if (
    input.platformEnabled !== true || !credentialVersion?.trim() || !snapshot ||
    snapshot.tenantId !== input.tenantId || snapshot.environment !== input.environment ||
    snapshot.credentialVersion !== credentialVersion || snapshot.status !== "confirmed" ||
    snapshot.enabled !== true || !snapshot.capableMethods.includes(method) ||
    !snapshot.enabledMethods.includes(method)
  ) return null;
  return snapshot;
}

export class VehicleConnectError extends Error {
  constructor(public readonly code: "binding_changed" | "account_unconfirmed" | "account_conflict" | "activation_blocked") {
    super(code);
  }
}

export function nextVehicleConnectSnapshot(
  scope: VehicleConnectScope,
  current: VehicleConnectSnapshot | null,
  change: VehicleConnectChange,
): VehicleConnectSnapshot {
  const version = current?.version ?? 0;
  if (version !== change.expectedVersion) throw new VehicleConnectError("binding_changed");

  if (change.kind === "confirm") {
    const account = confirmVehicleConnectAccount(scope, change.observation);
    if (!account || !change.credentialVersion.trim()) throw new VehicleConnectError("account_unconfirmed");
    const enabledMethods = current?.status === "confirmed" &&
      current.accountId === account.accountId && current.credentialVersion === change.credentialVersion
      ? current.enabledMethods.filter((method) => account.capableMethods.includes(method))
      : [];
    return {
      ...scope,
      ...account,
      version: version + 1,
      status: "confirmed",
      credentialVersion: change.credentialVersion,
      enabled: enabledMethods.length > 0,
      enabledMethods,
    };
  }

  if (!current) throw new VehicleConnectError("account_unconfirmed");
  if (change.kind === "revoke") {
    return { ...current, version: version + 1, status: "revoked", capableMethods: [], enabled: false, enabledMethods: [] };
  }
  if (change.kind === "disable") {
    return { ...current, version: version + 1, enabled: false, enabledMethods: [] };
  }

  const methods = [...new Set(change.methods)];
  if (
    change.platformEnabled !== true || current.status !== "confirmed" ||
    current.credentialVersion !== change.credentialVersion || methods.length === 0 ||
    methods.some((method) => !current.capableMethods.includes(method) || !change.homologatedMethods.includes(method))
  ) throw new VehicleConnectError("activation_blocked");
  return { ...current, version: version + 1, enabled: true, enabledMethods: methods };
}
