import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// B-LEG-M02-10b — drill da migração `20261211134500_add_intake_inspection_versions` em BASE PRÓPRIA.
// Molde: tests/leg-m02-10a-checklist-reopen-migration-drill-db.test.ts (deriva `<base>_drill_<aleatório>`, roda
// `prisma migrate deploy` REAL num processo filho, aplica o corpo e o rollback do RODAPÉ do próprio arquivo e
// derruba a base no teardown).
//
//   T-07a · deploy real cria tabela, índices, constraints, policy e gatilho, conferidos pelo nome e pelo texto
//           inteiro normalizado, com o carimbo aplicado depois da migração anterior da `main`.
//   T-07b · todo prefixo quebrado é atômico e a migração é repetível (corpo reaplicado converge).
//   T-07c · up em base limpa (o T-07a) e em base COM dado preserva o dado antigo byte a byte, sem DROP nem
//           backfill; o rollback do runbook devolve o estado anterior sem tocar o dado antigo.
// RLS, CHECKs e unicidade sob o papel de aplicação estão no -db da rota (tests/b-leg-m02-10b-intake-version-db).

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261211134500_add_intake_inspection_versions";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const TABLE = "impound_intake_inspection_versions";
const KEY_INDEX = "impound_intake_inspection_versions_tenant_process_version_key";
const TRIGGER = "impound_intake_inspection_versions_block_mutation";
const POLICY = "impound_intake_inspection_versions_tenant_isolation";
/** A migração anterior à do bloco na `main` de 11/12/2026 (medida) — o carimbo do bloco vem depois dela. */
const MIGRACAO_ANTERIOR = "20261209000000_process_exits";
const COLUMN_COUNT = 11;

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;

/** Divide o SQL em sentenças respeitando dollar-quote e aspas simples (o corpo plpgsql do gatilho tem `;`). */
function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: string | undefined;
  let index = 0;
  while (index < sql.length) {
    const char = sql[index]!;
    if (quote === undefined) {
      if (char === "'") {
        quote = "'";
        current += char;
        index += 1;
        continue;
      }
      const dollar = DOLLAR_TAG.exec(sql.slice(index));
      if (dollar) {
        quote = dollar[0];
        current += dollar[0];
        index += dollar[0].length;
        continue;
      }
      if (char === ";") {
        statements.push(current);
        current = "";
        index += 1;
        continue;
      }
      current += char;
      index += 1;
      continue;
    }
    if (quote === "'") {
      if (char === "'" && sql[index + 1] === "'") {
        current += "''";
        index += 2;
        continue;
      }
      if (char === "'") quote = undefined;
      current += char;
      index += 1;
      continue;
    }
    if (sql.startsWith(quote, index)) {
      current += quote;
      index += quote.length;
      quote = undefined;
      continue;
    }
    current += char;
    index += 1;
  }
  if (current.trim()) statements.push(current);
  return statements.map((statement) => statement.trim()).filter(Boolean);
}

function bodyStatements(): string[] {
  const executable = migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  return splitStatements(executable).filter((statement) => !/^(BEGIN|COMMIT)$/i.test(statement));
}

/** O runbook de descida mora no rodapé `-- ROLLBACK`, uma sentença por linha comentada. */
function rollbackStatements(): string[] {
  const lines = migrationSql().split("\n");
  const start = lines.findIndex((line) => /^-- ROLLBACK/.test(line));
  assert.ok(start >= 0, "a migração traz o runbook `-- ROLLBACK`");
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--")) break;
    if (/^--\s*(DROP|ALTER)/.test(line)) body.push(line.replace(/^--\s?/, "").replace(/;\s*$/, "").trim());
  }
  return body.filter(Boolean);
}

