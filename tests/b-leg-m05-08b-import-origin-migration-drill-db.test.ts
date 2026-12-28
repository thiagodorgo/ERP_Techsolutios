// B-LEG-M05-08b — drill da migração de procedência 20261230120100_m05_presentation_import_origin (T-E14-05
// adaptado à base entregue: sem modelo de versão-snapshot, a proveniência é origin/legacy_source_key/
// legacy_payload_hash). Nomes + definições normalizadas INTEIRAS de CHECKs, unique e trigger; projeção importada
// legítima; linha ERP sem autor/motivo continua recusada; procedência imutável após atribuição; backfill não
// rotula linha operacional. Sessão NOSUPERUSER NOBYPASSRLS.
// NÃO MEDIDO localmente nesta rodada (sem Postgres próprio no braço); medido pelo backend-postgres do CI.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import path from "node:path";
import test from "node:test";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const migrationsRoot = path.resolve("prisma/migrations");

function actsMigration() {
  const matches = readdirSync(migrationsRoot).filter(name => name.endsWith("_link_presentation_legacy_acts"));
  assert.equal(matches.length, 1);
  return matches[0]!;
}

const ACTS_MIGRATION = "20270108033000_link_presentation_legacy_acts";

function deployPrefix(url: string, target: string) {
  const root = mkdtempSync(path.join(tmpdir(), "m05-08b-"));
  const migrations = path.join(root, "migrations");
  mkdirSync(migrations);
  for (const name of readdirSync(migrationsRoot)) {
    if (name < target || name === "migration_lock.toml") {
      cpSync(path.join(migrationsRoot, name), path.join(migrations, name), { recursive: true });
    }
  }
  const resolve = createRequire(path.resolve("package.json")).resolve;
  const config = path.join(root, "prisma.config.mjs");
  writeFileSync(config, [
    `import * as lib from ${JSON.stringify(pathToFileURL(resolve("prisma/config")).href)};`,
    "const defineConfig = lib.defineConfig ?? lib.default.defineConfig;",
    `export default defineConfig({ schema: ${JSON.stringify(path.resolve("prisma/schema.prisma"))},`,
    `migrations: { path: ${JSON.stringify(migrations)} }, datasource: { url: process.env.DATABASE_URL } });`,
  ].join("\n"));
  execFileSync(process.execPath, [resolve("prisma/build/index.js"), "migrate", "deploy", "--config", config], {
    env: { ...process.env, DATABASE_URL: url }, stdio: "pipe", timeout: 900_000,
  });
}

