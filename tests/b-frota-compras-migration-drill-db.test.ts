import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-FROTA-COMPRAS fatia (a) — drill por prefixo da migração aditiva
// 20261218120000_add_maintenance_order_supplier_id (suppliers.is_workshop, suppliers.workshop_specialties,
// maintenance_orders.supplier_id com FK COMPOSTA tenant-first RESTRICT e índice tenant-first).

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261218120000_add_maintenance_order_supplier_id";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const FK_DEF =
  "FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT";
const INDEX_DEF =
  "CREATE INDEX maintenance_orders_tenant_id_supplier_id_idx ON public.maintenance_orders USING btree (tenant_id, supplier_id)";

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("[CA-02] T-02-drill G1: transação explícita, aditiva, sem enum/CHECK de categoria e FK tenant-first RESTRICT", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE|DELETE\s+FROM|UPDATE\s+"?suppliers)\b/i.test(executable.join("\n")), false);
  assert.equal(/\bCHECK\b|\bCREATE\s+TYPE\b/i.test(executable.join("\n")), false, "E-CRIT-01: nenhuma categoria fechada");
  assert.equal(bodyStatements().length, 6, "o drill exercita cada prefixo do arquivo real");
  assert.ok(sql.includes('FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT'));
  assert.ok(sql.includes('"is_workshop" BOOLEAN NOT NULL DEFAULT false'));
  assert.ok(sql.includes(`"workshop_specialties" TEXT[] NOT NULL DEFAULT '{}'`));
  // CA-08: a chave chega ao banco nascida bloqueada — INSERT em permissions, NENHUM grão em role_permissions.
  assert.ok(/INSERT INTO permissions \(key, description\)\s+VALUES\s+\('suppliers:workshop'/.test(sql));
  assert.equal(/role_permissions/i.test(executable.join("\n")), false, "suppliers:workshop nasce sem grão por papel");
});

