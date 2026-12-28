// B-PATIO-FILIAL-OBRIGATORIA F2 — a carga grava numa filial só, no Postgres, sob papel sem superusuário e sem bypass.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { m08Input } from "./helpers/legacy-m08-input.js";

import type { PrismaClient } from "@prisma/client";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import type { M01StatusEntry } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { applyLegacyM01Projection } from "../src/modules/legacy-import/importers/m01-projection.import.js";
import type { M05ArchiveInput } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_KEY_COLUMNS, LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { planLegacyYardBranchLinks } from "../src/modules/legacy-import/importers/yard-branch-links.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { LegacyImportLeaseIdentity, ProjectLegacyM01ProcessesInput } from "../src/modules/legacy-import/legacy-import.types.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import { createEphemeralRole, withRoleCatalogLock, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("F2-db exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole;
  let db: PrismaClient;
  const tenants: string[] = [];

  before(async () => {
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    db = role.client as PrismaClient;
  });

  after(async () => {
    if (!admin) return;
    for (const tenantId of tenants) await purge(tenantId);
    await role?.drop();
    await admin.$disconnect();
  });

  async function purge(tenantId: string): Promise<void> {
    const where = { where: { tenant_id: tenantId } };
    await admin.$executeRawUnsafe("DELETE FROM legacy_import_tenant_branch_bindings WHERE tenant_id = $1::uuid", tenantId);
    await admin.legacyImportTenantLease.deleteMany(where);
    await admin.legacyImportIssue.deleteMany(where);
    await admin.legacyRecordMap.deleteMany(where);
    await admin.historicalLink.deleteMany(where);
    await admin.historicalRecord.deleteMany(where);
    await admin.impoundProcess.deleteMany(where);
    await admin.legacyImportBatch.deleteMany(where);
    await admin.jurisdictionProfile.deleteMany(where);
    await admin.yard.deleteMany(where);
    await admin.branch.deleteMany(where);
    await admin.tenant.deleteMany({ where: { id: tenantId } });
  }

  async function organization() {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const tenant = await admin.tenant.create({ data: { name: `F2 ${suffix}`, slug: `f2-${suffix}`, modules: ["patios"] } });
    tenants.push(tenant.id);
    return { id: tenant.id, a: await insertFilialSql(admin, tenant.id), b: await insertFilialSql(admin, tenant.id) };
  }

  const yard = async (tenantId: string, branchId: string) => (await admin.yard.create({
    data: { tenant_id: tenantId, branch_id: branchId, name: `Pátio ${randomUUID().slice(0, 12)}`, address: "Endereço de teste" },
  })).id;

  const binding = async (tenantId: string) => (await admin.$queryRawUnsafe<Array<{ branch_id: string }>>(
    "SELECT branch_id::text AS branch_id FROM legacy_import_tenant_branch_bindings WHERE tenant_id = $1::uuid", tenantId,
  )).map((row) => row.branch_id);

  const branchesOfRecords = async (tenantId: string) => (await admin.historicalRecord.findMany({
    where: { tenant_id: tenantId }, orderBy: [{ source_table: "asc" }, { source_key: "asc" }], select: { branch_id: true },
  })).map((row) => row.branch_id);

  const batchOf = (tenantId: string) => admin.legacyImportBatch.create({ data: {
    tenant_id: tenantId, source_snapshot: "synthetic", extractor_version: "v1", transformer_version: "v1",
    dictionary_version: "v1", scope: "archive",
  } });

  const patioMap = (tenantId: string, sourceSystem: string, sourceKey: string, yardId: string, importBatchId: string) =>
    admin.legacyRecordMap.create({ data: {
      tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", source_key: sourceKey,
      source_key_normalized: sourceKey, target_model: "Yard", target_id: yardId, relation_type: "1:1", import_batch_id: importBatchId,
    } });

  test("o papel da prova não é superusuário nem contorna a RLS", async () => {
    const posture = await db.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
  });

  test("F2-db: o mapa de pátios do lote nunca traz pátio de outra organização nem sem filial", async () => {
    const org = await organization();
    const other = await organization();
    const batch = await batchOf(org.id);
    const own = await yard(org.id, org.a);
    await patioMap(org.id, "f2", "1", own, batch.id);
    await patioMap(org.id, "f2", "2", await yard(org.id, org.b), batch.id);
    await patioMap(org.id, "f2", "3", await yard(other.id, other.a), batch.id);
    const mappedYards = await new PrismaLegacyImportRepository(db).readLegacyYardBranchLinks(org.id, "f2");
    assert.deepEqual([...mappedYards.keys()].sort(), ["1", "2"]);
    const planned = planLegacyYardBranchLinks({
      patios: ["1", "2", "3"].map((pa_id) => ({ pa_id, pa_empresa: "2" })),
      sourceOrganizationMap: { "2": org.a },
      mappedYards,
    });
    assert.deepEqual([...planned.yardMap], [["1", own]]);
    assert.deepEqual(planned.held, [
      { sourceKey: "2", reason: "filial_divergente" },
      { sourceKey: "3", reason: "patio_sem_correspondencia" },
    ]);
  });

  test("T-09h · CA-09 · 1ª carga com A termina em pendência bloqueante e a 2ª com B é recusada", async () => {
    const org = await organization();
    class Blocked extends PrismaLegacyImportRepository {
      override countOpenBlockingIssues(): Promise<number> { return Promise.resolve(1); }
    }
    await assert.rejects(
      new LegacyImportBatchRunner(new Blocked(db)).run(runnerInput(org.id, { "2": org.a }, "2")),
      /legacy_import_blocking_issues_open/,
    );
    const loaded = await branchesOfRecords(org.id);
    assert.ok(loaded.length > 0);
    assert.deepEqual([...new Set(loaded)], [org.a]);
    assert.deepEqual(await binding(org.id), [org.a]);
    await assert.rejects(
      new LegacyImportBatchRunner(new PrismaLegacyImportRepository(db)).run(runnerInput(org.id, { "2": org.b }, "2")),
      /legacy_import_branch_binding_mismatch/,
    );
    assert.deepEqual(await branchesOfRecords(org.id), loaded);
    assert.deepEqual(await binding(org.id), [org.a]);
  });

  test("T-09c-db · CA-09 · corrida na primeira escrita deixa uma vinculação e registros só da vencedora", async () => {
    const org = await organization();
    const batch = await batchOf(org.id);
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    let claimed!: () => void;
    const holding = new Promise<void>((resolve) => { claimed = resolve; });
    const winner = db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe("SELECT set_config('app.current_tenant_id', $1, true)", org.id);
      await tx.$executeRawUnsafe(
        "INSERT INTO legacy_import_tenant_branch_bindings (tenant_id, branch_id) VALUES ($1::uuid, $2::uuid) ON CONFLICT (tenant_id) DO NOTHING",
        org.id, org.a,
      );
      claimed();
      await barrier;
    }, { timeout: 30_000 });
    await holding;
    const record = transformLegacyRow({
      sourceSystem: "f2", table: "status_veiculos", keyColumns: ["sv_id"],
      columns: compileLegacyColumnPlan(inventoryRows()).filter((column) => column.table === "status_veiculos"),
    }, { sv_id: "9", sv_descricao: "Em Pátio", sv_empresa: "2", sv_apagado: "N" }).record;
    const loser = new PrismaLegacyImportRepository(db).commitTable(org.id, {
      sourceSnapshot: "synthetic", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
      batchId: batch.id, table: "status_veiculos", nextTableIndex: 1,
      records: [{ ...record, branchId: org.b }], issues: [],
      counters: { rowsRead: 1n, rowsWritten: 1n, rowsHeld: 0n, rowsSkippedStructureOnly: 0n },
    });
    const outcome = assert.rejects(loser, /legacy_import_branch_binding_mismatch|40001|could not serialize/);
    try {
      let waiting = 0;
      for (let attempt = 0; attempt < 100 && waiting === 0; attempt += 1) {
        waiting = (await admin.$queryRawUnsafe<Array<{ n: number }>>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock'", role.roleName,
        ))[0]!.n;
        if (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(waiting > 0, "a perdedora espera a vinculação da vencedora");
    } finally {
      release();
    }
    await winner;
    await outcome;
    assert.deepEqual(await binding(org.id), [org.a]);
    assert.equal(await admin.historicalRecord.count({ where: { tenant_id: org.id, branch_id: org.b } }), 0);
  });

  test("T-09j · CA-09 · arquivo M05 vincula a filial na transação da primeira escrita", async () => {
    const org = await organization();
    const batch = await batchOf(org.id);
    const repository = new PrismaLegacyImportRepository(db);
    await repository.projectM05Archive(org.id, m05Input(batch.id, { "2": org.a }, [{ pa_id: "1", pa_empresa: "2", pa_perc: "0" }]));
    assert.deepEqual(await binding(org.id), [org.a]);
    const saved = await admin.historicalRecord.findFirstOrThrow({ where: { tenant_id: org.id, source_table: "patios", source_key: "1" } });
    assert.equal(saved.branch_id, org.a);
    await assert.rejects(
      repository.projectM05Archive(org.id, m05Input(batch.id, { "2": org.b }, [{ pa_id: "101", pa_empresa: "2", pa_perc: "0" }])),
      /legacy_import_branch_binding_mismatch|40001|could not serialize/,
    );
    assert.equal(await admin.historicalRecord.count({ where: { tenant_id: org.id, branch_id: org.b } }), 0);
  });

  test("T-09n-db · CA-08 · alvo Prisma do M05 lê a filial do pátio sob RLS e grava PATIO_FILIAL_DIVERGENTE", async () => {
    const org = await organization();
    const other = await organization();
    const batch = await batchOf(org.id);
    const rows = ["1", "2", "3"].map((pa_id) => ({ pa_id, pa_empresa: "2", pa_perc: "10" }));
    const input = m05Input(batch.id, { "2": org.a }, rows);
    const matchingYard = await yard(org.id, org.a);
    await patioMap(org.id, input.sourceSystem, "1", matchingYard, batch.id);
    await patioMap(org.id, input.sourceSystem, "2", await yard(org.id, org.b), batch.id);
    await patioMap(org.id, input.sourceSystem, "3", await yard(other.id, other.a), batch.id);
    await new PrismaLegacyImportRepository(db).projectM05Archive(org.id, input);
    const divergent = async (key: string) => admin.legacyImportIssue.count({ where: {
      tenant_id: org.id, issue_code: "PATIO_FILIAL_DIVERGENTE", source_key_ref: legacyIssueKeyRef(input.sourceSystem, "patios", key),
    } });
    assert.deepEqual([await divergent("1"), await divergent("2"), await divergent("3")], [0, 1, 1]);
    const matchingRecord = await admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: org.id, source_table: "patios", source_key: "1" },
    });
    const links = await admin.historicalLink.findMany({
      where: { tenant_id: org.id, relation: "record_yard", target_entity_type: "Yard" },
      select: { historical_record_id: true, target_entity_id: true },
    });
    assert.deepEqual(links, [{ historical_record_id: matchingRecord.id, target_entity_id: matchingYard }]);
  });

  test("T-M01a · CA-09 · 2ª carga com outra filial no M01 é recusada sem processo", async () => {
    const org = await organization();
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(db), () => "2026-11-18");
    const actor = { tenantId: org.id, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["legacy_import:run"], explicitPermissions: true } as const;
    const people = { sourceSystem: "patio_legacy", m08People: m08Input() };
    const m01 = (branchId: string): NonNullable<RunLegacyImportInput["m01Projection"]> => ({
      statusMap: new Map(), yardMap: new Map(), testYardKeys: new Set<string>(), branchMap: new Map([["2", branchId]]),
      profileByYardMap: new Map(), originAuthorityMap: new Map(), excludedSignals: new Map(),
    });
    await runner.run(runnerInput(org.id, { "2": org.a }, "2"));
    const snapshot = async () => ({
      batches: await admin.legacyImportBatch.count({ where: { tenant_id: org.id } }),
      processes: await admin.impoundProcess.count({ where: { tenant_id: org.id } }),
      maps: await admin.legacyRecordMap.count({ where: { tenant_id: org.id } }),
      binding: await binding(org.id),
    });
    const before = await snapshot();
    assert.deepEqual(before.binding, [org.a]);
    await assert.rejects(
      runner.run({ ...runnerInput(org.id, { "2": org.a }, "2"), ...people, m01Projection: m01(org.b) }, actor),
      /legacy_import_branch_binding_mismatch/,
    );
    await assert.rejects(
      runner.run({ ...runnerInput(org.id, {}, ""), ...people, m01Projection: m01(org.b) }, actor),
      /legacy_import_branch_binding_mismatch/,
    );
    assert.deepEqual(await snapshot(), before);
  });

  type M01Fixture = {
    readonly tenantId: string; readonly a: string; readonly b: string; readonly yardId: string; readonly profileId: string;
    readonly batchId: string; readonly lease: LegacyImportLeaseIdentity;
  };

  async function m01Fixture(): Promise<M01Fixture> {
    const org = await organization();
    const yardId = await yard(org.id, org.a);
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: org.id, name: "Perfil F2", scope: "PUBLIC_AGREEMENT" } });
    const acquired = await new PrismaLegacyImportRepository(db).createBatchAndAcquireLease(org.id, {
      sourceSnapshot: "synthetic", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
    });
    return {
      tenantId: org.id, a: org.a, b: org.b, yardId, profileId: profile.id, batchId: acquired.batch.id, lease: acquired.lease,
    };
  }

  const vehicle = async (fx: M01Fixture, sourceKey: string, yardKey: string) => {
    // A projeção exige a fonte das restrições (veiculos_adicional): uma linha por veículo, sem restrição.
    await admin.historicalRecord.create({ data: {
      tenant_id: fx.tenantId, source_system: "legacy-test", source_table: "veiculos_adicional", source_key: `A-${sourceKey}`,
      record_class: "historical", period_state: "open", business_date: new Date("2019-06-10T00:00:00.000Z"),
      payload: { vea_id_veic: sourceKey }, payload_schema_version: "veiculos_adicional@1", import_batch_id: fx.batchId,
    } });
    return admin.historicalRecord.create({ data: {
    tenant_id: fx.tenantId, source_system: "legacy-test", source_table: "veiculos", source_key: sourceKey,
    record_class: "historical", period_state: "open", business_date: new Date("2019-06-10T00:00:00.000Z"),
    payload: {
      ve_status: "1", ve_apagado: "N", ve_patio: yardKey, ve_empresa: "E1", ve_origem: "O1",
      ve_data_entrada: "2019-06-10", ve_hora_entrada: "14:30", ve_confirmado: "S",
    },
    payload_schema_version: "veiculos@2", import_batch_id: fx.batchId,
  } });
  };

  function projectionInput(fx: M01Fixture, yards: ReadonlyMap<string, string>): ProjectLegacyM01ProcessesInput {
    const work: M01StatusEntry = {
      code: "1", label: "Em pátio", modeA: true, classWithExit: "trabalho", classWithoutExit: "trabalho",
      holdReason: null, physicalPresence: "presente", impoundStatus: "ACTIVE_CUSTODY", dependency: null,
    };
    return {
      sourceSystem: "legacy-test", importBatchId: fx.batchId, cutoverDate: "2026-11-18",
      statusMap: new Map([["1", work]]), yardMap: yards, testYardKeys: new Set(),
      branchMap: new Map([["E1", fx.a]]),
      profileByYardMap: new Map([...yards.keys()].map((key) => [key, fx.profileId])),
      originAuthorityMap: new Map([["O1", "Órgão de teste"]]), excludedSignals: new Map(),
    };
  }

  test("T-M01b · CA-08 · pátio de outra filial não recebe processo do M01", async () => {
    const fx = await m01Fixture();
    const yardB = await yard(fx.tenantId, fx.b);
    await vehicle(fx, "W1", "P1");
    await vehicle(fx, "W2", "P2");
    const input = projectionInput(fx, new Map([["P1", fx.yardId], ["P2", yardB]]));
    const first = await applyLegacyM01Projection(db, fx.tenantId, input, fx.lease);
    assert.deepEqual({ projected: first.projected, held: first.held }, { projected: 1, held: 1 });
    assert.equal(await admin.impoundProcess.count({ where: { tenant_id: fx.tenantId, yard_id: yardB } }), 0);
    assert.equal(await admin.legacyImportIssue.count({ where: { tenant_id: fx.tenantId, issue_code: "PATIO_FILIAL_DIVERGENTE" } }), 1);
    await admin.yard.update({ where: { id: yardB }, data: { branch_id: fx.a } });
    const resumed = await applyLegacyM01Projection(db, fx.tenantId, input, fx.lease);
    assert.equal(resumed.projected, 1);
    assert.equal(await admin.impoundProcess.count({ where: { tenant_id: fx.tenantId } }), 2);
  });

  test("T-M01c · CA-09 · o M01 vincula a filial na transação do primeiro processo", async () => {
    const fx = await m01Fixture();
    await vehicle(fx, "W1", "P1");
    await applyLegacyM01Projection(db, fx.tenantId, projectionInput(fx, new Map([["P1", fx.yardId]])), fx.lease);
    assert.deepEqual(await binding(fx.tenantId), [fx.a]);

    const other = await m01Fixture();
    await vehicle(other, "W1", "P1");
    await admin.$executeRawUnsafe(
      "INSERT INTO legacy_import_tenant_branch_bindings (tenant_id, branch_id) VALUES ($1::uuid, $2::uuid)", other.tenantId, other.b,
    );
    await assert.rejects(
      applyLegacyM01Projection(db, other.tenantId, projectionInput(other, new Map([["P1", other.yardId]])), other.lease),
      /legacy_import_branch_binding_mismatch/,
    );
    assert.equal(await admin.impoundProcess.count({ where: { tenant_id: other.tenantId } }), 0);

    const divergent = await m01Fixture();
    await vehicle(divergent, "W1", "P2");
    const yardB = await yard(divergent.tenantId, divergent.b);
    await applyLegacyM01Projection(db, divergent.tenantId, projectionInput(divergent, new Map([["P2", yardB]])), divergent.lease);
    assert.deepEqual(await binding(divergent.tenantId), []);
  });

  // Receita própria: a cadeia inteira não se aplica por papel sem bypass, então o superusuário aplica tudo menos a
  // migração da vinculação, e só ela roda como o dono sem bypass, sob FORCE RLS e sem contexto de organização.
  const BINDING_MIGRATION = "20261226040000_legacy_import_tenant_branch_binding";

  test("T-09e · CA-09 · backfill percorre todas as organizações sob FORCE RLS e falha fechado na ambiguidade", async (t) => {
    const can = (await admin.$queryRawUnsafe<Array<{ ok: boolean }>>(
      "SELECT (rolsuper OR (rolcreatedb AND rolcreaterole)) AS ok FROM pg_roles WHERE rolname = current_user",
    ))[0]!.ok;
    if (!can) { t.skip("DATABASE_URL sem CREATE DATABASE/ROLE"); return; }

    const work = mkdtempSync(path.join(tmpdir(), "f2-backfill-"));
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const ownerRole = `f2_owner_${suffix}`;
    const password = `f2-${suffix}`;
    const databases: string[] = [];
    const withDatabase = (name: string, user?: string) => {
      const url = new URL(connectionString!);
      url.pathname = `/${name}`;
      if (user) { url.username = user; url.password = password; }
      return url.toString();
    };
    const deploy = (url: string, config?: string): { rc: number; output: string } => {
      try {
        const output = execFileSync(process.execPath,
          [path.resolve("node_modules/prisma/build/index.js"), "migrate", "deploy", ...(config ? ["--config", config] : [])],
          { env: { ...process.env, DATABASE_URL: url }, encoding: "utf8", stdio: "pipe" });
        return { rc: 0, output };
      } catch (error) {
        const failed = error as { status?: number; stdout?: string; stderr?: string };
        return { rc: failed.status ?? 1, output: `${failed.stdout}\n${failed.stderr}` };
      }
    };

    try {
      const migrations = path.join(work, "migrations");
      cpSync("prisma/migrations", migrations, { recursive: true });
      rmSync(path.join(migrations, BINDING_MIGRATION), { recursive: true });
      assert.ok(readdirSync("prisma/migrations").includes(BINDING_MIGRATION));
      const config = path.join(work, "prisma.config.ts");
      writeFileSync(config, `export default { schema: ${JSON.stringify(path.resolve("prisma/schema.prisma"))}, ` +
        `migrations: { path: ${JSON.stringify(migrations)} }, datasource: { url: process.env.DATABASE_URL } };\n`);
      await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`CREATE ROLE "${ownerRole}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`));

      // Semente: org 1 numa filial (histórico), org 2 só com processo da carga, org 3 sem nada; `ambiguity`
      // acrescenta a segunda filial à organização indicada.
      const prepareDatabase = async (name: string, ambiguity: "none" | "historical" | "process") => {
        await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
        databases.push(name);
        const base = deploy(withDatabase(name), config);
        assert.equal(base.rc, 0, base.output);
        const seed = createPrismaClient(withDatabase(name));
        try {
          const org = async (tag: string) => {
            const tenant = await seed.tenant.create({ data: { name: `F2 ${tag}`, slug: `f2-${tag}-${suffix}`, modules: ["patios"] } });
            return { id: tenant.id, a: await insertFilialSql(seed, tenant.id), b: await insertFilialSql(seed, tenant.id) };
          };
          const orgs = { historical: await org("h"), process: await org("p"), empty: await org("e") };
          const batch = async (tenantId: string) => (await seed.legacyImportBatch.create({ data: {
            tenant_id: tenantId, source_snapshot: "s", extractor_version: "v1", transformer_version: "v1",
            dictionary_version: "v1", scope: "archive",
          } })).id;
          const record = async (tenantId: string, batchId: string, key: string, branchId: string) => seed.historicalRecord.create({ data: {
            tenant_id: tenantId, source_system: "f2", source_table: "veiculos", source_key: key, record_class: "historical",
            period_state: "open", branch_id: branchId, payload: {}, payload_schema_version: "veiculos@2",
            integrity_sha256: "0".repeat(64), import_batch_id: batchId,
          } });
          const historicalBatch = await batch(orgs.historical.id);
          await record(orgs.historical.id, historicalBatch, "1", orgs.historical.a);
          if (ambiguity === "historical") await record(orgs.historical.id, historicalBatch, "2", orgs.historical.b);

          const processBatch = await batch(orgs.process.id);
          const profile = await seed.jurisdictionProfile.create({ data: { tenant_id: orgs.process.id, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
          const loaded = async (key: string, branchId: string) => {
            const createdYard = await seed.yard.create({ data: { tenant_id: orgs.process.id, branch_id: branchId, name: `Pátio ${key}`, address: "x" } });
            const process = await seed.impoundProcess.create({ data: {
              tenant_id: orgs.process.id, yard_id: createdYard.id, profile_id: profile.id, branch_id: branchId,
              regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_release_requirements: [],
              regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
              regime_auction_edict_business_days: profile.auction_edict_business_days, regime_daily_model: profile.daily_model,
              regime_daily_cap: profile.daily_cap, origin_authority: "Órgão de teste",
              vehicle_unidentified: true, unidentified_reason: "teste", status: "CLOSED",
            } as never });
            await seed.legacyRecordMap.create({ data: {
              tenant_id: orgs.process.id, source_system: "f2", source_table: "veiculos", source_key: key,
              source_key_normalized: key, target_model: "ImpoundProcess", target_id: process.id, relation_type: "1:1",
              import_batch_id: processBatch,
            } });
          };
          await loaded("1", orgs.process.a);
          if (ambiguity === "process") await loaded("2", orgs.process.b);

          await withRoleCatalogLock(seed, async (tx) => {
            await tx.$executeRawUnsafe(`GRANT USAGE, CREATE ON SCHEMA public TO "${ownerRole}"`);
            for (const table of ["tenants", "branches", "historical_records", "legacy_import_batches", "impound_processes", "legacy_record_maps"]) {
              await tx.$executeRawUnsafe(`ALTER TABLE ${table} OWNER TO "${ownerRole}"`);
            }
            await tx.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON _prisma_migrations TO "${ownerRole}"`);
          });
          return orgs;
        } finally {
          await seed.$disconnect();
        }
      };
      const query = async <Row>(name: string, sql: string): Promise<Row[]> => {
        const client = new pg.Client({ connectionString: withDatabase(name) });
        await client.connect();
        try { return (await client.query(sql)).rows as Row[]; } finally { await client.end(); }
      };

      // (a) uma filial por organização: termina e vincula as duas com carga; a organização sem carga fica de fora.
      const good = `f2_bf_a_${suffix}`;
      const orgs = await prepareDatabase(good, "none");
      const applied = deploy(withDatabase(good, ownerRole));
      assert.equal(applied.rc, 0, applied.output);
      const rows = await query<{ tenant_id: string; branch_id: string }>(good,
        "SELECT tenant_id::text, branch_id::text FROM legacy_import_tenant_branch_bindings ORDER BY tenant_id");
      assert.deepEqual(rows, [
        { tenant_id: orgs.historical.id, branch_id: orgs.historical.a },
        { tenant_id: orgs.process.id, branch_id: orgs.process.a },
      ].sort((left, right) => left.tenant_id.localeCompare(right.tenant_id)));

      // (b) histórico e (c) processos em duas filiais: aborta inteira e não registra sucesso.
      for (const ambiguity of ["historical", "process"] as const) {
        const name = `f2_bf_${ambiguity}_${suffix}`;
        await prepareDatabase(name, ambiguity);
        const failed = deploy(withDatabase(name, ownerRole));
        assert.notEqual(failed.rc, 0, `${ambiguity}: ${failed.output}`);
        const state = await query<{ table_name: string | null; finished: number }>(name,
          "SELECT to_regclass('legacy_import_tenant_branch_bindings')::text AS table_name, " +
          `(SELECT count(*)::int FROM _prisma_migrations WHERE migration_name = '${BINDING_MIGRATION}' AND finished_at IS NOT NULL) AS finished`);
        assert.deepEqual(state, [{ table_name: null, finished: 0 }], ambiguity);

        // O nome do erro não sai na CLI do Prisma: o mesmo arquivo roda direto pelo `pg`.
        const named = `f2_bf_n_${ambiguity}_${suffix}`;
        await prepareDatabase(named, ambiguity);
        const client = new pg.Client({ connectionString: withDatabase(named, ownerRole) });
        await client.connect();
        try {
          await assert.rejects(
            client.query(readFileSync(path.join("prisma/migrations", BINDING_MIGRATION, "migration.sql"), "utf8")),
            /legacy_import_branch_binding_multiple_historical_targets/,
          );
        } finally {
          await client.end();
        }
      }
    } finally {
      for (const name of databases) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await withRoleCatalogLock(admin, (tx) => tx.$executeRawUnsafe(`DROP ROLE IF EXISTS "${ownerRole}"`));
      rmSync(work, { recursive: true, force: true });
    }
  });

  function inventoryRows(): readonly LegacyColumnInventoryRow[] {
    return readFileSync("docs/migracao-legado/inventario-esquema-m14.csv", "utf8")
      .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
        const fields = line.split(";");
        return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
      });
  }

  function runnerInput(tenantId: string, sourceOrganizationMap: Record<string, string>, company: string): RunLegacyImportInput {
    const columns = compileLegacyColumnPlan(inventoryRows());
    const tables = [...new Set(columns.map((column) => column.table))].map((name) => ({
      name,
      keyColumns: [name === "status_veiculos" ? "sv_id" : columns.find((column) => column.table === name)!.column],
      rows: name === "status_veiculos" ? [{ sv_id: "5", sv_descricao: "Em Pátio", sv_empresa: company, sv_apagado: "N" }] : [],
    }));
    return {
      sourceSnapshot: "synthetic-sha256", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1",
      scope: "archive", tenantId, sourceSystem: "legacy-synthetic", columns, tables,
      manifest: Object.fromEntries(tables.map((table) => [table.name, table.rows.length])),
      sourceOrganizationMapVersion: "synthetic-approved-map-v1", sourceOrganizationMap,
    };
  }

  function m05Input(
    importBatchId: string,
    sourceOrganizationMap: Record<string, string>,
    patios: readonly Record<string, unknown>[],
  ): M05ArchiveInput {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios;
    const blank = Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null]));
    return {
      sourceSystem: "f2-m05", importBatchId, sourceOrganizationMap,
      inventory: LEGACY_M05_TABLES.flatMap((table) => [
        ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields,
        ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].redactedFields,
      ].map((column) => ({ itemId: `${table}.${column}`, description: "historico → HistoricalRecord", usage: "" }))),
      rows: { patios: patios.map((row) => ({ ...blank, ...row, [LEGACY_M05_KEY_COLUMNS.patios]: row.pa_id })) },
    };
  }
}
