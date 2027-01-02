import { RBAC_MIGRATION_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import pg from "pg";

import { listRoleDefinitions } from "../src/modules/core-saas/permissions/catalog.js";
import { composeEffectiveScreenPermissions } from "../src/modules/navigation/screen-access.registry.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

const credentialScreen = "screen:registry.authorityCredentials";
const vehicleScreen = "screen:registry.providerVehicles";
const credentialAction = "authority_credentials:manage";
const vehicleRead = "provider_vehicles:read";
const vehicleCreate = "provider_vehicles:create";

test("T-R4-G0-05: papel padrão mantém o ato e recebe a concessão nominal; menu exige a tela", () => {
  for (const { role, permissions } of listRoleDefinitions()) {
    if (permissions.includes(credentialAction)) assert.ok(permissions.includes(credentialScreen), role);
    if (permissions.includes(vehicleRead) || permissions.includes(vehicleCreate)) {
      assert.ok(permissions.includes(vehicleScreen), role);
    }
  }

  const context = { roles: ["tenant_admin"], tenantId: randomUUID(), enabledModules: ["patios"] };
  const menu = (permissions: readonly string[], denied: readonly string[] = []) => getMenuForCurrentUser({
    ...context,
    permissions: composeEffectiveScreenPermissions(permissions.filter((key) => !denied.includes(key)), context.enabledModules, denied),
  }).map((item) => item.id);
  const actions = [credentialAction, vehicleRead, vehicleCreate];
  const screens = [credentialScreen, vehicleScreen];
  const ids = ["registry.authorityCredentials", "registry.providerVehicles"];
  for (const id of ids) {
    assert.ok(!menu(actions).includes(id), id);
    assert.ok(!menu(screens).includes(id), id);
    assert.ok(menu([...actions, ...screens]).includes(id), id);
    assert.ok(!menu([...actions, ...screens], screens).includes(id), id);
  }
});

const databaseUrl = process.env.DATABASE_URL;
test("T-R4-G0-05-db: migração mantém todos os atos e concede as duas telas papel a papel", {
  skip: databaseUrl ? false : "Exige Postgres migrado.",
}, async (t) => {
  const client = new pg.Client({ connectionString: databaseUrl });
  const migration = readFileSync(new URL(
    "../prisma/migrations/20270113100001_grant_classified_registry_write_screens/migration.sql",
    import.meta.url,
  ), "utf8");
  const [, body] = /BEGIN;\s*([\s\S]*?)\s*COMMIT;/.exec(migration) ?? [];
  assert.ok(body);
  const tenantId = randomUUID();
  await client.connect();
  try {
    await client.query("BEGIN");
    // A migração varre os papéis de todas as organizações: sem a trava, a limpeza de outra suíte apaga um papel no meio (23503).
    await client.query(RBAC_MIGRATION_LOCK_SQL);
    // O job backend também roda sem seed; o arranjo exige atos e telas presentes.
    await client.query(
      "INSERT INTO permissions (key, description) SELECT key, key FROM unnest($1::text[]) AS fixture(key) ON CONFLICT (key) DO NOTHING",
      [[credentialAction, vehicleRead, vehicleCreate, credentialScreen, vehicleScreen]],
    );
    // Limpeza de suíte vizinha em modo réplica não corre a cascata e deixa concessão de papel já apagado, estado que a chave
    // estrangeira impede fora dos testes. A retirada vale só nesta transação, que termina em ROLLBACK.
    const orphans = await client.query("DELETE FROM role_permissions rp WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.id = rp.role_id)");
    t.diagnostic(`concessões órfãs de outras suítes: ${orphans.rowCount}`);
    await client.query("INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3)", [tenantId, "Prova G0", tenantId]);
    const examples = [
      ["credenciais", [credentialAction]],
      ["criacao_reboque", [vehicleCreate]],
      ["consulta_reboque", [vehicleRead]],
      ["ambos", [credentialAction, vehicleRead, vehicleCreate]],
      ["sem_ato", []],
    ] as const;
    for (const [role, actions] of examples) {
      const roleId = randomUUID();
      await client.query("INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1, $2, $3, $3, 'tenant')",
        [roleId, tenantId, role]);
      const seeded = await client.query(
        "INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE key = ANY($2::text[])",
        [roleId, actions],
      );
      assert.equal(seeded.rowCount, actions.length);
    }
    const snapshot = async () => (await client.query<{ role: string; permissions: string[] }>(`
      SELECT (CASE WHEN r.tenant_id IS NULL THEN 'sistema/' ELSE 'organização/' END) || r.key AS role,
        COALESCE(array_agg(p.key ORDER BY p.key) FILTER (WHERE p.key IS NOT NULL), '{}') AS permissions
      FROM roles r
      LEFT JOIN role_permissions rp ON rp.role_id = r.id
      LEFT JOIN permissions p ON p.id = rp.permission_id
      WHERE r.tenant_id IS NULL OR r.tenant_id = $1
      GROUP BY r.id
      ORDER BY role, r.id
    `, [tenantId])).rows.map(({ role, permissions }) => ({ role, permissions: permissions.sort() }));
    const before = await snapshot();
    assert.ok(before.some(({ role, permissions }) => role === "organização/ambos" && !permissions.includes(credentialScreen)));
    const expected = before.map(({ role, permissions }) => {
      const after = new Set(permissions);
      if (after.has(credentialAction)) after.add(credentialScreen);
      if (after.has(vehicleRead) || after.has(vehicleCreate)) after.add(vehicleScreen);
      const added = [...after].filter((key) => !permissions.includes(key));
      t.diagnostic(`${role}: ${added.length ? added.join(", ") : "concessões preservadas"}`);
      return { role, permissions: [...after].sort() };
    });
    await client.query(body);
    assert.deepEqual(await snapshot(), expected);
    await client.query(body);
    assert.deepEqual(await snapshot(), expected, "segunda execução idempotente");
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }
  }
});

