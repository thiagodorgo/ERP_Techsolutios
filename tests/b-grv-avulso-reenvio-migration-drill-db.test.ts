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

// B-GRV-AVULSO-REENVIO (T-09) — drill por prefixo da migração 20261223140001_financial_entries_avulso_action_key, em base
// PRÓPRIA e com avulsos repetidos já gravados: aplica sem falhar, não apaga nem muda dinheiro, e volta. Base própria porque o
// drill tira o índice: na base compartilhada, as suítes que rodam ao mesmo tempo ficariam sem a trava.
//
// A postura (molde: `b-grv-extrato-ajuste-reenvio-migration-drill-db.test.ts`): a trava e a marcação rodam com
// `SET LOCAL ROLE` para um papel NOSUPERUSER NOBYPASSRLS, dentro da MESMA transação do arquivo real. É o que exige a troca de
// organização a cada volta do laço: sem ela esse papel vê zero linhas e o índice falha (M-12). A criação do índice, que só o
// dono da tabela pode fazer, volta ao dono da base.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261223140001_financial_entries_avulso_action_key";
const INDEX = "financial_entries_avulso_client_action_active_key";
const INDEX_DEF =
  `CREATE UNIQUE INDEX ${INDEX} ON public.financial_entries USING btree (tenant_id, client_action_id) ` +
  "WHERE ((title_id IS NULL) AND (client_action_id IS NOT NULL) AND (deleted_at IS NULL))";
