// B-FROTA-INTERLIGADA F0a — DRILL DA MIGRAÇÃO `20261224020000_fuel_log_client_action` (T-19).
// Molde: tests/b-grv-cobranca-manual-reenvio-migration-drill-db.test.ts. A migração é relida do disco e executada em
// base própria, sobre um livro que JÁ TEM abastecimentos repetidos (o defeito que o bloco conserta): nada muda nas
// linhas, a falha em qualquer prefixo não deixa resto e o rodapé de ROLLBACK volta ao estado anterior.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import pg from "pg";

const { Client } = pg;

const MIGRATION_NAME = "20261224020000_fuel_log_client_action";
const ITEM_MIGRATION = "20261229113400_maintenance_item_client_action";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = path.join(ROOT, "prisma/migrations");
const MIGRATION_PATH = path.join(MIGRATIONS, MIGRATION_NAME, "migration.sql");
const connectionString = process.env.DATABASE_URL;

const COLUNAS = ["client_action_id", "client_action_fingerprint"];
const CHECK = "fuel_logs_client_action_pair_check";
const INDICE = "fuel_logs_client_action_key";

function lerArquivo(caminho: string): string {
  return readFileSync(caminho, "utf8").replace(/\r\n/g, "\n");
}

const [corpo, rodapeCru] = lerArquivo(MIGRATION_PATH).split("\n-- ROLLBACK") as [string, string];
const rodape = rodapeCru.split("\n").filter((linha) => linha.startsWith("--   ")).map((linha) => linha.slice("--   ".length));
const sentencas = corpo
  .split("\n")
  .filter((linha) => !linha.trimStart().startsWith("--"))
  .join("\n")
  .split(";")
  .map((parte) => parte.trim())
  .filter(Boolean)
  .map((parte) => `${parte};`);

// O SQL com uma falha injetada logo depois da k-ésima sentença entre BEGIN e COMMIT (k = 0 → antes da primeira).
function quebradaNoPrefixo(k: number): string {
  const meio = sentencas.slice(1, -1);
  return [sentencas[0], ...meio.slice(0, k), `SELECT 1 FROM public.frota_f0_falha_${k};`, ...meio.slice(k), sentencas.at(-1)].join("\n\n") + "\n";
}

