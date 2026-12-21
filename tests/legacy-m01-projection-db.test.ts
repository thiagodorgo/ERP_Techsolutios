import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { M01StatusEntry } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import {
  applyLegacyM01Projection,
  setLegacyM01ProjectionFailpointForTests,
} from "../src/modules/legacy-import/importers/m01-projection.import.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type {
  LegacyImportLeaseIdentity,
  ProjectLegacyM01ProcessesInput,
} from "../src/modules/legacy-import/legacy-import.types.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("M14-PROJ-M01 DB exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  type Fixture = Awaited<ReturnType<typeof prepare>>;

  test("M14-PROJ-M01: réplica e ambiguidade decididas por origem da fatia", async () => {
    const fx = await prepare("replica");
    try {
      await archive(fx, "W1");
      const first = await applyLegacyM01Projection(fx.db, fx.tenantId, projectionInput(fx), fx.lease);
      assert.deepEqual({ total: first.total, projected: first.projected, held: first.held }, { total: 1, projected: 1, held: 0 });
      const process = await fx.db.impoundProcess.findFirstOrThrow({ where: { tenant_id: fx.tenantId } });
      await archive(fx, "W2");
      const replay = await applyLegacyM01Projection(fx.db, fx.tenantId, projectionInput(fx), fx.lease);
      assert.deepEqual({ total: replay.total, projected: replay.projected, held: replay.held }, { total: 2, projected: 1, held: 1 });
      assert.equal(replay.pendingByReason.duplicado_destino_existente, 1);
      const unchanged = await fx.db.impoundProcess.findUniqueOrThrow({ where: { id: process.id } });
      assert.equal(unchanged.id, process.id);
      assert.equal(await fx.db.impoundProcess.count({ where: { tenant_id: fx.tenantId } }), 2);
      assert.equal(await fx.db.legacyRecordMap.count({ where: { tenant_id: fx.tenantId } }), 2);
      assert.equal(await fx.db.legacyImportIssue.count({ where: { tenant_id: fx.tenantId, reason: "duplicado_destino_existente" } }), 1);
    } finally {
      await cleanup(fx);
    }
  });

  test("M14-PROJ-M01: processo nasce em genesis, sem custódia nem cobrança", async () => {
    const fx = await prepare("genesis");
    try {
      await archive(fx, "W1");
      await applyLegacyM01Projection(fx.db, fx.tenantId, projectionInput(fx), fx.lease);
      const process = await fx.db.impoundProcess.findFirstOrThrow({ where: { tenant_id: fx.tenantId } });
      assert.equal(process.custody_seq_head, 0);
      assert.equal(process.custody_hash_head, null);
      assert.equal(await fx.db.custodyEvent.count({ where: { tenant_id: fx.tenantId } }), 0);
      assert.equal(await fx.db.processCharge.count({ where: { tenant_id: fx.tenantId } }), 0);
      assert.equal(await fx.db.impoundOutboxEvent.count({ where: { tenant_id: fx.tenantId } }), 0);
      assert.equal(process.profile_id, fx.profileId);
      assert.equal(process.regime_scope, "PUBLIC_AGREEMENT");
      assert.equal(process.regime_owner_notif_days, 10);
      assert.deepEqual(process.regime_release_requirements, []);
    } finally {
      await cleanup(fx);
    }
  });

  test("M14-PROJ-M01: hold e blocked viram pendência sem processo; history CLOSED", async () => {
    const fx = await prepare("branches");
    try {
      await archive(fx, "HOLD", { ve_status: "999" });
      await archive(fx, "HISTORY", { ve_status: "2", ve_data_saida: "2019-07-01" });
      const input = projectionInput(fx);
      const history: M01StatusEntry = {
        code: "2",
        label: "Encerrado",
        modeA: false,
        classWithExit: "historico",
        classWithoutExit: "espera",
        holdReason: "sem_data_saida_fisica",
        physicalPresence: "encerrado",
        impoundStatus: null,
        dependency: null,
      };
      const result = await applyLegacyM01Projection(
        fx.db,
        fx.tenantId,
        { ...input, statusMap: new Map([...input.statusMap, ["2", history]]) },
        fx.lease,
      );
      assert.deepEqual({ projected: result.projected, held: result.held }, { projected: 1, held: 1 });
      const process = await fx.db.impoundProcess.findFirstOrThrow({ where: { tenant_id: fx.tenantId } });
      assert.equal(process.status, "CLOSED");
      assert.equal(process.entered_at, null);
      assert.equal(await fx.db.legacyImportIssue.count({ where: { tenant_id: fx.tenantId } }), 1);
    } finally {
      await cleanup(fx);
    }
  });

  test("M14-PROJ-M01: fatia atômica, retomada e vistoria M02 ligada ao processo", async () => {
    const fx = await prepare("atomic");
    try {
      await archive(fx, "W1");
      await archive(fx, "W2");
      setLegacyM01ProjectionFailpointForTests((sourceKey) => {
        if (sourceKey === "W2") throw new Error("m01_projection_failpoint");
      });
      await assert.rejects(
        applyLegacyM01Projection(fx.db, fx.tenantId, projectionInput(fx), fx.lease),
        /m01_projection_failpoint/,
      );
      assert.equal(await fx.db.impoundProcess.count({ where: { tenant_id: fx.tenantId } }), 0);
      assert.equal(await fx.db.legacyRecordMap.count({ where: { tenant_id: fx.tenantId } }), 0);
      setLegacyM01ProjectionFailpointForTests(null);
      const resumed = await applyLegacyM01Projection(fx.db, fx.tenantId, projectionInput(fx), fx.lease);
      assert.equal(resumed.projected, 2);
      assert.equal(await fx.db.impoundProcess.count({ where: { tenant_id: fx.tenantId } }), 2);
    } finally {
      setLegacyM01ProjectionFailpointForTests(null);
      await cleanup(fx);
    }
  });

  async function prepare(tag: string) {
    const db = createPrismaClient(connectionString!);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const tenant = await db.tenant.create({
      data: { name: `M14 ${tag} ${suffix}`, slug: `m14-${tag}-${suffix}`, modules: ["patios"] },
    });
    const branch = await db.branch.create({
      data: { tenant_id: tenant.id, name: `Filial ${suffix}`, code: `F-${suffix}` },
    });
    const yard = await db.yard.create({
      data: { tenant_id: tenant.id, branch_id: branch.id, name: `Pátio ${suffix}`, address: "Endereço de teste" },
    });
    const profile = await db.jurisdictionProfile.create({
      data: { tenant_id: tenant.id, name: `Perfil ${suffix}`, scope: "PUBLIC_AGREEMENT" },
    });
    const repo = new PrismaLegacyImportRepository(db);
    const acquired = await repo.createBatchAndAcquireLease(tenant.id, {
      sourceSnapshot: `snapshot-${suffix}`,
      extractorVersion: "extractor-v1",
      transformerVersion: "transformer-v1",
      dictionaryVersion: "dictionary-v1",
      scope: "archive",
    });
    return {
      db,
      repo,
      tenantId: tenant.id,
      branchId: branch.id,
      yardId: yard.id,
      profileId: profile.id,
      batchId: acquired.batch.id,
      lease: acquired.lease,
    };
  }

  async function archive(fx: Fixture, sourceKey: string, overrides: Record<string, unknown> = {}): Promise<void> {
    await fx.db.historicalRecord.create({
      data: {
        tenant_id: fx.tenantId,
        source_system: "legacy-test",
        source_table: "veiculos",
        source_key: sourceKey,
        record_class: "historical",
        period_state: "open",
        branch_id: fx.branchId,
        business_date: new Date("2019-06-10T00:00:00.000Z"),
        payload: {
          ve_status: "1",
          ve_patio: "P1",
          ve_empresa: "E1",
          ve_origem: "O1",
          ve_data_entrada: "2019-06-10",
          ve_hora_entrada: "14:30",
          ve_confirmado: "S",
          ...overrides,
        },
        payload_schema_version: "veiculos@2",
        import_batch_id: fx.batchId,
      },
    });
  }

  function projectionInput(fx: Fixture): ProjectLegacyM01ProcessesInput {
    const work: M01StatusEntry = {
      code: "1",
      label: "Em pátio",
      modeA: true,
      classWithExit: "trabalho",
      classWithoutExit: "trabalho",
      holdReason: null,
      physicalPresence: "presente",
      impoundStatus: "ACTIVE_CUSTODY",
      dependency: null,
    };
    return {
      sourceSystem: "legacy-test",
      importBatchId: fx.batchId,
      cutoverDate: "2026-11-18",
      statusMap: new Map([["1", work]]),
      yardMap: new Map([["P1", fx.yardId]]),
      testYardKeys: new Set(),
      branchMap: new Map([["E1", fx.branchId]]),
      profileByYardMap: new Map([["P1", fx.profileId]]),
      originAuthorityMap: new Map([["O1", "Órgão de teste"]]),
    };
  }

  async function cleanup(fx: Fixture): Promise<void> {
    await fx.db.legacyImportTenantLease.deleteMany({ where: { tenant_id: fx.tenantId } });
    await fx.db.legacyImportIssue.deleteMany({ where: { tenant_id: fx.tenantId } });
    await fx.db.legacyRecordMap.deleteMany({ where: { tenant_id: fx.tenantId } });
    await fx.db.historicalRecord.deleteMany({ where: { tenant_id: fx.tenantId } });
    await fx.db.impoundProcess.deleteMany({ where: { tenant_id: fx.tenantId } });
    await fx.db.legacyImportBatch.deleteMany({ where: { tenant_id: fx.tenantId } });
    await fx.db.jurisdictionProfile.deleteMany({ where: { tenant_id: fx.tenantId } });
    await fx.db.yard.deleteMany({ where: { tenant_id: fx.tenantId } });
    await fx.db.branch.deleteMany({ where: { tenant_id: fx.tenantId } });
    await fx.db.tenant.delete({ where: { id: fx.tenantId } });
    await fx.db.$disconnect();
  }
}
