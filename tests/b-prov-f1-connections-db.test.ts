import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { ProviderStore } from "../src/modules/provider-connections/provider-store.js";
import { EnvVaultKeyProvider } from "../src/modules/subscription-billing/vault/vault-keys.js";

test("F1 cadastro, máscara, histórico, trilha e rollback de rotação", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const rollback = new Error("fixture_rollback");
  const keys = new EnvVaultKeyProvider({ BILLING_VAULT_KEY: Buffer.alloc(32, 7).toString("base64") });
  try {

    await assert.rejects(db.$transaction(async tx => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await setTenantRlsContext(tx, tenantId);
      await tx.tenant.create({ data: { id: tenantId, name: "F1", slug: tenantId } });
      async function createActor(id: string, key: "tenant_admin" | "auditor") {
        await tx.user.create({ data: {
          id, tenant_id: tenantId, name: "F1", email: id + "@example.invalid", status: "active",
        } });
        const role = await tx.role.create({ data: { tenant_id: tenantId, key, name: key, scope: "tenant" } });
        await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: id, role_id: role.id } });
      }
      await createActor(userId, "tenant_admin");
      const auditorId = randomUUID();
      await createActor(auditorId, "auditor");
      // O teste mantém a massa dentro de uma transação externa e reproduz rollback de cada operação.
      let failAudit = false;
      const client = { $transaction: async (work: (inner: typeof tx) => Promise<unknown>) => {
        await tx.$executeRawUnsafe("SAVEPOINT store_call");
        try {
          const inner = failAudit ? new Proxy(tx, {
            get(target, key) {
              if (key === "auditLog") return { create: async () => { throw new Error("audit_failed"); } };
              return Reflect.get(target, key);
            },
          }) : tx;
          const result = await work(inner);
          await tx.$executeRawUnsafe("RELEASE SAVEPOINT store_call");
          return result;
        } catch (error) {
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT store_call");
          throw error;
        }
      } } as unknown as typeof db;
      const actor = { userId, tenantId, roles: ["tenant_admin"], permissions: ["provider_connections:read", "provider_connections:manage"] };
      const store = new ProviderStore(client, actor, keys);
      const draft = await store.create({ label: "F1", provider: "stripe", kind: "payment", environment: "sandbox" });
      assert.equal(draft.status, "draft");
      const setDefault = async (environment: string) => tx.$executeRaw`INSERT INTO provider_connections
        (tenant_id,kind,provider,environment,label,status,is_default,created_by)
        VALUES (${tenantId}::uuid,'payment','stripe',${environment},'Default','active',true,${userId}::uuid)`;
      await setDefault("production");
      await setDefault("sandbox");
      await tx.$executeRawUnsafe("SAVEPOINT duplicate_default");
      await assert.rejects(setDefault("production"), (error: unknown) =>
        error instanceof Error && error.message.includes("23505"));
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT duplicate_default");
      const value = "sk_test_12345678901234567890";
      const first = await store.rotate(draft.id, { kind: "api_token", value });
      assert.equal(first.last4, "7890");
      const history = () => tx.$queryRaw<{id:string; revoked_at:Date|null; rotated_from_id:string|null}[]>`
        SELECT id,revoked_at,rotated_from_id FROM provider_connection_credentials
        WHERE tenant_id = ${tenantId}::uuid AND connection_id = ${draft.id}::uuid ORDER BY revoked_at NULLS LAST`;
      const before = await history();
      const auditor = new ProviderStore(client, { ...actor, userId: auditorId, roles: ["auditor"], permissions: ["provider_connections:read"] }, keys);
      assert.equal((await auditor.list()).length, 3);
      await assert.rejects(auditor.create({ label: "F1", provider: "stripe", kind: "payment", environment: "sandbox" }), { status: 403 });
      await assert.rejects(auditor.rotate(draft.id, { kind: "api_token", value }), { status: 403 });
      const noKeys = new ProviderStore(client, actor, new EnvVaultKeyProvider({ BILLING_VAULT_KEY: "" }));
      await assert.rejects(noKeys.rotate(draft.id, { kind: "api_token", value }), { status: 503 });
      assert.equal(before.length, 1);
      await assert.rejects(store.rotate(draft.id, { kind: "api_token", value: "invalid" }), { code: "invalid_credential" });
      assert.deepEqual(await history(), before);
      failAudit = true;
      await assert.rejects(store.rotate(draft.id, { kind: "api_token", value: value + "1" }), /audit_failed/);
      assert.deepEqual(await history(), before);
      failAudit = false;
      await store.rotate(draft.id, { kind: "api_token", value: value + "1" });
      const rows = await history();
      assert.equal(rows.length, 2);
      assert.ok(rows[0]?.revoked_at);
      assert.equal(rows[1]?.rotated_from_id, rows[0]?.id);
      assert.equal(rows[1]?.revoked_at, null);
      const list = await store.list();
      const listedDraft = list.find(item => item.id === draft.id);
      assert.equal(listedDraft?.adapterAvailable, true);
      assert.equal(listedDraft?.apiToken.last4, "8901");
      assert.deepEqual(listedDraft?.credentials.api_token, listedDraft?.apiToken);
      assert.deepEqual(listedDraft?.credentials.webhook_secret, listedDraft?.webhookSecret);
      assert.ok(listedDraft?.createdAt instanceof Date);
      assert.ok(listedDraft?.updatedAt instanceof Date);
      const audit = await tx.auditLog.findMany({ where: { tenant_id: tenantId, entity_id: draft.id } });
      assert.equal(audit.length, 3);
      for (const event of audit) {
        assert.deepEqual(event.metadata, { action: event.action, connectionId: draft.id, actorRoles: actor.roles });
      }
      assert.ok(!JSON.stringify([first, list, audit]).includes(value));
      throw rollback;
    }, { timeout: 30000 }), error => error === rollback);
  } finally {

    await db.$disconnect();
  }
});
