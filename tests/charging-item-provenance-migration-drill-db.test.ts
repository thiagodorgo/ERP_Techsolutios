import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import pg from "pg";

const { Client } = pg;

// B-LEG-M03-03b — DRILL DA MIGRAÇÃO `20261205202712_m03_03b_charge_item_provenance` (T-15/A-09 do plano v3, §3.2).
//
// Molde: tests/charging-date-regime-migration-drill-db.test.ts (03a). A migração é RELIDA do disco e EXECUTADA em base
// própria a cada rodada (a suíte -db comum roda sobre a base que a CI migrou uma vez e não vê mutação no SQL):
//   1. uma base "antes" (todas as migrações MENOS a do bloco) com 2 organizações, processo e encargos já lançados;
//   2. clones por TEMPLATE para cada cenário, `prisma migrate deploy` com o SQL lido (íntegro, quebrado ou revertido);
//   3. catálogo POR NOME E DEFINIÇÃO INTEIRA: as 5 colunas (tipo, nulidade, precisão), `pg_get_constraintdef` dos 4
//      CHECKs e `pg_get_indexdef` do índice;
//   4. ATOMICIDADE POR PREFIXO: falha injetada depois de cada uma das k = 0..3 sentenças → nenhuma coluna, CHECK nem
//      índice fica (é o que `BEGIN;`/`COMMIT;` no arquivo garante — D-MIGRACAO-COM-TRANSACAO-EXPLICITA);
//   5. o rodapé de ROLLBACK devolve o catálogo ao estado "antes" sem perder linha do ledger;
//   6. as bases e o diretório temporário criados aqui são derrubados no fim.
// Nenhum papel de banco é criado aqui: a prova sob papel NOSUPERUSER NOBYPASSRLS mora em
// tests/charging-item-terms-db.test.ts (T-14). Este drill roda como dono da base própria e descartável.

const MIGRATION_NAME = "20261205202712_m03_03b_charge_item_provenance";
const DEPENDENT_MIGRATIONS = new Set(["20261219225500_m03_03_f6_author_cap_base"]);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const MIGRATIONS = path.join(ROOT, "prisma/migrations");
const MIGRATION_PATH = path.join(MIGRATIONS, MIGRATION_NAME, "migration.sql");
const connectionString = process.env.DATABASE_URL;

const COLUNAS = ["billing_mode", "cap_applied", "franchise_applied", "informed_quantity", "service_catalog_id"] as const;
const CHECKS = [
  "process_charges_cap_applied_nonnegative",
  "process_charges_charged_not_above_informed",
  "process_charges_franchise_applied_nonnegative",
  "process_charges_informed_quantity_nonnegative",
] as const;
const INDICE = "process_charges_tenant_id_process_id_service_catalog_id_idx";

function lerArquivo(caminho: string): string {
  return readFileSync(caminho, "utf8").replace(/\r\n/g, "\n");
}

function lerMigracao(): { corpo: string; rodape: string[] } {
  const texto = lerArquivo(MIGRATION_PATH);
  const corte = texto.indexOf("\n-- ROLLBACK");
  assert.ok(corte > 0, "rodapé -- ROLLBACK ausente");
  const rodape = texto
    .slice(corte)
    .split("\n")
    .filter((linha) => linha.startsWith("--   "))
    .map((linha) => linha.slice("--   ".length));
  return { corpo: texto.slice(0, corte), rodape };
}