test("T-R4-G0-03-db e T-R4-G0-04-db: POST exige ato e tela persistidos, com revogação no mesmo JWT", {
  skip: databaseUrl ? false : "Exige Postgres migrado.",
}, async () => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";

  const { montarSessaoReal, desmontarSessaoReal, novaOrganizacao } = await import("./helpers/users-seg-desativado-sessao.js");
  const { garantirPatioDaOs, novaPessoa } = await import("./helpers/work-order-yard.js");
  const { ensurePermission } = await import("./helpers/db-permissions.js");
  const h = await montarSessaoReal(databaseUrl!);
  try {
    const { tenantId } = await novaOrganizacao(h, "m0906-g0");
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
    const operator = await novaPessoa(h, tenantId, "manager", "empresa");
    const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
    const { yardId } = await garantirPatioDaOs(h.admin, tenantId, { userId: operator.userId });
    for (const key of ["authority_units:create", "authority_units:update"]) {
      const permission = await ensurePermission(h.admin, key);
      const relation = { role_id: role.id, permission_id: permission.id };
      await h.admin.rolePermission.upsert({ where: { role_id_permission_id: relation }, create: relation, update: {} });
    }
    const supplier = await h.admin.supplier.create({ data: { tenant_id: tenantId, name: "Prestador sintético", status: "active" } });
    const post = async (path: string, body: unknown, screenPath?: string) => {
      const response = await fetch(`${h.baseUrl}/api/v1${path}`, {
        method: "POST",
        headers: { ...operator.headers, "content-type": "application/json", ...(screenPath ? { "x-screen-path": screenPath } : {}) },
        body: JSON.stringify(body),
      });
      const json = await response.json() as { error?: { reason?: string } };
      return [response.status, json.error?.reason] as const;
    };
    const snapshot = async () => ({
      credentials: await h.admin.authorityCredential.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      trailers: await h.admin.providerVehicle.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    });
    const cases = [
      {
        path: "/authority-credentials", screenPath: "/cadastros/credenciais-autoridade", action: credentialAction, screen: credentialScreen,
        body: {
          authority_name: "Órgão sintético", authority_unit_name: "Unidade sintética", yard_id: yardId,
          agent_phone: "11988887777", agent_email: "agente@example.test", username: `teste.${randomUUID().slice(0, 8)}`,
        },
      },
      {
        path: "/provider-vehicles", screenPath: "/cadastros/reboques", action: vehicleCreate, screen: vehicleScreen,
        body: { kind: "RAMPA", supplier_id: supplier.id, yard_id: yardId, authorized_until: "2099-12-31", plate: "TST2A38" },
      },
    ] as const;
    for (const entry of cases) {
      const action = await ensurePermission(h.admin, entry.action);
      const screen = await ensurePermission(h.admin, entry.screen);
      const setGrant = async (permissionId: string, enabled: boolean) => {
        const relation = { role_id: role.id, permission_id: permissionId };
        // O padrão da Frota reaplica telas e ações do Gestor; retirar do papel não as nega.
        await h.admin.userPermissionGrant.updateMany({
          where: { tenant_id: tenantId, user_id: operator.userId, permission_id: permissionId, revoked_at: null },
          data: { revoked_at: new Date() },
        });
        if (enabled) {
          await h.admin.rolePermission.upsert({ where: { role_id_permission_id: relation }, create: relation, update: {} });
        } else {
          await h.admin.rolePermission.deleteMany({ where: relation });
          await h.admin.userPermissionGrant.upsert({
            where: { tenant_id_user_id_permission_id_effect: { tenant_id: tenantId, user_id: operator.userId, permission_id: permissionId, effect: "deny" } },
            update: { revoked_at: null }, create: {
            tenant_id: tenantId, user_id: operator.userId, permission_id: permissionId, effect: "deny",
            starts_at: new Date("2020-01-01T00:00:00.000Z"), reason: "Recusa individual do cenário",
            created_by: operator.userId, updated_by: operator.userId,
          } });
        }
      };
      await setGrant(action.id, true);
      await setGrant(screen.id, false);
      const before = await snapshot();
      for (const header of [undefined, entry.screenPath, "/patios/processos"]) {
        assert.deepEqual(await post(entry.path, entry.body, header), [403, "screen_permission_required"], entry.path);
      }
      await setGrant(action.id, false);
      await setGrant(screen.id, true);
      assert.deepEqual(await post(entry.path, entry.body), [403, "permission_required"], entry.path);
      assert.deepEqual(await snapshot(), before);

      await setGrant(action.id, true);
      assert.deepEqual(await post(entry.path, entry.body), [201, undefined], entry.path);
      const after = await snapshot();
      await setGrant(screen.id, false);
      assert.deepEqual(await post(entry.path, entry.body), [403, "screen_permission_required"], entry.path);
      assert.deepEqual(await snapshot(), after);
    }
  } finally {
    await desmontarSessaoReal(h);
  }
});
