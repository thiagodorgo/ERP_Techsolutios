// B-FROTA-INTERLIGADA F1 — DRILL DA MIGRAÇÃO do `payment_mode`/`payment_due_date` de `fuel_logs` (T-12 / [FI-12]).
// A coluna nasceu na migração `20261229113400_maintenance_item_client_action` (o carimbo 20261224030000 do plano
// foi consolidado ali). Molde: tests/b-frota-interligada-f0-migration-drill-db.test.ts. A migração é relida do disco
// e executada em base própria, sobre um livro que JÁ TEM abastecimentos: linhas antigas ficam INTACTAS e ganham
// `payment_mode = 'not_informed'` + `payment_due_date = NULL` (CA-12), a falha em qualquer prefixo não deixa resto
// e o rodapé de ROLLBACK volta ao estado anterior.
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

const MIGRATION_NAME = "20261229113400_maintenance_item_client_action";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = path.join(ROOT, "prisma/migrations");
const MIGRATION_PATH = path.join(MIGRATIONS, MIGRATION_NAME, "migration.sql");
const connectionString = process.env.DATABASE_URL;

const COLUNAS = ["payment_mode", "payment_due_date"];
const CHECK = "fuel_logs_payment_mode_check";
const MODOS = ["on_account", "paid_now", "fleet_card", "internal", "expense_report", "not_informed"];

function lerArquivo(caminho: string): string {
  return readFileSync(caminho, "utf8").replace(/\r\n/g, "\n");
}

// Só o trecho de fuel_logs (o que interessa à F1); o restante da migração (oficina, F0b) tem drill próprio.
const sql = lerArquivo(MIGRATION_PATH);
const [corpo, rodapeCru] = sql.split("\n-- ROLLBACK") as [string, string];
const rodape = rodapeCru.split("\n").filter((linha) => linha.startsWith("--   ")).map((linha) => linha.slice("--   ".length));
const sentencas = corpo
  .split("\n")
  .filter((linha) => !linha.trimStart().startsWith("--"))
  .join("\n")
  .split(";")
  .map((parte) => parte.trim())
  .filter(Boolean)
  .map((parte) => `${parte};`);

// Rodapé de ROLLBACK só da parte de fuel_logs (payment_mode): a volta da F1 não pode tocar nas colunas de oficina.
const rodapeF1 = rodape.filter((linha) => /payment_mode|payment_due_date|fuel_logs_payment_mode/.test(linha));

// O SQL com uma falha injetada logo depois da k-ésima sentença entre BEGIN e COMMIT (k = 0 → antes da primeira).
function quebradaNoPrefixo(k: number): string {
  const meio = sentencas.slice(1, -1);
  return [sentencas[0], ...meio.slice(0, k), `SELECT 1 FROM public.frota_f1_falha_${k};`, ...meio.slice(k), sentencas.at(-1)].join("\n\n") + "\n";
}