if (!connectionString) {
  test("[CA-02] T-02-drill G2 · drill por prefixo exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("[CA-02] T-02-drill G2: todo prefixo falho reverte; a aplicação preserva o legado e cria os objetos exatos", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_frota_a_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(drillUrl);
    assert.deepEqual(await objectState(db), APPLIED);

    // Desfaz a migração pelo roteiro de rollback do cabeçalho e semeia linhas LEGADAS (antes das colunas novas).
    for (const statement of [
      'DROP INDEX "maintenance_orders_tenant_id_supplier_id_idx"',
      'ALTER TABLE "maintenance_orders" DROP CONSTRAINT "maintenance_orders_tenant_id_supplier_id_fkey"',
      'ALTER TABLE "maintenance_orders" DROP COLUMN "supplier_id"',
      'ALTER TABLE "suppliers" DROP COLUMN "workshop_specialties"',
      'ALTER TABLE "suppliers" DROP COLUMN "is_workshop"',
      "DELETE FROM permissions WHERE key = 'suppliers:workshop'",
    ]) await db.$executeRawUnsafe(statement);
    assert.deepEqual(await objectState(db), EMPTY);
    const tenantId = randomUUID();
    const supplierId = randomUUID();
    const vehicleId = randomUUID();
    const orderId = randomUUID();
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Legado', $2, now())`, tenantId, `legado-${tenantId.slice(0, 8)}`);
    await db.$executeRawUnsafe(`INSERT INTO suppliers (id, tenant_id, name, category, updated_at) VALUES ($1::uuid, $2::uuid, 'Oficina legada', 'oficina mecânica', now())`, supplierId, tenantId);
    await db.$executeRawUnsafe(`INSERT INTO vehicles (id, tenant_id, plate, model, updated_at) VALUES ($1::uuid, $2::uuid, 'LEG1A23', 'Legado', now())`, vehicleId, tenantId);
    await db.$executeRawUnsafe(`INSERT INTO maintenance_orders (id, tenant_id, vehicle_id, type, supplier, description, updated_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'corretiva', 'Oficina legada', 'Legado', now())`, orderId, tenantId, vehicleId);

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM frota_a_prefix_failure_${prefix}`),
      ]));
      assert.deepEqual(await objectState(db), EMPTY, `prefixo ${prefix}`);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await objectState(db), APPLIED);

    // Legado preservado: categoria livre intacta, não vira oficina, sem especialidade; manutenção com texto e sem vínculo.
    const [supplier] = await db.$queryRawUnsafe<Array<{ category: string; is_workshop: boolean; workshop_specialties: string[] }>>(
      `SELECT category, is_workshop, workshop_specialties FROM suppliers WHERE id = $1::uuid`, supplierId);
    assert.deepEqual(supplier, { category: "oficina mecânica", is_workshop: false, workshop_specialties: [] });
    const [order] = await db.$queryRawUnsafe<Array<{ supplier: string; supplier_id: string | null }>>(
      `SELECT supplier, supplier_id FROM maintenance_orders WHERE id = $1::uuid`, orderId);
    assert.deepEqual(order, { supplier: "Oficina legada", supplier_id: null });
  });
}

type ObjectState = {
  readonly isWorkshop: string | null;
  readonly specialties: string | null;
  readonly supplierId: string | null;
  readonly fk: string | null;
  readonly index: string | null;
  readonly permission: string;
};

const EMPTY: ObjectState = { isWorkshop: null, specialties: null, supplierId: null, fk: null, index: null, permission: "0|0" };
const APPLIED: ObjectState = {
  isWorkshop: "boolean|NO|false",
  specialties: "ARRAY|NO|'{}'::text[]",
  supplierId: "uuid|YES|",
  fk: FK_DEF,
  index: INDEX_DEF,
  // 1 linha em permissions e 0 grão em role_permissions (nasce bloqueada).
  permission: "1|0",
};

async function objectState(db: ReturnType<typeof createPrismaClient>): Promise<ObjectState> {
  const [row] = await db.$queryRawUnsafe<Array<ObjectState>>(
    `SELECT
       (SELECT data_type || '|' || is_nullable || '|' || coalesce(column_default, '') FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'suppliers' AND column_name = 'is_workshop') AS "isWorkshop",
       (SELECT data_type || '|' || is_nullable || '|' || coalesce(column_default, '') FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'suppliers' AND column_name = 'workshop_specialties') AS "specialties",
       (SELECT data_type || '|' || is_nullable || '|' || coalesce(column_default, '') FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'maintenance_orders' AND column_name = 'supplier_id') AS "supplierId",
       (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'maintenance_orders_tenant_id_supplier_id_fkey') AS fk,
       (SELECT indexdef FROM pg_indexes WHERE indexname = 'maintenance_orders_tenant_id_supplier_id_idx') AS index,
       (SELECT (SELECT count(*) FROM permissions WHERE key = 'suppliers:workshop')::text || '|' ||
               (SELECT count(*) FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                 WHERE p.key = 'suppliers:workshop')::text) AS permission`,
  );
  return row!;
}

// ══ B-FROTA-COMPRAS fatia (b) — T-10: drill por prefixo das migrações 20261218200000_add_purchase_quote e
// 20261218200100_purchase_approval_entity_types (tabelas da cotação com RLS FORCE; CHECK do tipo da fila durável
// ampliado com purchase_quote e purchase_order). Cada prefixo falho reverte inteiro; a aplicação aceita os tipos novos.

const QUOTE_MIGRATION = "20261218200000_add_purchase_quote";
const ENTITY_MIGRATION = "20261218200100_purchase_approval_entity_types";
const readMigration = (name: string) =>
  readFileSync(path.join(ROOT, "prisma", "migrations", name, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const quoteSql = readMigration(QUOTE_MIGRATION);
const entitySql = readMigration(ENTITY_MIGRATION);
const SHARE_MIGRATION = "20270106100000_add_quote_share_token";
const shareSql = readMigration(SHARE_MIGRATION);
const sharePermissionSql = readMigration("20270106100500_add_purchase_quote_share_permission");

function statementsOf(source: string): string[] {
  return source.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

const OLD_ENTITY_CHECK =
  "CHECK ((entity_type = ANY (ARRAY['work_order'::text, 'checklist_run'::text, 'evidence'::text, 'legacy_archive_export'::text, 'legacy_archive_promotion'::text])))";
const NEW_ENTITY_CHECK =
  "CHECK ((entity_type = ANY (ARRAY['work_order'::text, 'checklist_run'::text, 'evidence'::text, 'legacy_archive_export'::text, 'legacy_archive_promotion'::text, 'purchase_quote'::text, 'purchase_order'::text])))";

test("[CA-05] T-10 G1: as migrações de compras da fatia (b) são transacionais, aditivas e nascem as chaves sem grão", () => {
  for (const source of [quoteSql, entitySql, shareSql]) {
    const executable = source.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
    assert.equal(executable[0]?.trim(), "BEGIN;");
    assert.equal(executable.at(-1)?.trim(), "COMMIT;");
    assert.equal(/\bDROP\s+(?:TABLE|COLUMN)\b|\bRENAME\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|^\s*UPDATE\s/im.test(executable.join("\n")), false, "nada existente é apagado");
    assert.equal(/role_permissions/i.test(executable.join("\n")), false, "nenhum grão por papel");
  }
  assert.ok(entitySql.includes(`CHECK ("entity_type" IN ('work_order', 'checklist_run', 'evidence', 'legacy_archive_export', 'legacy_archive_promotion', 'purchase_quote', 'purchase_order'));`));
  assert.equal(statementsOf(quoteSql).length, 14, "o drill exercita cada prefixo do arquivo real (cotação)");
  assert.equal(statementsOf(entitySql).length, 2, "o drill exercita cada prefixo do arquivo real (tipo da fila)");
  for (const table of ["purchase_quotes", "purchase_quote_items"]) {
    assert.ok(quoteSql.includes(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`), `${table} com RLS FORCE`);
  }
});

