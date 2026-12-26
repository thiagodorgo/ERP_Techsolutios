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
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const MIGRATION = "20261230120100_m05_presentation_import_origin";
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
    execFileSync(process.execPath, [createRequire(path.resolve("package.json")).resolve("prisma/build/index.js"), "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe", timeout: 900_000,
    });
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
    const insertPresentation = (release: string, extra: string, ...params: unknown[]) => asRole(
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
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`DROP ROLE IF EXISTS "${roleName}"`));
    await admin.$disconnect();
  }
});
