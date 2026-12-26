// B-FECHA-PATIO-RENAJUD — drill da migração `20261222210000_renajud_guarda_saida` em BASE PRÓPRIA (criada e derrubada
// aqui): aplica com o `prisma migrate deploy` real, prova os dois gatilhos por SQL, executa o roteiro de volta escrito no
// próprio arquivo, prova que cada prefixo interrompido não deixa resíduo e reaplica.
import "dotenv/config";

import { insertFilialSql } from "./helpers/yard-branch-seed.js";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261222210000_renajud_guarda_saida";
const migrationSql = (): string => readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const statementsOf = (sql: string): string[] => splitStatements(sql)
  .map((statement: { readonly text: string }) => statement.text.trim())
  .filter((statement: string) => statement.length > 0 && !/^(?:--[^\n]*\n\s*)*(BEGIN|COMMIT)$/i.test(statement));

/** O roteiro de volta é o bloco comentado depois do marcador; tirar o `--` tem de dar SQL executável. */
function rollbackStatements(): string[] {
  const [, roteiro] = migrationSql().split("-- ROTEIRO DE VOLTA\n");
  assert.ok(roteiro, "o arquivo traz o roteiro de volta");
  return roteiro.split("\n").map((line) => line.replace(/^--\s?/, "").trim()).filter((line) => line.startsWith("DROP "));
}

const FUNCTIONS = ["renajud_arremate_registrado", "renajud_ativo", "renajud_bloqueia", "renajud_exige_livre", "renajud_guarda_processo", "renajud_guarda_vaga", "renajud_ordem_judicial_registrada"];
const TRIGGERS = ["renajud_guarda_processo", "renajud_guarda_vaga"];