const MIGRATION = "20261230120100_m05_presentation_import_origin";
const PERSIST_LEGACY_ACTS = "20270108085600_persist_presentation_legacy_acts";
const sql = readFileSync(path.join("prisma/migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const executable = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");

test("M05-08b T-E14-05(adaptado): procedência da importação tem nomes, texto inteiro e comportamento", async () => {
  const lines = executable.trim().split("\n").map((line) => line.trim()).filter(Boolean);
  assert.equal(lines[0], "BEGIN;");
  assert.equal(lines.at(-1), "COMMIT;");
  assert.equal(/\b(?:DROP\s+TABLE|TRUNCATE|RENAME)\b/i.test(executable), false);

  const sourceUrl = process.env.DATABASE_URL;
  assert.ok(sourceUrl, "o drill exige DATABASE_URL em Postgres próprio ou no backend-postgres do CI");
  const admin = createPrismaClient(sourceUrl);
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const databaseName = `m05_08b_origin_${suffix}`;
  const roleName = `m05_08b_origin_role_${suffix}`;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
    const url = new URL(sourceUrl);
    url.pathname = `/${databaseName}`;
    const target = ACTS_MIGRATION;
    deployPrefix(url.toString(), target);
    const drill = createPrismaClient(url.toString());
    db = drill;
    await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`CREATE ROLE "${roleName}" LOGIN NOSUPERUSER NOBYPASSRLS`));
    await withRoleCatalogLock(drill, async (tx) => {
      await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
      await tx.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`);
    });
    assert.deepEqual(await drill.$queryRawUnsafe(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", roleName,
    ), [{ rolsuper: false, rolbypassrls: false }]);

    const tenantId = (await drill.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", databaseName,
    ))[0]!.id;
    const profileId = randomUUID();
    const yardId = randomUUID();
    const releaseId = randomUUID();
    const releaseId2 = randomUUID();
    const releaseId3 = randomUUID();
    const releaseId4 = randomUUID();
    const releaseId5 = randomUUID();
    const processOf = new Map([releaseId, releaseId2, releaseId3, releaseId4, releaseId5].map((release) => [release, randomUUID()]));
    await drill.$executeRawUnsafe(
      "INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, 'Perfil', 'PUBLIC_AGREEMENT')",
      profileId, tenantId,
    );
    await drill.$executeRawUnsafe(
      "INSERT INTO yards (id, tenant_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio', 'Endereço')",
      yardId, tenantId,
    );
    // Um processo por liberação: impound_releases_active_release_key só admite uma liberação em curso por processo.
    for (const [index, [release, processId]] of [...processOf].entries()) {
      await drill.$executeRawUnsafe(
        `INSERT INTO impound_processes (id, tenant_id, profile_id, yard_id, vehicle_plate, origin_authority,
           vehicle_unidentified, status, entered_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, 'Autoridade', false, 'RELEASED_FOR_REPAIR', now())`,
        processId, tenantId, profileId, yardId, `DDD4D4${index}`,
      );
      await drill.$executeRawUnsafe(
        `INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, released_at, repair_deadline)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'FOR_REPAIR', 'AUTHORIZED', now(), now() + interval '30 days')`,
        release, tenantId, processId,
      );
    }

    const defs = async () => {
      const rows = await drill.$queryRawUnsafe<Array<{ conname: string; def: string }>>(
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = 'impound_presentations'::regclass AND contype = 'c' ORDER BY conname`,
      );
      return new Map(rows.map((row) => [row.conname, row.def.replace(/\s+/g, " ").trim()]));
    };
    const constraints = await defs();
    // Texto inteiro aprovado (nunca some(regex)):
    assert.equal(
      constraints.get("impound_presentations_origin_chk"),
      `CHECK (((origin)::text = ANY ((ARRAY['MANUAL'::character varying, 'LEGACY_IMPORT'::character varying])::text[])))`,
    );
    assert.equal(
      constraints.get("impound_presentations_presented_chk"),
      "CHECK ((((presented_at IS NULL) OR (presented_by IS NOT NULL) OR ((origin)::text = 'LEGACY_IMPORT'::text)) AND ((presented_by IS NULL) OR (presented_at IS NOT NULL))))",
    );
    assert.equal(
      constraints.get("impound_presentations_void_chk"),
      "CHECK ((((voided_at IS NULL) OR (void_reason IS NOT NULL) OR ((origin)::text = 'LEGACY_IMPORT'::text)) AND ((void_reason IS NULL) OR (voided_at IS NOT NULL))))",
    );
    assert.equal(
      constraints.get("impound_presentations_legacy_source_key_chk"),
      "CHECK (((legacy_source_key IS NULL) = ((origin)::text <> 'LEGACY_IMPORT'::text)))",
    );
    assert.equal(
      constraints.get("impound_presentations_legacy_payload_hash_chk"),
      "CHECK (((legacy_payload_hash IS NULL) OR ((origin)::text = 'LEGACY_IMPORT'::text)))",
    );
    const uniqueIndex = await drill.$queryRawUnsafe<Array<{ indexdef: string }>>(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'impound_presentations'
        AND indexname = 'impound_presentations_tenant_id_legacy_source_key_key'`,
    );
    assert.equal(uniqueIndex.length, 1);
    assert.match(uniqueIndex[0]!.indexdef, /^CREATE UNIQUE INDEX impound_presentations_tenant_id_legacy_source_key_key ON public\.impound_presentations USING btree \(tenant_id, legacy_source_key\)$/);
    const trigger = await drill.$queryRawUnsafe<Array<{ tgname: string }>>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'impound_presentations'::regclass AND NOT tgisinternal
        AND tgname = 'impound_presentations_lock_import_origin'`,
    );
    assert.equal(trigger.length, 1);
    // Backfill não rotula linha operacional: padrão MANUAL.
    const columnDefault = await drill.$queryRawUnsafe<Array<{ default: string | null }>>(
      `SELECT column_default AS default FROM information_schema.columns
        WHERE table_name = 'impound_presentations' AND column_name = 'origin'`,
    );
    assert.equal(columnDefault[0]!.default, "'MANUAL'::character varying");

    const asRole = async (statement: string, ...params: unknown[]) => drill.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE "${roleName}"`);
      await tx.$queryRawUnsafe("SELECT set_config('app.current_tenant_id', $1, true)", tenantId);
      await tx.$executeRawUnsafe(statement, ...params);
    });
    const insertPresentation = (release: string, extra: { columns: string; values: string }, ...params: unknown[]) => asRole(
      `INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at ${extra.columns})
       VALUES ($1::uuid, $2::uuid, $3::uuid, now() ${extra.values})`, tenantId, processOf.get(release), release, ...params,
    );

    // Linha ERP sem autor na baixa continua RECUSADA (M35 adaptada morre se o predicado trocar).
    await assert.rejects(
      insertPresentation(releaseId, { columns: ", presented_at", values: ", now()" }),
      /23514|check constraint/,
    );
    // Linha ERP anulada sem motivo continua RECUSADA.
    await assert.rejects(
      insertPresentation(releaseId, { columns: ", voided_at", values: ", now()" }),
      /23514|check constraint/,
    );
    // Autor sem data de apresentação é recusado PARA TODOS (inclusive importado).
    await assert.rejects(
      insertPresentation(releaseId, { columns: ", presented_by, origin, legacy_source_key", values: ", $4::uuid, 'LEGACY_IMPORT', 'X'" }, tenantId),
      /23514|check constraint/,
    );
    // MANUAL com chave legada é recusado; hash legado em MANUAL é recusado.
    await assert.rejects(
      insertPresentation(releaseId, { columns: ", legacy_source_key", values: ", 'X'" }),
      /23514|check constraint/,
    );

    // Projeção importada legítima: baixa com autor ausente e anulação com motivo ausente passam.
    await insertPresentation(releaseId, {
      columns: ", presented_at, origin, legacy_source_key, legacy_payload_hash",
      values: ", '2020-03-23'::timestamptz, 'LEGACY_IMPORT', '9001', $4",
    }, "e".repeat(64));
    await insertPresentation(releaseId2, {
      columns: ", voided_at, origin, legacy_source_key, legacy_payload_hash",
      values: ", '2020-04-04'::timestamptz, 'LEGACY_IMPORT', '9002', $4",
    }, "f".repeat(64));
    // A versão 1 nasce com a procedência verdadeira, e o fechamento importado não se reescreve depois.
    assert.deepEqual(await drill.$queryRawUnsafe(
      `SELECT p.legacy_source_key AS chave, v.version, v.kind FROM impound_presentation_versions v
         JOIN impound_presentations p ON p.tenant_id = v.tenant_id AND p.id = v.presentation_id
        WHERE v.tenant_id = $1::uuid ORDER BY p.legacy_source_key`, tenantId,
    ), [{ chave: "9001", version: 1, kind: "LEGACY_IMPORT" }, { chave: "9002", version: 1, kind: "LEGACY_IMPORT" }]);
    await assert.rejects(
      asRole(
        `UPDATE impound_presentations SET presented_at = now() WHERE tenant_id = $1::uuid AND legacy_source_key = '9001'`,
        tenantId,
      ),
      /closure evidence is immutable/,
    );
    // Condições da exceção de procedência (trem 04, vagão 6).
    const recusaProva = /Presentation closure requires an author, reason and stored proof/;
    // Importada ABERTA: a exceção vale só na criação; fechar ou anular depois exige autor, motivo e comprovante.
    await insertPresentation(releaseId3, {
      columns: ", origin, legacy_source_key, legacy_payload_hash",
      values: ", 'LEGACY_IMPORT', '9003', $4",
    }, "d".repeat(64));
    await assert.rejects(asRole(
      "UPDATE impound_presentations SET presented_at = now(), presented_by = $2::uuid WHERE tenant_id = $1::uuid AND legacy_source_key = '9003'",
      tenantId, randomUUID(),
    ), recusaProva);
    await assert.rejects(asRole(
      "UPDATE impound_presentations SET voided_at = now(), voided_by = $2::uuid, void_reason = 'Motivo de teste' WHERE tenant_id = $1::uuid AND legacy_source_key = '9003'",
      tenantId, randomUUID(),
    ), recusaProva);
    // Criação NÃO importada já fechada, com autor e motivo, segue recusada por falta de comprovante.
    await assert.rejects(insertPresentation(releaseId4, {
      columns: ", presented_at, presented_by, presented_reason", values: ", now(), $4::uuid, 'Motivo de teste'",
    }, randomUUID()), recusaProva);
    await assert.rejects(insertPresentation(releaseId4, {
      columns: ", voided_at, voided_by, void_reason", values: ", now(), $4::uuid, 'Motivo de teste'",
    }, randomUUID()), recusaProva);
    // Virar importada por UPDATE não abre a porta, nem fechando no mesmo comando.
    await insertPresentation(releaseId4, { columns: "", values: "" });
    for (const fechamento of ["", ", presented_at = now()", ", voided_at = now()"]) {
      await assert.rejects(asRole(
        `UPDATE impound_presentations SET origin = 'LEGACY_IMPORT', legacy_source_key = '9004'${fechamento} WHERE tenant_id = $1::uuid AND release_id = $2::uuid`,
        tenantId, releaseId4,
      ), /import origin is immutable/);
    }
    assert.deepEqual(await drill.$queryRawUnsafe(
      "SELECT origin, presented_at, voided_at FROM impound_presentations WHERE release_id = $1::uuid", releaseId4,
    ), [{ origin: "MANUAL", presented_at: null, voided_at: null }]);
    // Unique (tenant, legacy_source_key): segunda obrigação com a mesma origem é recusada.
    await assert.rejects(
      insertPresentation(releaseId5, {
        columns: ", origin, legacy_source_key, legacy_payload_hash",
        values: ", 'LEGACY_IMPORT', '9001', $4",
      }, "e".repeat(64)),
      /23505|unique/i,
    );
    // Procedência imutável após atribuição (trigger): nem origin, nem chave, nem hash.
    await assert.rejects(
      asRole(
        `UPDATE impound_presentations SET origin = 'MANUAL' WHERE tenant_id = $1::uuid AND legacy_source_key = '9001'`,
        tenantId,
      ),
      /55000|import origin is immutable/,
    );
    await assert.rejects(
      asRole(
        `UPDATE impound_presentations SET legacy_payload_hash = $2 WHERE tenant_id = $1::uuid AND legacy_source_key = '9001'`,
        tenantId, "0".repeat(64),
      ),
      /55000|import origin is immutable/,
    );
    // Update operacional normal (que não toca procedência) segue permitido.
    await asRole(
      `UPDATE impound_presentations SET updated_at = now() WHERE tenant_id = $1::uuid AND legacy_source_key = '9001'`,
      tenantId,
    );
    assert.deepEqual([...(await defs()).entries()].filter(([name]) => name.endsWith("_chk")).length >= 7, true);

    // Prefixo com dados antigos. Apenas o banco descartável recebe snapshots sintéticos.
    const ddl = readFileSync(path.join(migrationsRoot, target, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    const linkNotice = `UPDATE impound_presentations SET legacy_notice_version_id = $2::uuid
      WHERE tenant_id = $1::uuid AND legacy_source_key = $3`;
    const correctionId = randomUUID();
    try {
      await client.query("BEGIN");
      await client.query("ALTER TABLE impound_presentation_versions DISABLE TRIGGER impound_presentation_versions_block_mutation");
      await client.query(`UPDATE impound_presentation_versions v SET snapshot = v.snapshot || jsonb_build_object(
        'origin', 'LEGACY_IMPORT', 'legacySourceKey', CASE WHEN p.legacy_source_key = '9002' THEN 'wrong' ELSE p.legacy_source_key END,
        'closure', CASE WHEN p.legacy_source_key = '9001' THEN 'PRESENTED' END,
        'notified', p.legacy_source_key <> '9003')
        FROM impound_presentations p WHERE v.tenant_id = p.tenant_id AND v.presentation_id = p.id AND v.version = 1`);
      await client.query("ALTER TABLE impound_presentation_versions ENABLE TRIGGER impound_presentation_versions_block_mutation");
      await client.query(`INSERT INTO impound_presentation_versions
        (id, tenant_id, presentation_id, process_id, version, kind, snapshot, previous_version_id,
         previous_due_at, due_at, reason, recorded_by)
        SELECT $1::uuid, tenant_id, presentation_id, process_id, 2, 'CORRECTION',
          snapshot || '{"notified":true}', id, due_at, due_at + interval '1 day', 'Ajuste de prazo', gen_random_uuid()
        FROM impound_presentation_versions WHERE presentation_id =
          (SELECT id FROM impound_presentations WHERE legacy_source_key = '9003')`, [correctionId]);
      await client.query("COMMIT");

      const body = splitStatements(ddl).slice(1, -1);
      assert.equal(body.length, 3);
      const catalog = async () => (await client.query(`
        SELECT
          (SELECT count(*)::int FROM pg_attribute WHERE attrelid = 'impound_presentations'::regclass
            AND attname IN ('legacy_closure_version_id', 'legacy_notice_version_id') AND NOT attisdropped) AS columns,
          (SELECT count(*)::int FROM pg_constraint WHERE conrelid = 'impound_presentations'::regclass
            AND conname IN ('impound_presentations_legacy_closure_fk', 'impound_presentations_legacy_notice_fk')) AS constraints,
          (to_regprocedure('impound_presentations_validate_legacy_acts()') IS NOT NULL) AS routine,
          (SELECT count(*)::int FROM pg_trigger WHERE tgrelid = 'impound_presentations'::regclass
            AND tgname = 'impound_presentations_validate_legacy_acts') AS triggers
      `)).rows;
      const before = [{ columns: 0, constraints: 0, routine: false, triggers: 0 }];
      assert.deepEqual(await catalog(), before);
      for (let prefix = 1; prefix <= body.length; prefix++) {
        await client.query("BEGIN");
        try {
          for (const statement of body.slice(0, prefix)) await client.query(statement.text);
          await assert.rejects(client.query("SELECT 1 / 0"), { code: "22012" });
        } finally {
          await client.query("ROLLBACK");
        }
        assert.deepEqual(await catalog(), before, `catálogo após prefixo ${prefix}`);
      }

      // Controle isolado: a mesma correção tem origem e aviso válidos, só a espécie diverge.
      const mutant = ddl.replace("AND v.kind = 'LEGACY_IMPORT'", "AND v.kind = 'CORRECTION'");
      assert.notEqual(mutant, ddl);
      await client.query(mutant.replace(/COMMIT;\s*$/, ""));
      await client.query(`SET LOCAL ROLE "${roleName}"`);
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
      assert.equal((await client.query(linkNotice, [tenantId, correctionId, "9003"])).rowCount, 1);
      await client.query("ROLLBACK");
      await client.query(ddl);
    } finally {
      await client.end();
    }

    const fk = await drill.$queryRawUnsafe<Array<{ conname: string; def: string }>>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = 'impound_presentations'::regclass
       AND conname IN ('impound_presentations_legacy_closure_fk', 'impound_presentations_legacy_notice_fk')
       ORDER BY conname`,
    );
    assert.deepEqual(fk, ["closure", "notice"].map(act => ({
      conname: `impound_presentations_legacy_${act}_fk`,
      def: `FOREIGN KEY (tenant_id, id, legacy_${act}_version_id) REFERENCES impound_presentation_versions(tenant_id, presentation_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT`,
    })));
    assert.deepEqual(await drill.$queryRawUnsafe(
      `SELECT pg_get_triggerdef(t.oid) AS def, p.prosrc AS body, t.tgenabled::text AS enabled
       FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
       WHERE t.tgrelid = 'impound_presentations'::regclass AND t.tgname = 'impound_presentations_validate_legacy_acts'`,
    ), [{
      def: "CREATE TRIGGER impound_presentations_validate_legacy_acts BEFORE INSERT OR UPDATE ON public.impound_presentations FOR EACH ROW EXECUTE FUNCTION impound_presentations_validate_legacy_acts()",
      body: ddl.split("$$")[1],
      enabled: "O",
    }]);
    assert.deepEqual(await drill.$queryRawUnsafe(
      `SELECT count(*)::int AS total FROM impound_presentations
       WHERE legacy_closure_version_id IS NULL AND legacy_notice_version_id IS NULL`,
    ), [{ total: 4 }]);
    const originals = await drill.$queryRawUnsafe<Array<{ id: string; source: string }>>(
      `SELECT v.id, p.legacy_source_key AS source FROM impound_presentation_versions v
       JOIN impound_presentations p ON p.tenant_id = v.tenant_id AND p.id = v.presentation_id
       WHERE v.version = 1`,
    );
    const versionOf = (source: string | null) => originals.find(row => row.source === source)!.id;
    const first = versionOf("9001");
    const linkClosure = linkNotice.replace("legacy_notice_version_id", "legacy_closure_version_id");
    await assert.rejects(asRole(linkNotice, tenantId, correctionId, "9003"), /Invalid legacy presentation version/);
    await assert.rejects(asRole(linkNotice, tenantId, first, "9003"), /Invalid legacy presentation version/);
    await assert.rejects(asRole(linkNotice, tenantId, versionOf("9002"), "9002"), /Invalid archived presentation origin/);
    await assert.rejects(asRole(linkNotice, tenantId, versionOf("9003"), "9003"), /Invalid legacy notice/);
    await assert.rejects(asRole(linkClosure, tenantId, versionOf("9003"), "9003"), /Invalid legacy closure/);
    await assert.rejects(asRole(
      "UPDATE impound_presentations SET legacy_notice_version_id = $1::uuid WHERE release_id = $2::uuid",
      versionOf(null), releaseId4,
    ), /requires imported origin/);
    await asRole(linkClosure, tenantId, first, "9001");
    await asRole(linkNotice, tenantId, first, "9001");
    assert.deepEqual(await drill.$queryRawUnsafe(
      "SELECT legacy_closure_version_id, legacy_notice_version_id FROM impound_presentations WHERE legacy_source_key = '9001'",
    ), [{ legacy_closure_version_id: first, legacy_notice_version_id: first }]);
    for (const statement of [linkClosure, linkNotice]) {
      for (const replacement of [null, correctionId]) {
        await assert.rejects(asRole(statement, tenantId, replacement, "9001"), /Legacy presentation links are immutable/);
      }
    }
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`DROP ROLE IF EXISTS "${roleName}"`));
    await admin.$disconnect();
  }
});