if (connectionString) {
  let quoteAdmin: ReturnType<typeof createPrismaClient> | undefined;
  let quoteDb: ReturnType<typeof createPrismaClient> | undefined;
  let quoteDatabase: string | undefined;

  after(async () => {
    await quoteDb?.$disconnect();
    if (quoteAdmin && quoteDatabase) await quoteAdmin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${quoteDatabase}" WITH (FORCE)`);
    await quoteAdmin?.$disconnect();
  });

  test("[CA-05] migrações de compras aplicam, reaplicam e revertem", async () => {
    quoteAdmin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    quoteDatabase = `${base}_frota_b_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(quoteDatabase, /^[a-z0-9_]+$/);
    await quoteAdmin.$executeRawUnsafe(`CREATE DATABASE "${quoteDatabase}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${quoteDatabase}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    const db = (quoteDb = createPrismaClient(drillUrl));
    assert.deepEqual(await quoteState(db), QUOTE_APPLIED_WITH_SHARE);

    const shareApplied = await shareState(db);
    assert.deepEqual(shareApplied, {
      columns: ["share_revoked_at", "share_snapshot", "share_token_expires_at", "share_token_hash", "share_token_used_at"],
      index: "CREATE UNIQUE INDEX purchase_quotes_share_token_hash_key ON public.purchase_quotes USING btree (share_token_hash)",
      policies: ["purchase_quote_share_access_tenant_isolation", "purchase_quotes_share_lookup_select", "purchase_quotes_share_lookup_update"],
      accessRls: true,
    });
    await db.$transaction([
    db.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL),
      db.$executeRaw`DROP TABLE purchase_quote_share_access`,
      db.$executeRaw`DROP POLICY purchase_quotes_share_lookup_select ON purchase_quotes`,
      db.$executeRaw`DROP POLICY purchase_quotes_share_lookup_update ON purchase_quotes`,
      db.$executeRaw`ALTER TABLE purchase_quotes DROP COLUMN share_revoked_at, DROP COLUMN share_snapshot,
        DROP COLUMN share_token_expires_at, DROP COLUMN share_token_hash, DROP COLUMN share_token_used_at`,
      db.$executeRaw`DELETE FROM permissions WHERE key = 'purchase_quotes:share'`,
    ]);

    // Desfaz as duas migrações pelo roteiro de rollback dos cabeçalhos e semeia uma pendência LEGADA.
    for (const statement of [
      'ALTER TABLE "operational_approvals" DROP CONSTRAINT "operational_approvals_entity_type_check"',
      `ALTER TABLE "operational_approvals" ADD CONSTRAINT "operational_approvals_entity_type_check" CHECK ("entity_type" IN ('work_order', 'checklist_run', 'evidence', 'legacy_archive_export', 'legacy_archive_promotion'))`,
      'DROP TABLE "purchase_quote_items"',
      'DROP TABLE "purchase_quotes"',
      "DELETE FROM permissions WHERE key IN ('purchase_quotes:read', 'purchase_quotes:create', 'purchase_quotes:approve')",
    ]) await db.$executeRawUnsafe(statement);
    assert.deepEqual(await quoteState(db), QUOTE_EMPTY);
    const tenantId = randomUUID();
    const userId = randomUUID();
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Legado', $2, now())`, tenantId, `legado-b-${tenantId.slice(0, 8)}`);
    await db.$executeRawUnsafe(`INSERT INTO users (id, tenant_id, name, email, updated_at) VALUES ($1::uuid, $2::uuid, 'Usuário', $3, now())`, userId, tenantId, `legado-${userId}@example.invalid`);
    const approval = (entityType: string) =>
      db.$executeRawUnsafe(
        `INSERT INTO operational_approvals (tenant_id, entity_type, entity_id, requested_by_user_id, pending_reason) VALUES ($1::uuid, $2, $3, $4::uuid, 'Drill')`,
        tenantId, entityType, randomUUID(), userId,
      );
    await approval("evidence");
    // Antes da migração do tipo, a fila durável recusa os tipos de compra (23514).
    await assert.rejects(() => approval("purchase_order"), /operational_approvals_entity_type_check/);

    for (const [name, statements] of [[QUOTE_MIGRATION, statementsOf(quoteSql)], [ENTITY_MIGRATION, statementsOf(entitySql)]] as const) {
      const before = await quoteState(db);
      for (let prefix = 1; prefix <= statements.length; prefix += 1) {
        await assert.rejects(db.$transaction([
          ...statements.slice(0, prefix).map((statement) => db.$executeRawUnsafe(statement)),
          db.$executeRawUnsafe(`SELECT * FROM frota_b_prefix_failure_${prefix}`),
        ]));
        assert.deepEqual(await quoteState(db), before, `${name} prefixo ${prefix}`);
      }
      await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));
    }
    assert.deepEqual(await quoteState(db), QUOTE_APPLIED);

    const shareBefore = await shareState(db);
    assert.deepEqual(shareBefore, { columns: [], index: null, policies: [], accessRls: null });
    const shareStatements = statementsOf(shareSql);
    assert.equal(shareStatements.length, 9);
    for (let prefix = 1; prefix <= shareStatements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...shareStatements.slice(0, prefix).map((statement) => db.$executeRawUnsafe(statement)),
        db.$executeRaw`SELECT * FROM frota_share_prefix_failure`,
      ]), /frota_share_prefix_failure/);
      assert.deepEqual(await shareState(db), shareBefore, `${SHARE_MIGRATION} prefixo ${prefix}`);
    }
    await db.$transaction(shareStatements.map((statement) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await shareState(db), shareApplied);
    const sharePermissionStatements = statementsOf(sharePermissionSql);
    await db.$transaction(sharePermissionStatements.map((statement) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await quoteState(db), QUOTE_APPLIED_WITH_SHARE);

    // Aplicada: a fila aceita cotação e pedido; tipo desconhecido segue recusado; o legado ficou intacto.
    await approval("purchase_quote");
    await approval("purchase_order");
    await assert.rejects(() => approval("purchase_invoice"), /operational_approvals_entity_type_check/);
    const [counts] = await db.$queryRawUnsafe<Array<{ legacy: number; purchase: number }>>(
      `SELECT count(*) FILTER (WHERE entity_type = 'evidence')::int AS legacy,
              count(*) FILTER (WHERE entity_type IN ('purchase_quote', 'purchase_order'))::int AS purchase
         FROM operational_approvals WHERE tenant_id = $1::uuid`, tenantId);
    assert.deepEqual(counts, { legacy: 1, purchase: 2 });

    // Reaplicar a chave do catálogo é idempotente (ON CONFLICT DO NOTHING).
    const insertKeys = statementsOf(quoteSql).find((statement) => statement.startsWith("INSERT INTO permissions"));
    assert.ok(insertKeys);
    await db.$executeRawUnsafe(insertKeys);
    await db.$transaction(sharePermissionStatements.map((statement) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await quoteState(db), QUOTE_APPLIED_WITH_SHARE);
  });
}

