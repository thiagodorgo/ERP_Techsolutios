import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-01a (T-A8a) — drill da migração de chaves do app do guincho em BASE PRÓPRIA. Molde:
// tests/leg-m04-02a-permission-keys-migration-drill-db.test.ts (deriva `<base>_drill_<aleatório>` com
// TEMPLATE template0, roda `prisma migrate deploy` REAL num processo filho, aplica o corpo e o runbook de
// descida do próprio arquivo e derruba a base no teardown).
//
// O que se prova, por execução:
//   · o deploy aplica a migração e as 4 chaves nascem exatamente 1 vez cada;
//   · nenhum papel global FORA da lista dos 5 recebe alguma das chaves — na base só-migrada os 18 papéis
//     globais existentes são todos `legacy_*`, então este é o lado negativo real do item 046/D-DONO-1611;
//   · os 5 papéis do plano recebem as 4 (criados como o provisionamento os cria, `tenant_id IS NULL`);
//   · reaplicar o corpo dentro de uma transação abortada não insere linha nenhuma (idempotência);
//   · o runbook de descida do cabeçalho remove exatamente as 4 chaves e os vínculos delas, e nada mais.
//
// A regra que mora no banco (transação explícita, `ON CONFLICT … DO NOTHING`) é provada pelo PREDICADO:
// a atomicidade e a idempotência são medidas por contagens antes/depois dentro da mesma transação, não por
// inspeção de texto. O texto é conferido na parte estática (BEGIN/COMMIT/sentenças aditivas).
// -----------------------------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261206130100_m10_01a_mobile_tow_access";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");

const CHAVE_CANAL = "mobile:tow:access";
const CHAVES = [
  CHAVE_CANAL,
  "screen:mobile.workOrders",
  "screen:mobile.towExecution",
  "screen:mobile.towInspection",
] as const;
const PAPEIS_QUE_RECEBEM = [
  "super_admin",
  "platform_admin",
  "tenant_admin",
  "field_technician",
  "technician",
] as const;
const MARCA_DO_ROLLBACK = "rollback-proposital-do-drill-m10-01a";

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

function rollbackStatements(): string[] {
  const lines = migrationSql().split("\n");
  const start = lines.findIndex((line) => /^-- ROLLBACK/.test(line));

  assert.ok(start >= 0, "a migração traz o runbook `-- ROLLBACK` no cabeçalho");

  const body: string[] = [];

  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--")) break;
    body.push(line.replace(/^--\s?/, ""));
  }

  return body
    .join("\n")
    .split(/;\s*\n?/)
    .map((statement) => statement.trim())
    .filter(Boolean);
}

