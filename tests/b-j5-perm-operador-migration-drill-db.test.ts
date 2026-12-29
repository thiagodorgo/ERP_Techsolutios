import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

const url = process.env.DATABASE_URL?.trim();
const roles = ["super_admin", "platform_admin", "tenant_admin", "manager", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_yard_operator", "legacy_release_operator"].sort();
const adminRoles = ["platform_admin", "super_admin", "tenant_admin"] as const;
const migrationName = "20261227100000_grant_charging_entry_items";
const migration = new URL(`../prisma/migrations/${migrationName}/migration.sql`, import.meta.url);

async function ensureGlobalRole(client: pg.Client, key: string, scope: string) {
  await client.query(
    `INSERT INTO roles (id, tenant_id, key, name, scope)
     SELECT $1, NULL, $2, $2, $3
     WHERE NOT EXISTS (SELECT 1 FROM roles WHERE tenant_id IS NULL AND key = $2)`,
    [randomUUID(), key, scope],
  );
}

test("B-J5-PERM CA-7: migração e provisionamento idempotentes preservam concessões individuais", async () => {
  assert.ok(url, "DATABASE_URL obrigatório para teste -db");
  const name = `bj5perm_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(url); target.pathname = `/${name}`;
  const admin = createPrismaClient(url);
  const client = new pg.Client({ connectionString: target.toString() });
  let connected = false;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [cli, "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: target.toString() }, timeout: 900_000, stdio: "pipe" });
    await client.connect(); connected = true;
    const sql = readFileSync(migration, "utf8");
    assert.match(sql, /^BEGIN;$/m); assert.match(sql, /^COMMIT;$/m);
    assert.match(sql, /^SET LOCAL row_security = off;$/m);
    assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /\b(DELETE|UPDATE)\b/i);
    // Só no banco descartável do drill: platform_admin é pseudo-papel e o provisionador não o cria.
    // A linha sintética mede o predicado da migração para uma eventual cópia global preexistente.
    await ensureGlobalRole(client, "platform_admin", "platform");
    const provision = () => execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { env: { ...process.env, DATABASE_URL: target.toString() }, timeout: 900_000, stdio: "pipe" });
    provision(); // Cria charging:create antes de semear as concessões individuais antigas.
    const tenant = randomUUID();
    await client.query("INSERT INTO tenants (id,name,slug) VALUES ($1,$2,$2)", [tenant, `bj5-${tenant}`]);
    for (const role of [...roles, "operator"]) {
      await client.query("INSERT INTO roles (id,tenant_id,key,name,scope) VALUES ($1,$2,$3,$3,'tenant')", [randomUUID(), tenant, role]);
    }
    for (const effect of ["allow", "deny"]) {
      const user = randomUUID();
      await client.query("INSERT INTO users (id,tenant_id,name,email,status) VALUES ($1,$2,'test',$3,'active')", [user, tenant, `${user}@example.invalid`]);
      await client.query("INSERT INTO user_permission_grants (tenant_id,user_id,permission_id,effect,expires_at,reason,created_by,updated_by) SELECT $1,$2,id,$3,now() + interval '1 day','teste',$2,$2 FROM permissions WHERE key='charging:create'", [tenant, user, effect]);
    }
    const original = () => client.query("SELECT g.* FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id WHERE p.key='charging:create' ORDER BY g.id").then(r => JSON.stringify(r.rows));
    const before = await original();
    const snapshot = async () => {
      const grants = await client.query("SELECT r.key, CASE WHEN r.tenant_id IS NULL THEN 'global' ELSE 'org' END AS scope FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key='charging:entry_items' ORDER BY 1,2");
      const users = await client.query("SELECT g.user_id,g.effect FROM user_permission_grants g JOIN permissions p ON p.id=g.permission_id WHERE p.key='charging:entry_items' ORDER BY 1,2");
      return { grants: grants.rows, users: users.rows };
    };
    await client.query(sql);
    const first = await snapshot();
    assert.deepEqual(first.grants, roles.flatMap(key => [{ key, scope: "global" }, { key, scope: "org" }]));
    assert.deepEqual(first.users.map(x => x.effect).sort(), ["allow", "deny"]);
    assert.equal(await original(), before);
    await client.query(sql);
    assert.deepEqual(await snapshot(), first);
    provision();
    assert.deepEqual(await snapshot(), first);
    provision();
    assert.deepEqual(await snapshot(), first);
    assert.equal(await original(), before);
  } finally {
    if (connected) await client.end();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.$disconnect();
  }
});

test("T-PO-05 / CA-3 E4: JWT da organização recebe 403 antes do grant e 201 após a migração", async (t) => {
  assert.ok(url, "DATABASE_URL obrigatória para o drill HTTP");
  const name = `bj5perm_http_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(url);
  target.pathname = `/${name}`;
  const connectionString = target.toString();
  const root = createPrismaClient(url);
  const admin = createPrismaClient(connectionString);
  const migrationClient = new pg.Client({ connectionString });
  let databaseCreated = false;
  let migrationConnected = false;
  t.after(async () => {
    try {
      await admin.$disconnect();
      if (migrationConnected) await migrationClient.end();
      if (databaseCreated) await root.$executeRawUnsafe(`DROP DATABASE "${name}"`);
    } finally {
      await root.$disconnect();
    }
  });
  await root.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
  databaseCreated = true;

  // Use o schema que o app deste head consulta. A migração aditiva sob teste fica
  // fora do deploy inicial e será aplicada inteira entre os dois POSTs.
  const migrations = fileURLToPath(new URL("../prisma/migrations/", import.meta.url));
  const staged = mkdtempSync(join(tmpdir(), "bj5perm-http-"));
  const stagedMigrations = join(staged, "migrations");
  mkdirSync(stagedMigrations);
  for (const entry of readdirSync(migrations, { withFileTypes: true })) {
    if (entry.name === migrationName) continue;
    if (entry.isDirectory() || entry.name === "migration_lock.toml") {
      cpSync(join(migrations, entry.name), join(stagedMigrations, entry.name), { recursive: true });
    }
  }
  const resolve = createRequire(import.meta.url).resolve;
  const config = join(staged, "prisma.config.mjs");
  const schema = fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url));
  writeFileSync(config, `
    import * as prisma from ${JSON.stringify(pathToFileURL(resolve("prisma/config")).href)};
    const defineConfig = prisma.defineConfig ?? prisma.default.defineConfig;
    export default defineConfig({
      schema: ${JSON.stringify(schema)},
      migrations: { path: ${JSON.stringify(stagedMigrations)} },
      datasource: { url: process.env.DATABASE_URL },
    });
  `);
  const deploy = () => execFileSync(
    process.execPath, [resolve("prisma/build/index.js"), "migrate", "deploy", "--config", config],
    { env: { ...process.env, DATABASE_URL: connectionString }, timeout: 900_000, stdio: "pipe" },
  );
  deploy();

  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.DATABASE_URL = connectionString;
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";
  const role = await createEphemeralRole(admin, connectionString);
  const prismaGlobal = globalThis as { prisma?: unknown };
  prismaGlobal.prisma = role.client;
  // Um único teardown para respeitar a ordem servidor → papel → banco.
  let server: Server | undefined;
  try {
    const [
      { createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken },
      { RlsPrismaServiceCatalogRepository }, { RlsPrismaPriceTableRepository }, { RlsPrismaTariffRepository },
      { RlsPrismaImpoundRepository }, { ImpoundService },
    ] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/service-catalog/service-catalog-prisma.repository.js"),
      import("../src/modules/price-tables/price-table-prisma.repository.js"),
      import("../src/modules/tariffs/tariff-prisma.repository.js"),
      import("../src/modules/impound/impound-prisma.repository.js"),
      import("../src/modules/impound/impound.service.js"),
    ]);
    const roleIds = new Map<string, string>();
    const screen = await admin.permission.findUniqueOrThrow({ where: { key: "screen:impound_charges" } });
    await migrationClient.connect();
    migrationConnected = true;
    for (const key of adminRoles) {
      await ensureGlobalRole(migrationClient, key, key === "platform_admin" ? "platform" : "system");
      const row = await admin.role.findFirstOrThrow({ where: { key, tenant_id: null } });
      roleIds.set(key, row.id);
      const grant = { role_id: row.id, permission_id: screen.id };
      await admin.rolePermission.upsert({ where: { role_id_permission_id: grant }, create: grant, update: {} });
    }
    const { TenantRepository, UserRepository, RoleRepository, UserRoleRepository, AuditLogRepository } = repositories;
    const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(
      role.client, new TenantRepository(role.client), new UserRepository(role.client),
      new RoleRepository(role.client), new UserRoleRepository(role.client), new AuditLogRepository(role.client),
    ));
    server = createApp(service).listen(0, "127.0.0.1");
    const base = await getBaseUrl(server);

    const cases = [];
    for (const key of adminRoles) {
      const tenant = await admin.tenant.create({ data: { name: key, slug: `e4-${key.replaceAll("_", "-")}`, modules: ["patios"] } });
      const user = await admin.user.create({ data: { tenant_id: tenant.id, name: key, email: `${key}@example.invalid` } });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: roleIds.get(key)! } });
      await admin.userAccessScope.create({ data: {
        tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id,
      } });
      await seedVehicleType(admin, tenant.id);
      const profile = await admin.jurisdictionProfile.create({ data: {
        tenant_id: tenant.id, name: "Perfil E4", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS",
      } });
      const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
      const branchId = await insertFilialSql(admin, tenant.id);
      const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: "Pátio E4", address: "Rua Sintética, 1" } });
      const actor = { tenantId: tenant.id, userId: user.id, roles: ["tenant_admin"] as const, permissions: ["impound:read", "impound:create"] as const };
      const process = await new ImpoundService(new RlsPrismaImpoundRepository(admin)).create(actor, withSeededVehicleType(actor, {
        profile_id: profile.id, yard_id: yard.id, origin_authority: "Autoridade solicitante",
        vehicle_plate: key === "platform_admin" ? "EQA1A03" : key === "super_admin" ? "EQA1A01" : "EQA1A02",
        vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria de recepção",
        owner_name: "Proprietário de teste", vehicle_brand: "Fiat", vehicle_model: "Uno", vehicle_color: "Prata",
        removal_document_number: `REM-E4-${key}`,
      }));
      const item = await new RlsPrismaServiceCatalogRepository(admin).create({
        tenantId: tenant.id, name: "Remoção E4", requiresDestination: false, status: "active",
      });
      const table = await new RlsPrismaPriceTableRepository(admin).create({
        tenantId: tenant.id, name: "Tabela E4", currency: "BRL", version: 1, status: "published",
      });
      await new RlsPrismaTariffRepository(admin).create({
        tenantId: tenant.id, priceTableId: table.id, serviceCatalogId: item.id, name: "Tarifa E4",
        billingMode: "UNIT", unitPrice: 10, currency: "BRL", origin: "test", status: "active",
      });

      const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: [key] });
      const payload = JSON.stringify({ clientActionId: randomUUID(), items: [{ serviceCatalogId: item.id }] });
      const post = async () => {
        const response = await fetch(`${base}/api/v1/impound-processes/${process.id}/entry-charges`, {
          method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: payload,
        });
        return { status: response.status, body: await response.json() as { error?: { reason?: string } } };
      };
      const where = { tenant_id: tenant.id, process_id: process.id };
      const counts = async () => ({
        charges: await admin.processCharge.count({ where }),
        receipts: await admin.chargeEntryReceipt.count({ where }),
        events: await admin.custodyEvent.count({ where }),
      });
      cases.push({ key, post, counts, before: await counts() });
    }

    const grantedRoles = async () => (await admin.rolePermission.findMany({
      where: { role_id: { in: [...roleIds.values()] }, permission: { key: "charging:entry_items" } },
      select: { role: { select: { key: true } } },
    })).map(({ role: { key } }) => key).sort();
    assert.equal(await admin.permission.count({ where: { key: "charging:entry_items" } }), 0);
    assert.deepEqual(await grantedRoles(), []);
    for (const fixture of cases) {
      const denied = await fixture.post();
      assert.equal(denied.status, 403, `${fixture.key}: ${JSON.stringify(denied.body)}`);
      assert.equal(denied.body.error?.reason, "permission_required");
      assert.deepEqual(await fixture.counts(), fixture.before);
    }

    // Reproduz a aplicação do SQL pelo mesmo caminho usado pelo CI.
    cpSync(join(migrations, migrationName), join(stagedMigrations, migrationName), { recursive: true });
    deploy();

    // As três sessões anteriores à migração devem reconhecer o grant sem novo login.
    for (const fixture of cases) {
      await t.test(`${fixture.key}: o grant aplicado autoriza a sessão existente`, async () => {
        const accepted = await fixture.post();
        assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
        const after = await fixture.counts();
        assert.equal(after.charges, fixture.before.charges + 1);
        assert.equal(after.receipts, fixture.before.receipts + 1);
      });
    }
    assert.deepEqual(await grantedRoles(), ["platform_admin", "super_admin", "tenant_admin"]);
  } finally {
    if (server) await closeServer(server);
    delete prismaGlobal.prisma;
    await role.drop();
  }
});
