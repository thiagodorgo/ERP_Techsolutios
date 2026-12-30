import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { LegacyImportBatch, Prisma, PrismaClient } from "@prisma/client";

import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { resolveUserAccessScope, type EffectiveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { createPrismaLegacyImportRepositoryWithYards } from "../src/modules/legacy-import/importers/yard-persistence.js";
import { projectYardCreation } from "../src/modules/legacy-import/importers/yard-creation.js";
import type { LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";
import type { LegacyImportRunDependencies } from "../src/modules/legacy-import/legacy-import-run.runtime.js";

test("G1 · composição Prisma usa a organização da sessão ativa de plataforma", async (t) => {
  const [{ composeRuntimeApps }, { env }] = await Promise.all([
    import("../src/runtime-apps.js"), import("../src/config/env.js"),
  ]);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const core = new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()));
  const persistence = env.CORE_SAAS_PERSISTENCE;
  const { app } = (() => {
    env.CORE_SAAS_PERSISTENCE = "prisma";
    try {
      return composeRuntimeApps(core, {
        legacyImportRun: {
          async resolveReach() {
            return resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
          },
        },
      });
    } finally {
      env.CORE_SAAS_PERSISTENCE = persistence;
    }
  })();
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/legacy-import/run`;

  async function run(sessionId?: string) {
    const token = await signAccessToken({
      user_id: userId, tenant_id: tenantId, email: "fixture@example.invalid",
      roles: ["platform_admin"], ...(sessionId ? { session_id: sessionId } : {}),
    });
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ targetYardLegacyId: 7, dryRun: true, tables: ["patios"] }),
    });
    const body = await response.json() as { error?: { reason: string } };
    return [response.status, body.error?.reason];
  }

  assert.deepEqual(await run(), [409, "legacy_import_destination_required"]);
  assert.deepEqual(await run(randomUUID()), [503, "legacy_import_source_unavailable"]);
});

test("T-15/T-19/T-20 createApp: recorte da fonte aprovada, ensaio sem escrita e alçada", async (t) => {
  const { createApp } = await import("../src/app.js");
  const tenantId = randomUUID();
  const userId = randomUUID();
  const branchId = randomUUID();
  const identity = {
    sourceSnapshot: "snapshot-fixture", sourceSystem: "legado-sintetico", scope: "archive",
    extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1",
  } as const;
  const approval = {
    ...identity, tenantId, reference: "referencia-aprovada",
    sourceOrganizationMapVersion: "mapa-v1", sourceOrganizationMap: { "10": branchId },
    yardProjection: { criteriaByCompany: new Map() },
    m05Projection: { inventory: [], paidYardSourceKeys: ["7", "8"] },
  };
  const rows = [
    { pa_id: 7, pa_empresa: "10", pa_descricao: "Pátio 7", pa_endereco: "Rua 7" },
    { pa_id: 8, pa_empresa: "10", pa_descricao: "Pátio 8", pa_endereco: "Rua 8" },
  ];
  const tables = [{ name: "patios", keyColumns: ["pa_id"], rows }];
  const columns = Object.keys(rows[0]).map((column) => ({
    itemId: "patios." + column, table: "patios", column, destination: "historical_record" as const,
    description: "", usage: "",
  }));
  let approvalAvailable = true;
  let packageTenant = tenantId;
  let packageReference = approval.reference;
  let manifestRows = 2;
  let duplicateDependent = false;
  let platformDestination: string | undefined;
  let permissions: Permission[] = ["legacy_import:run"];
  const wholeCompany = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
  let readReach: () => Promise<EffectiveUserAccessScope> = async () => wholeCompany;
  let approvalReads = 0;
  let packageReads = 0;
  let targetReads = 0;
  const writes = { batches: 0, archive: 0, maps: 0, holds: 0, leases: 0 };
  let batch: LegacyImportBatch | null = null;
  const archived: string[] = [];
  const fiscalYards: unknown[] = [];
  let allowWrites = false;
  let replayRefusal: string | undefined;
  function markWrite(counter: keyof typeof writes) {
    writes[counter]++;
    assert.ok(allowWrites, "ensaio e recusas não escrevem");
  }
  const repository: LegacyImportRepository = {
    async listTenantBranches(org, ids) {
      assert.equal(org, tenantId);
      assert.deepEqual(ids, [branchId]);
      if (replayRefusal) throw new Error(replayRefusal);
      return [{ id: branchId, kind: "FILIAL", status: "active" }];
    },
    async readLegacyImportBranchBinding() { return null; },
    async findBatch() { return batch; },
    async createBatch(org, input) {
      markWrite("batches");
      assert.equal(org, tenantId);
      assert.equal(input.actorUserId, userId);
      const now = new Date();
      batch = {
        id: randomUUID(), tenant_id: org, state: "planned", dry_run: false,
        source_snapshot: input.sourceSnapshot, source_organization_map_version: input.sourceOrganizationMapVersion ?? null,
        target_yard_legacy_id: input.targetYardLegacyId ?? null, scope: input.scope,
        extractor_version: input.extractorVersion, transformer_version: input.transformerVersion,
        dictionary_version: input.dictionaryVersion, operator_id: null, created_by: userId, updated_by: userId,
        checkpoint: input.yardSelection ? { yardSelection: { ...input.yardSelection, tables: [...input.yardSelection.tables] } } : null,
        rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
        started_at: null, finished_at: null, created_at: now, updated_at: now,
      };
      return batch;
    },
    async acquireLeaseForBatch(_org, batchId) {
      markWrite("leases");
      return { batchId, generation: 1n, ownerToken: "lease-fixture" };
    },
    async commitTable(_org, input) {
      markWrite("archive");
      archived.push(...input.records.map(({ sourceKey }) => sourceKey));
      assert.ok(batch);
      batch = { ...batch, rows_read: input.counters.rowsRead, rows_written: input.counters.rowsWritten };
      return { batch, records: [] };
    },
    async projectYards(_org, input) {
      const decisions = projectYardCreation(input);
      for (const decision of decisions) markWrite(decision.kind === "create" ? "maps" : "holds");
      return new Map(decisions.map(({ sourceKey }) => [sourceKey, null]));
    },
    async projectM05Archive(org, input) {
      assert.ok(allowWrites, "o ensaio não executa a projeção fiscal");
      assert.equal(org, tenantId);
      assert.equal(input.actorUserId, userId);
      assert.deepEqual(input.sourceOrganizationMap, approval.sourceOrganizationMap);
      fiscalYards.push({ rows: input.rows, paidYardSourceKeys: input.paidYardSourceKeys });
      assert.ok(batch && typeof batch.checkpoint === "object" && !Array.isArray(batch.checkpoint));
      batch = { ...batch, checkpoint: {
        ...batch.checkpoint,
        m05PayoutSummary: {
          version: 1, rowsRead: 1, rowsArchived: 1, draftsCreated: 0,
          issuesByCode: { M05_E01: 0, M05_E02: 0, M05_E03: 0, M05_E04: 0, M05_E05: 0, M05_E06: 0 },
        },
      } };
      return { archived: 1, held: 0, tables: [], payoutDecisions: [] };
    },
    async resumeBatch(_org, _batchId, input) {
      assert.ok(batch && allowWrites);
      batch = { ...batch, state: input.state, checkpoint: input.checkpoint as LegacyImportBatch["checkpoint"] };
      return batch;
    },
    async countOpenBlockingIssues() { return 0; },
    async listRecordMapsBySource() { return []; },
    async listRecordMapsByNormalizedSource() { return []; },
    async putRecordMap() { markWrite("maps"); throw new Error("mapa inesperado"); },
    async persistDictionaryEntry() { throw new Error("dicionário inesperado"); },
  };
  const dependencies: LegacyImportRunDependencies = {
    approvedSource: {
      async findApproval(destination) {
        approvalReads++;
        return approvalAvailable && destination === tenantId ? approval : null;
      },
      async readSnapshot(binding) {
        packageReads++;
        assert.deepEqual(binding, { tenantId, reference: approval.reference });
        const extraTables = duplicateDependent ? [
          { name: "veiculos", keyColumns: ["ve_id"], rows: [{ ve_id: 71, ve_patio: 7 }] },
          { name: "veiculos_itens", keyColumns: ["vei_id"], rows: [
            { vei_id: 72, vei_id_veic: 71 }, { vei_id: 72, vei_id_veic: 71 },
          ] },
        ] : [];
        return {
          ...identity, tenantId: packageTenant, reference: packageReference,
          tables: [...tables, ...extraTables],
          columns: [...columns, ...extraTables.flatMap(({ name, rows: extraRows }) => Object.keys(extraRows[0]).map((column) => ({
            itemId: name + "." + column, table: name, column, destination: "historical_record" as const,
            description: "", usage: "",
          })))],
          manifest: { patios: manifestRows, ...Object.fromEntries(extraTables.map(({ name, rows }) => [name, rows.length])) },
        };
      },
    },
    async resolvePlatformDestination() { return platformDestination; },
    async resolveReach(input) {
      assert.equal(input.actorUserId, userId);
      return readReach();
    },
    async resolveTarget() {
      targetReads++;
      return {
        async findExistingBatch() { return batch; },
        repository,
      };
    },
  };
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), {
    legacyImportRun: dependencies,
    resolveLegacyImportRunAuthorization: async ({ userId: authenticatedUser }) => {
      assert.equal(authenticatedUser, userId);
      const roles: Role[] = permissions.includes("platform:legacy-import:run") ? ["platform_admin"] : ["tenant_admin"];
      return { roles, permissions, source: "persistent_rbac" };
    },
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/legacy-import/run`;

  async function post(options: { tenant?: string; roles?: Role[]; dryRun?: boolean; body?: object } = {}) {
    const token = await signAccessToken({
      user_id: userId, tenant_id: options.tenant ?? tenantId, email: "fixture@example.invalid",
      roles: options.roles ?? ["tenant_admin"],
    });
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ targetYardLegacyId: 7, dryRun: options.dryRun ?? true, tables: ["patios"], ...options.body }),
    });
    return { status: response.status, body: await response.json() };
  }

  permissions = [];
  assert.equal((await post()).status, 403);
  assert.equal(approvalReads, 0);
  permissions = ["legacy_import:run"];
  assert.equal((await post({ body: { reference: "do-navegador" } })).status, 400);
  assert.equal(approvalReads, 0);

  // A carga grava na organização inteira: quem alcança só um pátio, só uma filial ou nada recebe a recusa da trava de área.
  for (const scopes of [
    [{ type: "YARD" as const, resourceId: randomUUID() }],
    [{ type: "BRANCH" as const, resourceId: branchId }],
    [],
  ]) {
    readReach = async () => resolveUserAccessScope(scopes);
    for (const dryRun of [true, false]) {
      const refused = await post({ dryRun });
      assert.deepEqual([refused.status, refused.body.error?.code, refused.body.error?.reason], [403, "FORBIDDEN", "area_needs_whole_company"]);
    }
  }
  readReach = async () => { throw new Error("banco fora"); };
  const unknownReach = await post({ dryRun: false });
  assert.deepEqual([unknownReach.status, unknownReach.body.error?.reason], [503, "access_scope_unavailable"]);
  assert.deepEqual([approvalReads, packageReads, targetReads], [0, 0, 0]);
  assert.deepEqual(writes, { batches: 0, archive: 0, maps: 0, holds: 0, leases: 0 });
  readReach = async () => wholeCompany;

  permissions = ["platform:legacy-import:run"];
  const platform = await post({ tenant: "platform", roles: ["platform_admin"] });
  assert.equal(platform.status, 409);
  assert.equal(platform.body.error.reason, "legacy_import_destination_required");
  assert.equal(approvalReads, 0);
  platformDestination = randomUUID();
  assert.equal((await post({ roles: ["platform_admin"] })).status, 409);
  assert.equal(approvalReads, 0);

  permissions = ["legacy_import:run"];
  assert.equal((await post({ tenant: randomUUID(), dryRun: false })).status, 503);
  approvalAvailable = false;
  const unavailable = await post({ dryRun: false });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.error.reason, "legacy_import_source_unavailable");
  assert.equal(packageReads, 0);

  approvalAvailable = true;
  packageTenant = randomUUID();
  const foreign = await post({ dryRun: false });
  assert.equal(foreign.status, 409);
  assert.equal(foreign.body.error.reason, "legacy_import_source_mismatch");
  packageTenant = tenantId;
  packageReference = "referencia-divergente";
  assert.equal((await post({ dryRun: false })).status, 409);
  packageReference = approval.reference;
  manifestRows = 3;
  const invalid = await post({ dryRun: false });
  assert.equal(invalid.status, 409);
  assert.equal(invalid.body.error.reason, "legacy_import_source_mismatch");
  assert.equal(targetReads, 0);

  manifestRows = 2;
  duplicateDependent = true;
  for (const dryRun of [true, false]) {
    const duplicate = await post({ dryRun, body: { tables: ["patios", "veiculos_itens"] } });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.reason, "legacy_import_count_mismatch");
  }
  duplicateDependent = false;
  const preview = await post();
  assert.deepEqual(preview, {
    status: 200,
    body: { data: {
      dryRun: true, targetYardLegacyId: "7", tables: [{
        sourceTable: "patios", sourceCount: 1, wouldCreateCount: 0, holdCount: 1,
        holds: [{
          sourceTable: "patios", sourceKey: "7", field: "yard_group_id",
          fields: ["yard_group_id", "financial_account_id", "city_ibge_code", "zip_code", "timezone"],
        }],
      }],
    } },
  });
  permissions = ["platform:legacy-import:run"];
  platformDestination = tenantId;
  assert.deepEqual(await post({ roles: ["platform_admin"] }), preview);
  assert.deepEqual(writes, { batches: 0, archive: 0, maps: 0, holds: 0, leases: 0 });
  assert.deepEqual(archived, []);

  permissions = ["legacy_import:run"];
  for (const reason of ["legacy_user_cutover_replay_divergence", "legacy_user_cutover_replay_unverifiable"]) {
    replayRefusal = reason;
    for (const dryRun of [true, false]) {
      const refused = await post({ dryRun });
      assert.equal(refused.status, 409, reason);
      assert.equal(refused.body.error.reason, reason);
    }
  }
  replayRefusal = undefined;
  assert.deepEqual(writes, { batches: 0, archive: 0, maps: 0, holds: 0, leases: 0 });

  allowWrites = true;
  permissions = ["legacy_import:run"];
  const executed = await post({ dryRun: false });
  assert.equal(executed.status, 200);
  assert.equal(executed.body.data.state, "done");
  assert.equal(executed.body.data.rowsRead, "1");
  assert.deepEqual(archived, ["7"]);
  assert.deepEqual(fiscalYards, [{ rows: { patios: [rows[0]] }, paidYardSourceKeys: ["7"] }]);
  assert.deepEqual(writes, { batches: 1, archive: 1, maps: 0, holds: 1, leases: 1 });
});

