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

// B-LEG-M03-03a — DRILL DA MIGRAÇÃO `20261205120000_m03_03a_daily_date_regime` (T-07/A-01 do plano v3).
//
// Regra de casa (§3 do plano): mutação no SQL da migração só é vista por quem RELÊ o arquivo e o EXECUTA numa
// base própria a cada rodada — a suíte `-db` comum roda sobre a base que a CI migrou uma vez e não vê nada.
// Por isso este arquivo:
//   1. monta UMA base "antes" (todas as migrações MENOS a do bloco) com 2 organizações, cada uma com perfil,
//      serviço de diária e processo já aberto (retrato antigo gravado);
//   2. clona essa base por TEMPLATE para cada cenário e roda `prisma migrate deploy` com a migração lida do disco
//      (inteira, quebrada de propósito, ou com o rodapé de rollback);
//   3. confere o catálogo POR NOME E POR DEFINIÇÃO INTEIRA — colunas (tipo, nulidade, default, precisão),
//      `pg_get_constraintdef` dos dois CHECKs e `prosrc` das duas funções comparado byte a byte com o que o
//      arquivo declara. Nada de `some(regex)` sobre o catálogo;
//   4. derruba as bases no fim (o diretório temporário é o que este próprio teste criou).
//
// Nenhum papel de banco é criado aqui: a prova sob papel de runtime NOSUPERUSER NOBYPASSRLS mora em
// tests/charging-date-regime-db.test.ts (T-06). Este drill roda como dono da base própria e descartável.

const MIGRATION_NAME = "20261205120000_m03_03a_daily_date_regime";
const MIGRACAO_ENTRADA_03C = "20261211150000_m03_03c_entry_composition";
const MIGRACAO_RECONCILIACAO = "20270108033200_provider_reconciliation_tenant_rls";
const MIGRACAO_ISENCAO_RECIBO = "20270117010100_charging_entry_exemption_reason";
const RETRATO_NAME = "20260901100000_impound_process_regime_snapshot";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const MIGRATIONS = path.join(ROOT, "prisma/migrations");
const MIGRATION_PATH = path.join(MIGRATIONS, MIGRATION_NAME, "migration.sql");
const RETRATO_PATH = path.join(MIGRATIONS, RETRATO_NAME, "migration.sql");
const connectionString = process.env.DATABASE_URL;

// ── splitter (cópia local: importar de outro arquivo de teste registraria os testes DELE nesta suíte) ───────
function splitNaive(sql: string): string[] {
  return sql.split(";").map((part) => part.trim()).filter(Boolean);
}

// Splitter que respeita aspas-dólar ($tag$ … $tag$) e comentários de linha: corpo de função não se parte.
function splitRespectingDollarQuotes(sql: string): string[] {
  const out: string[] = [];
  let start = 0;
  let dollarTag: string | undefined;
  for (let i = 0; i < sql.length; i += 1) {
    if (!dollarTag && sql[i] === "-" && sql[i + 1] === "-") {
      const eol = sql.indexOf("\n", i);
      i = eol === -1 ? sql.length : eol;
      continue;
    }
    if (sql[i] === "$") {
      const match = sql.slice(i).match(/^\$[A-Za-z0-9_]*\$/);
      if (match) {
        if (!dollarTag) dollarTag = match[0];
        else if (dollarTag === match[0]) dollarTag = undefined;
        i += match[0].length - 1;
        continue;
      }
    }
    if (sql[i] === ";" && !dollarTag) {
      out.push(sql.slice(start, i + 1).trim());
      start = i + 1;
    }
  }
  const tail = sql.slice(start).trim();
  if (tail && !/^(--[^\n]*\n?\s*)*$/.test(tail)) out.push(tail);
  return out;
}

const semComentarios = (sentenca: string): string => sentenca.replace(/^(\s*--[^\n]*\n)+/, "").trim();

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

