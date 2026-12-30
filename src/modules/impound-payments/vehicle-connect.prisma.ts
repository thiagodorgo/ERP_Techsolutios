import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import {
  nextVehicleConnectSnapshot,
  VehicleConnectError,
  type VehicleConnectBindingStore,
  type VehicleConnectScope,
  type VehicleConnectSnapshot,
} from "./vehicle-connect.service.js";

async function readVersion(tx: Prisma.TransactionClient, scope: VehicleConnectScope, version: number | null) {
  const [snapshot] = await tx.$queryRaw<VehicleConnectSnapshot[]>`
    SELECT tenant_id AS "tenantId", environment, version, account_id AS "accountId", status,
           credential_version AS "credentialVersion", enabled, capable_methods AS "capableMethods",
           enabled_methods AS "enabledMethods"
    FROM vehicle_connect_binding_versions
    WHERE tenant_id = ${scope.tenantId}::uuid
      AND environment = ${scope.environment}
      AND (${version}::integer IS NULL OR version = ${version}::integer)
    ORDER BY version DESC
    LIMIT 1
  `;
  return snapshot ?? null;
}

export async function lockVehicleConnectBinding(tx: Prisma.TransactionClient, scope: VehicleConnectScope) {
  await acquireNamedLockExclusive(tx, `vehicle_connect:${scope.tenantId}:${scope.environment}`);
  return readVersion(tx, scope, null);
}

export function createVehicleConnectBindingStore(client: PrismaClient): VehicleConnectBindingStore {
  return {
    read: (scope) => withTenantRls(client, scope.tenantId, (tx) => readVersion(tx, scope, null)),
    readVersion: (scope, version) => withTenantRls(client, scope.tenantId, (tx) => readVersion(tx, scope, version)),
    change: (scope, change) => withTenantRls(client, scope.tenantId, async (tx) => {
      const current = await lockVehicleConnectBinding(tx, scope);
      const snapshot = nextVehicleConnectSnapshot(scope, current, change);
      if (change.kind === "confirm") {
        await tx.$executeRaw`
          INSERT INTO vehicle_connect_accounts (tenant_id, environment, account_id)
          VALUES (${scope.tenantId}::uuid, ${scope.environment}, ${snapshot.accountId})
          ON CONFLICT (environment, account_id) DO NOTHING
        `;
        const [owner] = await tx.$queryRaw<{ account_id: string }[]>`
          SELECT account_id FROM vehicle_connect_accounts
          WHERE tenant_id = ${scope.tenantId}::uuid AND environment = ${scope.environment}
            AND account_id = ${snapshot.accountId}
        `;
        if (!owner) throw new VehicleConnectError("account_conflict");
      }

      await tx.$executeRaw`
        INSERT INTO vehicle_connect_binding_versions (
          tenant_id, environment, version, account_id, status, credential_version,
          capable_methods, enabled_methods, enabled, recorded_by
        ) VALUES (
          ${scope.tenantId}::uuid, ${scope.environment}, ${snapshot.version}, ${snapshot.accountId},
          ${snapshot.status}, ${snapshot.credentialVersion},
          ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(snapshot.capableMethods)}::jsonb)),
          ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(snapshot.enabledMethods)}::jsonb)),
          ${snapshot.enabled}, ${change.actorUserId}::uuid
        )
      `;
      return snapshot;
    }),
  };
}