async function shareState(db: ReturnType<typeof createPrismaClient>) {
  const [state] = await db.$queryRaw<Array<{
    columns: string[];
    index: string | null;
    policies: string[];
    accessRls: boolean | null;
  }>>`
    SELECT
      ARRAY(SELECT column_name::text FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'purchase_quotes'
          AND starts_with(column_name, 'share_') ORDER BY column_name) AS columns,
      (SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
        AND indexname = 'purchase_quotes_share_token_hash_key') AS "index",
      ARRAY(SELECT policyname::text FROM pg_policies WHERE schemaname = 'public'
        AND (tablename = 'purchase_quote_share_access'
          OR (tablename = 'purchase_quotes' AND starts_with(policyname, 'purchase_quotes_share_')))
        ORDER BY policyname) AS policies,
      (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
        WHERE oid = to_regclass('public.purchase_quote_share_access')) AS "accessRls"`;
  return state;
}

type QuoteState = {
  readonly entityCheck: string | null;
  readonly tables: string;
  readonly policies: string;
  readonly permissions: readonly string[];
  readonly roleGrants: number;
};

const QUOTE_EMPTY: QuoteState = { entityCheck: OLD_ENTITY_CHECK, tables: "", policies: "", permissions: [], roleGrants: 0 };
const QUOTE_APPLIED: QuoteState = {
  entityCheck: NEW_ENTITY_CHECK,
  tables: "purchase_quote_items:t:t,purchase_quotes:t:t",
  policies: "purchase_quote_items_tenant_isolation,purchase_quotes_tenant_isolation",
  permissions: ["purchase_quotes:approve", "purchase_quotes:create", "purchase_quotes:read"],
  roleGrants: 0,
};