const parsed = splitStatements(readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8"));
const body = parsed.slice(1, -1).map((statement) => statement.text);

test("T-09 G1: a migração é uma transação só, espera a trava por tempo limitado e não apaga nada", () => {
  assert.deepEqual(
    parsed.map((statement) => statement.code.split(" ").slice(0, 2).join(" ")),
    ["BEGIN", "SET LOCAL", "LOCK TABLE", "DO $?$", "CREATE UNIQUE", "COMMIT"],
  );
  assert.equal(/\b(?:DELETE\s+FROM|TRUNCATE|DROP|INSERT\s+INTO|ALTER\s+TABLE)\b/i.test(parsed.map((statement) => statement.text).join("\n")), false);
  assert.equal(body[0], "SET LOCAL lock_timeout = '10s'");
});

if (!connectionString) {
  test("T-09 drill exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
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

  test("T-09 drill: com repetidos reais a migração aplica, preserva o dinheiro e volta", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_avulso_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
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

    // Volta para antes da migração e semeia o passado: avulsos repetidos, em duas organizações.
    await client.$executeRawUnsafe(`DROP INDEX "${INDEX}"`);
    role = await createEphemeralRole(client, drillUrl);
    const roleName = role.roleName;
    const posture = await client.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, roleName);
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const forced = await client.$queryRawUnsafe(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE relname = 'financial_entries'`,
    );
    assert.deepEqual(forced, [{ rls: true, force: true }]);

    const { expected, tenants } = await seedRepeated(client);
    const before = await rows(client);
    assert.equal(before.length, expected.size, "lançamentos semeados");

    for (let prefix = 1; prefix <= body.length; prefix += 1) {
      await assert.rejects(applyBody(client, roleName, prefix, `SELECT * FROM avulso_prefix_failure_${prefix}`), /avulso_prefix_failure_/);
      assert.deepEqual(await rows(client), before, `prefixo ${prefix}: nada mudou`);
      assert.equal(await indexDefinition(client), null, `prefixo ${prefix}: sem índice`);
    }

    await applyBody(client, roleName, body.length);
    assertApplied(await rows(client), before, expected);
    assert.equal(await indexDefinition(client), INDEX_DEF);

    // Volta: some o índice e cada cópia retoma a chave que tinha. Chave que já trazia o texto do sufixo não é cortada.
    await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`DROP INDEX "${INDEX}"`);
      await tx.$executeRawUnsafe(`SET LOCAL ROLE "${roleName}"`);
      for (const tenantId of tenants) {
        await tx.$queryRawUnsafe(`SELECT set_config('app.current_tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(
          `UPDATE financial_entries
              SET client_action_id = left(client_action_id, length(client_action_id) - length(':repetido:' || id::text))
            WHERE tenant_id = $1::uuid AND right(client_action_id, length(':repetido:' || id::text)) = ':repetido:' || id::text`,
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

type Row = { readonly id: string; readonly key: string | null; readonly rest: string };

/** Todo lançamento, com a chave separada do RESTO da linha (valor, conta, data, situação, `updated_at`, exclusão...). */
async function rows(db: ReturnType<typeof createPrismaClient>): Promise<Row[]> {
  return db.$queryRawUnsafe<Row[]>(
    `SELECT id::text AS id, client_action_id AS key, (to_jsonb(e) - 'client_action_id')::text AS rest FROM financial_entries e ORDER BY id`,
  );
}

function assertApplied(now: readonly Row[], before: readonly Row[], expected: ReadonlyMap<string, string | null>): void {
  assert.deepEqual(
    now.map(({ id, rest }) => ({ id, rest })),
    before.map(({ id, rest }) => ({ id, rest })),
    "nenhum lançamento sumiu e nada além da chave mudou",
  );
  assert.deepEqual(
    now.map(({ id, key }) => [id, key]),
    now.map(({ id }) => [id, expected.get(id)]),
    "o mais antigo fica com a chave; as cópias ganham o sufixo com o próprio id",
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
    const accountId = randomUUID();
    const titleId = randomUUID();
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Drill', $2, now())`, tenantId, `drill-${tenantId.slice(0, 8)}`);
    await db.$executeRawUnsafe(`INSERT INTO financial_accounts (id, tenant_id, name, kind, updated_at) VALUES ($1::uuid, $2::uuid, 'Caixa', 'cash', now())`, accountId, tenantId);
    await db.$executeRawUnsafe(
      `INSERT INTO financial_titles (id, tenant_id, direction, party_type, party_name, amount, due_date, competencia, updated_at)
       VALUES ($1::uuid, $2::uuid, 'receivable', 'customer', 'Cliente', 60.00, now(), '2026-12', now())`,
      titleId,
      tenantId,
    );
    return { tenantId, accountId, titleId };
  };
  const entry = async (
    org: { tenantId: string; accountId: string; titleId: string },
    key: string | null,
    amount: string,
    createdAt: string,
    options: { readonly repeated?: boolean; readonly deleted?: boolean; readonly titled?: boolean; readonly id?: string } = {},
  ) => {
    const id = options.id ?? randomUUID();
    await db.$executeRawUnsafe(
      `INSERT INTO financial_entries
         (id, tenant_id, account_id, title_id, direction, amount, payment_method, occurred_at, competencia, client_action_id, created_at, updated_at, deleted_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'in', $5::numeric, 'pix', $6::timestamptz, '2026-12', $7, $6::timestamptz, $6::timestamptz, $8::timestamptz)`,
      id,
      org.tenantId,
      org.accountId,
      options.titled ? org.titleId : null,
      amount,
      createdAt,
      key,
      options.deleted ? createdAt : null,
    );
    expected.set(id, options.repeated ? `${key}:repetido:${id}` : key);
  };

  const first = await organization();
  // Três avulsos ativos com a mesma chave e valores diferentes: fica com ela o mais antigo.
  await entry(first, "repetida", "20.00", "2026-12-01T12:05:00Z", { repeated: true });
  await entry(first, "repetida", "10.00", "2026-12-01T12:00:00Z");
  await entry(first, "repetida", "30.00", "2026-12-01T12:09:00Z", { repeated: true });
  await entry(first, "repetida", "40.00", "2026-11-30T12:00:00Z", { deleted: true });
  await entry(first, "repetida", "60.00", "2026-11-30T12:00:00Z", { titled: true });
  await entry(first, "sozinha", "5.00", "2026-12-01T12:00:00Z");
  await entry(first, `antiga:repetido:${randomUUID()}`, "5.00", "2026-12-01T12:00:00Z");
  await entry(first, null, "5.00", "2026-12-01T12:00:00Z");
  await entry(first, null, "5.00", "2026-12-01T12:00:00Z");
  const second = await organization();
  // A chave da outra organização não é repetição; e no empate de horário vale o menor id.
  await entry(second, "repetida", "10.00", "2026-12-02T12:00:00Z");
  await entry(second, "empate", "2.00", "2026-12-02T12:00:00Z", { id: "bbbbbbbb-0000-4000-8000-000000000002", repeated: true });
  await entry(second, "empate", "1.00", "2026-12-02T12:00:00Z", { id: "aaaaaaaa-0000-4000-8000-000000000001" });
  return { expected, tenants: [first.tenantId, second.tenantId] };
}
