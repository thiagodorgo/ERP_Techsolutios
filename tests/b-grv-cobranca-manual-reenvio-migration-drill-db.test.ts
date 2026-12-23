// B-GRV-COBRANCA-MANUAL-REENVIO — DRILL DA MIGRAÇÃO `20261223110000_process_charge_manual_action` (T-08).
// Molde: tests/charging-item-provenance-migration-drill-db.test.ts. A migração é relida do disco e executada em base
// própria, sobre um livro que JÁ TEM cobranças repetidas (o defeito que o bloco conserta): nada muda nas linhas, a falha
// em qualquer prefixo não deixa resto e o rodapé de ROLLBACK volta ao estado anterior.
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

const MIGRATION_NAME = "20261223110000_process_charge_manual_action";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = path.join(ROOT, "prisma/migrations");
const MIGRATION_PATH = path.join(MIGRATIONS, MIGRATION_NAME, "migration.sql");
const connectionString = process.env.DATABASE_URL;

const COLUNAS = ["manual_action_id", "manual_request_hash"];
const CHECK = "process_charges_manual_action_pair_check";
const INDICE = "process_charges_manual_action_key";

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
  return [sentencas[0], ...meio.slice(0, k), `SELECT 1 FROM public.cobranca_reenvio_falha_${k};`, ...meio.slice(k), sentencas.at(-1)].join("\n\n") + "\n";
}

