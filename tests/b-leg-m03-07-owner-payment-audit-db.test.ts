import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PORTAL_ACTIONS } from "../src/modules/portal-shared/portal-access-log.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { garantirPatioDaOs } from "./helpers/work-order-yard.js";

const databaseUrl = process.env.DATABASE_URL;
const ownerActions = [
  "PAYMENT_PROJECTED",
  "PAYMENT_INTENT_REQUESTED",
  "PAYMENT_REQUERY_REQUESTED",
  "PAYMENT_CONFIRMED_VIEWED",
  "PAYER_RECORDED",
] as const;

test("T-R1-D04: CHECK final de auditoria aceita as cinco ações e preserva a trilha append-only e o RLS",
  { skip: !databaseUrl }, async () => {
    const admin = createPrismaClient(databaseUrl!);
    let runtime: EphemeralRole | undefined;
    try {
      runtime = await createEphemeralRole(admin, databaseUrl!);
      const { client } = runtime;
      const roles = await client.$queryRaw<Array<{ superuser: boolean; bypass: boolean }>>`
        SELECT rolsuper AS superuser, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user
      `;
      assert.deepEqual(roles, [{ superuser: false, bypass: false }]);

      const rls = await client.$queryRaw<Array<{ enabled: boolean; forced: boolean }>>`
        SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
        FROM pg_class WHERE oid = 'public.portal_access_logs'::regclass
      `;
      assert.deepEqual(rls, [{ enabled: true, forced: true }]);

      // A trilha e as organizações sintéticas ficam no banco descartável do CI.
      const tenants = [];
      for (const index of [1, 2, 3]) {
        tenants.push(await admin.tenant.create({
          data: { name: `Auditoria do dono ${index}`, slug: `owner-payment-audit-${randomUUID()}` },
          select: { id: true },
        }));
      }
      const [{ id: tenantId }, ...otherTenants] = tenants;
      const { yardId } = await garantirPatioDaOs(admin, tenantId);
      const profile = await admin.jurisdictionProfile.create({
        data: { tenant_id: tenantId, name: "Perfil sintético de auditoria", scope: "PUBLIC_AGREEMENT" },
      });
      const order = await admin.workOrder.create({
        data: { tenant_id: tenantId, code: "OS-AUDITORIA-SINTETICA", title: "Ordem sintética", yard_id: yardId },
      });
      const processId = randomUUID();
      await withTenantRls(admin, tenantId, (tx) => tx.$executeRaw`
        INSERT INTO impound_processes (id, tenant_id, profile_id, service_order_id, yard_id,
                                       origin_authority, status, entered_at, vehicle_unidentified, unidentified_reason)
        VALUES (${processId}::uuid, ${tenantId}::uuid, ${profile.id}::uuid, ${order.id}::uuid, ${yardId}::uuid,
                'Autoridade sintética', 'ACTIVE_CUSTODY', now(), true, 'Veículo sintético sem identificadores')
      `);

      const ipHash = randomBytes(32).toString("hex");
      const insert = (organization: string, action: string, process: string | null) =>
        withTenantRls(client, organization, (tx) => tx.$executeRaw`
          INSERT INTO portal_access_logs (tenant_id, portal, action, outcome, process_id, ip_hash, occurred_at)
          VALUES (${organization}::uuid, 'OWNER', ${action}, 'AUTHORIZED', ${process}::uuid, ${ipHash}, now())
        `);
      for (const action of ownerActions) {
        assert.equal(await insert(tenantId, action, processId), 1, `INSERT de ${action}`);
      }
      await assert.rejects(insert(tenantId, "UNKNOWN_OWNER_PAYMENT_ACTION", processId), /portal_access_logs_action_chk/);
      for (const { id } of otherTenants) {
        assert.equal(await insert(id, "PAYMENT_PROJECTED", null), 1);
      }

      const select = (organization: string) => withTenantRls(client, organization, (tx) => tx.portalAccessLog.findMany({
        where: { ip_hash: ipHash },
        select: { action: true, tenant_id: true, process_id: true, outcome: true },
        orderBy: { action: "asc" },
      }));
      const expected = [...ownerActions].sort().map((action) => ({
        action, tenant_id: tenantId, process_id: processId, outcome: "AUTHORIZED",
      }));
      assert.deepEqual(await select(tenantId), expected);
      for (const { id } of otherTenants) {
        assert.deepEqual(await select(id), [{
          action: "PAYMENT_PROJECTED", tenant_id: id, process_id: null, outcome: "AUTHORIZED",
        }]);
      }

      await assert.rejects(withTenantRls(client, tenantId, (tx) => tx.$executeRaw`
        UPDATE portal_access_logs SET outcome = 'FOUND'
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND action = 'PAYMENT_PROJECTED'
      `), /portal_access_logs is append-only.*UPDATE is forbidden/);
      await assert.rejects(withTenantRls(client, tenantId, (tx) => tx.$executeRaw`
        DELETE FROM portal_access_logs
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND action = 'PAYMENT_PROJECTED'
      `), /portal_access_logs is append-only.*DELETE is forbidden/);
      assert.deepEqual(await select(tenantId), expected);

      const checks = await client.$queryRaw<Array<{ name: string; definition: string; validated: boolean }>>`
        SELECT conname AS name, pg_get_constraintdef(oid) AS definition, convalidated AS validated
        FROM pg_constraint
        WHERE conrelid = 'public.portal_access_logs'::regclass AND conname = 'portal_access_logs_action_chk'
      `;
      const values = PORTAL_ACTIONS.map((action) => `'${action}'::text`).join(", ");
      assert.deepEqual(checks.map((check) => ({ ...check, definition: check.definition.replace(/\s+/g, " ").trim() })), [{
        name: "portal_access_logs_action_chk",
        definition: `CHECK ((action = ANY (ARRAY[${values}])))`,
        validated: true,
      }]);
    } finally {
      try {
        await runtime?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  },
);
