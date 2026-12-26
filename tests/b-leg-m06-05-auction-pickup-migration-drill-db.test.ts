// B-LEG-M06-05a — drill da migração 20261222093000_auction_pickup, em base própria criada e destruída pelo teste.
// T-A16 catálogo por nome e definição integral (constraints, índices, policies FORCE RLS, triggers) · T-A17 aplica,
// desfaz pelo rodapé de rollback do próprio arquivo, reaplica e confere o mesmo catálogo · T-A18 o par AUCTION_PICKUP /
// AUCTION_WINNER no CHECK de process_exits · T-A38 (parte sem ordem judicial) uma raiz, uma sucessora, motivo sem só
// espaços e vínculos de processo — com os nomes exatos das constraints. Molde: tests/b-leg-m06-04-migration-drill-db.test.ts.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = "20261222093000_auction_pickup";
const sql = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8");
const connectionString = process.env.DATABASE_URL;
const TABLES = ["auction_pickup_authorizations", "auction_pickup_authorization_revocations", "auction_pickups", "process_exits"] as const;

if (!connectionString) {
  test("b-leg-m06-05-auction-pickup-migration-drill-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar o drill." });
} else {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  type Client = ReturnType<typeof createPrismaClient>;

  // O rodapé de rollback mora no cabeçalho comentado do próprio arquivo (fonte única: o drill executa o que está escrito).
  function rollbackSql(source: string): string {
    const lines = source.split("\n");
    const start = lines.findIndex((line) => line.startsWith("-- Rollback"));
    assert.ok(start >= 0, "a migração declara o rollback");
    const body: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith("--   ")) break;
      body.push(line.slice(5));
    }
    return body.join("\n");
  }

  async function catalog(db: Client): Promise<Record<string, string[]>> {
    const list = TABLES.map((table) => `'${table}'`).join(",");
    const constraints = await db.$queryRawUnsafe<Array<{ v: string }>>(
      `SELECT c.conrelid::regclass::text || ' ' || c.conname || ' ' || pg_get_constraintdef(c.oid) AS v FROM pg_constraint c
       WHERE c.conrelid::regclass::text IN (${list}) ORDER BY 1`);
    const indexes = await db.$queryRawUnsafe<Array<{ v: string }>>(
      `SELECT indexname || ' ' || indexdef AS v FROM pg_indexes WHERE schemaname = 'public' AND tablename IN (${list}) ORDER BY 1`);
    const policies = await db.$queryRawUnsafe<Array<{ v: string }>>(
      `SELECT tablename || ' ' || policyname || ' ' || coalesce(qual, '') || ' | ' || coalesce(with_check, '') AS v FROM pg_policies
       WHERE schemaname = 'public' AND tablename IN (${list}) ORDER BY 1`);
    const triggers = await db.$queryRawUnsafe<Array<{ v: string }>>(
      `SELECT pg_get_triggerdef(t.oid) AS v FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgrelid::regclass::text IN (${list}) ORDER BY 1`);
    const rls = await db.$queryRawUnsafe<Array<{ v: string }>>(
      `SELECT relname || ' ' || relrowsecurity::text || ' ' || relforcerowsecurity::text AS v FROM pg_class WHERE relname IN (${list}) ORDER BY 1`);
    return { constraints: constraints.map((r) => r.v), indexes: indexes.map((r) => r.v), policies: policies.map((r) => r.v), triggers: triggers.map((r) => r.v), rls: rls.map((r) => r.v) };
  }

  async function expectSqlState(work: Promise<unknown>, state: string, name: string, label: string): Promise<void> {
    let message = "";
    try {
      await work;
    } catch (error) {
      message = String((error as { message?: string }).message ?? error) + " " + JSON.stringify(error);
    }
    assert.ok(message.length > 0, `${label}: deveria falhar`);
    assert.ok(message.includes(name), `${label}: esperava ${state} em ${name}; veio: ${message.slice(0, 300)}`);
  }

  test("T-A16 / T-A17 / T-A18 / T-A38 — drill da migração 20261222093000_auction_pickup", async () => {
    const databaseName = `m0605a_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const admin = createPrismaClient(connectionString);
    let db: Client | undefined;
    try {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      const deploy = () => execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
      deploy();
      db = createPrismaClient(target.toString());

      // ── T-A16: catálogo por nome e definição integral ───────────────────────────────────────────────
      const first = await catalog(db);
      const indexNames = first.indexes.map((v) => v.split(" ")[0]);
      for (const name of [
        "auction_auth_one_root", "auction_auth_one_successor", "auction_pickups_tenant_process_key", "auction_pickups_tenant_process_exit_key",
        "auction_pickup_authorization_revocations_revoked_key", "auction_pickup_authorization_revocations_replacement_key",
      ]) assert.ok(indexNames.includes(name), `índice ${name}`);
      assert.ok(first.indexes.some((v) => v.startsWith("auction_auth_one_root ") && v.includes("UNIQUE") && v.includes("WHERE (supersedes_id IS NULL)")), "raiz única: índice parcial WHERE supersedes_id IS NULL");
      assert.ok(first.indexes.some((v) => v.startsWith("auction_auth_one_successor ") && v.includes("UNIQUE") && v.includes("(tenant_id, supersedes_id) WHERE (supersedes_id IS NOT NULL)")), "uma sucessora por versão");
      assert.ok(first.indexes.some((v) => v.startsWith("auction_pickups_tenant_process_key ") && v.includes("UNIQUE") && v.includes("(tenant_id, process_id)")), "uma retirada por processo");
      assert.ok(first.constraints.some((v) => v.includes("process_exits_auction_pickup_pair_ck") && v.includes("'AUCTION_PICKUP'") && v.includes("'AUCTION_WINNER'")), "CHECK do par em process_exits");
      assert.ok(first.constraints.some((v) => v.includes("auction_pickup_authorization_revocations_reason_ck CHECK ((length(btrim(reason)) > 0))")), "motivo sem só espaços");
      for (const fk of ["auction_pickup_authorizations_supersedes_fkey", "auction_pickup_authorization_revocations_pair_fkey", "auction_pickups_authorization_fkey", "auction_pickups_process_exit_fkey"]) {
        assert.ok(first.constraints.some((v) => v.includes(` ${fk} FOREIGN KEY (tenant_id`)), `FK tenant-first ${fk}`);
      }
      for (const table of TABLES.slice(0, 3)) {
        assert.ok(first.rls.includes(`${table} true true`), `${table}: ENABLE + FORCE RLS`);
        assert.ok(first.policies.some((v) => v.startsWith(`${table} ${table}_tenant_isolation (tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid) | (tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)`)), `${table}: policy de isolamento USING + WITH CHECK`);
      }
      for (const trigger of ["auction_pickup_authorizations_block_mutation", "auction_pickup_authorization_revocations_block_mutation", "auction_pickups_block_mutation"]) {
        assert.ok(first.triggers.some((v) => v.startsWith(`CREATE TRIGGER ${trigger} BEFORE DELETE OR UPDATE ON public.`) && v.includes("FOR EACH ROW")), `trigger ${trigger}`);
      }
      const permission = await db.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM permissions WHERE key = 'auction:pickup_authorization_revoke'`);
      assert.equal(permission.length, 1, "a chave nasce uma vez");
      const grants = await db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM role_permissions WHERE permission_id = $1::uuid`, permission[0]!.id);
      assert.equal(grants[0]!.n, 0, "zero role_permissions (T-A28 no catálogo do banco)");

      // ── Fixture mínima para os predicados (superusuário na base do drill) ───────────────────────────
      const [tenant] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants (name, slug) VALUES ('Drill Retirada', $1) RETURNING id`, `drill-retirada-${randomUUID()}`);
      const tenantId = tenant!.id;
      const [user] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador', $2, 'active') RETURNING id`, tenantId, `op-${randomUUID()}@drill.invalid`);
      const userId = user!.id;
      const [profile] = await db.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '["FRONT"]'::jsonb) RETURNING id`, tenantId);
      const newProcess = async () => (await db!.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head)
         VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Placa adulterada', 'AUCTION_CLOSED', now() - interval '90 day', 0) RETURNING id`, tenantId, profile!.id))[0]!.id;
      const processA = await newProcess();
      const processB = await newProcess();
      const [party] = await db.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence, is_active) VALUES ($1::uuid, 'PERSON', 'Pessoa Drill', 'CPF', '00000000191', 'CONFIRMED', true) RETURNING id`, tenantId);
      const roleOn = async (processId: string) => (await db!.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source) VALUES ($1::uuid, $2::uuid, $3::uuid, 'AUCTION_WINNER', '{}'::jsonb, 'AUCTION_PICKUP') RETURNING id`, tenantId, processId, party!.id))[0]!.id;
      const roleA = await roleOn(processA);
      const roleB = await roleOn(processB);
      const authorize = (processId: string, roleId: string, supersedes: string | null) => db!.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO auction_pickup_authorizations (tenant_id, process_id, sold_round, winner_party_id, winner_role_id, collector_party_id, collector_role_id,
           transport_snapshot, party_snapshot, restriction_alerts_snapshot, supersedes_id, authorized_at, authorized_by, term_template_version)
         VALUES ($1::uuid, $2::uuid, 1, $3::uuid, $4::uuid, $3::uuid, $4::uuid, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, $5::uuid, now(), $6::uuid, 'auction-pickup-v1') RETURNING id`,
        tenantId, processId, party!.id, roleId, supersedes, userId);

      // ── T-A38: uma raiz, uma sucessora, vínculo de processo, motivo ─────────────────────────────────
      const rootA = (await authorize(processA, roleA, null))[0]!.id;
      await expectSqlState(authorize(processA, roleA, null), "23505", "auction_auth_one_root", "segunda raiz");
      const v2 = (await authorize(processA, roleA, rootA))[0]!.id;
      await expectSqlState(authorize(processA, roleA, rootA), "23505", "auction_auth_one_successor", "bifurcação");
      await expectSqlState(authorize(processB, roleB, v2), "23503", "auction_pickup_authorizations_supersedes_fkey", "sucessora de outro processo");
      const revoke = (revoked: string, replacement: string, reason: string, processId = processA) => db!.$executeRawUnsafe(
        `INSERT INTO auction_pickup_authorization_revocations (tenant_id, process_id, revoked_authorization_id, replacement_authorization_id, reason, revoked_by, revoked_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::uuid, now())`, tenantId, processId, revoked, replacement, reason, userId);
      await expectSqlState(revoke(rootA, v2, "   "), "23514", "auction_pickup_authorization_revocations_reason_ck", "motivo só espaços");
      const rootB = (await authorize(processB, roleB, null))[0]!.id;
      await expectSqlState(revoke(rootB, v2, "Motivo"), "23503", "auction_pickup_authorization_revocations", "revogação que liga versões de processos distintos");
      await expectSqlState(revoke(v2, rootA, "Motivo invertido"), "23503", "auction_pickup_authorization_revocations_pair_fkey", "par revogada/sucessora fora da cadeia");
      assert.equal(await revoke(rootA, v2, "Correção válida"), 1, "revogação coerente grava");

      // ── T-A18: CHECK do par em process_exits ────────────────────────────────────────────────────────
      const exit = (kind: string, destination: string, processId = processA) => db!.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO process_exits (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, created_by)
         VALUES ($1::uuid, $2::uuid, $3, $4, 'Destino', now(), now(), $5::uuid) RETURNING id`, tenantId, processId, kind, destination, userId);
      await expectSqlState(exit("AUCTION_PICKUP", "OTHER"), "23514", "process_exits_auction_pickup_pair_ck", "AUCTION_PICKUP sem AUCTION_WINNER");
      await expectSqlState(exit("OTHER_DESTINATION", "AUCTION_WINNER"), "23514", "process_exits_auction_pickup_pair_ck", "AUCTION_WINNER sem AUCTION_PICKUP");
      await expectSqlState(exit("JUDICIAL", "AUCTION_WINNER"), "23514", "process_exits_auction_pickup_pair_ck", "JUDICIAL com AUCTION_WINNER");
      const exitId = (await exit("AUCTION_PICKUP", "AUCTION_WINNER"))[0]!.id;
      assert.ok(exitId, "o par certo grava");
      await db.$executeRawUnsafe(
        `INSERT INTO auction_pickups (tenant_id, process_id, authorization_id, process_exit_id, picked_up_by_party_id, picked_up_at, recorded_by, term_template_version)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, now(), $6::uuid, 'auction-pickup-v1')`, tenantId, processA, v2, exitId, party!.id, userId);
      const exit2 = (await exit("AUCTION_PICKUP", "AUCTION_WINNER", processB))[0]!.id; // process_exits já é 1 por processo
      await expectSqlState(db.$executeRawUnsafe(
        `INSERT INTO auction_pickups (tenant_id, process_id, authorization_id, process_exit_id, picked_up_by_party_id, picked_up_at, recorded_by, term_template_version)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, now(), $6::uuid, 'auction-pickup-v1')`, tenantId, processA, v2, exit2, party!.id, userId), "23505", "auction_pickups_tenant_process_key", "segunda retirada do processo");
      for (const table of ["auction_pickup_authorizations", "auction_pickup_authorization_revocations", "auction_pickups"]) {
        await expectSqlState(db.$executeRawUnsafe(`UPDATE "${table}" SET created_at = created_at WHERE tenant_id = $1::uuid`, tenantId), "23001", "append-only", `${table} UPDATE`);
      }

      // ── T-A17: desfaz pelo rodapé de rollback, confere o estado anterior e reaplica ─────────────────
      await db.$executeRawUnsafe(`DELETE FROM process_exits WHERE kind = 'AUCTION_PICKUP'`).catch(() => undefined);
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe(`DELETE FROM auction_pickups`);
        await tx.$executeRawUnsafe(`DELETE FROM auction_pickup_authorization_revocations`);
        await tx.$executeRawUnsafe(`DELETE FROM auction_pickup_authorizations`);
        await tx.$executeRawUnsafe(`DELETE FROM process_exits WHERE kind = 'AUCTION_PICKUP'`);
      });
      // A 20261229113000 (exceção do gestor no leilão) aponta para a autorização de retirada: sai antes dela.
      await db.$executeRawUnsafe(`BEGIN;\n${rollbackSql(readFileSync("prisma/migrations/20261229113000_auction_same_person_exceptions/migration.sql", "utf8"))}\nCOMMIT;`);
      await db.$executeRawUnsafe(`BEGIN;\n${rollbackSql(sql)}\nCOMMIT;`);
      const tablesAfterDown = await db.$queryRawUnsafe<Array<{ t: string }>>(
        `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'auction_pickup%'`);
      assert.equal(tablesAfterDown.length, 0, "as três tabelas somem");
      const functionsAfterDown = await db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'auction_pickup%'`);
      assert.equal(functionsAfterDown[0]!.n, 0, "as funções de trigger somem");
      const kindAfterDown = await db.$queryRawUnsafe<Array<{ v: string }>>(
        `SELECT pg_get_constraintdef(oid) AS v FROM pg_constraint WHERE conname IN ('process_exits_kind_ck', 'process_exits_destination_type_ck', 'process_exits_auction_pickup_pair_ck') ORDER BY conname`);
      assert.equal(kindAfterDown.length, 2, "o CHECK do par some");
      assert.ok(kindAfterDown.every((row) => !row.v.includes("AUCTION_PICKUP") && !row.v.includes("AUCTION_WINNER")), "process_exits volta ao predicado anterior");
      const permissionAfterDown = await db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM permissions WHERE key = 'auction:pickup_authorization_revoke'`);
      assert.equal(permissionAfterDown[0]!.n, 0, "a chave some");
      await db.$executeRawUnsafe(`DELETE FROM _prisma_migrations WHERE migration_name = '${migration}'`);
      await db.$disconnect();
      db = undefined;
      deploy();
      db = createPrismaClient(target.toString());
      assert.deepEqual(await catalog(db), first, "reaplicada, o catálogo é idêntico ao da primeira aplicação");
    } finally {
      await db?.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.$disconnect();
    }
  });
}