const QUOTE_APPLIED_WITH_SHARE: QuoteState = {
  ...QUOTE_APPLIED,
  permissions: [...QUOTE_APPLIED.permissions, "purchase_quotes:share"],
  policies: [
    "purchase_quote_items_tenant_isolation",
    "purchase_quotes_share_lookup_select",
    "purchase_quotes_share_lookup_update",
    "purchase_quotes_tenant_isolation",
  ].join(","),
};

async function quoteState(db: ReturnType<typeof createPrismaClient>): Promise<QuoteState> {
  const [row] = await db.$queryRawUnsafe<Array<QuoteState>>(
    `SELECT
       (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'operational_approvals_entity_type_check') AS "entityCheck",
       (SELECT coalesce(string_agg(relname || ':' || (CASE WHEN relrowsecurity THEN 't' ELSE 'f' END) || ':' || (CASE WHEN relforcerowsecurity THEN 't' ELSE 'f' END), ',' ORDER BY relname), '')
          FROM pg_class WHERE relkind = 'r' AND relname IN ('purchase_quotes', 'purchase_quote_items')) AS tables,
       (SELECT coalesce(string_agg(policyname, ',' ORDER BY policyname), '') FROM pg_policies WHERE tablename IN ('purchase_quotes', 'purchase_quote_items')) AS policies,
       ARRAY(SELECT key FROM permissions WHERE starts_with(key, 'purchase_quotes:') ORDER BY key) AS permissions,
       (SELECT count(*)::int FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
         WHERE starts_with(p.key, 'purchase_quotes:')) AS "roleGrants"`,
  );
  return row!;
}

// ══ Fatia (c1) — T-10c: duas migrações nominais, sem vencimento nem rota de recebimento ══
const ORDER_MIGRATION = "20261221210000_add_purchase_order";
const ORDER_GRANT_MIGRATION = "20261221210100_grant_purchase_order_permissions";
const orderSql = readMigration(ORDER_MIGRATION);
const orderGrantSql = readMigration(ORDER_GRANT_MIGRATION);

