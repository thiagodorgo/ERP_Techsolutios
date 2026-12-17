import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// B-LEG-M10-03 (T-03A-DB07) — drill da migração 20261216120000_tow_intake_action_receipts, o recibo durável
// da pré-entrada. O drill monta UM banco temporário, aplica a migração, assere os objetos EXATOS (PK tripla,
// índice, trigger, função, CHECKs, FKs, RLS ENABLE+FORCE e a política por organização), desce a tabela (ROLLBACK)
// e sobe de novo pelo corpo; por fim prova que dois atores reutilizam o MESMO client_action_id sem colidir e que
// o replay pelo MESMO ator é idempotente (ON CONFLICT sobre a PK tripla não grava linha nova).

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261216120000_tow_intake_action_receipts";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const TABELA = "tow_intake_action_receipts";

if (!connectionString) {
  test("B-LEG-M10-03 T-03A-DB07 exige DATABASE_URL e CREATE DATABASE", { skip: "PostgreSQL indisponível." });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;
  let url = "";
  const sql = () => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
  const prismaCli = () => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  // O corpo tem UMA função com corpo delimitado por $towintakeimmutable$ e um RAISE ...; interno: a partição
  // ingênua por ";\n" quebraria a função no meio. Aqui o terminador de instrução só conta FORA do corpo, e o
  // `;` que fecha o delimitador (`$towintakeimmutable$;`) fecha a instrução inteira sem tocar no RAISE interno.
  function bodyStatements(): string[] {
    const lines = sql().replace(/\r\n/g, "\n").split("\n");
    const statements: string[] = [];
    let current = "";
    let inDollar = false;

    for (const raw of lines) {
      const stripped = raw.trim();

      if (!inDollar && (stripped === "" || stripped.startsWith("--"))) continue;

      current += `${raw}\n`;
      let terminated = false;

      if (!inDollar) {
        if (/AS\s+\$\w+\$$/.test(stripped)) {
          inDollar = true;
        } else if (/;\s*$/.test(stripped)) {
          terminated = true;
        }
      } else if (/^\$\w+\$;?\s*$/.test(stripped)) {
        inDollar = false;
        terminated = true;
      }

      if (terminated) {
        statements.push(current.replace(/;\s*$/, "").trim());
        current = "";
      }
    }

    return statements.filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
  }

  async function applyBody(): Promise<void> {
    await db.$transaction(bodyStatements().map((statement) => db.$executeRawUnsafe(statement)));
  }

  async function applied(): Promise<number> {
    const rows = await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name=$1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    ) as Array<{ n: number }>;
    return rows[0]?.n ?? 0;
  }

  async function tableExists(): Promise<boolean> {
    const rows = await db.$queryRawUnsafe(
      `SELECT to_regclass('public.' || $1) IS NOT NULL AS exists`, TABELA,
    ) as Array<{ exists: boolean }>;
    return Boolean(rows[0]?.exists);
  }

  async function pkDef(): Promise<string> {
    const rows = await db.$queryRawUnsafe(
      `SELECT pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = $1 AND c.conname = $2 AND c.contype = 'p'`,
      TABELA, "tow_intake_action_receipts_pkey",
    ) as Array<{ def: string }>;
    return rows[0]?.def ?? "";
  }

  async function indexDef(): Promise<string> {
    const rows = await db.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2`,
      TABELA, "tow_intake_action_receipts_tenant_id_idx",
    ) as Array<{ indexdef: string }>;
    return rows[0]?.indexdef ?? "";
  }

  async function triggerDef(): Promise<string> {
    const rows = await db.$queryRawUnsafe(
      `SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgname = $1 AND NOT tgisinternal`,
      "tow_intake_action_receipts_immutable",
    ) as Array<{ def: string }>;
    return rows[0]?.def ?? "";
  }

  async function functionDef(): Promise<string> {
    const rows = await db.$queryRawUnsafe(
      `SELECT pg_get_functiondef('tow_intake_action_receipts_immutable()'::regprocedure) AS def`,
    ) as Array<{ def: string }>;
    return rows[0]?.def ?? "";
  }

  async function checks(): Promise<Array<{ conname: string }>> {
    return db.$queryRawUnsafe(
      `SELECT conname FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = $1 AND c.contype = 'c' ORDER BY conname`,
      TABELA,
    ) as Promise<Array<{ conname: string }>>;
  }

  async function fks(): Promise<Array<{ conname: string }>> {
    return db.$queryRawUnsafe(
      `SELECT conname FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = $1 AND c.contype = 'f' ORDER BY conname`,
      TABELA,
    ) as Promise<Array<{ conname: string }>>;
  }

  async function rlsFlags(): Promise<{ relrowsecurity: boolean; relforcerowsecurity: boolean }> {
    const rows = await db.$queryRawUnsafe(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, TABELA,
    ) as Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>;
    return rows[0];
  }

  async function policies(): Promise<Array<{ policyname: string; cmd: string; qual: string; with_check: string }>> {
    return db.$queryRawUnsafe(
      `SELECT policyname, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`,
      TABELA,
    ) as Promise<Array<{ policyname: string; cmd: string; qual: string; with_check: string }>>;
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("B-LEG-M10-03 T-03A-DB07: migração do recibo cria os objetos exatos e é sobível após rollback", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    createdDatabase = `${base}_drill_tow_intake_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(createdDatabase, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${createdDatabase}" TEMPLATE template0`);
    const target = new URL(connectionString!); target.pathname = `/${createdDatabase}`; url = target.toString();
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    db = createPrismaClient(url);

    assert.equal(await applied(), 1, "a migração do recibo consta em _prisma_migrations com finished_at");
    assert.equal(await tableExists(), true, "a tabela existe");

    // PK tripla, índice, trigger, função, CHECKs e FKs exatos (nomes e conteúdo).
    assert.equal(await pkDef(), "PRIMARY KEY (tenant_id, actor_user_id, client_action_id)", "PK tripla exata");
    assert.equal(
      await indexDef(),
      `CREATE INDEX tow_intake_action_receipts_tenant_id_idx ON public.tow_intake_action_receipts USING btree (tenant_id)`,
      "índice por organização exato",
    );
    assert.match(await triggerDef(), /BEFORE DELETE OR UPDATE/, "trigger BEFORE UPDATE OR DELETE");
    assert.match(await functionDef(), /tow_intake_action_receipts is append-only/, "função do trigger grava a mensagem append-only");
    assert.match(await functionDef(), /restrict_violation/, "função do trigger usa ERRCODE restrict_violation");
    assert.deepEqual(
      (await checks()).map((row) => row.conname),
      [
        "tow_intake_action_receipts_client_action_id_chk",
        "tow_intake_action_receipts_payload_hash_chk",
        "tow_intake_action_receipts_source_chk",
      ],
      "os três CHECKs de coerência existem",
    );
    assert.deepEqual(
      (await fks()).map((row) => row.conname),
      ["tow_intake_action_receipts_tenant_id_actor_user_id_fkey", "tow_intake_action_receipts_tenant_id_fkey"],
      "as duas FKs (organização e ator) existem",
    );

    // RLS ENABLE + FORCE e a política por organização (USING e WITH CHECK na mesma expressão predial).
    assert.deepEqual(await rlsFlags(), { relrowsecurity: true, relforcerowsecurity: true }, "RLS ENABLE + FORCE");
    const politicas = await policies();
    assert.equal(politicas.length, 1, "uma política por organização");
    assert.equal(politicas[0].policyname, "tow_intake_action_receipts_tenant_isolation", "nome da política");
    assert.equal(politicas[0].cmd, "ALL", "política vale para leitura e escrita");
    assert.match(politicas[0].qual, /app\.current_tenant_id/, "USING usa o contexto de organização");
    assert.match(politicas[0].with_check, /app\.current_tenant_id/, "WITH CHECK usa o contexto de organização");

    // ROLLBACK → re-up pelo corpo: a tabela desce e sobe idêntica (PK, trigger e política de volta).
    await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "tow_intake_action_receipts"`);
    assert.equal(await tableExists(), false, "o ROLLBACK declarado derruba a tabela");
    await applyBody();
    assert.equal(await tableExists(), true, "o corpo sobe a tabela de novo");
    assert.equal(await pkDef(), "PRIMARY KEY (tenant_id, actor_user_id, client_action_id)", "PK tripla restaurada");
    assert.match(await triggerDef(), /BEFORE DELETE OR UPDATE/, "trigger restaurado");
    assert.equal((await policies()).length, 1, "política restaurada");

    // Dois atores, o MESMO client_action_id: dois recibos distintos (a PK inclui o ator) — sem colisão.
    const tenant = await db.tenant.create({ data: { name: "Recibo Drill", slug: `recibo-drill-${randomUUID().slice(0, 8)}` } });
    const userA = await db.user.create({ data: { tenant_id: tenant.id, name: "Ator A (fixture)", email: `ator-a-${randomUUID()}@example.com`, status: "active" } });
    const userB = await db.user.create({ data: { tenant_id: tenant.id, name: "Ator B (fixture)", email: `ator-b-${randomUUID()}@example.com`, status: "active" } });
    const HASH_A = "a".repeat(64);
    const HASH_B = "b".repeat(64);
    const ACAO = "acao-reusada-entre-atores";

    await db.towIntakeActionReceipt.create({ data: { tenant_id: tenant.id, actor_user_id: userA.id, client_action_id: ACAO, payload_hash: HASH_A, source: "mobile_sync" } });
    await db.towIntakeActionReceipt.create({ data: { tenant_id: tenant.id, actor_user_id: userB.id, client_action_id: ACAO, payload_hash: HASH_B, source: "mobile_sync" } });
    assert.equal(await db.towIntakeActionReceipt.count({ where: { tenant_id: tenant.id } }), 2, "dois atores reutilizam o mesmo client_action_id sem colidir");

    const triplaA = { tenant_id: tenant.id, actor_user_id: userA.id, client_action_id: ACAO };
    const triplaB = { tenant_id: tenant.id, actor_user_id: userB.id, client_action_id: ACAO };
    assert.equal((await db.towIntakeActionReceipt.findUnique({ where: { tenant_id_actor_user_id_client_action_id: triplaA } }))?.payload_hash, HASH_A);
    assert.equal((await db.towIntakeActionReceipt.findUnique({ where: { tenant_id_actor_user_id_client_action_id: triplaB } }))?.payload_hash, HASH_B);

    // Replay pelo MESMO ator + chave: ON CONFLICT sobre a PK tripla não grava linha nova.
    const repetido = await db.$queryRawUnsafe(
      `INSERT INTO "tow_intake_action_receipts" ("tenant_id", "actor_user_id", "client_action_id", "payload_hash", "source")
       VALUES ($1::uuid, $2::uuid, $3, $4, 'mobile_sync')
       ON CONFLICT ("tenant_id", "actor_user_id", "client_action_id") DO NOTHING
       RETURNING 1 AS inserted`,
      tenant.id, userA.id, ACAO, HASH_A,
    ) as Array<{ inserted: number }>;
    assert.equal(repetido.length, 0, "replay do mesmo ator não grava linha nova");
    assert.equal(await db.towIntakeActionReceipt.count({ where: { tenant_id: tenant.id } }), 2, "a contagem continua 2");

    // O CHECK de payload_hash (sha256 hex) rejeita hash fora do padrão — fail-closed na gravação.
    await assert.rejects(
      db.towIntakeActionReceipt.create({
        data: { tenant_id: tenant.id, actor_user_id: userA.id, client_action_id: "hash-invalido", payload_hash: "not-hex", source: "mobile_sync" },
      }),
      (error: unknown) =>
        /violates check constraint "tow_intake_action_receipts_payload_hash_chk"/.test(
          String((error as { message?: string })?.message ?? ""),
        ),
      "payload_hash fora do padrão sha256 hex viola o CHECK",
    );
  });
}