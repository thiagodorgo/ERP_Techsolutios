import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { Prisma, type PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import {
  LEGACY_GEOGRAPHIC_TX_TIMEOUT_MS,
  PrismaLegacyImportRepository,
} from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { planLegacyGeography, type LegacyGeographyProjection } from "../src/modules/legacy-import/importers/geographic.js";
import { ensureGlobalGeographicCatalog } from "../src/modules/registry/geographic-codes/geographic-catalog-platform.writer.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

test("T-DB-11 projeção geográfica abre uma única transação com o orçamento de 600 s", async () => {
  const calls: Array<{ timeout?: number }> = [];
  const tx = {
    $executeRaw: async () => 1,
    legacyImportBatch: { findFirst: async () => ({ id: "batch" }) },
  };
  const client = {
    $transaction: async (work: (value: typeof tx) => Promise<unknown>, options?: { timeout?: number }) => {
      calls.push(options ?? {});
      return work(tx);
    },
  } as unknown as PrismaClient;
  const repository = new PrismaLegacyImportRepository(client);
  const result = await repository.projectGeographicCatalog("00000000-0000-0000-0000-000000000001", {
    sourceSystem: "test",
    importBatchId: "batch",
    projection: {
      codes: [], historicalRecords: [], mapIntents: [], issues: [], structureOnlyTables: [], sourceAccounting: [],
      counters: { total: 0, projected: 0, held: 0, structureOnly: 0 },
    },
  });
  assert.deepEqual(result, { total: 0, projected: 0, held: 0, structureOnly: 0 });
  assert.deepEqual(calls, [{ timeout: LEGACY_GEOGRAPHIC_TX_TIMEOUT_MS }]);
  assert.ok(LEGACY_GEOGRAPHIC_TX_TIMEOUT_MS >= 600_000);
});

if (!connectionString) {
  test("B-LEG-M12-01b exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    const tenants = [h.tenantA, h.tenantB, ...h.extraTenants];
    await h.admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: tenants } } });
    await h.admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: tenants } } });
    await h.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: tenants } } });
    await h.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: tenants } } });
    await h.admin.geographicCode.deleteMany({ where: { tenant_id: { in: tenants } } });
    await h.admin.geographicCode.deleteMany({ where: { tenant_id: null, version: { startsWith: h.versionPrefix } } });
    await h.admin.tenant.deleteMany({ where: { id: { in: tenants } } });
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("T-DB-01 projeção geográfica grava catálogo, acervo, mapas, issues e checkpoint uma vez", async () => {
    const h = await harness();
    const planned = projection(h, "one");
    await seedGlobals(h.role.client as PrismaClient, planned);
    const collision = planned.codes.find((code) => !code.isAttended && planned.codes.some((candidate) =>
      candidate.isAttended && candidate.kind === code.kind && candidate.code === code.code && candidate.version === code.version,
    ));
    assert.ok(collision, "o arranjo precisa de código global e atendido com a mesma chave");
    await h.admin.geographicCode.create({
      data: {
        tenant_id: h.tenantA,
        kind: collision.kind,
        code: collision.code,
        name: collision.name,
        uf: collision.uf ?? null,
        version: collision.version,
        is_attended: true,
      },
    });
    const input = runnerInput(h, h.tenantA, planned);
    const batch = await h.runner.run(input);
    assert.equal(batch.state, "done");
    assert.deepEqual((batch.checkpoint as Record<string, unknown>).geographic, input.geographicProjection.counters);
    assert.equal(await h.admin.geographicCode.count({ where: { tenant_id: h.tenantA } }), 2);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantA, source_table: { in: GEOGRAPHIC_TABLES } } }), 4);
    assert.equal(await h.admin.legacyRecordMap.count({ where: { tenant_id: h.tenantA, target_model: "GeographicCode" } }), 3);
    assert.equal(await h.admin.legacyImportIssue.count({ where: { tenant_id: h.tenantA, import_batch_id: batch.id, source_table: { in: GEOGRAPHIC_TABLES } } }), 1);
    assert.equal(batch.rows_read, 21n + BigInt(input.geographicProjection.counters.total));
  });

  test("T-DB-02 replay do mesmo lote preserva IDs e não soma contador geográfico", async () => {
    const h = await harness();
    const tenantId = await freshTenant(h, "replay");
    const planned = projection(h, "replay");
    await seedGlobals(h.role.client as PrismaClient, planned);
    const input = runnerInput(h, tenantId, planned);
    const first = await h.runner.run(input);
    const before = await snapshot(h.admin, tenantId, first.id, projectionVersions(planned));
    const replay = await h.runner.run({ ...input, existingBatchId: first.id });
    assert.deepEqual(await snapshot(h.admin, tenantId, first.id, projectionVersions(planned)), before);
    assert.equal(replay.rows_read, first.rows_read);
    assert.equal(replay.rows_written, first.rows_written);
    assert.deepEqual(replay.checkpoint, first.checkpoint);
  });

  test("T-DB-03 organizações compartilham só catálogo global e isolam todo artefato atendido", async () => {
    const h = await harness();
    const sharedVersion = `${h.versionPrefix}-shared`;
    const projectionA = projection(h, "shared", sharedVersion) as LegacyGeographyProjection & { tenantId?: string };
    projectionA.tenantId = h.tenantB;
    await seedGlobals(h.role.client as PrismaClient, projectionA);
    const collision = projectionA.codes.find((code) => !code.isAttended && projectionA.codes.some((candidate) =>
      candidate.isAttended && candidate.kind === code.kind && candidate.code === code.code && candidate.version === code.version,
    ));
    assert.ok(collision, "o arranjo A/B precisa de código global e atendido com a mesma chave");
    await h.admin.geographicCode.create({
      data: {
        tenant_id: h.tenantA,
        kind: collision.kind,
        code: collision.code,
        name: collision.name,
        uf: collision.uf ?? null,
        version: collision.version,
        is_attended: true,
      },
    });
    const batchA = await h.runner.run(runnerInput(h, h.tenantA, projectionA));
    await h.runner.run(runnerInput(h, h.tenantB, projection(h, "shared", sharedVersion)));

    const globals = await h.admin.geographicCode.findMany({ where: { tenant_id: null, version: sharedVersion }, orderBy: { id: "asc" } });
    assert.equal(globals.length, 2);
    const attendedA = await h.admin.geographicCode.findMany({ where: { tenant_id: h.tenantA, version: sharedVersion } });
    const attendedB = await h.admin.geographicCode.findMany({ where: { tenant_id: h.tenantB, version: sharedVersion } });
    assert.equal(attendedA.length, 2);
    assert.equal(attendedB.length, 2);
    assert.equal(attendedA.some((row) => row.tenant_id === h.tenantB), false);
    const attendedIdsA = new Set(attendedA.map((row) => row.id));
    const attendedMapsA = await h.admin.legacyRecordMap.findMany({
      where: {
        tenant_id: h.tenantA,
        import_batch_id: batchA.id,
        source_table: { in: ["cidades", "uf_atendida"] },
        target_model: "GeographicCode",
      },
    });
    assert.ok(attendedMapsA.length > 0);
    assert.ok(attendedMapsA.every((map) => attendedIdsA.has(map.target_id)), "mapas atendidos de A apontam só para códigos de A");

    const visibleA = await withTenantRls(h.role.client as PrismaClient, h.tenantA, (tx) =>
      tx.geographicCode.findMany({ where: { version: sharedVersion } }),
    );
    assert.equal(visibleA.length, 4);
    assert.equal(visibleA.some((row) => row.tenant_id === h.tenantB), false);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantA, source_table: { in: GEOGRAPHIC_TABLES } } }), 4);
    assert.equal(await h.admin.historicalRecord.count({ where: { tenant_id: h.tenantB, source_table: { in: GEOGRAPHIC_TABLES } } }), 4);
  });

  test("T-DB-04 falha interna após códigos reverte catálogo, acervo, mapas, issues, lote e checkpoint", async () => {
    const h = await harness();
    const tenantId = await freshTenant(h, "rollback");
    const planned = projection(h, "rollback");
    await seedGlobals(h.role.client as PrismaClient, planned);
    const batch = await h.admin.legacyImportBatch.create({ data: batchData(tenantId) });
    const colliding = planned.historicalRecords[0]!;
    await h.admin.historicalRecord.create({
      data: {
        tenant_id: tenantId,
        source_system: h.sourceSystem,
        source_table: colliding.sourceTable,
        source_key: colliding.sourceKey,
        record_class: "historical",
        period_state: "historical",
        payload: { deliberately: "different" },
        payload_schema_version: "geography@1",
        integrity_sha256: "0".repeat(64),
        import_batch_id: batch.id,
      },
    });
    const before = await snapshot(h.admin, tenantId, batch.id, projectionVersions(planned));
    await assert.rejects(
      h.repository.projectGeographicCatalog(tenantId, {
        sourceSystem: h.sourceSystem,
        importBatchId: batch.id,
        projection: planned,
      }),
      /geographic_history_is_immutable/,
    );
    assert.deepEqual(await snapshot(h.admin, tenantId, batch.id, projectionVersions(planned)), before);
  });

  test("T-DB-07 projeção geográfica sem catálogo global falha fechado e não grava nada", async () => {
    const h = await harness();
    const tenantId = await freshTenant(h, "missing");
    const planned = projection(h, "missing");
    const batch = await h.admin.legacyImportBatch.create({ data: batchData(tenantId) });
    const before = await snapshot(h.admin, tenantId, batch.id, projectionVersions(planned));
    await assert.rejects(
      h.repository.projectGeographicCatalog(tenantId, {
        sourceSystem: h.sourceSystem,
        importBatchId: batch.id,
        projection: planned,
      }),
      (error: unknown) => (error as { reason?: string }).reason === "legacy_geographic_global_catalog_missing",
    );
    assert.deepEqual(await snapshot(h.admin, tenantId, batch.id, projectionVersions(planned)), before);
  });

  test("T-DB-08 global divergente da projeção falha fechado e não grava nada", async () => {
    const h = await harness();
    const tenantId = await freshTenant(h, "divergent");
    const planned = projection(h, "divergent");
    const globals = globalRows(planned).map((row, index) => index === 0 ? { ...row, name: `${row.name} divergente` } : row);
    await ensureGlobalGeographicCatalog(h.role.client as PrismaClient, globals);
    const batch = await h.admin.legacyImportBatch.create({ data: batchData(tenantId) });
    const before = await snapshot(h.admin, tenantId, batch.id, projectionVersions(planned));
    await assert.rejects(
      h.repository.projectGeographicCatalog(tenantId, {
        sourceSystem: h.sourceSystem,
        importBatchId: batch.id,
        projection: planned,
      }),
      (error: unknown) => (error as { reason?: string }).reason === "legacy_geographic_global_catalog_divergent",
    );
    assert.deepEqual(await snapshot(h.admin, tenantId, batch.id, projectionVersions(planned)), before);
  });

  test("T-DB-09 sessão da organização A não grava linha geográfica da organização B", async () => {
    const h = await harness();
    const tenantId = await freshTenant(h, "cross-tenant");
    const planned = projection(h, "cross-tenant");
    await seedGlobals(h.role.client as PrismaClient, planned);
    await assert.rejects(
      withTenantRls(h.role.client as PrismaClient, tenantId, (tx) => tx.$executeRaw(Prisma.sql`
        INSERT INTO geographic_codes (tenant_id, kind, code, name, uf, version, is_attended)
        VALUES (${h.tenantB}::uuid, 'UF', '99', 'Outra', 'ZZ', ${`${h.versionPrefix}-cross-tenant`}, true)
      `)),
      /42501|row-level security/i,
    );
    const beforeB = await h.admin.geographicCode.findMany({ where: { tenant_id: h.tenantB }, orderBy: { id: "asc" } });
    const batch = await h.admin.legacyImportBatch.create({ data: batchData(tenantId) });
    await h.repository.projectGeographicCatalog(tenantId, {
      sourceSystem: h.sourceSystem,
      importBatchId: batch.id,
      projection: planned,
    });
    assert.deepEqual(await h.admin.geographicCode.findMany({ where: { tenant_id: h.tenantB }, orderBy: { id: "asc" } }), beforeB);
  });

  test("T-DB-10 teto da transação esgotado depois de escrita observada reverte a escrita, o acervo, os mapas, as issues e o checkpoint", async () => {
    const h = await harness();
    const tenantId = await freshTenant(h, "timeout");
    const version = `${h.versionPrefix}-timeout`;
    const planned: LegacyGeographyProjection = {
      codes: [
        { kind: "UF", code: "35", name: "São Paulo", uf: "SP", version, isAttended: false },
        { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version, isAttended: true },
      ],
      historicalRecords: [],
      mapIntents: [{
        sourceTable: "cidades",
        sourceColumn: "cid_id",
        sourceKey: "1",
        targetModel: "GeographicCode",
        targetCode: "3550308",
        targetKind: "MUNICIPIO",
        isAttended: true,
      }],
      issues: [],
      structureOnlyTables: [],
      sourceAccounting: [],
      counters: { total: 1, projected: 1, held: 0, structureOnly: 0 },
    };
    await seedGlobals(h.role.client as PrismaClient, planned);
    const batch = await h.admin.legacyImportBatch.create({ data: batchData(tenantId) });
    const before = await snapshot(h.admin, tenantId, batch.id, projectionVersions(planned));
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const functionName = `test_geo_sleep_${suffix}`;
    const triggerName = `test_geo_sleep_trigger_${suffix}`;
    await h.admin.$executeRawUnsafe(`
      CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(3); RETURN NULL; END $$`);
    await h.admin.$executeRawUnsafe(`
      CREATE TRIGGER ${triggerName} AFTER INSERT ON geographic_codes
      FOR EACH ROW WHEN (current_setting('app.current_tenant_id', true) = '${tenantId}')
      EXECUTE FUNCTION ${functionName}()`);
    try {
      const repository = new PrismaLegacyImportRepository(
        h.role.client as PrismaClient,
        undefined,
        undefined,
        1_000,
      );
      const outcome = repository.projectGeographicCatalog(tenantId, {
        sourceSystem: h.sourceSystem,
        importBatchId: batch.id,
        projection: planned,
      }).then(
        () => ({ ok: true as const, error: undefined }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const sleepingPid = await waitForPgSleep(h.admin, 2_000);
      assert.ok(sleepingPid > 0, "a escrita sob o GUC da organização precisa ser observada em PgSleep");
      const result = await outcome;
      assert.equal(result.ok, false, "o teto de 1 s precisa rejeitar a transação");
      const timeoutError = result.error as { code?: string; message?: string };
      assert.equal(timeoutError.code, "P2028");
      assert.match(timeoutError.message ?? "", /expired|timeout/i);
      assert.deepEqual(await snapshot(h.admin, tenantId, batch.id, projectionVersions(planned)), before);
    } finally {
      await h.admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${triggerName} ON geographic_codes`);
      await h.admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${functionName}()`);
    }
  });
}