test("T-A8a (estático): a migração é atômica, aditiva e nomeia as 4 chaves e os 5 papéis do catálogo", () => {
  const sql = migrationSql();

  assert.match(sql, /^BEGIN;/m, "transação explícita (D-MIGRACAO-COM-TRANSACAO-EXPLICITA)");
  assert.match(sql, /^COMMIT;/m, "transação explícita (D-MIGRACAO-COM-TRANSACAO-EXPLICITA)");
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);

  const statements = sql
    .replace(/^--.*$/gm, "")
    .split(/;\s*\n/)
    .map((statement) => statement.trim())
    .filter(Boolean);

  assert.ok(statements.length >= 4, `sentenças executáveis: ${statements.length}`);
  for (const statement of statements) {
    assert.match(statement, /^(BEGIN|COMMIT|INSERT)\b/i, `sentença não aditiva: ${statement.slice(0, 60)}`);
  }

  for (const chave of CHAVES) {
    const papeisNoCatalogo = Object.entries(ROLE_PERMISSIONS)
      .filter(([, permissoes]) => (permissoes as readonly string[]).includes(chave))
      .map(([papel]) => papel)
      .sort();

    assert.deepEqual(papeisNoCatalogo, [...PAPEIS_QUE_RECEBEM].sort(), `${chave} divergiu do catálogo runtime`);
    assert.ok(sql.includes(`'${chave}'`), `a migração nomeia ${chave} fora de comentário`);
  }

  for (const papel of PAPEIS_QUE_RECEBEM) {
    assert.ok(sql.includes(`'${papel}'`), `a migração nomeia o papel ${papel}`);
  }
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-A8a (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";

  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  async function contagens(cliente: any) {
    const rows = (await cliente.$queryRawUnsafe(
      `SELECT
         (SELECT count(*) FROM permissions)::int AS permissoes,
         (SELECT count(*) FROM permissions WHERE key <> ALL($1::text[]))::int AS outras_chaves,
         (SELECT count(*) FROM role_permissions)::int AS vinculos,
         (SELECT count(*) FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
           WHERE p.key <> ALL($1::text[]))::int AS outros_vinculos,
         (SELECT count(*) FROM roles)::int AS papeis`,
      [...CHAVES],
    )) as Array<Record<string, number>>;

    return rows[0];
  }

  async function chavesExistentes(cliente: any): Promise<number> {
    const rows = (await cliente.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM permissions WHERE key = ANY($1::text[])`,
      [...CHAVES],
    )) as Array<{ n: number }>;

    return rows[0]?.n ?? 0;
  }

  async function vinculosPorPapel(cliente: any): Promise<Record<string, string[]>> {
    const rows = (await cliente.$queryRawUnsafe(
      `SELECT r.key AS papel, p.key AS permissao
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
        WHERE p.key = ANY($1::text[]) AND r.tenant_id IS NULL
        ORDER BY 1, 2`,
      [...CHAVES],
    )) as Array<{ papel: string; permissao: string }>;
    const out: Record<string, string[]> = {};

    for (const row of rows) (out[row.papel] ??= []).push(row.permissao);

    return out;
  }

  async function emTransacaoAbortada<T>(cliente: any, run: (tx: any) => Promise<T>): Promise<T> {
    let resultado: T | undefined;
    let capturado: unknown;

    try {
      await cliente.$transaction(async (tx: any) => {
        resultado = await run(tx);
        throw new Error(MARCA_DO_ROLLBACK);
      });
    } catch (error) {
      capturado = error;
    }

    assert.equal(
      (capturado as Error | undefined)?.message,
      MARCA_DO_ROLLBACK,
      "a medição do drill roda dentro de BEGIN … ROLLBACK de verdade",
    );

    return resultado as T;
  }

  test("T-A8a (a): deploy real em base própria → as 4 chaves existem 1 vez e nenhum papel de fora recebe", async () => {
    const [{ createPrismaClient }] = await Promise.all([import("../src/database/pg-connection.js")]);

    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);

    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    createdDatabase = name;

    const target = new URL(connectionString!);

    target.pathname = `/${name}`;
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
    });
    db = createPrismaClient(target.toString());

    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;

    assert.equal(applied[0]?.n, 1, "o deploy aplicou a migração desta fatia");
    assert.equal(await chavesExistentes(db), CHAVES.length, "as 4 chaves existem depois do deploy");

    const duplicadas = (await db.$queryRawUnsafe(
      `SELECT key, count(*)::int AS n FROM permissions WHERE key = ANY($1::text[]) GROUP BY key HAVING count(*) <> 1`,
      [...CHAVES],
    )) as Array<{ key: string }>;

    assert.deepEqual(duplicadas, [], "cada chave existe exatamente 1 vez");

    // Lado NEGATIVO na base só-migrada: os papéis globais que já existem (todos `legacy_*` nesta base)
    // não recebem nenhuma das 4 chaves — o app é só do guincheiro.
    const globais = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM roles WHERE tenant_id IS NULL`,
    )) as Array<{ n: number }>;

    assert.ok(globais[0].n > 0, "a base migrada tem papéis globais (senão o lado negativo seria vazio)");
    assert.deepEqual(
      await vinculosPorPapel(db),
      {},
      "nenhum papel global da base só-migrada recebeu as chaves do app",
    );
  });

  test("T-A8a (b): os 5 papéis do plano recebem as 4 chaves, e só eles", async () => {
    assert.ok(db, "depende do (a)");

    for (const papel of PAPEIS_QUE_RECEBEM) {
      await db.$executeRawUnsafe(
        `INSERT INTO roles (key, name, scope) SELECT $1, $1, $2
           WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.key = $1 AND r.tenant_id IS NULL)`,
        papel,
        papel === "platform_admin" || papel === "super_admin" ? "platform" : "tenant",
      );
    }

    await db.$transaction(bodyStatements().map((statement: string) => db.$executeRawUnsafe(statement)));

    const vinculos = await vinculosPorPapel(db);

    assert.deepEqual(Object.keys(vinculos).sort(), [...PAPEIS_QUE_RECEBEM].sort(), "conjunto de papéis vinculados");
    for (const papel of PAPEIS_QUE_RECEBEM) {
      assert.deepEqual([...vinculos[papel]].sort(), [...CHAVES].sort(), `vínculos de ${papel}`);
    }
  });

  test("T-A8a (c): reaplicar o corpo dentro de BEGIN … ROLLBACK não insere linha nenhuma", async () => {
    assert.ok(db, "depende do (b)");

    const medido = await emTransacaoAbortada(db, async (tx: any) => {
      const antes = await contagens(tx);

      await tx.$executeRawUnsafe(bodyStatements()[0]);
      await tx.$executeRawUnsafe(bodyStatements()[1]);
      await tx.$executeRawUnsafe(bodyStatements()[0]);
      await tx.$executeRawUnsafe(bodyStatements()[1]);

      return { antes, depois: await contagens(tx) };
    });

    assert.deepEqual(medido.depois, medido.antes, "a 2ª aplicação do corpo não muda contagem nenhuma");
    const fora = await contagens(db);

    assert.deepEqual(fora, medido.antes, "o rollback devolveu o estado medido antes");
  });

  test("T-A8a (d): o runbook de descida remove exatamente as 4 chaves e os vínculos delas, e nada mais", async () => {
    assert.ok(db, "depende do (b)");
    const statements = rollbackStatements();

    assert.ok(statements.length >= 2, `o runbook tem a descida escrita: ${JSON.stringify(statements)}`);

    const medido = await emTransacaoAbortada(db, async (tx: any) => {
      const antes = await contagens(tx);

      for (const statement of statements) await tx.$executeRawUnsafe(statement);

      return {
        antes,
        depois: await contagens(tx),
        chaves: await chavesExistentes(tx),
        vinculos: await vinculosPorPapel(tx),
      };
    });

    const vinculosAntes = PAPEIS_QUE_RECEBEM.length * CHAVES.length;

    assert.equal(medido.chaves, 0, "as 4 chaves somem");
    assert.deepEqual(medido.vinculos, {}, "os vínculos das 4 chaves somem");
    assert.equal(medido.depois.permissoes, medido.antes.permissoes - CHAVES.length, "só as 4 chaves saem de permissions");
    assert.equal(medido.depois.vinculos, medido.antes.vinculos - vinculosAntes, "só os vínculos delas saem");
    assert.equal(medido.depois.outras_chaves, medido.antes.outras_chaves, "nenhuma outra chave é tocada");
    assert.equal(medido.depois.outros_vinculos, medido.antes.outros_vinculos, "nenhum outro vínculo é tocado");
    assert.equal(medido.depois.papeis, medido.antes.papeis, "nenhum papel é tocado");

    const depoisDoRollback = await contagens(db);

    assert.deepEqual(depoisDoRollback, medido.antes, "a transação abortada não deixou resíduo");
  });
}