test("T-G01-FABRICA: a fábrica chama a leitura fiscal real dentro da transação M05", async () => {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const yardId = randomUUID();
  const fiscalReadError = new Error("falha sintética no banco durante a leitura fiscal");
  const tx = {
    async $executeRaw() {},
    legacyImportBatch: { async findFirst() { return { id: batchId, checkpoint: null }; } },
    legacyRecordMap: { async findFirst() { return { id: randomUUID(), target_id: yardId }; } },
    yard: { async findFirst() { return { branch_id: null }; } },
    yardPayoutProfile: { async findFirst() {
      return {
        id: randomUUID(), tenant_id: tenantId, yard_id: yardId, version: 1, status: "ACTIVE",
        receipt_mode: "PLATFORM_ACCOUNT",
        shares: [{ recipient_id: randomUUID(), percentage: 100, entered_profile_at: new Date(), entry_seq: 1 }],
      };
    } },
    fiscalServiceClassification: { async findMany() { return []; } },
    tenantFiscalSetting: { async findMany() { return []; } },
    fiscalTaxRule: { async findMany({ where }: { where: { tenant_id: string } }) {
      assert.deepEqual(where, { tenant_id: tenantId });
      throw fiscalReadError;
    } },
  };
  const client = {
    async $transaction<T>(run: (inner: Prisma.TransactionClient) => Promise<T>, options: { isolationLevel: string }) {
      assert.equal(options.isolationLevel, "RepeatableRead");
      return run(tx as unknown as Prisma.TransactionClient);
    },
  };
  const fields = (table: typeof LEGACY_M05_TABLES[number]) => [
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields,
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].redactedFields,
  ];
  const repository = createPrismaLegacyImportRepositoryWithYards(client as unknown as PrismaClient);
  await assert.rejects(repository.projectM05Archive(tenantId, {
    importBatchId: batchId, sourceSystem: "legado-sintetico",
    inventory: LEGACY_M05_TABLES.flatMap((table) =>
      fields(table).map((column) => ({ itemId: table + "." + column, description: "", usage: "" }))),
    rows: { patios: [{ ...Object.fromEntries(fields("patios").map((field) => [field, null])), pa_id: "7" }] },
  }), (error) => error === fiscalReadError);
});

test("P-VIRADA-APROVACAO: a composição Prisma encaminha o leitor da aprovação da virada", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/runtime-apps.ts", import.meta.url), "utf8");

  assert.match(source, /createPrismaLegacyImportRunTarget\(prisma,\s*readCutoverApproval \?\? readApprovedCutoverLoad\)/);
});
