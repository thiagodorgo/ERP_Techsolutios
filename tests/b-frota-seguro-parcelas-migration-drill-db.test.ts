// clseguro-2812 · B-FROTA-INTERLIGADA F4-SEGURO — DRILL DA MIGRAÇÃO `source_installment` (emenda 28/12:
// alteração de índice NOMEADA + perfuração por prefixo/estado-final com a migração LITERAL).
// RODA SÓ NO GITHUB (CI com DATABASE_URL); local sem Postgres pula inteiro.
//
// A migração 20270118140000_financial_title_source_installment:
//   • ADD COLUMN source_installment INTEGER (aditivo, sem backfill → linhas antigas ficam NULL);
//   • ADD CONSTRAINT financial_titles_source_installment_chk (NULL ou source_id + 1..99);
//   • DROP do índice ÚNICO financial_titles_source_direction_active_key (20260822000000);
//   • CREATE de DOIS índices parciais: single (installment IS NULL) e installment (installment IS NOT NULL).
//
// O que se prova — objeto de banco pelo NOME e pelo TEXTO INTEIRO normalizado (nunca `some(regex)`):
//   1) antes: coluna/CHECK/índices novos AUSENTES, índice antigo PRESENTE, linhas antigas intactas;
//   2) aplicada: coluna INTEGER nullable sem default; CHECK pelo texto inteiro; índice antigo SOMENTE;
//      os DOIS novos pelo indexdef inteiro (inclusive o predicado PARCIAL); linhas antigas byte a byte
//      (to_jsonb menos source_installment, nem updated_at mudou);
//   3) DML adversarial: duplicata single → 23505 no single; duplicata de parcela → 23505 no installment;
//      parcelas distintas coexistem; single + agenda coexistem NO BANCO (o app barra a mistura); CHECK
//      recusa parcela sem source_id, 0 e 100;
//   4) falha em QUALQUER prefixo (k=0..5) não deixa resto — o índice antigo VOLTA (BEGIN/COMMIT atômico);
//   5) o rodapé `-- ROLLBACK` restaura o índice antigo (indexdef inteiro) e some com coluna/CHECK/índices
//      novos; título lançado depois do bloco permanece (menos a coluna derrubada).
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

const MIGRATION_NAME = "20270118140000_financial_title_source_installment";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = path.join(ROOT, "prisma/migrations");
const MIGRATION_PATH = path.join(MIGRATIONS, MIGRATION_NAME, "migration.sql");
const connectionString = process.env.DATABASE_URL;

const COLUNA = "source_installment";
const CHECK = "financial_titles_source_installment_chk";
const OLD_KEY = "financial_titles_source_direction_active_key";
const SINGLE_KEY = "financial_titles_source_single_active_key";
const INSTALLMENT_KEY = "financial_titles_source_installment_active_key";

// Texto inteiro normalizado (pg_get_indexdef / pg_get_constraintdef) — conferido por igualdade, não regex.
// O indexdef do índice ANTIGO não é chutado: é capturado da base "antes" e comparado byte a byte na volta
// (assertAntes). Só os DOIS índices NOVOS (que EU crio) são conferidos contra o texto previsto aqui.
const SINGLE_DEF = `CREATE UNIQUE INDEX financial_titles_source_single_active_key ON public.financial_titles USING btree (tenant_id, source_type, source_id, direction) WHERE ((deleted_at IS NULL) AND (source_id IS NOT NULL) AND (source_installment IS NULL))`;
const INSTALLMENT_DEF = `CREATE UNIQUE INDEX financial_titles_source_installment_active_key ON public.financial_titles USING btree (tenant_id, source_type, source_id, direction, source_installment) WHERE ((deleted_at IS NULL) AND (source_id IS NOT NULL) AND (source_installment IS NOT NULL))`;
const CHECK_DEF = `CHECK (((source_installment IS NULL) OR ((source_id IS NOT NULL) AND (source_installment >= 1) AND (source_installment <= 99))))`;
const norm = (texto: string) => texto.replace(/\s+/g, " ").trim();

function lerArquivo(caminho: string): string {
  return readFileSync(caminho, "utf8").replace(/\r\n/g, "\n");
}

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

// Falha injetada logo depois da k-ésima sentença entre BEGIN e COMMIT (k=0 → antes da primeira).
function quebradaNoPrefixo(k: number): string {
  const meio = sentencas.slice(1, -1);
  return [sentencas[0], ...meio.slice(0, k), `SELECT 1 FROM public.frota_seguro_falha_${k};`, ...meio.slice(k), sentencas.at(-1)].join("\n\n") + "\n";
}