function projection(h: { sourceSystem: string; versionPrefix: string }, label: string, version = `${h.versionPrefix}-${label}`) {
  return planLegacyGeography({
    sourceSystem: h.sourceSystem,
    version,
    cidadesIbge: [{ cid_cod: "3550308", cid_nome: "São Paulo", cid_uf: "SP" }],
    cidades: [
      { cid_id: "1", cid_cod: "", cid_nome: "São Paulo", cid_uf: "SP", cid_apagado: "N" },
      { cid_id: "2", cid_cod: "", cid_nome: "Sem Catálogo", cid_uf: "SP", cid_apagado: "N" },
    ],
    ufAtendida: [{ uf_id: "1", uf_sigla: "SP", uf_apagado: "N" }],
    unidFed: [{ uf_uf: "SP", uf_cod_ibge: "35" }],
    tabelaServicos: [],
  });
}

const GEOGRAPHIC_TABLES = ["cidades", "cidades_ibge", "uf_atendida"];

function globalRows(projection: LegacyGeographyProjection) {
  return projection.codes.filter((code) => !code.isAttended).map((code) => ({
    kind: code.kind,
    code: code.code,
    name: code.name,
    uf: code.uf ?? undefined,
    version: code.version,
  }));
}

async function seedGlobals(client: PrismaClient, projection: LegacyGeographyProjection): Promise<void> {
  await ensureGlobalGeographicCatalog(client, globalRows(projection));
}

