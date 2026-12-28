import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261202010000_add_impound_presentations";

function statements(): string[] {
  return readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

if (!connectionString) {
  test(`B-LEG-M01-09: drill ${MIGRATION} exige DATABASE_URL`, { skip: "Defina DATABASE_URL." });
} else {
  const db = createPrismaClient(connectionString);
  test.after(async () => db.$disconnect());

  test("B-LEG-M01-09: catálogo real tem RLS forçada, FKs tenant-first e unicidade por liberação", async () => {
    const [{ relrowsecurity, relforcerowsecurity }] = (await db.$queryRawUnsafe(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'impound_presentations'::regclass`,
    )) as Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>;
    assert.equal(relrowsecurity, true);
    assert.equal(relforcerowsecurity, true);
    const constraints = (await db.$queryRawUnsafe(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'impound_presentations'::regclass`,
    )) as Array<{ conname: string; def: string }>;
    assert.match(constraints.find((row) => row.conname.endsWith("process_id_fkey"))?.def ?? "", /FOREIGN KEY \(tenant_id, process_id\)/i);
    assert.match(constraints.find((row) => row.conname.endsWith("release_id_fkey"))?.def ?? "", /FOREIGN KEY \(tenant_id, release_id\)/i);
    const indexes = (await db.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'impound_presentations'`,
    )) as Array<{ indexdef: string }>;
    assert.ok(indexes.some((row) => /UNIQUE.*\(tenant_id, release_id\)/i.test(row.indexdef)));
  });

  // ---------------------------------------------------------------------------------------------
  // B-LEG-M12-03V — BANCO DESCARTÁVEL EXCLUSIVO (roteiro do estudo do #709, §4). O ensaio que
  // derruba/recria `impound_presentations` não divide mais o banco com as outras suítes: no banco
  // comum o DROP disputava catálogo (40P01 contra `DELETE FROM tenants` no histórico do #708; XX000
  // "tuple concurrently updated" no CI do #709). O `runHarnessDdlTx` do #718 aplicava lock_timeout e
  // REPETIA em 55P03/40P01 — repetição não remove a causa e não cobre o XX000. Com banco próprio a
  // causa some (nenhum concorrente conhece este banco), a repetição deixa de ser necessária e o
  // prefixo volta a correr numa transação única simples. Modelo: `ass-02-plans-migration-drill-db`.
  // ---------------------------------------------------------------------------------------------
  test("B-LEG-M01-09: todo prefixo quebrado reverte e restaura a tabela migrada", async () => {
    const body = statements();
    assert.ok(body.length >= 10, "o drill acompanha todas as sentenças da migração");

    const admin = createPrismaClient(connectionString);
    let drill: ReturnType<typeof createPrismaClient> | undefined;
    let databaseName: string | undefined;
    try {
      const source = new URL(connectionString);
      const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
      databaseName = `${base}_m0109drill_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
      assert.match(databaseName, /^[a-z0-9_]+$/, "o banco do drill tem nome validado antes de existir");
      await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const target = new URL(connectionString);
      target.pathname = `/${databaseName}`;
      const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: target.toString() },
        stdio: "pipe",
      });
      drill = createPrismaClient(target.toString());

      // IDENTIDADE MEDIDA nos dois clientes ANTES de qualquer DROP: o ensaio destrutivo só acontece
      // no banco descartável; o banco compartilhado (o migrado do CI) nunca recebe o DROP.
      const [shared] = (await db.$queryRawUnsafe(`SELECT current_database() AS name`)) as Array<{ name: string }>;
      const [privateSide] = (await drill.$queryRawUnsafe(`SELECT current_database() AS name`)) as Array<{ name: string }>;
      assert.equal(shared.name, base, "o lado compartilhado é o banco migrado do CI");
      assert.notEqual(privateSide.name, shared.name, "o drill derruba/recria a tabela SOMENTE no banco descartável exclusivo");

      const exercised: number[] = [];
      // IDENTIDADE DA RESTAURAÇÃO: o rollback tem de devolver a tabela ORIGINAL (mesmo OID), não
      // uma recriação. Sem isto, um prefixo rodado fora da transação (autocommit) passaria no
      // `exists` porque a própria replicação recria a tabela (mutação M-DB2 do estudo do #709).
      const [{ oidAntes }] = (await drill.$queryRawUnsafe(
        `SELECT to_regclass('public.impound_presentations')::oid::text AS "oidAntes"`,
      )) as Array<{ oidAntes: string }>;
      for (let prefix = 1; prefix <= body.length; prefix += 1) {
        await assert.rejects(
          drill.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(
              `ALTER TABLE impound_presentations
                DROP CONSTRAINT IF EXISTS impound_presentations_legacy_closure_fk,
                DROP CONSTRAINT IF EXISTS impound_presentations_legacy_notice_fk`,
            );
            await tx.$executeRawUnsafe(`DROP TABLE "impound_presentation_versions"`);
            await tx.$executeRawUnsafe(`DROP TABLE "impound_presentations"`);
            for (const statement of body.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
            await tx.$executeRawUnsafe(`SELECT * FROM impound_presentation_prefix_failure_${prefix}`);
          }),
          new RegExp(`impound_presentation_prefix_failure_${prefix}`),
          `prefixo ${prefix}: a sentinela específica tem de derrubar a transação`,
        );
        const [{ exists }] = (await drill.$queryRawUnsafe(
          `SELECT to_regclass('public.impound_presentations') IS NOT NULL AS exists`,
        )) as Array<{ exists: boolean }>;
        assert.equal(exists, true, `prefixo ${prefix}: rollback restaurou a tabela no banco do drill`);
        const [{ oidDepois }] = (await drill.$queryRawUnsafe(
          `SELECT to_regclass('public.impound_presentations')::oid::text AS "oidDepois"`,
        )) as Array<{ oidDepois: string }>;
        assert.equal(
          oidDepois,
          oidAntes,
          `prefixo ${prefix}: rollback restaurou a tabela ORIGINAL (mesmo OID), não uma recriação`,
        );
        exercised.push(prefix);
      }
      // COBERTURA NOMINAL: todos os prefixos de 1..N passaram pela sentinela (M-DB4 morre aqui).
      assert.deepEqual(exercised, body.map((_statement, index) => index + 1), "todo prefixo da migração foi exercitado");

      // O banco comum permanece INTACTO: a tabela real e as FKs tenant-first seguem no lugar.
      const [{ intact }] = (await db.$queryRawUnsafe(
        `SELECT to_regclass('public.impound_presentations') IS NOT NULL AS intact`,
      )) as Array<{ intact: boolean }>;
      assert.equal(intact, true, "o banco compartilhado nunca perdeu a tabela migrada");
      const [sharedConstraints] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'impound_presentations'::regclass`,
      )) as Array<{ n: number }>;
      assert.ok(sharedConstraints.n >= 2, `as FKs tenant-first seguem no banco comum (${sharedConstraints.n})`);
    } finally {
      await drill?.$disconnect();
      if (databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.$disconnect();
    }
  });
}