test("[CA-05] migrações 20261221210000 e 20261221210100 aplicam por prefixo, reaplicam e revertem", () => {
  for (const source of [orderSql, orderGrantSql]) {
    const executable = source.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
    assert.equal(executable[0]?.trim(), "BEGIN;");
    assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  }
  assert.equal(/due_?date|dueDate|vencimento|payment_term|prazo/i.test(orderSql), false, "c1 não decide vencimento");
  assert.ok(orderSql.includes('CREATE UNIQUE INDEX "purchase_order_receipts_idempotency_key"'));
  for (const table of ["purchase_orders", "purchase_order_items", "purchase_order_receipts", "purchase_order_receipt_items"]) {
    assert.ok(orderSql.includes(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`), `${table} com RLS FORCE`);
  }
  const grantPairs = orderGrantSql.slice(orderGrantSql.indexOf("AND (r.key, p.key) IN ("));
  const pairs = [...grantPairs.matchAll(/\('([^']+)', '([^']+)'\)/g)].map((match) => `${match[1]}→${match[2]}`);
  assert.deepEqual(pairs, [
    "operator→purchase_orders:update", "manager→purchase_orders:update",
    "inventory→purchase_orders:receive", "manager→purchase_orders:receive",
    "finance→purchase_orders:approve", "tenant_admin→purchase_orders:approve",
  ]);
});

if (connectionString) {
  let c1Admin: ReturnType<typeof createPrismaClient> | undefined;
  let c1Db: ReturnType<typeof createPrismaClient> | undefined;
  let c1Database: string | undefined;
  after(async () => {
    await c1Db?.$disconnect();
    if (c1Admin && c1Database) await c1Admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${c1Database}" WITH (FORCE)`);
    await c1Admin?.$disconnect();
  });
  test("[CA-05] T-10c objetos de c1 têm RLS FORCE, índice UNIQUE e seis grants exatos", async () => {
    c1Admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    c1Database = `${base}_frota_c1_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(c1Database, /^[a-z0-9_]+$/);
    await c1Admin.$executeRawUnsafe(`CREATE DATABASE "${c1Database}" TEMPLATE template0`);
    const target = new URL(connectionString); target.pathname = `/${c1Database}`; const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    const deploy = () => execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    deploy(); deploy();
    c1Db = createPrismaClient(drillUrl);
    for (const role of ["operator", "manager", "inventory", "finance", "tenant_admin"]) {
      await ensureSharedGlobalRole(c1Db, { key: role, name: role, scope: "tenant" });
    }
    for (const statement of statementsOf(orderGrantSql)) await c1Db.$executeRawUnsafe(statement);
    const [state] = await c1Db.$queryRawUnsafe<Array<{ indexdef: string; tables: string; grants: string }>>(
      `SELECT
         (SELECT indexdef FROM pg_indexes WHERE indexname = 'purchase_order_receipts_idempotency_key') AS indexdef,
         (SELECT string_agg(relname || ':' || relforcerowsecurity::text, ',' ORDER BY relname) FROM pg_class WHERE relname IN ('purchase_orders','purchase_order_items','purchase_order_receipts','purchase_order_receipt_items')) AS tables,
         (SELECT string_agg(r.key || '→' || p.key, ',' ORDER BY r.key, p.key) FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE p.key IN ('purchase_orders:update','purchase_orders:receive','purchase_orders:approve')) AS grants`,
    );
    assert.equal(state?.indexdef, "CREATE UNIQUE INDEX purchase_order_receipts_idempotency_key ON public.purchase_order_receipts USING btree (tenant_id, purchase_order_id, client_action_id)");
    assert.equal(state?.tables, "purchase_order_items:true,purchase_order_receipt_items:true,purchase_order_receipts:true,purchase_orders:true");
    assert.equal(state?.grants, "finance→purchase_orders:approve,inventory→purchase_orders:receive,manager→purchase_orders:receive,manager→purchase_orders:update,operator→purchase_orders:update,tenant_admin→purchase_orders:approve");
  });
}