async function waitForPgSleep(db: ReturnType<typeof createPrismaClient>, timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await db.$queryRaw<Array<{ pid: number }>>`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event = 'PgSleep'
        AND query ILIKE '%geographic_codes%'
        AND pid <> pg_backend_pid()
      ORDER BY pid
      LIMIT 1`;
    if (rows[0]) return rows[0].pid;
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("T-DB-10 não observou PgSleep em 2 s");
}

async function snapshot(
  db: ReturnType<typeof createPrismaClient>,
  tenantId: string,
  batchId: string,
  versions: readonly string[],
) {
  const [codes, records, maps, issues, batch] = await Promise.all([
    db.geographicCode.findMany({
      where: { OR: [{ tenant_id: tenantId }, { tenant_id: null, version: { in: [...versions] } }] },
      orderBy: { id: "asc" },
    }),
    db.historicalRecord.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    db.legacyRecordMap.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    db.legacyImportIssue.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    db.legacyImportBatch.findUnique({ where: { tenant_id_id: { tenant_id: tenantId, id: batchId } } }),
  ]);
  return {
    codes: stripAudit(codes),
    records: stripAudit(records),
    maps: stripAudit(maps),
    issues: stripAudit(issues),
    batch: batch && {
      id: batch.id,
      tenant_id: batch.tenant_id,
      state: batch.state,
      checkpoint: batch.checkpoint,
      rows_read: batch.rows_read,
      rows_written: batch.rows_written,
      rows_held: batch.rows_held,
      rows_skipped_structure_only: batch.rows_skipped_structure_only,
    },
  };
}

