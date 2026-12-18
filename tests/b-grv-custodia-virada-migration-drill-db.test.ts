import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// -----------------------------------------------------------------------------------------------
// B-GRV-VEICULO-CUSTODIA-VIRADA (B-GRV-M02-15) · T-07 · CA-07 — drill da migração
// 20261218120000_legacy_custody_signed_events em BASE PRÓPRIA (ERRATA CX-0912, E-CX-04/E-CX-05).
// A migração só acrescenta dois índices únicos parciais; nenhuma tabela nova, nada apagado.
//   · estático: BEGIN/COMMIT nas pontas, exatamente 2 sentenças `CREATE UNIQUE INDEX`, sem DROP/CREATE TABLE no corpo;
//   · base própria `<db>_drill_<aleatório>` + `prisma migrate deploy` real;
//   · `pg_indexes.indexdef` conferido pelo NOME e pelo TEXTO INTEIRO normalizado (nunca regex parcial);
//   · atomicidade: falha injetada depois da 1ª sentença deixa o catálogo sem os dois índices;
//   · o índice da cadeia recusa o 2º LEGACY_IMPORT com a mesma chave (23505) e não alcança outro tipo;
//   · rollback pelo rodapé `-- down` e re-up convergem para o mesmo texto.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261218120000_legacy_custody_signed_events";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const EVENT_INDEX = "custody_events_legacy_import_event_key";
const BASELINE_INDEX = "checklist_templates_legacy_yard_v1_key";

const EXPECTED_INDEXDEF: Readonly<Record<string, string>> = {
  [EVENT_INDEX]:
    "CREATE UNIQUE INDEX custody_events_legacy_import_event_key ON public.custody_events USING btree (tenant_id, ((payload ->> 'source_system'::text)), ((payload ->> 'legacy_event_key'::text))) WHERE (type = 'LEGACY_IMPORT'::text)",
  [BASELINE_INDEX]:
    "CREATE UNIQUE INDEX checklist_templates_legacy_yard_v1_key ON public.checklist_templates USING btree (tenant_id, ((schema ->> 'vehicleInspectionType'::text))) WHERE (((schema ->> 'kind'::text) = 'yard_inspection_legacy_v1'::text) AND ((schema ->> 'legacyBaseline'::text) = 'v1'::text))",
};

function migrationSql(): string {
  assert.ok(existsSync(MIGRATION), `a migração ${MIGRATION_NAME} existe`);
  return readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
}

function rawStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter(Boolean);
}

function upStatements(): string[] {
  const raw = rawStatements();
  assert.equal(raw[0], "BEGIN", "a migração abre com BEGIN");
  assert.equal(raw.at(-1), "COMMIT", "a migração fecha com COMMIT");
  return raw.slice(1, -1);
}

function downStatements(): string[] {
  const lines = migrationSql().split("\n");
  const start = lines.findIndex((line) => /^-- down/.test(line));
  assert.ok(start >= 0, "a migração traz o rodapé `-- down`");
  return lines
    .slice(start + 1)
    .filter((line) => /^--\s{2,}\S/.test(line))
    .map((line) => line.replace(/^--\s+/, "").replace(/;\s*$/, "").trim())
    .filter(Boolean);
}

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

