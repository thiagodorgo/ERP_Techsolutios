import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import type { LegacyImportApprovedSnapshot, LegacyImportSourceApproval } from "../src/modules/legacy-import/legacy-import-approved-source.port.js";
import { ensurePermission } from "./helpers/db-permissions.js";

test("T-15/T-19/T-20 DB: POST recorta, ensaia sem gravar e retoma o lote Prisma", async (t) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "Executar no backend-postgres com as migrações aplicadas.");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const { createApp } = await import("../src/app.js");
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const { createPersistentAuthorizationResolver } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { createPrismaLegacyImportRunTarget, guardNewYardBatch } = await import("../src/modules/legacy-import/legacy-import-run-prisma.js");
  const { createPrismaLegacyImportRepositoryWithYards } = await import("../src/modules/legacy-import/importers/yard-persistence.js");

  const db = createPrismaClient(databaseUrl);
  const slug = "virada-route-" + randomUUID();
  const tenant = await db.tenant.create({ data: { name: "Organização sintética", slug } });
  const tenantId = tenant.id;
  const where = { tenant_id: tenantId };
  const inTenant = <T>(work: Parameters<typeof withTenantRls<T>>[2]) => withTenantRls(db, tenantId, work);
  t.after(async () => {
    try {
      await inTenant(async (tx) => {
        await tx.legacyImportTenantLease.deleteMany({ where });
        await tx.legacyImportIssue.deleteMany({ where });
        await tx.legacyRecordMap.deleteMany({ where });
        await tx.auditLog.deleteMany({ where });
        await tx.yard.deleteMany({ where });
        await tx.historicalRecord.deleteMany({ where });
        await tx.legacyImportBatch.deleteMany({ where });
        await tx.legacyImportTenantBranchBinding.deleteMany({ where });
        await tx.yardGroup.deleteMany({ where });
        await tx.financialAccount.deleteMany({ where });
        await tx.branch.deleteMany({ where });
        await tx.userRoleAssignment.deleteMany({ where });
        await tx.rolePermission.deleteMany({ where: { role: { tenant_id: tenantId } } });
        await tx.role.deleteMany({ where: { tenant_id: tenantId } });
        await tx.userAccessScope.deleteMany({ where });
        await tx.user.deleteMany({ where });
      });
      await db.tenant.delete({ where: { id: tenantId } });
    } finally {
      await db.$disconnect();
    }
  });

  const permission = await ensurePermission(db, "legacy_import:run");
  const { actor, role, branch, group, account } = await inTenant(async (tx) => {
    const actor = await tx.user.create({ data: {
      ...where, name: "Operador", email: `${slug}@example.invalid`, status: "active",
    } });
    const role = await tx.role.create({ data: { tenant_id: tenantId, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
    await tx.userRoleAssignment.create({ data: { ...where, user_id: actor.id, role_id: role.id } });
    const branch = await tx.branch.create({ data: { ...where, code: "F01", name: "Filial", kind: "FILIAL", status: "active" } });
    const group = await tx.yardGroup.create({ data: { ...where, name: "Grupo" } });
    const account = await tx.financialAccount.create({ data: { ...where, name: "Conta" } });
    await tx.userAccessScope.create({ data: {
      ...where, user_id: actor.id, scope_type: "ORGANIZATION", created_by: actor.id, updated_by: actor.id,
    } });
    return { actor, role, branch, group, account };
  });
  const identity = {
    tenantId, reference: "pacote-aprovado", sourceSystem: "legacy-synthetic", sourceSnapshot: slug,
    extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
  } as const;
  const approval: LegacyImportSourceApproval = {
    ...identity, sourceOrganizationMapVersion: "1", sourceOrganizationMap: { "10": branch.id },
    yardProjection: { criteriaByCompany: new Map([["10", {
      yardGroupId: group.id, financialAccountId: account.id, cityIbgeCode: "3550308",
      zipCode: "01001-000", timezone: "America/Sao_Paulo",
    }]]) },
  };
  const tables = [
    { name: "patios", keyColumns: ["pa_id"], rows: [
      { pa_id: 7, pa_empresa: "10", pa_descricao: "Pátio sete", pa_endereco: "Rua sete" },
      { pa_id: 8, pa_empresa: "10", pa_descricao: null, pa_endereco: null },
    ] },
    { name: "veiculos", keyColumns: ["ve_id"], rows: [{ ve_id: 71, ve_patio: 7 }, { ve_id: 81, ve_patio: 8 }] },
    { name: "veiculos_itens", keyColumns: ["vei_id"], rows: [{ vei_id: 72, vei_id_veic: 71 }, { vei_id: 82, vei_id_veic: 81 }] },
  ];
  const snapshot: LegacyImportApprovedSnapshot = {
    ...identity, tables, manifest: { patios: 2, veiculos: 2, veiculos_itens: 2 },
    columns: tables.flatMap(({ name, rows }) => Object.keys(rows[0]).map((column) => ({
      table: name, column, itemId: `${name}.${column}`, description: "", usage: "", destination: "historical_record" as const,
    }))),
  };
  let configured = false;
  let readCount = 0;
  let interrupt = true;
  let interrupted = false;
  const loadClient = db.$extends({
    query: { historicalRecord: { upsert({ args, query }) {
      if (interrupt && args.create.source_table === "veiculos_itens") {
        interrupted = true;
        throw new Error("interrupção sintética após o primeiro checkpoint");
      }
      return query(args);
    } } },
  });
  // O alvo de produção só grava com a virada congelada e a carga aprovada (M14-10). Este teste mede o recorte, a queda e a
  // retomada; por isso, depois de provar a recusa, troca só essa trava e conserva o resto da composição.
  const productionTarget = createPrismaLegacyImportRunTarget(loadClient as unknown as typeof db);
  const target = {
    ...productionTarget,
    repository: createPrismaLegacyImportRepositoryWithYards(loadClient as unknown as typeof db, guardNewYardBatch),
  };
  let cutoverApproved = false;
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())), {
    resolveLegacyImportRunAuthorization: createPersistentAuthorizationResolver(db),
    legacyImportRun: {
      approvedSource: {
        async findApproval(organization) {
          assert.equal(organization, tenantId);
          return configured ? approval : null;
        },
        async readSnapshot(binding) {
          readCount++;
          assert.deepEqual(binding, { tenantId, reference: identity.reference });
          return snapshot;
        },
      },
      async resolveTarget() { return cutoverApproved ? target : productionTarget; },
    },
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const token = await signAccessToken({ user_id: actor.id, tenant_id: tenantId, email: actor.email, roles: ["tenant_admin"] });
  const selection = ["patios", "veiculos_itens"];
  async function post(body: object) {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/legacy-import/run`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ targetYardLegacyId: 7, ...body }),
    });
    return { status: response.status, body: await response.json() };
  }
  const state = () => inTenant(async (tx) => ({
    batches: await tx.legacyImportBatch.count({ where }),
    archives: await tx.historicalRecord.count({ where }),
    maps: await tx.legacyRecordMap.count({ where }),
    holds: await tx.legacyImportIssue.count({ where }),
    yards: await tx.yard.count({ where }),
    leases: await tx.legacyImportTenantLease.count({ where }),
    bindings: await tx.legacyImportTenantBranchBinding.count({ where }),
  }));

  const empty = { batches: 0, archives: 0, maps: 0, holds: 0, yards: 0, leases: 0, bindings: 0 };
  assert.deepEqual(await state(), empty);
  assert.equal((await post({ dryRun: false })).status, 403);
  await inTenant((tx) => tx.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } }));
  const unavailable = await post({ dryRun: false });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.error.reason, "legacy_import_source_unavailable");
  assert.equal(readCount, 0);
  assert.deepEqual(await state(), empty);

  configured = true;
  const preview = await post({ dryRun: true, tables: selection });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.data.tables.map(({ sourceTable, sourceCount }: { sourceTable: string; sourceCount: number }) =>
    [sourceTable, sourceCount]), [["patios", 1], ["veiculos_itens", 1]]);
  assert.equal(preview.body.data.tables[0].wouldCreateCount, 1);
  assert.deepEqual(await state(), empty);

  const incompletePreview = await post({ targetYardLegacyId: 8, dryRun: true, tables: ["patios"] });
  assert.equal(incompletePreview.status, 200);
  assert.deepEqual(incompletePreview.body.data.tables, [{
    sourceTable: "patios", sourceCount: 1, wouldCreateCount: 0, holdCount: 1,
    holds: [{ sourceTable: "patios", sourceKey: "8", field: "name", fields: ["name", "address"] }],
  }]);
  assert.deepEqual(await state(), empty);

  const refused = await post({ dryRun: false, tables: selection });
  assert.equal(refused.status, 409, "sem a virada congelada e aprovada a carga não grava");
  assert.equal(refused.body.error.reason, "cutover_in_progress");
  assert.equal(interrupted, false);
  assert.deepEqual(await state(), empty);
  cutoverApproved = true;

  const failed = await post({ dryRun: false, tables: selection });
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error.reason, "legacy_import_run_failed");
  assert.equal(interrupted, true);
  const previous = await inTenant((tx) => tx.legacyImportBatch.findFirstOrThrow({ where }));
  assert.equal(previous.state, "failed");
  const busyLease = await target.repository.acquireLeaseForBatch!(tenantId, previous.id);
  const busy = await post({ dryRun: false });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error.reason, "legacy_import_in_progress");
  assert.equal((await state()).batches, 1);
  await target.repository.failBatchAndReleaseLease!(tenantId, previous.id, busyLease);

  interrupt = false;
  const conflict = await post({ dryRun: false, tables: ["veiculos_itens", "patios"] });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.reason, "legacy_import_selection_conflict");
  const resumed = await post({ dryRun: false });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.equal(resumed.body.data.batchId, previous.id);
  assert.equal(resumed.body.data.state, "done");
  assert.equal(resumed.body.data.rowsRead, "2");
  assert.deepEqual(await post({ dryRun: false, tables: selection }), resumed);
  assert.deepEqual(await state(), { batches: 1, archives: 2, maps: 1, holds: 0, yards: 1, leases: 0, bindings: 1 });
  const archives = await inTenant((tx) => tx.historicalRecord.findMany({
    where, orderBy: { source_table: "asc" }, select: { source_table: true, source_key: true, import_batch_id: true },
  }));
  assert.deepEqual(archives.map((row) => [row.source_table, row.source_key, row.import_batch_id]), [
    ["patios", "7", previous.id], ["veiculos_itens", "72", previous.id],
  ]);
});