if (!connectionString) {
  test("[F0-19] drill exige DATABASE_URL", { skip: "Defina DATABASE_URL para o drill em base própria." });
} else {
  const sufixo = randomUUID().replaceAll("-", "").slice(0, 10);
  const baseName = (decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")) || "postgres").slice(0, 26);
  const nomeBase = (rotulo: string): string => `${baseName}_f0d${rotulo}_${sufixo}`.slice(0, 63);
  const urlDe = (nome: string): string => {
    const url = new URL(connectionString);
    url.pathname = `/${nome}`;
    return url.toString();
  };
  const TEMPLATE = nomeBase("t");
  const bases: string[] = [];
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "frota-f0-drill-"));
  const require = createRequire(path.join(ROOT, "package.json"));
  const prismaCli = require.resolve("prisma/build/index.js");
  const prismaConfigModule = require.resolve("prisma/config");

  type PgClient = InstanceType<typeof Client>;
  let ledgerAntes: unknown[] = [];

  let contexto = { tenantId: "", vehicleId: "" };
  // Toda coluna antiga da linha, inclusive updated_at: a migração não pode tocar em nenhuma.
  const SELECT_LEDGER = `SELECT to_jsonb(c) - 'client_action_id' - 'client_action_fingerprint' AS linha FROM fuel_logs c ORDER BY id`;
  const SOMA = `SELECT count(*)::int AS n, sum(liters)::float8 AS total FROM fuel_logs`;

  const conectar = async (nome: string): Promise<PgClient> => {
    const client = new Client({ connectionString: urlDe(nome) });
    try {
      await client.connect();
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    return client;
  };

  const comAdmin = async <T>(fn: (admin: PgClient) => Promise<T>): Promise<T> => {
    const admin = new Client({ connectionString });
    await admin.connect();
    try {
      return await fn(admin);
    } finally {
      await admin.end();
    }
  };

  function montarMigracoes(rotulo: string, sqlDoBloco: string | null): string {
    const dir = path.join(tempRoot, `migrations-${rotulo}`);
    mkdirSync(dir);
    for (const entrada of readdirSync(MIGRATIONS)) {
      if (entrada === MIGRATION_NAME) {
        if (sqlDoBloco === null) continue;
        mkdirSync(path.join(dir, entrada));
        writeFileSync(path.join(dir, entrada, "migration.sql"), sqlDoBloco);
        continue;
      }
      cpSync(path.join(MIGRATIONS, entrada), path.join(dir, entrada), { recursive: true });
    }
    return dir;
  }

  function migrateDeploy(nome: string, migracoes: string): void {
    const config = path.join(tempRoot, `prisma.config.${path.basename(migracoes)}.mjs`);
    writeFileSync(
      config,
      [
        `import * as prismaConfig from ${JSON.stringify(pathToFileURL(prismaConfigModule).href)};`,
        `const defineConfig = prismaConfig.defineConfig ?? prismaConfig.default?.defineConfig;`,
        `export default defineConfig({`,
        `  schema: ${JSON.stringify(path.join(ROOT, "prisma/schema.prisma"))},`,
        `  migrations: { path: ${JSON.stringify(migracoes)} },`,
        `  datasource: { url: process.env.DATABASE_URL },`,
        `});`,
        "",
      ].join("\n"),
    );
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy", "--config", config], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: urlDe(nome) },
      stdio: "pipe",
      timeout: 240_000,
    });
  }

  async function clonar(rotulo: string): Promise<string> {
    const nome = nomeBase(rotulo);
    await comAdmin((admin) => admin.query(`CREATE DATABASE "${nome}" TEMPLATE "${TEMPLATE}"`));
    bases.push(nome);
    return nome;
  }

  async function derrubarBase(nome: string): Promise<void> {
    await comAdmin((admin) => admin.query(`DROP DATABASE IF EXISTS "${nome}" WITH (FORCE)`));
    const indice = bases.indexOf(nome);
    if (indice >= 0) bases.splice(indice, 1);
  }

  async function baseMigrada(rotulo: string): Promise<{ nome: string; db: PgClient }> {
    const nome = await clonar(rotulo);
    migrateDeploy(nome, montarMigracoes(rotulo, lerArquivo(MIGRATION_PATH)));
    return { nome, db: await conectar(nome) };
  }

  const objetos = async (db: PgClient) => ({
    colunas: (
      await db.query(
        `SELECT a.attname AS nome, format_type(a.atttypid, a.atttypmod) AS tipo, a.attnotnull AS obrigatoria
           FROM pg_attribute a WHERE a.attrelid = 'public.fuel_logs'::regclass AND a.attname = ANY($1::text[]) ORDER BY 1`,
        [COLUNAS],
      )
    ).rows,
    check: (await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`, [CHECK])).rows,
    indice: (await db.query(`SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1`, [INDICE])).rows,
  });
  const NADA = { colunas: [], check: [], indice: [] };

  const lancar = (db: PgClient, chave: string | null, hash: string | null, tenantId = contexto.tenantId, vehicleId = contexto.vehicleId) =>
    db.query(
      `INSERT INTO fuel_logs (tenant_id, vehicle_id, fueled_at, fuel_type, liters, total_value, odometer, station_type, client_action_id, client_action_fingerprint)
       VALUES ($1, $2, now(), 'diesel', 10, 55, 1000, 'external', $3, $4)`,
      [tenantId, vehicleId, chave, hash],
    );

  async function semearFrota(db: PgClient): Promise<{ tenantId: string; vehicleId: string; itemId: string }> {
    const marca = `f0-${randomUUID().slice(0, 8)}`;
    const id = async (sql: string, params: unknown[]) => (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
    const tenantId = await id(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, [marca]);
    const vehicleId = await id(`INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1, $2, 'Guincho') RETURNING id`, [tenantId, `${marca}`.toUpperCase().slice(0, 10)]);
    const itemId = await id(`INSERT INTO inventory_items (tenant_id, sku, name, unit, is_fuel) VALUES ($1, $2, 'Diesel', 'L', true) RETURNING id`, [tenantId, marca]);
    return { tenantId, vehicleId, itemId };
  }

  test("[F0-19] as duas migrações por prefixo, volta e linhas antigas iguais", async (t) => {
    await t.test("base antes: um livro com abastecimentos já repetidos (o defeito), sem nada do bloco", async () => {
      await comAdmin((admin) => admin.query(`CREATE DATABASE "${TEMPLATE}" TEMPLATE template0`));
      bases.push(TEMPLATE);
      migrateDeploy(TEMPLATE, montarMigracoes("antes", null));
      const db = await conectar(TEMPLATE);
      try {
        assert.deepEqual(await objetos(db), NADA);
        const frota = await semearFrota(db);
        contexto = { tenantId: frota.tenantId, vehicleId: frota.vehicleId };
        const autor = randomUUID();
        // Dois internos idênticos (a baixa dobrada do tanque próprio) e dois externos idênticos: exatamente o que o reenvio deixava.
        await db.query(
          `INSERT INTO fuel_logs (tenant_id, vehicle_id, fueled_at, fuel_type, liters, total_value, odometer, station_type, stock_item_id, created_by, updated_at)
           VALUES ($1, $2, '2026-01-02 10:00:00+00', 'diesel', 100, 550, 50000, 'internal', $3, $4, '2026-01-02'),
                  ($1, $2, '2026-01-02 10:01:00+00', 'diesel', 100, 550, 50000, 'internal', $3, $4, '2026-01-02'),
                  ($1, $2, '2026-01-02 11:00:00+00', 'diesel', 25, 140, 50100, 'external', NULL, $4, '2026-01-02'),
                  ($1, $2, '2026-01-02 11:01:00+00', 'diesel', 25, 140, 50100, 'external', NULL, $4, '2026-01-02')`,
          [frota.tenantId, frota.vehicleId, frota.itemId, autor],
        );
        ledgerAntes = (await db.query(SELECT_LEDGER)).rows;
        assert.deepEqual((await db.query(SOMA)).rows, [{ n: 4, total: 250 }]);
      } finally {
        await db.end();
      }
    });

    await t.test("aplicada: linhas antigas intactas, objetos pelo texto inteiro, chave única por organização", async () => {
      const { nome, db } = await baseMigrada("ok");
      try {
        assert.deepEqual(await objetos(db), {
          colunas: [
            { nome: "client_action_fingerprint", tipo: "character(64)", obrigatoria: false },
            { nome: "client_action_id", tipo: "uuid", obrigatoria: false },
          ],
          check: [{ def: "CHECK (((client_action_id IS NULL) = (client_action_fingerprint IS NULL)))" }],
          indice: [{ def: `CREATE UNIQUE INDEX ${INDICE} ON public.fuel_logs USING btree (tenant_id, client_action_id) WHERE (client_action_id IS NOT NULL)` }],
        });
        assert.deepEqual((await db.query(SELECT_LEDGER)).rows, ledgerAntes, "nenhuma coluna antiga mudou, nem updated_at");
        assert.deepEqual((await db.query(SOMA)).rows, [{ n: 4, total: 250 }]);
        assert.equal((await db.query(`SELECT 1 FROM fuel_logs WHERE client_action_id IS NOT NULL OR client_action_fingerprint IS NOT NULL`)).rowCount, 0);

        const [chave, hash] = [randomUUID(), "c".repeat(64)];
        const recusa = (codigo: string, objeto: string) => (error: unknown) =>
          (error as { code?: string }).code === codigo && (error as { constraint?: string }).constraint === objeto;
        await lancar(db, null, null);
        await lancar(db, null, null);
        await lancar(db, chave, hash);
        await assert.rejects(lancar(db, chave, "d".repeat(64)), recusa("23505", INDICE));
        await assert.rejects(lancar(db, randomUUID(), null), recusa("23514", CHECK));
        await assert.rejects(lancar(db, null, hash), recusa("23514", CHECK));
        const outra = await semearFrota(db);
        await lancar(db, chave, hash, outra.tenantId, outra.vehicleId);
      } finally {
        await db.end();
        await derrubarBase(nome);
      }
    });

    for (const k of [0, 1, 2, 3, 4]) {
      await t.test(`falha depois de ${k} sentença(s): nada fica`, async () => {
        assert.equal(sentencas.length, 6, "BEGIN, lock_timeout, colunas, regra, índice e COMMIT");
        const nome = await clonar(`p${k}`);
        const quebrada = quebradaNoPrefixo(k);
        assert.equal(quebrada.split(";").length, sentencas.length + 2, "a falha entrou, e só ela");
        assert.throws(() => migrateDeploy(nome, montarMigracoes(`p${k}`, quebrada)));
        const db = await conectar(nome);
        try {
          assert.deepEqual(await objetos(db), NADA);
          assert.deepEqual((await db.query(SELECT_LEDGER)).rows, ledgerAntes);
          const registro = await db.query(`SELECT finished_at IS NOT NULL AS concluida FROM _prisma_migrations WHERE migration_name = $1`, [MIGRATION_NAME]);
          assert.deepEqual(registro.rows, [{ concluida: false }], "a migração do bloco começou e falhou");
        } finally {
          await db.end();
          await derrubarBase(nome);
        }
      });
    }

    await t.test("volta: o rodapé tira só o que o bloco pôs, e o abastecimento lançado depois fica", async () => {
      const { nome, db } = await baseMigrada("rb");
      try {
        await lancar(db, randomUUID(), "e".repeat(64));
        assert.equal(rodape.length, 4);
        await db.query(["BEGIN;", ...rodape, "COMMIT;"].join("\n"));
        assert.deepEqual(await objetos(db), NADA);
        assert.deepEqual((await db.query(SOMA)).rows, [{ n: 5, total: 260 }]);
        const linhas = (await db.query<{ linha: { id: string } }>(SELECT_LEDGER)).rows;
        const antigas = new Set((ledgerAntes as Array<{ linha: { id: string } }>).map((row) => row.linha.id));
        assert.deepEqual(linhas.filter((row) => antigas.has(row.linha.id)), ledgerAntes);
      } finally {
        await db.end();
        await derrubarBase(nome);
      }
    });
  });

  test("[F0-19] migração da oficina preserva linhas, desfaz prefixos e permite volta", async () => {
    const { nome, db } = await baseMigrada("item");
    const sql = lerArquivo(path.join(MIGRATIONS, ITEM_MIGRATION, "migration.sql"));
    const [body, rollbackText] = sql.split("-- ROLLBACK manual:");
    const rollback = rollbackText!.split("\n").filter((line) => line.startsWith("--   ")).map((line) => line.slice(5));
    const statements = body!.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
    try {
      await db.query(["BEGIN;", ...rollback, "COMMIT;"].join("\n"));
      const order = await db.query<{ id: string }>(`INSERT INTO maintenance_orders (tenant_id, vehicle_id, type, description) VALUES ($1, $2, 'corretiva', 'Revisão') RETURNING id`, [contexto.tenantId, contexto.vehicleId]);
      await db.query(`INSERT INTO maintenance_order_items (tenant_id, maintenance_order_id, item_type, description, unit_value, quantity) VALUES ($1, $2, 'stock', 'Peça', 10, 1)`, [contexto.tenantId, order.rows[0]!.id]);
      const oldRows = (await db.query(`SELECT to_jsonb(i) AS row FROM maintenance_order_items i ORDER BY id`)).rows;
      const oldFuelRows = (await db.query(`SELECT to_jsonb(f) AS row FROM fuel_logs f ORDER BY id`)).rows;
      for (let k = 0; k <= statements.length - 2; k++) {
        await db.query("BEGIN");
        try {
          for (const statement of statements.slice(1, 1 + k)) await db.query(statement);
          await assert.rejects(db.query("SELECT 1 FROM public.frota_f0_inexistente"));
        } finally { await db.query("ROLLBACK"); }
        assert.deepEqual((await db.query(`SELECT to_jsonb(i) AS row FROM maintenance_order_items i ORDER BY id`)).rows, oldRows);
        const objects = await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'maintenance_order_items' AND column_name IN ('client_action_id', 'client_action_fingerprint')`);
        assert.equal(objects.rowCount, 0);
        assert.deepEqual((await db.query(`SELECT to_jsonb(f) AS row FROM fuel_logs f ORDER BY id`)).rows, oldFuelRows);
        const fuelColumns = await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fuel_logs' AND column_name IN ('payment_mode', 'payment_due_date')`);
        assert.equal(fuelColumns.rowCount, 0);
      }
      await db.query(body!);
      assert.deepEqual((await db.query(`SELECT to_jsonb(f) - 'payment_mode' - 'payment_due_date' AS row FROM fuel_logs f ORDER BY id`)).rows, oldFuelRows);
      const legacyModes = await db.query(`SELECT payment_mode, payment_due_date FROM fuel_logs ORDER BY id`);
      assert.equal(legacyModes.rowCount, oldFuelRows.length);
      assert.ok(legacyModes.rows.every((row) => row.payment_mode === 'not_informed' && row.payment_due_date === null));
      const paymentCheck = await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'fuel_logs_payment_mode_check' AND conrelid = 'public.fuel_logs'::regclass`);
      assert.deepEqual(paymentCheck.rows, [{ def: "CHECK ((payment_mode = ANY (ARRAY['on_account'::text, 'paid_now'::text, 'fleet_card'::text, 'internal'::text, 'expense_report'::text, 'not_informed'::text])))" }]);
      await assert.rejects(db.query(`UPDATE fuel_logs SET payment_mode = 'invalid' WHERE id = (SELECT id FROM fuel_logs LIMIT 1)`), (error: any) => error.code === '23514' && error.constraint === 'fuel_logs_payment_mode_check');
      assert.deepEqual((await db.query(`SELECT to_jsonb(i) - 'client_action_id' - 'client_action_fingerprint' AS row FROM maintenance_order_items i ORDER BY id`)).rows, oldRows);
      const index = await db.query(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'maintenance_order_items_client_action_key'`);
      assert.deepEqual(index.rows, [{ indexdef: "CREATE UNIQUE INDEX maintenance_order_items_client_action_key ON public.maintenance_order_items USING btree (tenant_id, client_action_id) WHERE (client_action_id IS NOT NULL)" }]);
      const key = randomUUID();
      const insert = (id: string | null, fingerprint: string | null) => db.query(`INSERT INTO maintenance_order_items (tenant_id, maintenance_order_id, item_type, description, unit_value, quantity, client_action_id, client_action_fingerprint) VALUES ($1, $2, 'stock', 'Peça', 10, 1, $3, $4)`, [contexto.tenantId, order.rows[0]!.id, id, fingerprint]);
      await insert(key, "a".repeat(64));
      await assert.rejects(insert(key, "a".repeat(64)), (error: any) => error.code === "23505" && error.constraint === "maintenance_order_items_client_action_key");
      await assert.rejects(insert(randomUUID(), null), (error: any) => error.code === "23514" && error.constraint === "maintenance_order_items_client_action_pair_check");
      await db.query(["BEGIN;", ...rollback, "COMMIT;"].join("\n"));
      const afterRollback = (await db.query(`SELECT to_jsonb(i) AS row FROM maintenance_order_items i ORDER BY id`)).rows;
      assert.deepEqual((await db.query(`SELECT to_jsonb(f) AS row FROM fuel_logs f ORDER BY id`)).rows, oldFuelRows);
      const removedFuelColumns = await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fuel_logs' AND column_name IN ('payment_mode', 'payment_due_date')`);
      assert.equal(removedFuelColumns.rowCount, 0);
      assert.equal(afterRollback.length, oldRows.length + 1);
      assert.ok(oldRows.every((old) => afterRollback.some((row) => JSON.stringify(row) === JSON.stringify(old))));
    } finally { await db.end(); await derrubarBase(nome); }
  });

  after(async () => {
    for (const nome of [...bases].reverse()) await derrubarBase(nome);
    await comAdmin(async (admin) => {
      const sobras = await admin.query(`SELECT datname FROM pg_database WHERE datname LIKE $1`, [`%_${sufixo}`]);
      assert.equal(sobras.rowCount, 0, `bases do drill sobreviveram: ${sobras.rows.map((r: { datname: string }) => r.datname).join(", ")}`);
    });
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
}