// Corpo (prosrc) declarado no arquivo, entre as aspas-dólar da função.
function corpoDeclarado(texto: string, funcao: string, tag: string): string {
  const re = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\."${funcao}"\\(\\)[\\s\\S]*?\\$${tag}\\$([\\s\\S]*?)\\$${tag}\\$`);
  const match = re.exec(texto);
  assert.ok(match, `corpo declarado de ${funcao} não achado em $${tag}$`);
  return match[1]!;
}

const CORPOS_NOVOS = {
  stamp: () => corpoDeclarado(lerMigracao().corpo, "impound_process_regime_stamp", "m0303astamp"),
  immutable: () => corpoDeclarado(lerMigracao().corpo, "impound_process_regime_immutable", "m0303aimmut"),
};
const CORPOS_ANTIGOS = {
  stamp: () => corpoDeclarado(lerArquivo(RETRATO_PATH), "impound_process_regime_stamp", "b12stamp"),
  immutable: () => corpoDeclarado(lerArquivo(RETRATO_PATH), "impound_process_regime_immutable", "b12immut"),
};

// As duas sentenças CREATE FUNCTION do retrato, como CREATE OR REPLACE — é o passo 1 do rollback do rodapé.
function restauracaoDosCorpos(): string[] {
  const sentencas = splitRespectingDollarQuotes(lerArquivo(RETRATO_PATH))
    .map(semComentarios)
    .filter((sentenca) => sentenca.startsWith("CREATE FUNCTION"));
  assert.equal(sentencas.length, 2, "o retrato declara duas funções");
  return sentencas.map((sentenca) => sentenca.replace(/^CREATE FUNCTION/, "CREATE OR REPLACE FUNCTION"));
}

const COLUNAS = {
  impound: ["regime_daily_date_midnight_rule", "regime_daily_date_overnight_rule", "regime_daily_free_allowance", "regime_daily_quantity_cap"],
  perfil: ["daily_date_midnight_rule", "daily_date_overnight_rule"],
} as const;
const CHECKS = ["impound_processes_regime_daily_free_allowance_nonnegative", "impound_processes_regime_daily_quantity_cap_nonnegative"] as const;

test("T-07 (splitter): 5 sentenças entre BEGIN e COMMIT, e os dois corpos de função não se partem", () => {
  const sentencas = splitRespectingDollarQuotes(lerMigracao().corpo).map(semComentarios);
  assert.equal(sentencas[0], "BEGIN;");
  assert.equal(sentencas.at(-1), "COMMIT;");
  assert.equal(sentencas.length - 2, 5, `esperava 5 sentenças entre BEGIN e COMMIT; achei ${sentencas.length - 2}`);
  const funcoes = sentencas.filter((sentenca) => sentenca.startsWith("CREATE OR REPLACE FUNCTION"));
  assert.equal(funcoes.length, 2, "as duas funções do retrato são recriadas");
  assert.ok(funcoes[0]!.endsWith("$m0303astamp$;"), "o CREATE OR REPLACE do carimbo termina no seu $m0303astamp$;");
  assert.ok(funcoes[1]!.endsWith("$m0303aimmut$;"), "o CREATE OR REPLACE da trava termina no seu $m0303aimmut$;");
  // Controle: o ingênuo parte os corpos (é por isso que o splitter existe).
  assert.ok(splitNaive(lerMigracao().corpo).length > sentencas.length);
});

test("T-07 (rodapé): o ROLLBACK nomeia os 2 CHECKs e as 6 colunas, e nada mais é destrutivo", () => {
  const { rodape } = lerMigracao();
  assert.equal(rodape.length, 8, `8 sentenças no rodapé; achei ${rodape.length}`);
  for (const sentenca of rodape) {
    assert.match(sentenca, /^ALTER TABLE "(impound_processes|jurisdiction_profiles)" DROP (CONSTRAINT|COLUMN) IF EXISTS "/);
  }
  for (const nome of CHECKS) assert.ok(rodape.some((s) => s.includes(`"${nome}"`)), `o rodapé derruba ${nome}`);
  for (const coluna of [...COLUNAS.impound, ...COLUNAS.perfil]) {
    assert.ok(rodape.some((s) => s.includes(`"${coluna}"`)), `o rodapé derruba a coluna ${coluna}`);
  }
  assert.ok(!rodape.some((s) => /\bDROP (TABLE|DATABASE|TRIGGER|FUNCTION)\b/.test(s)), "o rodapé não derruba tabela, base, gatilho nem função");
});

if (!connectionString) {
  test("B-LEG-M03-03a drill exige DATABASE_URL", { skip: "Defina DATABASE_URL para o drill em base própria." });
} else {
  const sufixo = randomUUID().replaceAll("-", "").slice(0, 10);
  const baseUrl = new URL(connectionString);
  const baseName = (decodeURIComponent(baseUrl.pathname.replace(/^\//, "")) || "postgres").slice(0, 26);
  const nomeBase = (rotulo: string): string => `${baseName}_m03a${rotulo}_${sufixo}`.slice(0, 63);
  const urlDe = (nome: string): string => {
    const url = new URL(connectionString);
    url.pathname = `/${nome}`;
    return url.toString();
  };
  const TEMPLATE = nomeBase("t");
  const bases: string[] = [];
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "m0303a-drill-"));
  const require = createRequire(path.join(ROOT, "package.json"));
  const prismaCli = require.resolve("prisma/build/index.js");
  const prismaConfigModule = require.resolve("prisma/config");

  type Semente = { tenantId: string; profileId: string; serviceId: string | null; processId: string };
  let sementes: Semente[] = [];
  let retratoAntes: unknown[] = [];

  type PgClient = InstanceType<typeof Client>;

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

  // Diretório de migrações temporário: todas as do repositório, com a do bloco omitida (base "antes") ou
  // substituída pelo SQL lido/mutado do disco (cenários).
  function montarMigracoes(rotulo: string, sqlDoBloco: string | null): string {
    const dir = path.join(tempRoot, `migrations-${rotulo}`);
    mkdirSync(dir);
    for (const entrada of readdirSync(MIGRATIONS)) {
      // B-LEG-M03-03c — a composição de entrada recria as mesmas duas funções (com a coluna nova do retrato) e
      // depende das colunas desta migração; fica fora da base "antes", como a 03a fica fora do drill do B-O6R-12.
      // O drill dela é tests/charging-entry-migration-drill-db.test.ts. Nenhuma asserção foi afrouxada.
      if (entrada === MIGRACAO_ENTRADA_03C) continue;
      // A política de reconciliação usa public.app_current_tenant_id(), criada pela 03c.
      if (entrada === MIGRACAO_RECONCILIACAO) continue;
      // O CHECK do motivo de isenção do recibo incide sobre charge_entry_receipts.exemption_reason, coluna
      // criada pela 03c; como a 03c fica fora da base "antes", ele fica fora também (mesmo padrão das duas
      // exclusões acima). Nenhuma asserção foi afrouxada; o deploy completo aplica o CHECK normalmente.
      if (entrada === MIGRACAO_ISENCAO_RECIBO) continue;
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

  // Clone já com a migração do bloco aplicada (o corpo vem do disco, íntegro).
  async function baseMigrada(rotulo: string, corpo?: string): Promise<{ nome: string; db: PgClient }> {
    const nome = await clonar(rotulo);
    migrateDeploy(nome, montarMigracoes(rotulo, corpo ?? lerArquivo(MIGRATION_PATH)));
    return { nome, db: await conectar(nome) };
  }

  const contarColunasNovas = async (db: PgClient): Promise<number> =>
    (
      await db.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema='public'
            AND ((table_name='impound_processes' AND column_name = ANY($1::text[]))
              OR (table_name='jurisdiction_profiles' AND column_name = ANY($2::text[])))`,
        [[...COLUNAS.impound], [...COLUNAS.perfil]],
      )
    ).rowCount ?? 0;

  const contarChecks = async (db: PgClient): Promise<number> =>
    (await db.query(`SELECT 1 FROM pg_constraint WHERE contype='c' AND conname = ANY($1::text[])`, [[...CHECKS]])).rowCount ?? 0;

  const corposNoBanco = async (db: PgClient): Promise<Record<string, string>> => {
    const linhas = (
      await db.query<{ proname: string; prosrc: string }>(
        `SELECT proname, prosrc FROM pg_proc WHERE proname IN ('impound_process_regime_stamp','impound_process_regime_immutable') ORDER BY proname`,
      )
    ).rows;
    return Object.fromEntries(linhas.map((linha) => [linha.proname, linha.prosrc]));
  };

  const abrirProcessoCru = (tenantId: string, profileId: string) =>
    `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_unidentified, unidentified_reason, status, origin_authority)
     VALUES ('${tenantId}'::uuid, '${profileId}'::uuid, true, 'Drill B-LEG-M03-03a', 'IN_REMOVAL', 'Órgão')
     RETURNING id, regime_scope, regime_daily_model, regime_daily_cap, regime_daily_service_catalog_id`;

  test("T-07 (base antes): todas as migrações menos a do bloco, com 2 organizações e processo já aberto", async () => {
    await comAdmin((admin) => admin.query(`CREATE DATABASE "${TEMPLATE}" TEMPLATE template0`));
    bases.push(TEMPLATE);
    migrateDeploy(TEMPLATE, montarMigracoes("antes", null));
    const db = await conectar(TEMPLATE);
    try {
      assert.equal(await contarColunasNovas(db), 0, "a base 'antes' não tem as seis colunas do bloco");
      assert.equal(await contarChecks(db), 0, "a base 'antes' não tem os dois CHECKs do bloco");
      assert.deepEqual(await corposNoBanco(db), {
        impound_process_regime_immutable: CORPOS_ANTIGOS.immutable(),
        impound_process_regime_stamp: CORPOS_ANTIGOS.stamp(),
      });

      sementes = [];
      for (const [indice, comDiaria] of [true, false].entries()) {
        const marca = `m03a-${sufixo}-${indice}`;
        const tenant = (await db.query<{ id: string }>(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, [marca])).rows[0]!;
        const serviceId = comDiaria
          ? (await db.query<{ id: string }>(`INSERT INTO service_catalog (tenant_id, name, free_allowance, quantity_cap) VALUES ($1, $2, 2.5, 40) RETURNING id`, [tenant.id, `Diária ${marca}`])).rows[0]!.id
          : null;
        const profileId = (
          await db.query<{ id: string }>(
            `INSERT INTO jurisdiction_profiles
               (tenant_id, name, scope, owner_notif_days, notice_edict_day, auction_eligible_day, auction_edict_business_days,
                daily_model, daily_cap, release_requirements, daily_service_catalog_id)
             VALUES ($1, $2, 'PUBLIC_AGREEMENT', 5, 10, 60, 15, 'DATE_BASED', 'SIX_MONTHS',
                     '[{"code":"crlv","label":"CRLV","required":true}]'::jsonb, $3) RETURNING id`,
            [tenant.id, `Perfil ${marca}`, serviceId],
          )
        ).rows[0]!.id;
        const processo = (await db.query<{ id: string }>(abrirProcessoCru(tenant.id, profileId))).rows[0]!;
        assert.equal(processo.regime_daily_model, "DATE_BASED", "controle: o carimbo antigo já grava o modelo");
        sementes.push({ tenantId: tenant.id, profileId, serviceId, processId: processo.id });
      }
      retratoAntes = (
        await db.query(
          `SELECT id, regime_scope, regime_owner_notif_days, regime_notice_edict_day, regime_auction_eligible_day,
                  regime_auction_edict_business_days, regime_daily_model, regime_daily_cap, regime_release_requirements,
                  regime_daily_service_catalog_id
             FROM impound_processes ORDER BY id`,
        )
      ).rows;
      assert.equal(retratoAntes.length, 2);
    } finally {
      await db.end();
    }
  });

  test("T-07/A-01 (catálogo): migrate deploy cria as seis colunas pelo nome, tipo, nulidade, default e precisão", async () => {
    const { nome, db } = await baseMigrada("cat");
    try {
      const colunas = (
        await db.query(
          `SELECT table_name, column_name, data_type, is_nullable, column_default, numeric_precision, numeric_scale
             FROM information_schema.columns
            WHERE table_schema='public'
              AND ((table_name='impound_processes' AND column_name = ANY($1::text[]))
                OR (table_name='jurisdiction_profiles' AND column_name = ANY($2::text[])))
            ORDER BY table_name, column_name`,
          [[...COLUNAS.impound], [...COLUNAS.perfil]],
        )
      ).rows;
      assert.deepEqual(colunas, [
        {
          table_name: "impound_processes",
          column_name: "regime_daily_date_midnight_rule",
          data_type: "boolean",
          is_nullable: "NO",
          column_default: "false",
          numeric_precision: null,
          numeric_scale: null,
        },
        {
          table_name: "impound_processes",
          column_name: "regime_daily_date_overnight_rule",
          data_type: "boolean",
          is_nullable: "NO",
          column_default: "false",
          numeric_precision: null,
          numeric_scale: null,
        },
        {
          table_name: "impound_processes",
          column_name: "regime_daily_free_allowance",
          data_type: "numeric",
          is_nullable: "YES",
          column_default: null,
          numeric_precision: 20,
          numeric_scale: 6,
        },
        {
          table_name: "impound_processes",
          column_name: "regime_daily_quantity_cap",
          data_type: "numeric",
          is_nullable: "YES",
          column_default: null,
          numeric_precision: 20,
          numeric_scale: 6,
        },
        {
          table_name: "jurisdiction_profiles",
          column_name: "daily_date_midnight_rule",
          data_type: "boolean",
          is_nullable: "NO",
          column_default: "false",
          numeric_precision: null,
          numeric_scale: null,
        },
        {
          table_name: "jurisdiction_profiles",
          column_name: "daily_date_overnight_rule",
          data_type: "boolean",
          is_nullable: "NO",
          column_default: "false",
          numeric_precision: null,
          numeric_scale: null,
        },
      ]);

      const checks = (
        await db.query<{ conname: string; definicao: string }>(
          `SELECT conname, pg_get_constraintdef(c.oid) AS definicao
             FROM pg_constraint c
            WHERE c.contype = 'c' AND conname = ANY($1::text[])
            ORDER BY conname`,
          [[...CHECKS]],
        )
      ).rows;
      assert.deepEqual(checks, [
        {
          conname: "impound_processes_regime_daily_free_allowance_nonnegative",
          definicao: "CHECK (((regime_daily_free_allowance IS NULL) OR (regime_daily_free_allowance >= (0)::numeric)))",
        },
        {
          conname: "impound_processes_regime_daily_quantity_cap_nonnegative",
          definicao: "CHECK (((regime_daily_quantity_cap IS NULL) OR (regime_daily_quantity_cap >= (0)::numeric)))",
        },
      ]);

      const gatilhos = (await db.query<{ tgname: string }>(`SELECT tgname FROM pg_trigger WHERE tgname LIKE 'impound_processes_regime_%' ORDER BY tgname`)).rows;
      assert.deepEqual(gatilhos, [{ tgname: "impound_processes_regime_immutable" }, { tgname: "impound_processes_regime_stamp" }]);
    } finally {
      await db.end();
      await derrubarBase(nome);
    }
  });

  test("T-07/A-01 (funções): os dois corpos no banco são byte a byte o que a migração declara", async () => {
    const { nome, db } = await baseMigrada("fn");
    try {
      assert.deepEqual(await corposNoBanco(db), {
        impound_process_regime_immutable: CORPOS_NOVOS.immutable(),
        impound_process_regime_stamp: CORPOS_NOVOS.stamp(),
      });
      const atributos = (
        await db.query<{ proname: string; lanname: string; prosecdef: boolean; proconfig: string[] | null }>(
          `SELECT p.proname, l.lanname, p.prosecdef, p.proconfig
             FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
            WHERE p.proname IN ('impound_process_regime_stamp','impound_process_regime_immutable') ORDER BY p.proname`,
        )
      ).rows;
      for (const atributo of atributos) {
        assert.equal(atributo.lanname, "plpgsql", atributo.proname);
        assert.equal(atributo.prosecdef, false, `${atributo.proname} continua SECURITY INVOKER`);
        assert.deepEqual(atributo.proconfig, ["search_path=pg_catalog, public, pg_temp"], atributo.proname);
      }
    } finally {
      await db.end();
      await derrubarBase(nome);
    }
  });

  test("T-07/A-05 (nada retroage): o retrato antigo fica intacto, o processo antigo é false/NULL e o novo é carimbado", async () => {
    const { nome, db } = await baseMigrada("retro");
    try {
      const depois = (
        await db.query(
          `SELECT id, regime_scope, regime_owner_notif_days, regime_notice_edict_day, regime_auction_eligible_day,
                  regime_auction_edict_business_days, regime_daily_model, regime_daily_cap, regime_release_requirements,
                  regime_daily_service_catalog_id
             FROM impound_processes ORDER BY id`,
        )
      ).rows;
      assert.deepEqual(depois, retratoAntes, "a migração não reescreveu nenhum retrato existente");

      const antigos = (
        await db.query(
          `SELECT regime_daily_date_midnight_rule, regime_daily_date_overnight_rule,
                  regime_daily_free_allowance::text AS f, regime_daily_quantity_cap::text AS c
             FROM impound_processes ORDER BY id`,
        )
      ).rows;
      assert.deepEqual(antigos, [
        { regime_daily_date_midnight_rule: false, regime_daily_date_overnight_rule: false, f: null, c: null },
        { regime_daily_date_midnight_rule: false, regime_daily_date_overnight_rule: false, f: null, c: null },
      ]);

      // A regra de meia-noite passa a existir no perfil da organização 0 (que TEM serviço de diária).
      const [comDiaria, semDiaria] = sementes as [Semente, Semente];
      await db.query(`UPDATE jurisdiction_profiles SET daily_date_midnight_rule = true WHERE id = $1`, [comDiaria.profileId]);
      const novo = (await db.query(abrirProcessoCru(comDiaria.tenantId, comDiaria.profileId))).rows[0]!;
      const carimbado = (
        await db.query(
          `SELECT regime_daily_date_midnight_rule, regime_daily_date_overnight_rule,
                  regime_daily_free_allowance::text AS f, regime_daily_quantity_cap::text AS c
             FROM impound_processes WHERE id = $1`,
          [novo.id],
        )
      ).rows[0];
      assert.deepEqual(carimbado, { regime_daily_date_midnight_rule: true, regime_daily_date_overnight_rule: false, f: "2.500000", c: "40.000000" });

      // Organização sem serviço de diária: os termos ficam NULL e o carimbo antigo segue funcionando.
      const novoSemDiaria = (await db.query(abrirProcessoCru(semDiaria.tenantId, semDiaria.profileId))).rows[0]!;
      assert.deepEqual(
        (
          await db.query(
            `SELECT regime_daily_date_midnight_rule, regime_daily_free_allowance::text AS f, regime_daily_quantity_cap::text AS c
               FROM impound_processes WHERE id = $1`,
            [novoSemDiaria.id],
          )
        ).rows[0],
        { regime_daily_date_midnight_rule: false, f: null, c: null },
      );

      // A trava da imutabilidade cobre as quatro colunas novas.
      for (const [coluna, valor] of [
        ["regime_daily_date_midnight_rule", "false"],
        ["regime_daily_date_overnight_rule", "true"],
        ["regime_daily_free_allowance", "0"],
        ["regime_daily_quantity_cap", "1"],
      ] as Array<[string, string]>) {
        await assert.rejects(
          db.query(`UPDATE impound_processes SET ${coluna} = ${valor} WHERE id = $1`, [novo.id]),
          (error: unknown) => (error as { code?: string }).code === "23514",
          `UPDATE de ${coluna} devia ser recusado`,
        );
      }
    } finally {
      await db.end();
      await derrubarBase(nome);
    }
  });

  test("T-07 (atomicidade): falha antes do COMMIT não deixa prefixo aplicado", async () => {
    const nome = await clonar("atom");
    const quebrada = lerArquivo(MIGRATION_PATH).replace("\nCOMMIT;\n", "\nSELECT 1 FROM public.m03_03a_falha_final;\nCOMMIT;\n");
    assert.ok(quebrada.includes("m03_03a_falha_final"), "a injeção da falha entrou");
    let db: PgClient | undefined;
    try {
      assert.throws(() => migrateDeploy(nome, montarMigracoes("atom", quebrada)));
      db = await conectar(nome);
      assert.equal(await contarColunasNovas(db), 0, "nenhuma das seis colunas ficou aplicada");
      assert.equal(await contarChecks(db), 0, "nenhum CHECK ficou aplicado");
      assert.deepEqual(await corposNoBanco(db), {
        impound_process_regime_immutable: CORPOS_ANTIGOS.immutable(),
        impound_process_regime_stamp: CORPOS_ANTIGOS.stamp(),
      });
      const registro = await db.query<{ finished: boolean }>(
        `SELECT finished_at IS NOT NULL AS finished FROM _prisma_migrations WHERE migration_name = $1`,
        [MIGRATION_NAME],
      );
      assert.deepEqual(registro.rows, [{ finished: false }], "a migração fica registrada como falha (resolve --rolled-back)");
    } finally {
      await db?.end();
      await derrubarBase(nome);
    }
  });

  test("T-07 (rollback): a restauração dos corpos + o rodapé devolvem o banco ao estado anterior, sem perder retrato", async () => {
    const { nome, db } = await baseMigrada("rb");
    try {
      const [comDiaria] = sementes as [Semente];
      await db.query(`UPDATE jurisdiction_profiles SET daily_date_midnight_rule = true WHERE id = $1`, [comDiaria.profileId]);
      const novo = (await db.query(abrirProcessoCru(comDiaria.tenantId, comDiaria.profileId))).rows[0]!;
      assert.equal(await contarColunasNovas(db), 6, "controle: as seis colunas estão aplicadas antes do rollback");

      const { rodape } = lerMigracao();
      await db.query("BEGIN");
      try {
        for (const sentenca of restauracaoDosCorpos()) await db.query(sentenca);
        for (const sentenca of rodape) await db.query(sentenca);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      assert.equal(await contarColunasNovas(db), 0, "as seis colunas saíram");
      assert.equal(await contarChecks(db), 0, "os dois CHECKs saíram");
      assert.deepEqual(await corposNoBanco(db), {
        impound_process_regime_immutable: CORPOS_ANTIGOS.immutable(),
        impound_process_regime_stamp: CORPOS_ANTIGOS.stamp(),
      });
      assert.equal(
        (await db.query(`SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='impound_processes' AND column_name LIKE 'regime_%'`)).rowCount,
        9,
        "as nove colunas do retrato antigo continuam (nada destrutivo)",
      );
      assert.equal((await db.query(`SELECT 1 FROM pg_trigger WHERE tgname LIKE 'impound_processes_regime_%'`)).rowCount, 2, "os dois gatilhos continuam");
      // O retrato já gravado sobrevive — comparado sem o processo `novo` (criado antes do rollback) para a
      // prova não depender da ordem física dos UUIDs; e a abertura seguinte segue carimbando as colunas antigas.
      const sobrevivente = (
        await db.query(
          `SELECT id, regime_scope, regime_owner_notif_days, regime_notice_edict_day, regime_auction_eligible_day,
                  regime_auction_edict_business_days, regime_daily_model, regime_daily_cap, regime_release_requirements,
                  regime_daily_service_catalog_id
             FROM impound_processes WHERE id <> $1 ORDER BY id`,
          [novo.id],
        )
      ).rows;
      assert.deepEqual(sobrevivente, retratoAntes);
      const posRollback = (await db.query(abrirProcessoCru(comDiaria.tenantId, comDiaria.profileId))).rows[0]!;
      assert.equal(posRollback.regime_daily_model, "DATE_BASED", "o gatilho restaurado continua carimbando");
      assert.equal(posRollback.regime_daily_cap, "SIX_MONTHS");
      assert.notEqual(novo.id, posRollback.id);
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