test("RENAJUD drill (estático): transação explícita, só funções e gatilhos, nenhuma com privilégio do dono", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;$/m);
  assert.match(sql, /^COMMIT;$/m);
  const statements = statementsOf(sql).map((statement) => statement.replace(/^(?:\s*--[^\n]*\n)+/, "").trim());
  assert.equal(statements.length, FUNCTIONS.length + TRIGGERS.length);
  for (const statement of statements) assert.match(statement, /^CREATE (OR REPLACE FUNCTION public\.renajud_|TRIGGER "renajud_guarda_)/);
  assert.doesNotMatch(sql, /SECURITY\s+DEFINER/i);
  assert.equal(rollbackStatements().length, FUNCTIONS.length + TRIGGERS.length, "a volta desfaz tudo o que a ida criou");
});

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("RENAJUD drill -db exige DATABASE_URL e permissão de CREATE DATABASE", { skip: "backend-postgres fornece banco migrado" });
} else {
  test("RENAJUD drill -db: aplica, trava, volta, não deixa resíduo por prefixo e reaplica", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString);
    const database = `renajud_drill_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const target = new URL(connectionString);
    target.pathname = `/${database}`;
    let db: ReturnType<typeof createPrismaClient> | undefined;
    try {
      await admin.$executeRawUnsafe(`CREATE DATABASE "${database}" TEMPLATE template0`);
      const cli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
      const client = createPrismaClient(target.toString());
      db = client;

      const catalog = async () => ({
        functions: await client.$queryRaw<Array<{ name: string; definer: boolean; config: string[] | null }>>`
          SELECT p.proname AS name, p.prosecdef AS definer, p.proconfig AS config FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'renajud\_%' ORDER BY p.proname`,
        triggers: await client.$queryRaw<Array<{ name: string; enabled: string; definition: string }>>`
          SELECT tgname AS name, tgenabled::text AS enabled, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgname LIKE 'renajud\_%' ORDER BY tgname`,
      });
      const applied = await catalog();
      assert.deepEqual(applied.functions, FUNCTIONS.map((name) => ({ name, definer: false, config: ["search_path=pg_catalog, public, pg_temp"] })));
      assert.deepEqual(applied.triggers.map(({ name, enabled }) => ({ name, enabled })), TRIGGERS.map((name) => ({ name, enabled: "O" })));
      assert.match(applied.triggers[0]!.definition, /BEFORE UPDATE OF status, yard_id ON public\.impound_processes/);
      assert.match(applied.triggers[1]!.definition, /BEFORE INSERT OR UPDATE OF current_process_id, area_id ON public\.yard_spots/);

      // Um veículo com Renajud, no pátio A; a prova é SQL cru.
      const tenant = await client.tenant.create({ data: { name: "Organização do drill", slug: `renajud-drill-${randomUUID()}` } });
      const profile = await client.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
      const branchId = await insertFilialSql(client, tenant.id);
      const spots: string[] = [];
      const yards: string[] = [];
      for (const name of ["A", "B"]) {
        const yard = await client.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name, address: "Rua X, 1" } });
        const area = await client.yardArea.create({ data: { tenant_id: tenant.id, yard_id: yard.id, kind: "BLOCK", name: "Q1" } });
        yards.push(yard.id);
        spots.push((await client.yardSpot.create({ data: { tenant_id: tenant.id, area_id: area.id, code: "S1" } })).id);
      }
      const process_ = await client.impoundProcess.create({ data: {
        tenant_id: tenant.id, profile_id: profile.id, yard_id: yards[0]!, origin_authority: "Autoridade", vehicle_plate: "ABC1D23", status: "ACTIVE_CUSTODY",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      await client.$executeRaw`
        INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from)
        VALUES (${tenant.id}::uuid, ${process_.id}::uuid, 'RENAJUD', 'Restrição', 'MANUAL', clock_timestamp() - interval '1 day')`;
      const attempt = async (sql: string, ...values: unknown[]): Promise<string> => {
        try {
          await client.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(sql, ...values);
            throw new Error("desfazer");
          });
        } catch (error) {
          const message = String((error as Error).message);
          if (message === "desfazer") return "passou";
          if (message.includes("renajud_saida_bloqueada")) return "trava";
          throw error;
        }
        return "não desfez";
      };
      const probes = async () => [
        await attempt("UPDATE impound_processes SET status = 'RELEASED' WHERE id = $1::uuid", process_.id),
        await attempt("UPDATE yard_spots SET status = 'OCCUPIED', current_process_id = $1::uuid WHERE id = $2::uuid", process_.id, spots[1]),
      ];
      assert.deepEqual(await probes(), ["trava", "trava"]);

      // Volta: nada da migração sobra, e nenhum dado muda.
      await client.$transaction(async (tx) => { for (const sql of rollbackStatements()) await tx.$executeRawUnsafe(sql); });
      const empty = { functions: [], triggers: [] };
      assert.deepEqual(await catalog(), empty);
      assert.deepEqual(await probes(), ["passou", "passou"]);
      assert.equal(await client.processLegalRestriction.count({ where: { tenant_id: tenant.id } }), 1);

      // Interrompida em qualquer sentença, a transação desfaz tudo.
      const statements = statementsOf(migrationSql());
      for (let prefix = 1; prefix <= statements.length; prefix += 1) {
        await assert.rejects(client.$transaction(async (tx) => {
          for (const sql of statements.slice(0, prefix)) await tx.$executeRawUnsafe(sql);
          await tx.$executeRawUnsafe(`SELECT * FROM renajud_prefixo_${prefix}`);
        }), new RegExp(`renajud_prefixo_${prefix}`), `prefixo ${prefix}`);
        assert.deepEqual(await catalog(), empty, `prefixo ${prefix} não deixa resíduo`);
      }

      await client.$transaction(async (tx) => { for (const sql of statements) await tx.$executeRawUnsafe(sql); });
      assert.deepEqual(await catalog(), applied, "reaplicada, igual à primeira vez");
      assert.deepEqual(await probes(), ["trava", "trava"]);
    } finally {
      await db?.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.$disconnect();
    }
  });
}