// Sentenças do corpo (sem comentários de linha; a migração não tem corpo de função nem aspas-dólar).
function sentencas(corpo: string): string[] {
  return corpo
    .split("\n")
    .filter((linha) => !linha.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((parte) => parte.trim())
    .filter(Boolean)
    .map((parte) => `${parte};`);
}

// O SQL com uma falha injetada logo depois da k-ésima sentença entre BEGIN e COMMIT (k = 0 → antes da primeira).
function quebradaNoPrefixo(k: number): string {
  const todas = sentencas(lerMigracao().corpo);
  const meio = todas.slice(1, -1);
  return [todas[0], ...meio.slice(0, k), `SELECT 1 FROM public.m03_03b_falha_prefixo_${k};`, ...meio.slice(k), todas.at(-1)].join("\n\n") + "\n";
}

test("T-15 (forma): BEGIN, 3 sentenças, COMMIT — e só ADD COLUMN, ADD CONSTRAINT e CREATE INDEX", () => {
  const todas = sentencas(lerMigracao().corpo);
  assert.equal(todas[0], "BEGIN;");
  assert.equal(todas.at(-1), "COMMIT;");
  const meio = todas.slice(1, -1);
  assert.equal(meio.length, 3, `esperava 3 sentenças entre BEGIN e COMMIT; achei ${meio.length}`);
  assert.match(meio[0]!, /^ALTER TABLE public\."process_charges"\s+ADD COLUMN/);
  assert.match(meio[1]!, /^ALTER TABLE public\."process_charges"\s+ADD CONSTRAINT/);
  assert.match(meio[2]!, new RegExp(`^CREATE INDEX "${INDICE}"`));
  assert.ok(!/\b(DROP|UPDATE|DELETE|RENAME|ALTER COLUMN)\b/i.test(meio.join("\n")), "aditiva: nada removido, renomeado nem reescrito");
});

test("T-15 (rodapé): o ROLLBACK nomeia o índice, os 4 CHECKs e as 5 colunas, e nada mais", () => {
  const { rodape } = lerMigracao();
  assert.equal(rodape.length, 10, `10 sentenças no rodapé; achei ${rodape.length}`);
  assert.equal(rodape[0], `DROP INDEX IF EXISTS "${INDICE}";`);
  for (const sentenca of rodape.slice(1)) {
    assert.match(sentenca, /^ALTER TABLE "process_charges" DROP (CONSTRAINT|COLUMN) IF EXISTS "/);
  }
  for (const nome of [...CHECKS, ...COLUNAS]) assert.ok(rodape.some((s) => s.includes(`"${nome}"`)), `o rodapé derruba ${nome}`);
  assert.ok(!rodape.some((s) => /\bDROP (TABLE|DATABASE|TRIGGER|FUNCTION)\b/.test(s)), "o rodapé não derruba tabela, base, gatilho nem função");
});

if (!connectionString) {
  test("B-LEG-M03-03b drill exige DATABASE_URL", { skip: "Defina DATABASE_URL para o drill em base própria." });
} else {
  const sufixo = randomUUID().replaceAll("-", "").slice(0, 10);
  const baseName = (decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")) || "postgres").slice(0, 26);
  const nomeBase = (rotulo: string): string => `${baseName}_m03b${rotulo}_${sufixo}`.slice(0, 63);
  const urlDe = (nome: string): string => {
    const url = new URL(connectionString);
    url.pathname = `/${nome}`;
    return url.toString();
  };
  const TEMPLATE = nomeBase("t");
  const bases: string[] = [];
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "m0303b-drill-"));
  const require = createRequire(path.join(ROOT, "package.json"));
  const prismaCli = require.resolve("prisma/build/index.js");
  const prismaConfigModule = require.resolve("prisma/config");

  type PgClient = InstanceType<typeof Client>;
  type Semente = { tenantId: string; processId: string };
  let sementes: Semente[] = [];
  let ledgerAntes: unknown[] = [];

  const SELECT_LEDGER = `SELECT id, tenant_id, process_id, kind, period_seq, ref_date::text AS ref_date, quantity::text AS quantity,
                                unit_amount::text AS unit_amount, total_amount::text AS total_amount, currency, tariff_id
                           FROM process_charges ORDER BY id`;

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
      if (DEPENDENT_MIGRATIONS.has(entrada)) continue;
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

  const contar = async (db: PgClient): Promise<{ colunas: number; checks: number; indice: number }> => ({
    colunas:
      (await db.query(`SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='process_charges' AND column_name = ANY($1::text[])`, [[...COLUNAS]]))
        .rowCount ?? 0,
    checks: (await db.query(`SELECT 1 FROM pg_constraint WHERE contype='c' AND conname = ANY($1::text[])`, [[...CHECKS]])).rowCount ?? 0,
    indice: (await db.query(`SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname = $1`, [INDICE])).rowCount ?? 0,
  });

  const inserirEncargo = (db: PgClient, s: Semente, extra: Record<string, string | null> = {}) => {
    const colunas = ["tenant_id", "process_id", "kind", "quantity", "unit_amount", "total_amount", ...Object.keys(extra)];
    const valores = [s.tenantId, s.processId, "ADDITIONAL", "2.00", "10.50", "21.00", ...Object.values(extra)];
    return db.query(`INSERT INTO process_charges (${colunas.join(", ")}) VALUES (${colunas.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, valores);
  };

  test("T-15 (base antes): todas as migrações menos a do bloco, com 2 organizações e encargos já lançados", async () => {
    await comAdmin((admin) => admin.query(`CREATE DATABASE "${TEMPLATE}" TEMPLATE template0`));
    bases.push(TEMPLATE);
    migrateDeploy(TEMPLATE, montarMigracoes("antes", null));
    const db = await conectar(TEMPLATE);
    try {
      assert.deepEqual(await contar(db), { colunas: 0, checks: 0, indice: 0 }, "a base 'antes' não tem nada do bloco");
      sementes = [];
      for (const indice of [0, 1]) {
        const marca = `m03b-${sufixo}-${indice}`;
        const tenant = (await db.query<{ id: string }>(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, [marca])).rows[0]!;
        const profileId = (
          await db.query<{ id: string }>(
            `INSERT INTO jurisdiction_profiles
               (tenant_id, name, scope, owner_notif_days, notice_edict_day, auction_eligible_day, auction_edict_business_days,
                daily_model, daily_cap, release_requirements)
             VALUES ($1, $2, 'PUBLIC_AGREEMENT', 5, 10, 60, 15, 'ROLLING_24H', 'SIX_MONTHS',
                     '[{"code":"crlv","label":"CRLV","required":true}]'::jsonb) RETURNING id`,
            [tenant.id, `Perfil ${marca}`],
          )
        ).rows[0]!.id;
        const processId = (
          await db.query<{ id: string }>(
            `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_unidentified, unidentified_reason, status, origin_authority)
             VALUES ($1::uuid, $2::uuid, true, 'Drill B-LEG-M03-03b', 'IN_REMOVAL', 'Órgão') RETURNING id`,
            [tenant.id, profileId],
          )
        ).rows[0]!.id;
        const semente = { tenantId: tenant.id, processId };
        await inserirEncargo(db, semente);
        await db.query(
          `INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount)
           VALUES ($1, $2, 'DAILY', 1, '2026-12-01', 1, 30, 30)`,
          [tenant.id, processId],
        );
        sementes.push(semente);
      }
      ledgerAntes = (await db.query(SELECT_LEDGER)).rows;
      assert.equal(ledgerAntes.length, 4);
    } finally {
      await db.end();
    }
  });

  test("T-15/A-09 (catálogo): as 5 colunas, os 4 CHECKs e o índice pelo nome e pela definição inteira", async () => {
    const { nome, db } = await baseMigrada("cat");
    try {
      const colunas = (
        await db.query(
          `SELECT column_name, data_type, is_nullable, column_default, numeric_precision, numeric_scale
             FROM information_schema.columns
            WHERE table_schema='public' AND table_name='process_charges' AND column_name = ANY($1::text[])
            ORDER BY column_name`,
          [[...COLUNAS]],
        )
      ).rows;
      const nula = { is_nullable: "YES", column_default: null };
      assert.deepEqual(colunas, [
        { column_name: "billing_mode", data_type: "text", ...nula, numeric_precision: null, numeric_scale: null },
        { column_name: "cap_applied", data_type: "numeric", ...nula, numeric_precision: 20, numeric_scale: 6 },
        { column_name: "franchise_applied", data_type: "numeric", ...nula, numeric_precision: 20, numeric_scale: 6 },
        { column_name: "informed_quantity", data_type: "numeric", ...nula, numeric_precision: 12, numeric_scale: 2 },
        { column_name: "service_catalog_id", data_type: "uuid", ...nula, numeric_precision: null, numeric_scale: null },
      ]);
      const checks = (
        await db.query(`SELECT conname, pg_get_constraintdef(oid) AS definicao FROM pg_constraint WHERE contype='c' AND conname = ANY($1::text[]) ORDER BY conname`, [
          [...CHECKS],
        ])
      ).rows;
      assert.deepEqual(checks, [
        { conname: "process_charges_cap_applied_nonnegative", definicao: "CHECK (((cap_applied IS NULL) OR (cap_applied >= (0)::numeric)))" },
        { conname: "process_charges_charged_not_above_informed", definicao: "CHECK (((informed_quantity IS NULL) OR (quantity <= informed_quantity)))" },
        { conname: "process_charges_franchise_applied_nonnegative", definicao: "CHECK (((franchise_applied IS NULL) OR (franchise_applied >= (0)::numeric)))" },
        { conname: "process_charges_informed_quantity_nonnegative", definicao: "CHECK (((informed_quantity IS NULL) OR (informed_quantity >= (0)::numeric)))" },
      ]);
      const indice = (await db.query(`SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname = $1`, [INDICE])).rows;
      assert.deepEqual(indice, [
        { indexdef: `CREATE INDEX ${INDICE} ON public.process_charges USING btree (tenant_id, process_id, service_catalog_id)` },
      ]);
      // Referência SOLTA (como tariff_id): nenhuma FK nova em process_charges.service_catalog_id.
      const fks = (
        await db.query(
          `SELECT conname FROM pg_constraint WHERE contype='f' AND conrelid='public.process_charges'::regclass
             AND pg_get_constraintdef(oid) LIKE '%service_catalog_id%'`,
        )
      ).rows;
      assert.deepEqual(fks, []);
    } finally {
      await db.end();
      await derrubarBase(nome);
    }
  });

  test("T-15/A-09 (nada retroage + CHECKs): o ledger antigo fica igual com as colunas novas NULL; o CHECK recusa cobrada > informada", async () => {
    const { nome, db } = await baseMigrada("retro");
    try {
      assert.deepEqual((await db.query(SELECT_LEDGER)).rows, ledgerAntes, "a migração não reescreveu nenhuma linha");
      const novas = (await db.query(`SELECT ${COLUNAS.join(", ")} FROM process_charges`)).rows;
      assert.equal(novas.length, 4);
      for (const linha of novas) assert.deepEqual(Object.values(linha), [null, null, null, null, null]);

      const [s] = sementes as [Semente];
      const recusa = async (extra: Record<string, string>, ...constraints: string[]) => {
        await assert.rejects(inserirEncargo(db, s, extra), (error: unknown) => {
          const e = error as { code?: string; constraint?: string };
          return e.code === "23514" && constraints.includes(e.constraint ?? "");
        }, `${JSON.stringify(extra)} devia cair em ${constraints.join(" ou ")}`);
      };
      await recusa({ informed_quantity: "1.99" }, "process_charges_charged_not_above_informed");
      // Informada negativa viola os DOIS CHECKs (a cobrada nunca é negativa); o Postgres reporta um deles.
      await recusa({ informed_quantity: "-1.00" }, "process_charges_informed_quantity_nonnegative", "process_charges_charged_not_above_informed");
      await recusa({ franchise_applied: "-0.01" }, "process_charges_franchise_applied_nonnegative");
      await recusa({ cap_applied: "-0.01" }, "process_charges_cap_applied_nonnegative");
      // Controles: cobrada = informada passa; cobrada < informada passa; sem informada (linha manual) passa.
      for (const extra of [{ informed_quantity: "2.00" }, { informed_quantity: "30.00", franchise_applied: "28.000000" }, {}]) {
        assert.equal((await inserirEncargo(db, s, extra)).rowCount, 1, JSON.stringify(extra));
      }
    } finally {
      await db.end();
      await derrubarBase(nome);
    }
  });

  for (const k of [0, 1, 2, 3]) {
    test(`T-15 (atomicidade por prefixo k=${k}): falha depois de ${k} sentença(s) não deixa nada aplicado`, async () => {
      const nome = await clonar(`p${k}`);
      const quebrada = quebradaNoPrefixo(k);
      assert.ok(quebrada.includes(`m03_03b_falha_prefixo_${k}`), "a injeção da falha entrou");
      let db: PgClient | undefined;
      try {
        assert.throws(() => migrateDeploy(nome, montarMigracoes(`p${k}`, quebrada)));
        db = await conectar(nome);
        assert.deepEqual(await contar(db), { colunas: 0, checks: 0, indice: 0 }, `prefixo ${k}: nada do bloco ficou`);
        assert.deepEqual((await db.query(SELECT_LEDGER)).rows, ledgerAntes, "o ledger segue intacto");
        const registro = await db.query<{ finished: boolean }>(`SELECT finished_at IS NOT NULL AS finished FROM _prisma_migrations WHERE migration_name = $1`, [
          MIGRATION_NAME,
        ]);
        assert.deepEqual(registro.rows, [{ finished: false }], "a migração fica registrada como falha (resolve --rolled-back)");
      } finally {
        await db?.end();
        await derrubarBase(nome);
      }
    });
  }

  test("T-15 (rollback): o rodapé devolve o catálogo ao estado anterior sem perder linha do ledger", async () => {
    const { nome, db } = await baseMigrada("rb");
    try {
      const [s] = sementes as [Semente];
      const nova = (await inserirEncargo(db, s, { informed_quantity: "2.00", billing_mode: "UNIT", service_catalog_id: randomUUID() })).rows[0]!.id;
      assert.deepEqual(await contar(db), { colunas: 5, checks: 4, indice: 1 }, "controle: tudo aplicado antes do rollback");
      const { rodape } = lerMigracao();
      await db.query("BEGIN");
      try {
        for (const sentenca of rodape) await db.query(sentenca);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
      assert.deepEqual(await contar(db), { colunas: 0, checks: 0, indice: 0 });
      assert.deepEqual(
        (await db.query(`${SELECT_LEDGER.replace("ORDER BY id", "WHERE id <> $1 ORDER BY id")}`, [nova])).rows,
        ledgerAntes,
        "as linhas antigas sobrevivem",
      );
      assert.equal((await db.query(`SELECT 1 FROM process_charges WHERE id = $1`, [nova])).rowCount, 1, "a linha lançada depois também (ledger não apaga)");
    } finally {
      await db.end();
      await derrubarBase(nome);
    }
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