if (!connectionString) {
  test("[FI-12] drill exige DATABASE_URL", { skip: "Defina DATABASE_URL para o drill em base própria." });
} else {
  const sufixo = randomUUID().replaceAll("-", "").slice(0, 10);
  const baseName = (decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")) || "postgres").slice(0, 26);
  const nomeBase = (rotulo: string): string => `${baseName}_f1d${rotulo}_${sufixo}`.slice(0, 63);
  const urlDe = (nome: string): string => {
    const url = new URL(connectionString);
    url.pathname = `/${nome}`;
    return url.toString();
  };
  const TEMPLATE = nomeBase("t");
  const bases: string[] = [];
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "frota-f1-drill-"));
  const require = createRequire(path.join(ROOT, "package.json"));
  const prismaCli = require.resolve("prisma/build/index.js");
  const prismaConfigModule = require.resolve("prisma/config");

  type PgClient = InstanceType<typeof Client>;
  let ledgerAntes: unknown[] = [];

  let contexto = { tenantId: "", vehicleId: "" };
  // Toda coluna antiga da linha, inclusive updated_at: a migração não pode tocar em nenhuma.
  const SELECT_LEDGER = `SELECT to_jsonb(c) - 'payment_mode' - 'payment_due_date' AS linha FROM fuel_logs c ORDER BY id`;
  const SOMA = `SELECT count(*)::int AS n, sum(liters)::float8 AS total FROM fuel_logs`;
  const MODOS_LINHAS = `SELECT payment_mode, payment_due_date FROM fuel_logs ORDER BY id`;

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
      // As migrações posteriores ficam fora: algumas dependem das colunas deste bloco (cartões da frota usa payment_mode).
      if (entrada > MIGRATION_NAME && entrada !== "migration_lock.toml") continue;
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
        `SELECT a.attname AS nome, format_type(a.atttypid, a.atttypmod) AS tipo, a.attnotnull AS obrigatoria, pg_get_expr(d.adbin, d.adrelid) AS padrao
           FROM pg_attribute a
           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = 'public.fuel_logs'::regclass AND a.attname = ANY($1::text[]) ORDER BY 1`,
        [COLUNAS],
      )
    ).rows,
    check: (await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`, [CHECK])).rows,
    // coluna ausente devolve qualquer linha a mais por causa do LEFT JOIN em pg_attrdef; filtramos aqui.
  });
  const NADA = { colunas: [], check: [] };

  const leanFuel = (tenantId: string, vehicleId: string) => ({
    tenant_id: tenantId,
    vehicle_id: vehicleId,
    fueled_at: new Date(),
    fuel_type: "diesel",
    liters: 10,
    total_value: 55,
    odometer: 1000,
    station_type: "external",
  });

  async function semearFrota(db: PgClient): Promise<{ tenantId: string; vehicleId: string }> {
    const marca = `f1-${randomUUID().slice(0, 8)}`;
    const id = async (s: string, p: unknown[]) => (await db.query<{ id: string }>(s, p)).rows[0]!.id;
    const tenantId = await id(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, [marca]);
    const vehicleId = await id(`INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1, $2, 'Guincho') RETURNING id`, [tenantId, `${marca}`.toUpperCase().slice(0, 10)]);
    return { tenantId, vehicleId };
  }

  async function inserir(db: PgClient, tenantId: string, vehicleId: string, qtd: number): Promise<void> {
    for (let i = 0; i < qtd; i++) {
      const f = leanFuel(tenantId, vehicleId);
      await db.query(
        `INSERT INTO fuel_logs (tenant_id, vehicle_id, fueled_at, fuel_type, liters, total_value, odometer, station_type)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [f.tenant_id, f.vehicle_id, f.fueled_at, f.fuel_type, f.liters, f.total_value, f.odometer, f.station_type],
      );
    }
  }

  test("[FI-12] migração da forma de pagamento por prefixo, volta e linhas antigas iguais", async (t) => {
    await t.test("base antes: livro com abastecimentos antigos, sem nada do bloco", async () => {
      await comAdmin((admin) => admin.query(`CREATE DATABASE "${TEMPLATE}" TEMPLATE template0`));
      bases.push(TEMPLATE);
      migrateDeploy(TEMPLATE, montarMigracoes("antes", null));
      const db = await conectar(TEMPLATE);
      try {
        assert.deepEqual(await objetos(db), NADA);
        const frota = await semearFrota(db);
        contexto = { tenantId: frota.tenantId, vehicleId: frota.vehicleId };
        // Tanque próprio e posto de fora: tudo linha antiga, sem forma de pagamento.
        await inserir(db, frota.tenantId, frota.vehicleId, 4);
        ledgerAntes = (await db.query(SELECT_LEDGER)).rows;
        assert.deepEqual((await db.query(SOMA)).rows, [{ n: 4, total: 40 }]);
      } finally {
        await db.end();
      }
    });

    await t.test("aplicada: linhas antigas intactas com 'not_informed', objetos pelo texto inteiro", async () => {
      const { nome, db } = await baseMigrada("ok");
      try {
        const objs = await objetos(db);
        assert.equal(objs.colunas.length, 2, "payment_mode e payment_due_date existem");
        const modo = objs.colunas.find((c: { nome: string }) => c.nome === "payment_mode")!;
        assert.equal(modo.tipo, "text");
        assert.equal(modo.obrigatoria, true);
        assert.ok(String(modo.padrao).includes("not_informed"), `padrão not_informed: ${modo.padrao}`);
        const venc = objs.colunas.find((c: { nome: string }) => c.nome === "payment_due_date")!;
        assert.equal(venc.tipo, "date");
        assert.equal(venc.obrigatoria, false);
        assert.equal(venc.padrao, null);
        assert.equal(objs.check.length, 1, "a CHECK da forma de pagamento existe");
        assert.ok((objs.check[0] as { def: string }).def.includes("payment_mode"), "CHECK cobre payment_mode");

        assert.deepEqual((await db.query(SELECT_LEDGER)).rows, ledgerAntes, "nenhuma coluna antiga mudou, nem updated_at");
        assert.deepEqual((await db.query(SOMA)).rows, [{ n: 4, total: 40 }]);
        const linhas = (await db.query(MODOS_LINHAS)).rows;
        assert.equal(linhas.length, 4);
        assert.ok(linhas.every((row: { payment_mode: string; payment_due_date: Date | null }) => row.payment_mode === "not_informed" && row.payment_due_date === null), "linhas antigas nascem not_informed e sem vencimento");

        // Cada modo canônico é aceito; qualquer outro valor é recusado pela CHECK.
        const idLinha = (await db.query(`SELECT id FROM fuel_logs ORDER BY id LIMIT 1`)).rows[0].id as string;
        for (const modoValido of MODOS) {
          await db.query(`UPDATE fuel_logs SET payment_mode = $1 WHERE id = $2`, [modoValido, idLinha]);
          assert.equal((await db.query(`SELECT payment_mode FROM fuel_logs WHERE id = $1`, [idLinha])).rows[0].payment_mode, modoValido);
        }
        await assert.rejects(
          db.query(`UPDATE fuel_logs SET payment_mode = 'cartao' WHERE id = $1`, [idLinha]),
          (error: { code?: string; constraint?: string }) => error.code === "23514" && error.constraint === CHECK,
        );
      } finally {
        await db.end();
        await derrubarBase(nome);
      }
    });

    for (const k of [0, 1, 2, 3, 4, 5]) {
      await t.test(`falha depois de ${k} sentença(s): nada fica`, async () => {
        assert.equal(sentencas.length, 7, "BEGIN, lock_timeout, fuel_logs, oficina(colunas), oficina(regra), índice e COMMIT");
        const nome = await clonar(`p${k}`);
        const quebrada = quebradaNoPrefixo(k);
        assert.equal(quebrada.split(";").length, sentencas.length + 2, "a falha entrou, e só ela");
        assert.throws(() => migrateDeploy(nome, montarMigracoes(`p${k}`, quebrada)));
        const db = await conectar(nome);
        try {
          const objs = await objetos(db);
          assert.equal(objs.colunas.length, 0, "payment_mode/payment_due_date não ficaram");
          assert.equal(objs.check.length, 0, "a CHECK não ficou");
          assert.deepEqual((await db.query(SELECT_LEDGER)).rows, ledgerAntes);
          const registro = await db.query(`SELECT finished_at IS NOT NULL AS concluida FROM _prisma_migrations WHERE migration_name = $1`, [MIGRATION_NAME]);
          assert.deepEqual(registro.rows, [{ concluida: false }], "a migração do bloco começou e falhou");
        } finally {
          await db.end();
          await derrubarBase(nome);
        }
      });
    }

    await t.test("volta: o rodapé tira só payment_mode/payment_due_date, e o abastecimento lançado depois fica", async () => {
      const { nome, db } = await baseMigrada("rb");
      try {
        await inserir(db, contexto.tenantId, contexto.vehicleId, 1);
        assert.equal(rodapeF1.length, 3, "drop da constraint, drop da coluna de vencimento, drop da coluna de forma");
        await db.query(["BEGIN;", ...rodapeF1, "COMMIT;"].join("\n"));
        assert.deepEqual(await objetos(db), NADA);
        assert.deepEqual((await db.query(SOMA)).rows, [{ n: 5, total: 50 }]);
        const linhas = (await db.query<{ linha: { id: string } }>(SELECT_LEDGER)).rows;
        const antigas = new Set((ledgerAntes as Array<{ linha: { id: string } }>).map((row) => row.linha.id));
        assert.deepEqual(linhas.filter((row) => antigas.has(row.linha.id)), ledgerAntes);
      } finally {
        await db.end();
        await derrubarBase(nome);
      }
    });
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