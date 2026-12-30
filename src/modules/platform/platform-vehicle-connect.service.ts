import type {
  VehicleConnectAccountObservation,
  VehicleConnectBindingStore,
  VehicleConnectEnvironment,
  VehicleConnectMethod,
  VehicleConnectScope,
} from "../impound-payments/vehicle-connect.service.js";
import { confirmVehicleConnectAccount, resolveVehicleConnectIssuance } from "../impound-payments/vehicle-connect.service.js";
import { PayoutError } from "../payouts/payout.types.js";
import {
  getActivePlatformPayoutShare,
  listPlatformPayoutShareVersions,
  type PlatformPayoutShareReadRepository,
} from "./platform-payout-share.service.js";

export type VehicleConnectCredentialMetadata = Readonly<{
  version: string;
  last4: string;
  installedAt: Date;
}>;

export type PlatformVehicleConnectPorts = Readonly<{
  bindings: VehicleConnectBindingStore;
  // Isolated purpose. Operations on encrypted or raw credentials belong to
  // the future provider implementation, outside this port.
  credentialMetadata(environment: VehicleConnectEnvironment): Promise<VehicleConnectCredentialMetadata | null>;
  isReleased(environment: VehicleConnectEnvironment): boolean;
  probe?: (scope: VehicleConnectScope & { accountId: string; credentialVersion: string }) =>
    Promise<VehicleConnectAccountObservation>;
}>;

const methods: readonly VehicleConnectMethod[] = ["pix", "boleto", "credit", "debit"];

export function createPlatformVehicleConnectService(ports: PlatformVehicleConnectPorts) {
  return {
    async read(rates: PlatformPayoutShareReadRepository, scope: VehicleConnectScope) {
      const [activeRate, rateVersions] = await Promise.all([
        getActivePlatformPayoutShare(rates, scope.tenantId),
        listPlatformPayoutShareVersions(rates, scope.tenantId),
      ]);
      const [binding, credential] = await Promise.all([
        ports.bindings.read(scope),
        ports.credentialMetadata(scope.environment),
      ]);
      const platformEnabled = ports.isReleased(scope.environment);
      const canIssue = (method: VehicleConnectMethod) => !!activeRate && activeRate.rate_percent !== "0.000000"
        && resolveVehicleConnectIssuance({
          ...scope,
          method,
          platformEnabled,
          credentialVersion: credential?.version ?? null,
          snapshot: binding,
        }) !== null;
      return {
        environment: scope.environment,
        active_rate: activeRate,
        rate_versions: rateVersions,
        credential: credential ? {
          mask: /^[A-Za-z0-9]{4}$/.test(credential.last4) ? `••••${credential.last4}` : "••••",
          installed_at: credential.installedAt.toISOString(),
        } : null,
        binding: binding ? {
          status: binding.status,
          version: binding.version,
          account_mask: `••••${binding.accountId.slice(-4)}`,
          verified_with_current_credential: credential?.version === binding.credentialVersion,
        } : null,
        methods: methods.map((method) => ({
          method, capable: binding?.capableMethods.includes(method) ?? false, enabled: canIssue(method),
        })),
        owner_release: platformEnabled,
        connection_test_available: Boolean(ports.probe && credential && binding?.status === "confirmed"),
      };
    },

    async testConnection(scope: VehicleConnectScope, actorUserId: string) {
      const probe = ports.probe;
      if (!probe) throw new PayoutError(409, "vehicle_connect_held", "Teste de conexão aguardando liberação.");
      const [binding, credential] = await Promise.all([
        ports.bindings.read(scope),
        ports.credentialMetadata(scope.environment),
      ]);
      if (!binding || binding.status !== "confirmed" || !credential) {
        throw new PayoutError(409, "vehicle_connect_unconfigured", "Vínculo e credencial são necessários para o teste.");
      }

      const observation = await probe({ ...scope, accountId: binding.accountId, credentialVersion: credential.version });
      const account = confirmVehicleConnectAccount(scope, observation);
      const currentCredential = await ports.credentialMetadata(scope.environment);
      if (currentCredential?.version !== credential.version) {
        throw new PayoutError(409, "vehicle_connect_credential_changed", "A credencial mudou durante o teste.");
      }
      if (account?.accountId !== binding.accountId) {
        await ports.bindings.change(scope, { kind: "revoke", expectedVersion: binding.version, actorUserId });
        return { ok: false, methods: [] };
      }
      const updated = await ports.bindings.change(scope, {
        kind: "confirm",
        expectedVersion: binding.version,
        actorUserId,
        credentialVersion: credential.version,
        observation,
      });
      return { ok: true, methods: updated.capableMethods };
    },
  };
}