if (!connectionString) {
  test("B-GRV-COBRANCA-MANUAL-REENVIO drill exige DATABASE_URL", { skip: "Defina DATABASE_URL para o drill em base própria." });
} else {
  const sufixo = randomUUID().replaceAll("-", "").slice(0, 10);
  const baseName = (decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")) || "postgres").slice(0, 26);
  const nomeBase = (rotulo: string): string => `${baseName}_cmr${rotulo}_${sufixo}`.slice(0, 63);
  const urlDe = (nome: string): string => {
    const url = new URL(connectionString);
    url.pathname = `/${nome}`;
    return url.toString();
  };
  const TEMPLATE = nomeBase("t");
  const bases: string[] = [];
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "cobranca-reenvio-drill-"));
  const require = createRequire(path.join(ROOT, "package.json"));
  const prismaCli = require.resolve("prisma/build/index.js");
  const prismaConfigModule = require.resolve("prisma/config");

  type PgClient = InstanceType<typeof Client>;
  let ledgerAntes: unknown[] = [];

  let processo = { tenantId: "", processId: "" };
  // Toda coluna antiga da linha, inclusive updated_at: a migração não pode tocar em nenhuma.
  const SELECT_LEDGER = `SELECT to_jsonb(c) - 'manual_action_id' - 'manual_request_hash' AS linha FROM process_charges c ORDER BY id`;
  const SOMA = `SELECT count(*)::int AS n, sum(total_amount)::text AS total FROM process_charges`;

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
           FROM pg_attribute a WHERE a.attrelid = 'public.process_charges'::regclass AND a.attname = ANY($1::text[]) ORDER BY 1`,
        [COLUNAS],
      )
    ).rows,
    check: (await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`, [CHECK])).rows,
    indice: (await db.query(`SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1`, [INDICE])).rows,
  });
  const NADA = { colunas: [], check: [], indice: [] };

  const lancar = (db: PgClient, chave: string | null, hash: string | null, tenantId = processo.tenantId, processId = processo.processId) =>
    db.query(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, manual_action_id, manual_request_hash)
       VALUES ($1, $2, 'ADDITIONAL', 1, 100, 100, $3, $4)`,
      [tenantId, processId, chave, hash],
    );

  async function semearProcesso(db: PgClient): Promise<{ tenantId: string; processId: string }> {
    const marca = `cmr-${randomUUID().slice(0, 8)}`;
    const id = async (sql: string, params: unknown[]) => (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
    const tenantId = await id(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, [marca]);
    const perfil = await id(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap) VALUES ($1, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      [tenantId],
    );
    const processId = await id(
      `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_unidentified, unidentified_reason, status, origin_authority)
       VALUES ($1, $2, true, 'Drill', 'ACTIVE_CUSTODY', 'Órgão') RETURNING id`,
      [tenantId, perfil],
    );
    return { tenantId, processId };
  }

  test("T-08 drill: a migração só acrescenta, reverte por prefixo e volta", async (t) => {
    await t.test("base antes: um livro com cobranças já repetidas (o defeito), sem nada do bloco", async () => {
      await comAdmin((admin) => admin.query(`CREATE DATABASE "${TEMPLATE}" TEMPLATE template0`));
      bases.push(TEMPLATE);
      migrateDeploy(TEMPLATE, montarMigracoes("antes", null));
      const db = await conectar(TEMPLATE);
      try {
        assert.deepEqual(await objetos(db), NADA);
        processo = await semearProcesso(db);
        const autor = randomUUID();
        // Dois adicionais idênticos (um deles quitado) e dois ajustes idênticos: exatamente o que o reenvio deixava.
        await db.query(
          `INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity, unit_amount, total_amount, settled_at, created_by, updated_at)
           VALUES ($1, $2, 'ADDITIONAL', 'Içamento', 1, 100, 100, now(), $3, '2026-01-02'), ($1, $2, 'ADDITIONAL', 'Içamento', 1, 100, 100, NULL, $3, '2026-01-02'),
                  ($1, $2, 'ADJUSTMENT', 'Desconto', 1, 20, -20, NULL, $3, '2026-01-02'), ($1, $2, 'ADJUSTMENT', 'Desconto', 1, 20, -20, NULL, $3, '2026-01-02')`,
          [processo.tenantId, processo.processId, autor],
        );
        ledgerAntes = (await db.query(SELECT_LEDGER)).rows;
        assert.deepEqual((await db.query(SOMA)).rows, [{ n: 4, total: "160.00" }]);
      } finally {
        await db.end();
      }
    });

    await t.test("aplicada: linhas antigas intactas, objetos pelo texto inteiro, chave única por organização", async () => {
      const { nome, db } = await baseMigrada("ok");
      try {
        assert.deepEqual(await objetos(db), {
          colunas: [
            { nome: "manual_action_id", tipo: "uuid", obrigatoria: false },
            { nome: "manual_request_hash", tipo: "character(64)", obrigatoria: false },
          ],
          check: [{ def: "CHECK (((manual_action_id IS NULL) = (manual_request_hash IS NULL)))" }],
          indice: [{ def: `CREATE UNIQUE INDEX ${INDICE} ON public.process_charges USING btree (tenant_id, manual_action_id) WHERE (manual_action_id IS NOT NULL)` }],
        });
        assert.deepEqual((await db.query(SELECT_LEDGER)).rows, ledgerAntes, "nenhuma coluna antiga mudou, nem updated_at");
        assert.deepEqual((await db.query(SOMA)).rows, [{ n: 4, total: "160.00" }]);
        assert.equal((await db.query(`SELECT 1 FROM process_charges WHERE manual_action_id IS NOT NULL OR manual_request_hash IS NOT NULL`)).rowCount, 0);

        const [chave, hash] = [randomUUID(), "c".repeat(64)];
        const recusa = (codigo: string, objeto: string) => (error: unknown) =>
          (error as { code?: string }).code === codigo && (error as { constraint?: string }).constraint === objeto;
        await lancar(db, null, null);
        await lancar(db, null, null);
        await lancar(db, chave, hash);
        await assert.rejects(lancar(db, chave, "d".repeat(64)), recusa("23505", INDICE));
        await assert.rejects(lancar(db, randomUUID(), null), recusa("23514", CHECK));
        await assert.rejects(lancar(db, null, hash), recusa("23514", CHECK));
        const outra = await semearProcesso(db);
        await lancar(db, chave, hash, outra.tenantId, outra.processId);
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

    await t.test("volta: o rodapé tira só o que o bloco pôs, e a cobrança lançada depois fica", async () => {
      const { nome, db } = await baseMigrada("rb");
      try {
        await lancar(db, randomUUID(), "e".repeat(64));
        assert.equal(rodape.length, 4);
        await db.query(["BEGIN;", ...rodape, "COMMIT;"].join("\n"));
        assert.deepEqual(await objetos(db), NADA);
        assert.deepEqual((await db.query(SOMA)).rows, [{ n: 5, total: "260.00" }]);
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
