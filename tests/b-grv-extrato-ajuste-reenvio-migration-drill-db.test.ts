import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-GRV-EXTRATO-AJUSTE-REENVIO (T-05) — drill por prefixo da migração 20261222230000_professional_statement_action_key,
// em base própria e COM ajustes repetidos já gravados: aplica sem falhar, não apaga nem muda dinheiro, e volta.
//
// A postura: a trava e a marcação (os comandos que leem e escrevem linhas) rodam com `SET LOCAL ROLE` para um papel
// NOSUPERUSER NOBYPASSRLS, dentro da MESMA transação do arquivo real. É o que exige a troca de organização a cada volta do
// laço: sem ela esse papel vê zero linhas e o índice falha. A criação do índice, que só o dono da tabela pode fazer, volta ao
// dono da base. Assim o drill não escreve em catálogo de papéis (`tests/db-catalog-write-guard.test.ts`).

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261222230000_professional_statement_action_key";
const INDEX = "professional_statement_entries_action_installment_active_key";
const INDEX_DEF =
  `CREATE UNIQUE INDEX ${INDEX} ON public.professional_statement_entries USING btree ` +
  "(tenant_id, client_action_id, installment_number) WHERE ((client_action_id IS NOT NULL) AND (deleted_at IS NULL))";
const parsed = splitStatements(readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8"));
const body = parsed.slice(1, -1).map((statement) => statement.text);

test("T-05 G1: a migração é uma transação só, espera a trava por tempo limitado e não apaga nada", () => {
  assert.deepEqual(
    parsed.map((statement) => statement.code.split(" ").slice(0, 2).join(" ")),
    ["BEGIN", "SET LOCAL", "LOCK TABLE", "DO $?$", "CREATE UNIQUE", "COMMIT"],
  );
  assert.equal(/\b(?:DELETE\s+FROM|TRUNCATE|DROP|INSERT\s+INTO|ALTER\s+TABLE)\b/i.test(parsed.map((statement) => statement.text).join("\n")), false);
  assert.equal(body[0], "SET LOCAL lock_timeout = '10s'");
});

if (!connectionString) {
  test("T-05 drill exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let role: EphemeralRole | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-05 drill: com repetidos a migração aplica, preserva o dinheiro e volta", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_extrato_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    const deploy = () =>
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: drillUrl },
        stdio: "pipe",
        timeout: 900_000,
      });
    deploy();
    const client = (db = createPrismaClient(drillUrl));
    assert.equal(await indexDefinition(client), INDEX_DEF);

    // Volta para antes da migração e semeia o passado: ajustes repetidos, em duas organizações.
    await client.$executeRawUnsafe(`DROP INDEX "${INDEX}"`);
    role = await createEphemeralRole(client, drillUrl);
    const roleName = role.roleName;
    const posture = await client.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, roleName);
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const forced = await client.$queryRawUnsafe(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE relname = 'professional_statement_entries'`,
    );
    assert.deepEqual(forced, [{ rls: true, force: true }]);

    const { expected, tenants } = await seedRepeated(client);
    const before = await rows(client);
    assert.equal(before.length, 16, "parcelas semeadas");

    for (let prefix = 1; prefix <= body.length; prefix += 1) {
      await assert.rejects(applyBody(client, roleName, prefix, `SELECT * FROM extrato_prefix_failure_${prefix}`), /extrato_prefix_failure_/);
      assert.deepEqual(await rows(client), before, `prefixo ${prefix}: nada mudou`);
      assert.equal(await indexDefinition(client), null, `prefixo ${prefix}: sem índice`);
    }

    await applyBody(client, roleName, body.length);
    assertApplied(await rows(client), before, expected);
    assert.equal(await indexDefinition(client), INDEX_DEF);

    // Volta: some o índice e cada grupo retoma a chave que tinha, linha a linha.
    await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`DROP INDEX "${INDEX}"`);
      await tx.$executeRawUnsafe(`SET LOCAL ROLE "${roleName}"`);
      for (const tenantId of tenants) {
        await tx.$queryRawUnsafe(`SELECT set_config('app.current_tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(
          `UPDATE professional_statement_entries
              SET client_action_id = left(client_action_id, length(client_action_id) - length(':repetido:' || group_id::text))
            WHERE tenant_id = $1::uuid AND right(client_action_id, length(':repetido:' || group_id::text)) = ':repetido:' || group_id::text`,
          tenantId,
        );
      }
    });
    assert.deepEqual(await rows(client), before, "a volta devolve o estado de antes");
    assert.equal(await indexDefinition(client), null);

    // O arquivo inteiro, pelo comando de produção, sobre os mesmos repetidos.
    await client.$executeRawUnsafe(`DELETE FROM _prisma_migrations WHERE migration_name = $1`, MIGRATION);
    deploy();
    assertApplied(await rows(client), before, expected);
    assert.equal(await indexDefinition(client), INDEX_DEF);
  });
}

type Row = { readonly id: string; readonly groupId: string; readonly key: string | null; readonly rest: string };

