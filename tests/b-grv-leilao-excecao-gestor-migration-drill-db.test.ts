// F4.16: o ensaio usa banco descartável, não o banco da aplicação.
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
const connectionString = process.env.DATABASE_URL;
const migration = "20261229113000_auction_same_person_exceptions";
const source = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8");
function rollbackStatements(sql: string): string[] {
  const lines = sql.split("\n");
  const start = lines.findIndex((line) => line.startsWith("-- Rollback"));
  assert.ok(start >= 0, "rollback deve estar no cabeçalho da migração");
  const commands: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--   ")) break;
    commands.push(line.slice(5));
  }
  assert.equal(commands.length, 2, "o rollback declara tabela e função");
  return commands;
}

if (!connectionString) {
  test("drill F4 exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar o ensaio." });
} else {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  test("excecao do gestor: ensaio da migracao", async () => {
    const name = `f4_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const target = new URL(connectionString);
    target.pathname = `/${name}`;
    const admin = createPrismaClient(connectionString);
    let db: ReturnType<typeof createPrismaClient> | undefined;
    try {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
      const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      const deploy = () => execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000 });
      deploy();
      db = createPrismaClient(target.toString());
      const catalog = async () => ({
        indexes: await db!.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'auction_same_person_exceptions' ORDER BY indexname`),
        constraints: await db!.$queryRawUnsafe<Array<{ name: string; definition: string }>>(`SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'auction_same_person_exceptions'::regclass ORDER BY conname`),
        policies: await db!.$queryRawUnsafe<Array<{ policyname: string; qual: string; with_check: string }>>(`SELECT policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'auction_same_person_exceptions' ORDER BY policyname`),
        rls: await db!.$queryRawUnsafe<Array<{ enabled: boolean; forced: boolean }>>(`SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class WHERE oid = 'auction_same_person_exceptions'::regclass`),
        triggers: await db!.$queryRawUnsafe<Array<{ name: string; definition: string }>>(`SELECT tgname AS name, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid = 'auction_same_person_exceptions'::regclass AND NOT tgisinternal ORDER BY tgname`),
      });
      const before = await catalog();
      assert.deepEqual(before.rls, [{ enabled: true, forced: true }]);
      const normalize = (value: string) => value.replaceAll('"', "").replace(/\s+/g, " ").trim();
      const indexes = Object.fromEntries(before.indexes.map(({ indexname, indexdef }) => [indexname, normalize(indexdef)]));
      assert.equal(indexes.auction_same_person_exceptions_act_key,
        "CREATE UNIQUE INDEX auction_same_person_exceptions_act_key ON public.auction_same_person_exceptions USING btree (tenant_id, process_id, sold_round, act) WHERE (act <> 'PICKUP_AUTHORIZATION_REPLACEMENT'::text)");
      assert.equal(indexes.auction_same_person_exceptions_authorization_key,
        "CREATE UNIQUE INDEX auction_same_person_exceptions_authorization_key ON public.auction_same_person_exceptions USING btree (tenant_id, authorization_id) WHERE (act = 'PICKUP_AUTHORIZATION_REPLACEMENT'::text)");
      const constraints = Object.fromEntries(before.constraints.map(({ name, definition }) => [name, normalize(definition)]));
      assert.equal(constraints.auction_same_person_exceptions_act_ck,
        "CHECK ((act = ANY (ARRAY['PAYMENT_CONFIRMATION'::text, 'PICKUP_AUTHORIZATION'::text, 'PICKUP'::text, 'PICKUP_AUTHORIZATION_REPLACEMENT'::text])))");
      assert.equal(constraints.auction_same_person_exceptions_authorization_ck,
        "CHECK (((act = 'PICKUP_AUTHORIZATION_REPLACEMENT'::text) = (authorization_id IS NOT NULL)))");
      assert.equal(before.policies.length, 1);
      assert.equal(before.policies[0]!.policyname, "auction_same_person_exceptions_tenant_isolation");
      assert.equal(before.triggers[0]?.name, "auction_same_person_exceptions_block_mutation");

      const [tenant] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO tenants (name, slug) VALUES ('Drill', $1) RETURNING id`, `f4-${randomUUID()}`);
      const [user] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador', $2, 'active') RETURNING id`, tenant!.id, `${randomUUID()}@f4.invalid`);
      const [profile] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '["FRONT"]'::jsonb) RETURNING id`, tenant!.id);
      const [auctionProcess] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head) VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem identificação', 'AUCTION_CLOSED', now(), 0) RETURNING id`, tenant!.id, profile!.id);
      const [party] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence, is_active) VALUES ($1::uuid, 'PERSON', 'Pessoa', 'CPF', '00000000191', 'CONFIRMED', true) RETURNING id`, tenant!.id);
      const [role] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO process_party_roles (tenant_id, process_id, party_id, role, snapshot, source) VALUES ($1::uuid, $2::uuid, $3::uuid, 'AUCTION_WINNER', '{}'::jsonb, 'AUCTION_PICKUP') RETURNING id`, tenant!.id, auctionProcess!.id, party!.id);
      const authorize = (previous: string | null) => db!.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO auction_pickup_authorizations (tenant_id, process_id, sold_round, winner_party_id, winner_role_id, collector_party_id, collector_role_id, transport_snapshot, party_snapshot, restriction_alerts_snapshot, supersedes_id, authorized_at, authorized_by, term_template_version) VALUES ($1::uuid, $2::uuid, 1, $3::uuid, $4::uuid, $3::uuid, $4::uuid, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, $5::uuid, now(), $6::uuid, 'auction-pickup-v1') RETURNING id`, tenant!.id, auctionProcess!.id, party!.id, role!.id, previous, user!.id);
      const a = (await authorize(null))[0]!.id;
      const b = (await authorize(a))[0]!.id;
      const c = (await authorize(b))[0]!.id;
      const insert = (act: string, authorizationId: string | null, reason = "Motivo válido") => db!.$executeRawUnsafe(`INSERT INTO auction_same_person_exceptions (tenant_id, process_id, sold_round, act, reason, actor_id, authorization_id, occurred_at) VALUES ($1::uuid, $2::uuid, 1, $3, $4, $5::uuid, $6::uuid, now())`, tenant!.id, auctionProcess!.id, act, reason, user!.id, authorizationId);
      const rejected = async (work: Promise<unknown>, constraint: string) => {
        await assert.rejects(work, (error: unknown) => String(error).includes(constraint), constraint);
      };
      assert.equal(await insert("PICKUP_AUTHORIZATION", null), 1);
      await rejected(insert("PICKUP_AUTHORIZATION", null), "auction_same_person_exceptions_act_key");
      await rejected(insert("PICKUP_AUTHORIZATION_REPLACEMENT", null), "auction_same_person_exceptions_authorization_ck");
      await rejected(insert("PICKUP", b), "auction_same_person_exceptions_authorization_ck");
      await rejected(insert("UNKNOWN", null), "auction_same_person_exceptions_act_ck");
      await rejected(insert("PICKUP", null, "  "), "auction_same_person_exceptions_reason_ck");
      assert.equal(await insert("PICKUP_AUTHORIZATION_REPLACEMENT", b), 1);
      assert.equal(await insert("PICKUP_AUTHORIZATION_REPLACEMENT", c), 1);
      await rejected(insert("PICKUP_AUTHORIZATION_REPLACEMENT", b), "auction_same_person_exceptions_authorization_key");
      await rejected(db.$executeRawUnsafe(`UPDATE auction_same_person_exceptions SET reason = 'Outro motivo'`), "append-only");
      await rejected(db.$executeRawUnsafe(`DELETE FROM auction_same_person_exceptions`), "append-only");
      for (const statement of rollbackStatements(source)) await db.$executeRawUnsafe(statement);
      await db.$executeRawUnsafe(`DELETE FROM _prisma_migrations WHERE migration_name = '${migration}'`);
      await db.$disconnect();
      db = undefined;
      deploy();
      db = createPrismaClient(target.toString());
      assert.deepEqual(await catalog(), before);
    } finally {
      await db?.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.$disconnect();
    }
  });
}