test("B-GRV-M02-15 T-07 (estático): BEGIN/COMMIT nas pontas, só 2 CREATE UNIQUE INDEX, sem DROP nem tabela nova no corpo", () => {
  const statements = upStatements();
  assert.equal(statements.length, 2, `2 sentenças entre BEGIN e COMMIT (achei ${statements.length})`);
  for (const statement of statements) {
    assert.match(statement, /^CREATE UNIQUE INDEX "/, `só índice único: ${statement.slice(0, 60)}`);
    assert.doesNotMatch(statement, /\b(DROP|DELETE|UPDATE|ALTER|TABLE)\b/i, "corpo aditivo");
  }
  assert.ok(statements[0]!.includes(`"${EVENT_INDEX}"`), "1ª sentença: índice da cadeia");
  assert.ok(statements[1]!.includes(`"${BASELINE_INDEX}"`), "2ª sentença: índice do baseline v1");
  assert.equal(migrationSql().includes("legacy_custody_events"), false, "nenhuma cadeia paralela (E-CX-03)");
});

if (!connectionString) {
  test("B-GRV-M02-15 T-07 drill exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar o drill.",
  });
} else {
  process.env.LOG_LEVEL = "silent";

  type Drill = { admin: any; db: any; name: string };
  let drillPromise: Promise<Drill> | undefined;
  let created: string | undefined;
  let adminForTeardown: any;
  const drill = (): Promise<Drill> => (drillPromise ??= bootstrap());

  async function bootstrap(): Promise<Drill> {
    // Fábrica do repositório (sessão em UTC), nunca o adaptador construído à mão (catraca G3 de tests/db-fuso-utc-pontos-de-conexao.test.ts).
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString!);
    adminForTeardown = admin;
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    created = name;
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
    });
    const db = createPrismaClient(target.toString());
    return { admin, db, name };
  }

  after(async () => {
    if (drillPromise) {
      const d = await drillPromise.catch(() => undefined);
      await d?.db.$disconnect();
    }
    if (adminForTeardown && created) {
      await adminForTeardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${created}" WITH (FORCE)`);
    }
    await adminForTeardown?.$disconnect();
  });

  async function indexdefs(db: any): Promise<Record<string, string>> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[]) ORDER BY indexname`,
      [EVENT_INDEX, BASELINE_INDEX],
    )) as Array<{ indexname: string; indexdef: string }>;
    return Object.fromEntries(rows.map((row) => [row.indexname, normalize(row.indexdef)]));
  }

  test("B-GRV-M02-15 T-07: legacy custody signed events migration is additive transactional and creates both partial unique indexes", async () => {
    const { db } = await drill();
    const [applied] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied!.n, 1, "a migração foi aplicada na base própria");
    assert.deepEqual(await indexdefs(db), EXPECTED_INDEXDEF, "indexdef inteiro dos dois índices, pelo nome");
    const [rls] = (await db.$queryRawUnsafe(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.custody_events'::regclass`,
    )) as Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>;
    assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true }, "a RLS da cadeia segue intacta");
    const [tables] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_class WHERE relname = 'legacy_custody_events'`,
    )) as Array<{ n: number }>;
    assert.equal(tables!.n, 0, "nenhuma tabela paralela");
  });

  test("B-GRV-M02-15 T-07b: atomicidade (falha depois da 1ª sentença) e índice da cadeia recusa só o LEGACY_IMPORT repetido", async () => {
    const { db } = await drill();
    const down = downStatements();
    assert.equal(down.length, 2, "o rodapé traz 2 sentenças de volta");
    for (const statement of down) await db.$executeRawUnsafe(statement);
    assert.deepEqual(await indexdefs(db), {}, "down: catálogo sem os dois índices");

    const [first] = upStatements();
    await assert.rejects(
      db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(first!);
        throw new Error("falha-injetada-t07");
      }),
      /falha-injetada-t07/,
    );
    assert.deepEqual(await indexdefs(db), {}, "falha depois da 1ª sentença: nada aplicado");

    for (const statement of upStatements()) await db.$executeRawUnsafe(statement);
    assert.deepEqual(await indexdefs(db), EXPECTED_INDEXDEF, "re-up converge para o mesmo texto");

    const slug = `custodia-drill-${randomUUID().slice(0, 8)}`;
    const [tenant] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    // O índice não depende de processo: mede-se direto no catálogo, com um processo mínimo semeado por SQL.
    const processId = await seedMinimalProcess(db, tenant!.id);
    const insertEvent = (seq: number, type: string, key: string) =>
      db.$executeRawUnsafe(
        `INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
         VALUES ($1::uuid, $2::uuid, $3, $4, jsonb_build_object('source_system', 'drill', 'legacy_event_key', $5::text), now(), repeat('a', 64), repeat('b', 64))`,
        tenant!.id,
        processId,
        seq,
        type,
        key,
      );
    await insertEvent(1, "LEGACY_IMPORT", "k1");
    await assert.rejects(insertEvent(2, "LEGACY_IMPORT", "k1"), (error: unknown) => /23505|unique/i.test(String((error as Error)?.message ?? error) + JSON.stringify(error)));
    await insertEvent(2, "ADJUSTMENT", "k1");
    await insertEvent(3, "LEGACY_IMPORT", "k2");
  });

  async function seedMinimalProcess(db: any, tenantId: string): Promise<string> {
    const service = await db.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diaria drill" } });
    const profile = await db.jurisdictionProfile.create({
      data: {
        tenant_id: tenantId,
        name: "Perfil drill",
        scope: "PUBLIC_AGREEMENT",
        daily_model: "ROLLING_24H",
        daily_cap: "SIX_MONTHS",
        daily_service_catalog_id: service.id,
      },
    });
    const process = await db.impoundProcess.create({
      data: {
        tenant_id: tenantId,
        profile_id: profile.id,
        origin_authority: "Autoridade drill",
        vehicle_unidentified: true,
        unidentified_reason: "Em identificacao",
        status: "LOTTED",
        custody_seq_head: 0,
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS",
        regime_daily_service_catalog_id: service.id,
        regime_release_requirements: [],
      },
    });
    return process.id;
  }
}