test("drill (estático): a migração é atômica, aditiva e traz RLS ENABLE+FORCE, o índice único da versão, os CHECKs e o gatilho só-inserção", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "transação explícita abre");
  assert.match(sql, /^COMMIT;/m, "transação explícita fecha");
  assert.match(MIGRATION_NAME, /^\d{14}_add_intake_inspection_versions$/, "carimbo UTC de 14 dígitos + nome do bloco");
  assert.ok(MIGRATION_NAME.slice(0, 14) > MIGRACAO_ANTERIOR.slice(0, 14), `o carimbo vem depois de ${MIGRACAO_ANTERIOR}`);
  assert.ok(sql.includes(`CREATE UNIQUE INDEX "${KEY_INDEX}"`), "o índice único da versão é nomeado");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" ENABLE ROW LEVEL SECURITY`), "RLS ligado");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" FORCE ROW LEVEL SECURITY`), "RLS FORÇADO");
  assert.ok(sql.includes(`BEFORE UPDATE OR DELETE ON "${TABLE}"`), "gatilho só-inserção");
  assert.ok(sql.includes(`CREATE TRIGGER "${TRIGGER}"`), "o gatilho é nomeado");
  assert.ok(sql.includes(`CREATE POLICY "${POLICY}"`), "a policy é nomeada");

  // Aditiva: whitelist de formas. `ON UPDATE CASCADE` e `BEFORE UPDATE OR DELETE` são estrutura aditiva.
  const statements = ["BEGIN", ...bodyStatements(), "COMMIT"];
  const ADDITIVE =
    /^(BEGIN|COMMIT|CREATE TABLE|CREATE UNIQUE INDEX|CREATE INDEX|CREATE OR REPLACE FUNCTION|CREATE TRIGGER|CREATE POLICY|ALTER TABLE "[a-z_]+" ADD (CONSTRAINT|COLUMN)|ALTER TABLE "[a-z_]+" (ENABLE|FORCE) ROW LEVEL SECURITY)\b/i;
  for (const statement of statements) {
    assert.match(statement, ADDITIVE, `sentença fora das formas aditivas: ${statement.slice(0, 70)}`);
  }
  // Nenhuma sentença executável mexe em tabela que não é a do bloco (nem DML, nem ALTER alheio).
  for (const statement of bodyStatements()) {
    assert.doesNotMatch(statement, /^(INSERT|UPDATE|DELETE|TRUNCATE|DROP)\b/i, `sentença destrutiva/de dado: ${statement.slice(0, 70)}`);
    const alter = /^ALTER TABLE "([a-z_]+)"/i.exec(statement);
    if (alter) assert.equal(alter[1], TABLE, "só a tabela nova é alterada");
  }
  assert.equal(rollbackStatements().length, 7, "o runbook de descida está escrito (gatilho, função, 4 FKs, tabela)");
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("drill da migração das versões da vistoria exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  type Catalogo = { table: number; forced: number; policies: number; keyIndex: number; columns: number; trigger: number; func: number };

  /** O estado observável da fatia: tabela, RLS forçado, policy, índice único, colunas, gatilho e função. */
  async function catalog(): Promise<Catalogo> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1) AS table,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1 AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = $1) AS policies,
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2) AS "keyIndex",
        (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1) AS columns,
        (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          WHERE c.relname = $1 AND t.tgname = $3 AND NOT t.tgisinternal) AS trigger,
        (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = $3) AS func`,
      TABLE,
      KEY_INDEX,
      TRIGGER,
    )) as Catalogo[];
    return rows[0]!;
  }

  const FULL: Catalogo = { table: 1, forced: 1, policies: 1, keyIndex: 1, columns: COLUMN_COUNT, trigger: 1, func: 1 };
  const EMPTY: Catalogo = { table: 0, forced: 0, policies: 0, keyIndex: 0, columns: 0, trigger: 0, func: 0 };

  /** Impressão digital do dado anterior ao bloco (processo + vistoria concluída), linha a linha, em texto. */
  async function digitalDoDadoAntigo(): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.id), '')) AS h FROM (
         SELECT p.id, row_to_json(p)::text AS t FROM impound_processes p
         UNION ALL
         SELECT i.id, row_to_json(i)::text AS t FROM impound_intake_inspections i
       ) t`,
    )) as Array<{ h: string }>;
    return rows[0]!.h;
  }

  async function semearDadoAntigo(): Promise<{ tenantId: string; processId: string; inspectionId: string }> {
    const slug = `m0210b-drill-${randomUUID().slice(0, 8)}`;
    const [tenant] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text AS id`, slug)) as Array<{ id: string }>;
    const [perfil] = (await db.$queryRawUnsafe(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil do drill', 'PUBLIC_AGREEMENT') RETURNING id::text AS id`,
      tenant!.id,
    )) as Array<{ id: string }>;
    const [processo] = (await db.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, origin_authority, status, entered_at)
       VALUES ($1::uuid, $2::uuid, 'DRL1B23', 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '3 days') RETURNING id::text AS id`,
      tenant!.id,
      perfil!.id,
    )) as Array<{ id: string }>;
    const autor = randomUUID();
    const [vistoria] = (await db.$queryRawUnsafe(
      `INSERT INTO impound_intake_inspections
         (tenant_id, process_id, inspected_at, bodywork_state, paint_state, tires_state, internal_objects, missing_equipment,
          observations, signature_status, completed_at, completed_by)
       VALUES ($1::uuid, $2::uuid, now() - interval '3 days', 'Lataria', 'Pintura', 'Pneus', 'Objetos', 'Nenhum',
               'Laudo antigo', 'SIGNED', now() - interval '3 days', $3::uuid) RETURNING id::text AS id`,
      tenant!.id,
      processo!.id,
      autor,
    )) as Array<{ id: string }>;
    return { tenantId: tenant!.id, processId: processo!.id, inspectionId: vistoria!.id };
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-07a: deploy real cria tabela, índices, constraints, policy e trigger pelo nome e pelo texto inteiro normalizado", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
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
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração foi aplicada pelo deploy");
    assert.deepEqual(await catalog(), FULL, "tabela, RLS forçado, policy, índice único, 11 colunas, gatilho e função");

    const ordem = (await db.$queryRawUnsafe(
      `SELECT migration_name FROM _prisma_migrations WHERE migration_name >= $1 ORDER BY migration_name`,
      MIGRACAO_ANTERIOR,
    )) as Array<{ migration_name: string }>;
    // Confere a ORDEM (a anterior aplicada, a do bloco depois dela), não que a do bloco seja a última: migração de
    // carimbo maior que entre depois na `main` não pode quebrar este drill.
    const nomes = ordem.map((row) => row.migration_name);
    assert.equal(nomes[0], MIGRACAO_ANTERIOR, "a migração anterior da `main` foi aplicada e abre a sequência");
    assert.ok(nomes.includes(MIGRATION_NAME), "a migração do bloco está na sequência aplicada");
    assert.ok(nomes.indexOf(MIGRATION_NAME) > 0, "a migração do bloco vem depois da anterior da `main`");

    const indices = (await db.$queryRawUnsafe(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1`, TABLE)) as Array<{
      indexname: string;
      indexdef: string;
    }>;
    assert.deepEqual(
      Object.fromEntries(indices.map((row) => [row.indexname, row.indexdef.replace(/\s+/g, " ").trim()])),
      {
        impound_intake_inspection_versions_pkey:
          "CREATE UNIQUE INDEX impound_intake_inspection_versions_pkey ON public.impound_intake_inspection_versions USING btree (id)",
        impound_intake_inspection_versions_tenant_id_id_key:
          "CREATE UNIQUE INDEX impound_intake_inspection_versions_tenant_id_id_key ON public.impound_intake_inspection_versions USING btree (tenant_id, id)",
        impound_intake_inspection_versions_tenant_process_version_key:
          "CREATE UNIQUE INDEX impound_intake_inspection_versions_tenant_process_version_key ON public.impound_intake_inspection_versions USING btree (tenant_id, process_id, version)",
        impound_intake_inspection_versions_tenant_id_inspection_id_idx:
          "CREATE INDEX impound_intake_inspection_versions_tenant_id_inspection_id_idx ON public.impound_intake_inspection_versions USING btree (tenant_id, inspection_id)",
      },
      "os 4 índices, pelo nome e pelo texto inteiro",
    );

    const constraints = (await db.$queryRawUnsafe(
      `SELECT conname, pg_get_constraintdef(oid) AS definicao FROM pg_constraint WHERE conrelid = $1::regclass`,
      TABLE,
    )) as Array<{ conname: string; definicao: string }>;
    assert.deepEqual(
      Object.fromEntries(constraints.map((row) => [row.conname, row.definicao.replace(/\s+/g, " ").trim()])),
      {
        impound_intake_inspection_versions_pkey: "PRIMARY KEY (id)",
        impound_intake_inspection_versions_version_chk: "CHECK ((version >= 1))",
        impound_intake_inspection_versions_reason_chk:
          "CHECK (((version = 1) OR ((reason IS NOT NULL) AND ((char_length(reason) >= 5) AND (char_length(reason) <= 500)))))",
        impound_intake_inspection_versions_author_chk: "CHECK (((version = 1) OR (author_id IS NOT NULL)))",
        impound_intake_inspection_versions_previous_chk: "CHECK (((version = 1) = (previous_version_id IS NULL)))",
        impound_intake_inspection_versions_snapshot_chk: "CHECK ((jsonb_typeof(snapshot) = 'object'::text))",
        impound_intake_inspection_versions_tenant_id_fkey: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT",
        impound_intake_inspection_versions_tenant_id_process_id_fkey:
          "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
        impound_intake_inspection_versions_tenant_id_inspection_id_fkey:
          "FOREIGN KEY (tenant_id, inspection_id) REFERENCES impound_intake_inspections(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
        impound_intake_inspection_versions_previous_fkey:
          "FOREIGN KEY (tenant_id, previous_version_id) REFERENCES impound_intake_inspection_versions(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
      },
      "as 10 constraints, pelo nome e pelo texto inteiro",
    );

    const [policy] = (await db.$queryRawUnsafe(
      `SELECT polname, polcmd::text AS polcmd, pg_get_expr(polqual, polrelid) AS usando, pg_get_expr(polwithcheck, polrelid) AS com_checagem
         FROM pg_policy WHERE polrelid = $1::regclass`,
      TABLE,
    )) as Array<{ polname: string; polcmd: string; usando: string; com_checagem: string }>;
    const esperado = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.equal(policy!.polname, POLICY);
    assert.equal(policy!.polcmd, "*", "a policy vale para todos os comandos");
    assert.equal(policy!.usando.replace(/\s+/g, " ").trim(), esperado);
    assert.equal(policy!.com_checagem.replace(/\s+/g, " ").trim(), esperado);

    // Gatilho só-inserção: tgtype 27 = ROW (1) + BEFORE (2) + DELETE (8) + UPDATE (16).
    // A tabela tem outro gatilho desde 20270114070100 (guarda dos anexos): os dois são conferidos pelo nome, em ordem.
    const gatilhos = (await db.$queryRawUnsafe(
      `SELECT tgname, tgtype, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname`,
      TABLE,
    )) as Array<{ tgname: string; tgtype: number; def: string }>;
    assert.deepEqual(gatilhos.map((row) => row.tgname), ["attachment_guard_inspection_snapshot", TRIGGER]);
    const [anexos, gatilho] = gatilhos;
    assert.equal(
      anexos!.def.replace(/\s+/g, " ").trim(),
      `CREATE TRIGGER attachment_guard_inspection_snapshot BEFORE INSERT ON public.${TABLE} FOR EACH ROW EXECUTE FUNCTION attachment_guard_snapshot_references('snapshot')`,
    );
    assert.equal(gatilho!.tgname, TRIGGER);
    assert.equal(gatilho!.tgtype, 27, "BEFORE UPDATE OR DELETE, linha a linha");
    assert.equal(
      gatilho!.def.replace(/\s+/g, " ").trim(),
      `CREATE TRIGGER ${TRIGGER} BEFORE DELETE OR UPDATE ON public.${TABLE} FOR EACH ROW EXECUTE FUNCTION ${TRIGGER}()`,
    );
  });

  test("T-07b: todo prefixo quebrado é atômico e a migração é repetível", async () => {
    assert.ok(db, "depende do T-07a");
    await db.$transaction(rollbackStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), EMPTY, "partida do drill de prefixo: nada da fatia");
    const statements = bodyStatements();
    // tabela + 3 índices + 4 FKs + função + gatilho + ENABLE + FORCE + policy = 13 sentenças.
    assert.equal(statements.length, 13, "a migração tem exatamente as 13 sentenças de DDL da fatia");
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM leg_m02_10b_prefix_failure_${k}`];
      await assert.rejects(db.$transaction(broken.map((sql: string) => db.$executeRawUnsafe(sql))), `prefixo k=${k} tem de falhar`);
      assert.deepEqual(await catalog(), EMPTY, `prefixo k=${k} não deixa resíduo`);
    }
    // Repetível: aplica, desce, aplica de novo — converge ao mesmo catálogo nas duas vezes.
    for (let rodada = 1; rodada <= 2; rodada += 1) {
      await db.$transaction(statements.map((sql: string) => db.$executeRawUnsafe(sql)));
      assert.deepEqual(await catalog(), FULL, `rodada ${rodada}: o corpo inteiro aplica`);
      if (rodada === 1) {
        await db.$transaction(rollbackStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
        assert.deepEqual(await catalog(), EMPTY, "a descida intermediária limpa");
      }
    }
  });

  test("T-07c: up em base limpa e em base com dado preserva o dado antigo, sem DROP, e o rollback do runbook devolve o estado anterior", async () => {
    assert.ok(db, "depende do T-07a (o up em base LIMPA é o deploy real dele)");
    // Base COM dado: desce a fatia, semeia o mundo anterior ao bloco (processo + vistoria concluída) e tira a
    // impressão digital dele.
    await db.$transaction(rollbackStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), EMPTY);
    const antigo = await semearDadoAntigo();
    const digitalAntes = await digitalDoDadoAntigo();

    // Up sobre a base com dado: o dado antigo não muda um byte e a tabela nasce VAZIA (sem backfill).
    await db.$transaction(bodyStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), FULL);
    assert.equal(await digitalDoDadoAntigo(), digitalAntes, "o up preserva processo e vistoria anteriores");
    const vazia = (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
    assert.equal(vazia[0]!.n, 0, "a versão 1 nasce na primeira correção, nunca por backfill");

    // A tabela nova aceita o histórico apontando o dado antigo (a FK composta casa com a linha anterior).
    await db.$executeRawUnsafe(
      `INSERT INTO ${TABLE} (tenant_id, process_id, inspection_id, version, state, snapshot)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 'ORIGINAL', '{"observations":"Laudo antigo"}'::jsonb)`,
      antigo.tenantId,
      antigo.processId,
      antigo.inspectionId,
    );
    assert.equal(await digitalDoDadoAntigo(), digitalAntes, "gravar versão não toca a projeção nem o processo");

    // Rollback do runbook com versão gravada: devolve o catálogo anterior e o dado antigo intacto.
    await db.$transaction(rollbackStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), EMPTY, "a descida tira tudo o que a fatia criou");
    assert.equal(await digitalDoDadoAntigo(), digitalAntes, "a descida não toca o dado anterior ao bloco");
    const anteriores = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('impound_processes', 'impound_intake_inspections')`,
    )) as Array<{ n: number }>;
    assert.equal(anteriores[0]!.n, 2, "as tabelas anteriores ao bloco permanecem");

    // E o re-up depois da descida converge de novo (deixa a base no estado do deploy para o teardown).
    await db.$transaction(bodyStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), FULL);
    assert.equal(await digitalDoDadoAntigo(), digitalAntes);
  });
}