function projectionVersions(projection: LegacyGeographyProjection): readonly string[] {
  return [...new Set(projection.codes.map((code) => code.version))];
}

function stripAudit<T extends { created_at: Date; updated_at: Date }>(rows: readonly T[]) {
  return rows.map(({ created_at: _createdAt, updated_at: _updatedAt, ...row }) => row);
}

function runnerInput(h: HarnessShape, tenantId: string, geographicProjection: LegacyGeographyProjection) {
  const columns = compileLegacyColumnPlan(readInventory());
  const tables = syntheticTables(columns);
  return {
    tenantId,
    sourceSystem: h.sourceSystem,
    sourceSnapshot: `geo-${randomUUID()}`,
    extractorVersion: "geo-extractor-v1",
    transformerVersion: "geo-transformer-v1",
    dictionaryVersion: "geo-dictionary-v1",
    scope: "archive" as const,
    columns,
    tables,
    manifest: Object.fromEntries(tables.map((table) => [table.name, table.rows.length])),
    sourceOrganizationMapVersion: "geo-map-v1",
    sourceOrganizationMap: {},
    geographicProjection,
  };
}

type HarnessShape = {
  sourceSystem: string;
  versionPrefix: string;
};

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

function syntheticTables(columns: ReturnType<typeof compileLegacyColumnPlan>) {
  const byTable = new Map<string, ReturnType<typeof compileLegacyColumnPlan>[number][]>();
  for (const column of columns) byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
  return [...byTable.keys()].sort().map((name) => {
    const selected = byTable.get(name)!;
    const key = selected.find((column) => column.destination !== "structure_only" && column.destination !== "money_transport")?.column ?? selected[0]!.column;
    const usable = selected.some((column) => column.destination !== "structure_only" && column.destination !== "money_transport");
    const rows = usable ? [Object.fromEntries(selected.map((column) => [column.column, column.column === key ? "1" : ""]))] : [];
    return { name, keyColumns: [key], rows };
  });
}

