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
      assert.deepEqual(
        { total: replay.total, projected: replay.projected, held: replay.held, alreadyLoaded: replay.alreadyLoaded },
        { total: 2, projected: 1, held: 0, alreadyLoaded: 1 },
        "retomar o mesmo lote não cria pendência",
      );
      assert.deepEqual(replay.pendingByReason, {});
      const unchanged = await fx.db.impoundProcess.findUniqueOrThrow({ where: { id: process.id } });
      assert.equal(unchanged.id, process.id);
      assert.equal(await fx.db.impoundProcess.count({ where: { tenant_id: fx.tenantId } }), 2);
      assert.equal(await fx.db.legacyRecordMap.count({ where: { tenant_id: fx.tenantId } }), 2);
      assert.equal(await fx.db.legacyImportIssue.count({ where: { tenant_id: fx.tenantId, reason: "duplicado_destino_existente" } }), 0);

      // Mapa de OUTRO lote para a mesma chave: não mexe e vira pendência (Q2 do dono).
      const other = await fx.db.legacyImportBatch.create({ data: {
        tenant_id: fx.tenantId, source_snapshot: "outro", extractor_version: "v1", transformer_version: "v1",
        dictionary_version: "v1", scope: "archive",
      } });
      await fx.db.legacyRecordMap.updateMany({ where: { tenant_id: fx.tenantId, source_key: "W1" }, data: { import_batch_id: other.id } });
      const crossed = await applyLegacyM01Projection(fx.db, fx.tenantId, projectionInput(fx), fx.lease);
      assert.deepEqual(crossed.pendingByReason, { duplicado_destino_existente: 1 });
      assert.deepEqual({ projected: crossed.projected, held: crossed.held, alreadyLoaded: crossed.alreadyLoaded }, { projected: 0, held: 1, alreadyLoaded: 1 });
      assert.deepEqual(await fx.db.impoundProcess.findUniqueOrThrow({ where: { id: process.id } }), process);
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

  // T-07 · CA-07 (ERRATA 2, D-03): sob papel NOSUPERUSER NOBYPASSRLS, a carga de A cria o processo dela mesmo com
  // B mapeando o MESMO `source_key`; B fica byte a byte intacta; ator restrito ao pátio A1 recebe 404 no processo do
  // pátio A2; ator de B recebe 404 nos processos de A. O id de B é o literal da M-07 (só do teste).
  const TENANT_B_ID = "b0000000-0000-0000-0000-0000000000b1";

  test("M14-PROJ-M01: organização B intacta e pátio A2 em 404 sob papel sem bypass; a carga de A cria o processo dela mesmo com B mapeando o mesmo source_key", async (t) => {
    process.env.LOG_LEVEL ??= "silent";
    const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
    const { createImpoundRouter } = await import("../src/modules/impound/impound.routes.js");
    const express = (await import("express")).default;

    const leftover = createPrismaClient(connectionString!);
    await purgeTenant(leftover, TENANT_B_ID);
    await leftover.$disconnect();

    const fa = await prepare("iso-a");
    const fb = await prepare("iso-b", TENANT_B_ID);
    const role = await createEphemeralRole(fa.db, connectionString!);
    try {
      const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "a carga roda sob papel sem superusuário e sem bypass");
      const roleDb = role.client as PrismaClient;

      // B projeta antes o MESMO source_key que A vai carregar (W-SHARED) e fica com 1 processo + 1 mapa.
      await archive(fb, "W-SHARED");
      const fromB = await applyLegacyM01Projection(roleDb, fb.tenantId, projectionInput(fb), fb.lease);
      assert.equal(fromB.projected, 1, "controle: B projeta o próprio registro");
      const snapshotB = async () => ({
        processes: await fa.db.impoundProcess.findMany({ where: { tenant_id: fb.tenantId }, orderBy: { id: "asc" } }),
        maps: await fa.db.legacyRecordMap.findMany({ where: { tenant_id: fb.tenantId }, orderBy: { id: "asc" } }),
        issues: await fa.db.legacyImportIssue.findMany({ where: { tenant_id: fb.tenantId }, orderBy: { id: "asc" } }),
      });
      const before = await snapshotB();
      assert.equal(before.processes.length, 1);
      assert.equal(before.maps.length, 1);
      assert.equal(before.issues.length, 0);

      // A: dois pátios (A1 = P1, A2 = P2); W-SHARED vai a A1, W-A2 vai a A2.
      const yardA2 = await fa.db.yard.create({
        data: { tenant_id: fa.tenantId, branch_id: fa.branchId, name: `Pátio A2 ${fa.tenantId.slice(0, 8)}`, address: "Endereço de teste" },
      });
      await archive(fa, "W-SHARED");
      await archive(fa, "W-A2", { ve_patio: "P2" });
      const inputA = projectionInput(fa);
      const resultA = await applyLegacyM01Projection(
        roleDb,
        fa.tenantId,
        {
          ...inputA,
          yardMap: new Map([...inputA.yardMap, ["P2", yardA2.id]]),
          profileByYardMap: new Map([...inputA.profileByYardMap, ["P2", fa.profileId]]),
        },
        fa.lease,
      );
      assert.deepEqual(
        { total: resultA.total, projected: resultA.projected, held: resultA.held, pending: resultA.pendingByReason },
        { total: 2, projected: 2, held: 0, pending: {} },
        "A cria os dois processos; o mapa de B para o mesmo source_key não vira réplica em A",
      );
      const mapsA = await fa.db.legacyRecordMap.findMany({ where: { tenant_id: fa.tenantId }, orderBy: { source_key: "asc" } });
      assert.deepEqual(mapsA.map((map) => map.source_key), ["W-A2", "W-SHARED"]);
      const processA1 = await fa.db.impoundProcess.findFirstOrThrow({ where: { tenant_id: fa.tenantId, yard_id: fa.yardId } });
      const processA2 = await fa.db.impoundProcess.findFirstOrThrow({ where: { tenant_id: fa.tenantId, yard_id: yardA2.id } });
      assert.deepEqual(await snapshotB(), before, "B intacta: processos, mapas e pendências iguais byte a byte");

      // Leitura pelas rotas de pátio existentes, com o repositório no papel sem bypass.
      const userA1 = "00000000-0000-4000-8000-0000000000a1";
      const userB = "00000000-0000-4000-8000-0000000000b2";
      const scopeReader = {
        listByUserForTenant: async (user: string, tenantId: string) =>
          user === userA1 && tenantId === fa.tenantId
            ? [{ scope_type: "YARD", yard_id: fa.yardId }]
            : user === userB && tenantId === fb.tenantId
              ? [{ scope_type: "YARD", yard_id: fb.yardId }]
              : [],
      };
      const service = new ImpoundService(new RlsPrismaImpoundRepository(roleDb), undefined, scopeReader);
      const app = express();
      app.use("/api/v1", createImpoundRouter(async () => service));
      const server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
      const { port } = server.address() as import("node:net").AddressInfo;
      const base = `http://127.0.0.1:${port}/api/v1/impound-processes`;
      const headersFor = (tenantId: string, userId: string) => ({
        "x-tenant-id": tenantId,
        "x-user-id": userId,
        "x-role": "manager",
        "x-permissions": "impound:read",
      });
      const status = async (tenantId: string, userId: string, id: string) => {
        const response = await fetch(`${base}/${id}`, { headers: headersFor(tenantId, userId) });
        await response.text();
        return response.status;
      };
      const processB = before.processes[0]!.id;
      assert.equal(await status(fa.tenantId, userA1, processA1.id), 200, "controle: ator A1 abre o processo do pátio A1");
      assert.equal(await status(fa.tenantId, userA1, processA2.id), 404, "ator A1 recebe 404 no processo do pátio A2");
      assert.equal(await status(fa.tenantId, userA1, processB), 404, "ator A1 recebe 404 no processo de B");
      assert.equal(await status(fb.tenantId, userB, processB), 200, "controle: ator de B abre o processo de B");
      assert.equal(await status(fb.tenantId, userB, processA1.id), 404, "ator de B recebe 404 no processo A1");
      assert.equal(await status(fb.tenantId, userB, processA2.id), 404, "ator de B recebe 404 no processo A2");
    } finally {
      await role.drop();
      await cleanup(fb);
      await cleanup(fa);
    }
  });

  async function purgeTenant(db: PrismaClient, tenantId: string): Promise<void> {
    await db.legacyImportTenantLease.deleteMany({ where: { tenant_id: tenantId } });
    await db.legacyImportIssue.deleteMany({ where: { tenant_id: tenantId } });
    await db.legacyRecordMap.deleteMany({ where: { tenant_id: tenantId } });
    await db.historicalRecord.deleteMany({ where: { tenant_id: tenantId } });
    await db.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
    await db.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
    await db.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
    await db.yard.deleteMany({ where: { tenant_id: tenantId } });
    await db.$executeRawUnsafe("DELETE FROM legacy_import_tenant_branch_bindings WHERE tenant_id = $1::uuid", tenantId);
    await db.branch.deleteMany({ where: { tenant_id: tenantId } });
    await db.tenant.deleteMany({ where: { id: tenantId } });
  }

  async function prepare(tag: string, fixedTenantId?: string) {
    const db = createPrismaClient(connectionString!);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const tenant = await db.tenant.create({
      data: { ...(fixedTenantId ? { id: fixedTenantId } : {}), name: `M14 ${tag} ${suffix}`, slug: `m14-${tag}-${suffix}`, modules: ["patios"] },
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
    await db.historicalRecord.create({ data: {
      tenant_id: tenant.id,
      source_system: "legacy-test",
      source_table: "veiculos_adicional",
      source_key: "adicional-controle",
      record_class: "historical",
      period_state: "open",
      payload: { vea_id: "adicional-controle", vea_id_veic: "sem-veiculo" },
      payload_schema_version: "veiculos_adicional@2",
      import_batch_id: acquired.batch.id,
    } });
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
          ve_apagado: "N",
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
      excludedSignals: new Map(),
    };
  }

  async function cleanup(fx: Fixture): Promise<void> {
    await purgeTenant(fx.db, fx.tenantId);
    await fx.db.$disconnect();
  }
}