/** Toda parcela, com a chave separada do RESTO da linha (valor, vencimento, situação, `updated_at`, exclusão...). */
async function rows(db: ReturnType<typeof createPrismaClient>): Promise<Row[]> {
  return db.$queryRawUnsafe<Row[]>(
    `SELECT id::text AS id, group_id::text AS "groupId", client_action_id AS key, (to_jsonb(e) - 'client_action_id')::text AS rest
       FROM professional_statement_entries e ORDER BY id`,
  );
}

function assertApplied(now: readonly Row[], before: readonly Row[], expected: ReadonlyMap<string, string | null>): void {
  assert.deepEqual(
    now.map(({ id, rest }) => ({ id, rest })),
    before.map(({ id, rest }) => ({ id, rest })),
    "nenhuma parcela sumiu e nada além da chave mudou",
  );
  assert.deepEqual(
    now.map(({ groupId, key }) => [groupId, key]),
    now.map(({ groupId }) => [groupId, expected.get(groupId)]),
    "o mais antigo fica com a chave; os outros ganham o sufixo do próprio grupo",
  );
}

async function indexDefinition(db: ReturnType<typeof createPrismaClient>): Promise<string | null> {
  const found = await db.$queryRawUnsafe<Array<{ indexdef: string }>>(`SELECT indexdef FROM pg_indexes WHERE indexname = $1`, INDEX);
  return found[0]?.indexdef ?? null;
}

async function applyBody(db: ReturnType<typeof createPrismaClient>, roleName: string, count: number, failure?: string): Promise<void> {
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE "${roleName}"`);
      for (const statement of body.slice(0, count)) {
        if (/^CREATE (?:UNIQUE )?INDEX/.test(statement)) await tx.$executeRawUnsafe("RESET ROLE");
        await tx.$executeRawUnsafe(statement);
      }
      if (failure) await tx.$executeRawUnsafe(failure);
    },
    { timeout: 60_000 },
  );
}

async function seedRepeated(db: ReturnType<typeof createPrismaClient>): Promise<{ expected: Map<string, string | null>; tenants: string[] }> {
  const expected = new Map<string, string | null>();
  const organization = async () => {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const profileId = randomUUID();
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Drill', $2, now())`, tenantId, `drill-${tenantId.slice(0, 8)}`);
    await db.$executeRawUnsafe(
      `INSERT INTO users (id, tenant_id, name, email, updated_at) VALUES ($1::uuid, $2::uuid, 'Drill', $3, now())`,
      userId,
      tenantId,
      `drill-${userId}@example.invalid`,
    );
    await db.$executeRawUnsafe(
      `INSERT INTO operator_profiles (id, tenant_id, user_id, updated_at) VALUES ($1::uuid, $2::uuid, $3::uuid, now())`,
      profileId,
      tenantId,
      userId,
    );
    return { tenantId, profileId };
  };
  const group = async (
    org: { tenantId: string; profileId: string },
    key: string | null,
    installments: number,
    createdAt: string,
    options: { readonly repeated?: boolean; readonly deleted?: boolean; readonly id?: string } = {},
  ) => {
    const groupId = options.id ?? randomUUID();
    for (let number = 1; number <= installments; number += 1) {
      await db.$executeRawUnsafe(
        `INSERT INTO professional_statement_entries
           (tenant_id, operator_profile_id, group_id, entry_type, direction, amount, installment_number, installment_total, due_date, competencia,
            source_type, client_action_id, created_at, updated_at, deleted_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'adjustment', 'debit', 33.33, $4::int, $5::int, '2027-01-10T03:00:00Z', '2027-01', 'manual', $6,
                 $7::timestamptz, $7::timestamptz, $8::timestamptz)`,
        org.tenantId,
        org.profileId,
        groupId,
        number,
        installments,
        key,
        createdAt,
        options.deleted ? createdAt : null,
      );
    }
    expected.set(groupId, options.repeated ? `${key}:repetido:${groupId}` : key);
  };

  const first = await organization();
  // Três ajustes com a mesma chave e quantidades de parcela diferentes: fica com ela o mais antigo (o de 3 parcelas).
  await group(first, "repetida", 1, "2026-12-01T12:05:00Z", { repeated: true });
  await group(first, "repetida", 3, "2026-12-01T12:00:00Z");
  await group(first, "repetida", 2, "2026-12-01T12:09:00Z", { repeated: true });
  await group(first, "repetida", 1, "2026-11-30T12:00:00Z", { deleted: true });
  await group(first, "sozinha", 1, "2026-12-01T12:00:00Z");
  await group(first, null, 1, "2026-12-01T12:00:00Z");
  await group(first, null, 1, "2026-12-01T12:00:00Z");
  const second = await organization();
  // A chave da outra organização não é repetição; e no empate de horário vale o menor grupo.
  await group(second, "repetida", 2, "2026-12-02T12:00:00Z");
  await group(second, "empate", 2, "2026-12-02T12:00:00Z", { id: "bbbbbbbb-0000-4000-8000-000000000002", repeated: true });
  await group(second, "empate", 2, "2026-12-02T12:00:00Z", { id: "aaaaaaaa-0000-4000-8000-000000000001" });
  return { expected, tenants: [first.tenantId, second.tenantId] };
}