function batchData(tenantId: string) {
  return {
    tenant_id: tenantId,
    source_snapshot: `rollback-${randomUUID()}`,
    extractor_version: "1",
    transformer_version: "1",
    dictionary_version: "1",
    scope: "archive",
  };
}

async function freshTenant(h: Awaited<ReturnType<typeof bootstrap>>, label: string): Promise<string> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenant = await h.admin.tenant.create({ data: { name: `Geo ${label} ${suffix}`, slug: `geo-${label}-${suffix}` } });
  h.extraTenants.push(tenant.id);
  return tenant.id;
}

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const [a, b] = await Promise.all([
    admin.tenant.create({ data: { name: `Geo A ${suffix}`, slug: `geo-a-${suffix}` } }),
    admin.tenant.create({ data: { name: `Geo B ${suffix}`, slug: `geo-b-${suffix}` } }),
  ]);
  const sourceSystem = `legacy-geo-${suffix}`;
  const versionPrefix = `test-${suffix}`;
  const repository = new PrismaLegacyImportRepository(role.client as PrismaClient);
  return {
    admin,
    role,
    tenantA: a.id,
    tenantB: b.id,
    extraTenants: [] as string[],
    sourceSystem,
    versionPrefix,
    repository,
    runner: new LegacyImportBatchRunner(repository),
  };
}