test("A14.3 DDL", () => {
  const ddl = readFileSync(path.join(migrationsRoot, actsMigration(), "migration.sql"), "utf8")
    .replace(/\s+/g, " ").trim();
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  assert.ok(ddl.startsWith("BEGIN;"));
  assert.ok(ddl.endsWith("COMMIT;"));
  for (const act of ["closure", "notice"]) {
    const column = `legacy_${act}_version_id`;
    const name = `impound_presentations_legacy_${act}_fk`;
    assert.ok(ddl.includes(`ADD COLUMN ${column} uuid`));
    assert.ok(ddl.includes(`ADD CONSTRAINT ${name} FOREIGN KEY (tenant_id, id, ${column}) `
      + "REFERENCES impound_presentation_versions (tenant_id, presentation_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT"));
    assert.ok(schema.includes(`${column} String? @db.Uuid`));
    assert.ok(schema.includes(`fields: [tenant_id, id, ${column}], references: [tenant_id, presentation_id, id], onDelete: Restrict, onUpdate: Restrict, map: "${name}"`));
  }
});

test("M05-08b A14.3: prefixo preserva triggers e qualifica a baixa pela versão do próprio processo", async () => {
  const sourceUrl = process.env.DATABASE_URL;
  assert.ok(sourceUrl, "o drill exige DATABASE_URL do backend-postgres");
  const admin = createPrismaClient(sourceUrl);
  const databaseName = `m05_08b_acts_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const url = new URL(sourceUrl);
  url.pathname = `/${databaseName}`;
  let client: Client | undefined;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
    deployPrefix(url.toString(), PERSIST_LEGACY_ACTS);
    const db = new Client({ connectionString: url.toString() });
    await db.connect();
    client = db;
    const ddl = readFileSync(path.join(migrationsRoot, PERSIST_LEGACY_ACTS, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
    assert.ok(ddl.startsWith("BEGIN;"));
    assert.ok(ddl.trimEnd().endsWith("COMMIT;"));
    const triggerDefs = async () => (await db.query(`
      SELECT t.tgname, t.oid::text, p.oid::text AS function_oid, pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid IN ('impound_presentations'::regclass, 'impound_presentation_versions'::regclass)
        AND t.tgname IN ('impound_presentations_record_original', 'impound_presentations_require_closure_evidence',
          'impound_presentations_validate_legacy_acts', 'impound_presentation_versions_block_mutation')
      ORDER BY t.tgname
    `)).rows;
    const before = await triggerDefs();
    assert.equal(before.length, 4);
    await db.query(ddl);
    assert.deepEqual(await triggerDefs(), before);
    const functions = (await db.query<{ proname: string; prosrc: string }>(`
      SELECT proname, prosrc FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('impound_presentations_record_original', 'impound_presentations_require_closure_evidence')
      ORDER BY proname
    `)).rows;
    assert.deepEqual(functions, [
      { proname: "impound_presentations_record_original", prosrc: ddl.split("$$")[1] },
      { proname: "impound_presentations_require_closure_evidence", prosrc: ddl.split("$$")[3] },
    ]);

    async function seedTenant() {
      const tenant = randomUUID();
      const profile = randomUUID();
      const yard = randomUUID();
      await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $2)", [tenant, tenant]);
      await db.query("INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1, $2, 'Perfil', 'PUBLIC_AGREEMENT')", [profile, tenant]);
      await db.query("INSERT INTO yards (id, tenant_id, name, address) VALUES ($1, $2, 'Pátio', 'Endereço')", [yard, tenant]);
      return { tenant, profile, yard };
    }
    const org = await seedTenant();
    const other = await seedTenant();
    const dueAt = "2026-12-30T15:00:00.000Z";
    const occurredAt = "2026-12-17T13:00:00.000Z";
    async function seedPresentation({ tenant, profile, yard }: typeof org, plate: string, sourceKey: string | null) {
      const process = randomUUID();
      const release = randomUUID();
      const id = randomUUID();
      await db.query(`
        INSERT INTO impound_processes (id, tenant_id, profile_id, yard_id, vehicle_plate, origin_authority,
                                      vehicle_unidentified, status, entered_at)
        VALUES ($1, $2, $3, $4, $5, 'Autoridade', false, 'RELEASED_FOR_REPAIR', '2026-12-01')
      `, [process, tenant, profile, yard, plate]);
      await db.query(`
        INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, released_at, repair_deadline)
        VALUES ($1, $2, $3, 'FOR_REPAIR', 'AUTHORIZED', '2026-12-02', $4)
      `, [release, tenant, process, dueAt]);
      await db.query(`
        INSERT INTO impound_presentations (id, tenant_id, process_id, release_id, due_at, origin, legacy_source_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [id, tenant, process, release, dueAt, sourceKey === null ? "MANUAL" : "LEGACY_IMPORT", sourceKey]);
      return { id, tenant, process, sourceKey };
    }
    async function seedProof(row: Awaited<ReturnType<typeof seedPresentation>>, closure: "PRESENTED" | "VOIDED" | null, notified = false) {
      const id = randomUUID();
      const snapshot = {
        origin: "LEGACY_IMPORT", legacySourceKey: row.sourceKey, originLabel: "importado do sistema antigo",
        closure, presentedAt: closure === "PRESENTED" ? occurredAt : null,
        voidedAt: closure === "VOIDED" ? occurredAt : null, notified, notifiedAt: null, noticeProofId: null,
      };
      await db.query(`
        INSERT INTO impound_presentation_versions (id, tenant_id, presentation_id, process_id, version, kind,
                                                   snapshot, previous_due_at, due_at)
        VALUES ($1, $2, $3, $4, 1, 'LEGACY_IMPORT', $5, $6, $6)
      `, [id, row.tenant, row.id, row.process, snapshot, dueAt]);
      return { id, snapshot };
    }
    const original = await seedPresentation(org, "AAA1A11", "closure");
    const differentProcess = await seedPresentation(org, "AAA1A12", "other-process");
    const differentTenant = await seedPresentation(other, "AAA1A11", "closure");
    const manual = await seedPresentation(org, "AAA1A13", null);
    const notice = await seedPresentation(org, "AAA1A14", "notice");
    const cancelled = await seedPresentation(org, "AAA1A15", "void");
    const originalProof = await seedProof(original, "PRESENTED", true);
    const processProof = await seedProof(differentProcess, "PRESENTED");
    const tenantProof = await seedProof(differentTenant, "PRESENTED");
    const noticeProof = await seedProof(notice, null, true);
    const cancelledProof = await seedProof(cancelled, "VOIDED");
    const closureError = { code: "23514", message: "Presentation closure requires an author, reason and stored proof" };
    const close = (row: typeof original, proof: string, at = occurredAt) => db.query(`
      UPDATE impound_presentations SET presented_at = $3, legacy_closure_version_id = $4
      WHERE tenant_id = $1 AND id = $2
    `, [row.tenant, row.id, at, proof]);

    await assert.rejects(close(original, processProof.id), closureError);
    await assert.rejects(close(original, tenantProof.id), closureError);
    await assert.rejects(close(original, randomUUID()), closureError);
    await assert.rejects(close(original, originalProof.id, dueAt), closureError);
    await assert.rejects(close(manual, originalProof.id), closureError);
    await db.query(`
      UPDATE impound_presentations SET legacy_notice_version_id = $3 WHERE tenant_id = $1 AND id = $2
    `, [notice.tenant, notice.id, noticeProof.id]);
    await assert.rejects(db.query(`
      UPDATE impound_presentations SET presented_at = $3 WHERE tenant_id = $1 AND id = $2
    `, [notice.tenant, notice.id, occurredAt]), closureError);
    assert.equal((await close(original, originalProof.id)).rowCount, 1);
    assert.equal((await db.query(`
      UPDATE impound_presentations SET legacy_notice_version_id = $3 WHERE tenant_id = $1 AND id = $2
    `, [original.tenant, original.id, originalProof.id])).rowCount, 1);
    assert.equal((await db.query(`
      UPDATE impound_presentations SET voided_at = $3, legacy_closure_version_id = $4 WHERE tenant_id = $1 AND id = $2
    `, [cancelled.tenant, cancelled.id, occurredAt, cancelledProof.id])).rowCount, 1);
    assert.deepEqual((await db.query(`
      SELECT id, version, kind, snapshot FROM impound_presentation_versions WHERE tenant_id = $1 AND presentation_id = $2
    `, [original.tenant, original.id])).rows, [
      { id: originalProof.id, version: 1, kind: "LEGACY_IMPORT", snapshot: originalProof.snapshot },
    ]);
    assert.deepEqual((await db.query(`
      SELECT kind FROM impound_presentation_versions WHERE tenant_id = $1 AND presentation_id = $2 AND version = 1
    `, [manual.tenant, manual.id])).rows, [{ kind: "ORIGINAL" }]);
  } finally {
    await client?.end();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.$disconnect();
  }
});