if (!connectionString) {
  test("[F4-SEGURO] drill exige DATABASE_URL", { skip: "Defina DATABASE_URL para o drill em base própria." });
} else {
  const sufixo = randomUUID().replaceAll("-", "").slice(0, 10);
  const baseName = (decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, "")) || "postgres").slice(0, 26);
  const nomeBase = (rotulo: string): string => `${baseName}_segd${rotulo}_${sufixo}`.slice(0, 63);
  const urlDe = (nome: string): string => {
    const url = new URL(connectionString);
    url.pathname = `/${nome}`;
    return url.toString();
  };
  const TEMPLATE = nomeBase("t");
  const bases: string[] = [];
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "seguro-drill-"));
  const require = createRequire(path.join(ROOT, "package.json"));
  const prismaCli = require.resolve("prisma/build/index.js");
  const prismaConfigModule = require.resolve("prisma/config");

  type PgClient = InstanceType<typeof Client>;
  let ledgerAntes: unknown[] = [];
  let oldIndexdef = "";
  let contexto = { tenantId: "", s1: "", s2: "" };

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

  // Estado dos objetos do bloco: coluna, CHECK e os três índices, pelo texto inteiro.
  const objetos = async (db: PgClient) => {
    const coluna = (
      await db.query(
        `SELECT a.attname AS nome, format_type(a.atttypid, a.atttypmod) AS tipo, a.attnotnull AS obrigatoria,
                pg_get_expr(d.adbin, d.adrelid) AS padrao
           FROM pg_attribute a
           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = 'public.financial_titles'::regclass AND a.attname = $1`,
        [COLUNA],
      )
    ).rows.filter((r: { nome: string }) => r.nome === COLUNA);
    const check = (
      await db.query(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = 'public.financial_titles'::regclass AND conname = $1`,
        [CHECK],
      )
    ).rows.map((r: { def: string }) => norm(r.def));
    const idx = (
      await db.query(
        `SELECT indexname, indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND tablename = 'financial_titles' AND indexname = ANY($1::text[])`,
        [[OLD_KEY, SINGLE_KEY, INSTALLMENT_KEY]],
      )
    ).rows.reduce<Record<string, string>>((acc, r: { indexname: string; indexdef: string }) => {
      acc[r.indexname] = norm(r.indexdef);
      return acc;
    }, {});
    return { coluna, check, idx };
  };

  type Objetos = Awaited<ReturnType<typeof objetos>>;
  // Estado ANTES do bloco (e pós-rollback / pós-falha): nada do que a migração cria, e o índice antigo de pé.
  // Quando `compararAntigo`, o indexdef do antigo tem de bater byte a byte com o capturado da base "antes"
  // (prova que o DROP voltou no rollback da transação e que o rodapé o recriou idêntico).
  const assertAntes = (objs: Objetos, compararAntigo: boolean, rotulo: string) => {
    assert.equal(objs.coluna.length, 0, `${rotulo}: coluna ausente`);
    assert.deepEqual(objs.check, [], `${rotulo}: CHECK ausente`);
    assert.equal(objs.idx[SINGLE_KEY], undefined, `${rotulo}: single ausente`);
    assert.equal(objs.idx[INSTALLMENT_KEY], undefined, `${rotulo}: installment ausente`);
    assert.equal(typeof objs.idx[OLD_KEY], "string", `${rotulo}: índice antigo presente`);
    if (compararAntigo) assert.equal(objs.idx[OLD_KEY], oldIndexdef, `${rotulo}: índice antigo byte a byte`);
  };

  const ledgerSql = `SELECT to_jsonb(t) - 'source_installment' AS linha FROM financial_titles t ORDER BY created_at, id`;

  // Semeia na base ANTES do bloco (sem a coluna source_installment): cinco títulos antigos que provam a
  // compatibilidade do predicado parcial — single ativo, outra origem, deletado da mesma chave, e dois sem origem.
  async function semear(db: PgClient): Promise<{ tenantId: string; s1: string; s2: string }> {
    const marca = `segd-${randomUUID().slice(0, 8)}`;
    const tenantId = (await db.query<{ id: string }>(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, [marca])).rows[0]!.id;
    const s1 = randomUUID();
    const s2 = randomUUID();
    const inserir = (
      direction: string, partyType: string, sourceType: string | null, sourceId: string | null, deleted: boolean,
    ) => db.query(
      `INSERT INTO financial_titles
         (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount,
          status, competencia, source_type, source_id, deleted_at)
       VALUES ($1::uuid, $2, $3, 'Seguradora sintética', 333.34, 'BRL', now(), now(), 0, 'open', '2027-01',
               $4, $5::uuid, ${deleted ? "now()" : "NULL"})`,
      [tenantId, direction, partyType, sourceType, sourceId],
    );
    await inserir("payable", "supplier", "insurance_policy", s1, false); // t1: single ativo (ocupa antigo e single)
    await inserir("payable", "supplier", "fuel_log", s2, false);          // t2: single ativo de outra origem
    await inserir("payable", "supplier", "insurance_policy", s1, true);   // t3: mesma chave de t1, DELETADO (fora do predicado)
    await inserir("receivable", "customer", null, null, false);           // t4: sem origem
    await inserir("receivable", "customer", null, null, false);           // t5: sem origem
    return { tenantId, s1, s2 };
  }

  test("[F4-SEGURO] migração por prefixo, volta e linhas antigas iguais (índice NOMEADO trocado)", async (t) => {
    await t.test("base antes: títulos antigos, índice único vigente, nada do bloco", async () => {
      await comAdmin((admin) => admin.query(`CREATE DATABASE "${TEMPLATE}" TEMPLATE template0`));
      bases.push(TEMPLATE);
      migrateDeploy(TEMPLATE, montarMigracoes("antes", null));
      const db = await conectar(TEMPLATE);
      try {
        contexto = await semear(db);
        const objs = await objetos(db);
        assertAntes(objs, false, "antes");
        oldIndexdef = objs.idx[OLD_KEY]!;
        ledgerAntes = (await db.query(ledgerSql)).rows;
        assert.equal(ledgerAntes.length, 5, "cinco títulos antigos semeados");
      } finally {
        await db.end();
      }
    });

    await t.test("aplicada: coluna INTEGER nullable, CHECK e DOIS índices pelo texto inteiro, linhas intactas", async () => {
      const { nome, db } = await baseMigrada("ok");
      try {
        const objs = await objetos(db);
        assert.equal(objs.coluna.length, 1, "source_installment existe");
        assert.equal(objs.coluna[0]!.tipo, "integer");
        assert.equal(objs.coluna[0]!.obrigatoria, false, "aditivo: nullable");
        assert.equal(objs.coluna[0]!.padrao, null, "sem default → linhas antigas ficam NULL");
        assert.deepEqual(objs.check, [CHECK_DEF], "CHECK pelo texto inteiro");
        assert.equal(objs.idx[OLD_KEY], undefined, "índice antigo SAIU");
        assert.equal(objs.idx[SINGLE_KEY], SINGLE_DEF, "single pelo indexdef inteiro (predicado parcial)");
        assert.equal(objs.idx[INSTALLMENT_KEY], INSTALLMENT_DEF, "installment pelo indexdef inteiro (predicado parcial)");

        assert.deepEqual((await db.query(ledgerSql)).rows, ledgerAntes, "linhas antigas byte a byte (nem updated_at mudou)");
        assert.deepEqual(
          (await db.query(`SELECT source_installment FROM financial_titles ORDER BY created_at, id`)).rows,
          [{ source_installment: null }, { source_installment: null }, { source_installment: null }, { source_installment: null }, { source_installment: null }],
          "sem backfill: tudo NULL",
        );

        // DML adversarial — a identidade vive no banco, não só no texto do indexdef.
        const { tenantId, s1 } = contexto;
        const insert = (installment: number | null, sourceId: string | null = s1, sourceType = "insurance_policy", deleted = false) =>
          db.query(
            `INSERT INTO financial_titles
               (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount,
                status, competencia, source_type, source_id, deleted_at, source_installment)
             VALUES ($1::uuid, 'payable', 'supplier', 'Seguradora sintética', 100, 'BRL', now(), now(), 0, 'open',
                     '2027-02', $2, $3::uuid, ${deleted ? "now()" : "NULL"}, $4)`,
            [tenantId, sourceType, sourceId, installment],
          );
        // single duplicado (NULL) colide no SINGLE, não no antigo (que saiu).
        await assert.rejects(insert(null), (e: { code?: string; constraint?: string }) => e.code === "23505" && e.constraint === SINGLE_KEY);
        // parcelas 1 e 2 da MESMA origem coexistem (chaves distintas)...
        await insert(1);
        await insert(2);
        // ...mas duas ativas da MESMA parcela colidem no INSTALLMENT.
        await assert.rejects(insert(1), (e: { code?: string; constraint?: string }) => e.code === "23505" && e.constraint === INSTALLMENT_KEY);
        // deletada fica fora do predicado: outra parcela 1 deletada não colide.
        await insert(1, s1, "insurance_policy", true);
        // single + agenda coexistem NO BANCO (o app barra a mistura na pré-checa, não o índice).
        const mistos = (await db.query(`SELECT count(*)::int AS n FROM financial_titles WHERE source_id = $1::uuid AND deleted_at IS NULL`, [s1])).rows[0]!;
        assert.equal(mistos.n, 3, "t1 (single) + parcela 1 + parcela 2 ativos da mesma origem");
        // CHECK: parcela sem source_id, 0 e 100 são recusados.
        await assert.rejects(insert(1, null), (e: { code?: string; constraint?: string }) => e.code === "23514" && e.constraint === CHECK);
        await assert.rejects(insert(0), (e: { code?: string; constraint?: string }) => e.code === "23514" && e.constraint === CHECK);
        await assert.rejects(insert(100), (e: { code?: string; constraint?: string }) => e.code === "23514" && e.constraint === CHECK);
      } finally {
        await db.end();
        await derrubarBase(nome);
      }
    });

    for (const k of [0, 1, 2, 3, 4, 5]) {
      await t.test(`falha depois de ${k} sentença(s): nada fica, índice antigo volta`, async () => {
        assert.equal(sentencas.length, 7, "BEGIN, ADD COLUMN, ADD CONSTRAINT, DROP INDEX, CREATE single, CREATE installment, COMMIT");
        const nome = await clonar(`p${k}`);
        const quebrada = quebradaNoPrefixo(k);
        assert.equal(quebrada.split(";").length, sentencas.length + 2, "a falha entrou, e só ela");
        assert.throws(() => migrateDeploy(nome, montarMigracoes(`p${k}`, quebrada)));
        const db = await conectar(nome);
        try {
          assertAntes(await objetos(db), true, `prefixo ${k}`);
          assert.deepEqual((await db.query(ledgerSql)).rows, ledgerAntes, "linhas antigas intactas");
          const registro = await db.query(`SELECT finished_at IS NOT NULL AS concluida FROM _prisma_migrations WHERE migration_name = $1`, [MIGRATION_NAME]);
          assert.deepEqual(registro.rows, [{ concluida: false }], "o bloco começou e falhou");
        } finally {
          await db.end();
          await derrubarBase(nome);
        }
      });
    }

    await t.test("volta: o rodapé restaura o índice antigo e some com coluna/CHECK/índices novos", async () => {
      const { nome, db } = await baseMigrada("rb");
      try {
        // Um título de agenda lançado DEPOIS do bloco, com origem NOVA (s3) para não colidir com t1 na volta.
        const s3 = randomUUID();
        await db.query(
          `INSERT INTO financial_titles
             (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount,
              status, competencia, source_type, source_id, source_installment)
           VALUES ($1::uuid, 'payable', 'supplier', 'Seguradora sintética', 100, 'BRL', now(), now(), 0, 'open',
                   '2027-02', 'insurance_policy', $2::uuid, 1)`,
          [contexto.tenantId, s3],
        );
        assert.equal(rodape.length, 5, "drop installment, drop single, create antigo, drop constraint, drop column");
        await db.query(["BEGIN;", ...rodape, "COMMIT;"].join("\n"));
        assertAntes(await objetos(db), true, "volta");
        // A coluna caiu; o título lançado depois permanece (agora sem source_installment).
        const depois = (await db.query(`SELECT count(*)::int AS n FROM financial_titles WHERE source_id = $1::uuid`, [s3])).rows[0]!;
        assert.equal(depois.n, 1, "título pós-bloco sobrevive ao rollback");
        const antigas = (await db.query(ledgerSql)).rows.filter((r: { linha: { source_id: string | null } }) => r.linha.source_id !== s3);
        assert.deepEqual(antigas, ledgerAntes, "as linhas antigas voltaram intactas");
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
