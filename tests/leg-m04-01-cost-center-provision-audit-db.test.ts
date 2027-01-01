import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("auditoria do provisionamento exige PostgreSQL migrado", {
    skip: "Executar na janela de banco.",
  });
} else {
  test("P-707 C1-01: centro automático e auditoria persistem ou são desfeitos juntos", async () => {
    const [{ createPrismaClient }, { withTenantRls }, { PrismaCostCenterRepository, RlsCostCenterRepository }] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/database/rls.js"),
      import("../src/modules/registry/financial-classifications/financial-classifications-prisma.repository.js"),
    ]);
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const tenantId = randomUUID();
    try {
      await admin.tenant.create({ data: { id: tenantId, name: "Organização sintética", slug: `provision-audit-${tenantId}` } });
      const input = { tenantId, name: "Administrativo", systemKey: "administrativo" };
      const created = await new RlsCostCenterRepository(role.client).provision(input);
      const audits = await withTenantRls(role.client, tenantId, (tx) => tx.auditLog.findMany({
        where: { tenant_id: tenantId, action: "cost_center.created", entity_id: created.id },
      }));
      assert.equal(audits.length, 1);
      assert.equal(audits[0]!.actor_user_id, null);
      assert.equal((audits[0]!.metadata as Record<string, unknown>).actorType, "system");

      await assert.rejects(() => withTenantRls(role.client, tenantId, (tx) => {
        const failing = new Proxy(tx, {
          get(target, property, receiver) {
            if (property === "auditLog") return new Proxy(target.auditLog, {
              get(audits, method, auditReceiver) {
                if (method === "create") return async () => { throw new Error("provision-audit-failed"); };
                const value = Reflect.get(audits, method, auditReceiver);
                return typeof value === "function" ? value.bind(audits) : value;
              },
            });
            const value = Reflect.get(target, property, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        return new PrismaCostCenterRepository(failing).provision({ ...input, name: "Outro padrão", systemKey: "outro_padrao" });
      }), /provision-audit-failed/);
      const centers = await withTenantRls(role.client, tenantId, (tx) => tx.costCenter.findMany({ where: { tenant_id: tenantId } }));
      assert.deepEqual(centers.map((center) => center.id), [created.id]);
      assert.equal(await admin.auditLog.count({ where: { tenant_id: tenantId } }), 1);
    } finally {
      await withTenantRls(admin, tenantId, async (tx) => {
        await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
        await tx.costCenter.deleteMany({ where: { tenant_id: tenantId } });
      });
      await admin.tenant.deleteMany({ where: { id: tenantId } });
      await role.drop();
      await admin.$disconnect();
    }
  });
}
