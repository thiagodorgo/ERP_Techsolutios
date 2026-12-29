import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  M01_LOAD_CONTRACT_VERSION,
  M01_STATUS_CSV_HEADER,
  M01_STATUS_MAP_VERSION,
  compileM01StatusMap,
  parseM01Delimited,
} from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import type { LegacyImportSourceApproval } from "../src/modules/legacy-import/legacy-import-approved-source.port.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const connection = process.env.DATABASE_URL;
assert.ok(connection, "DATABASE_URL do PostgreSQL descartável é obrigatório");

test("F6 via HTTP grava uma única recepção e reverte o ato quando a baixa falha", { timeout: 180_000 }, async (t) => {
  Object.assign(process.env, {
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    JWT_SECRET: "dev-only-change-me",
    JWT_EXPIRES_IN: "15m",
    CORE_SAAS_PERSISTENCE: "prisma",
  });
  const db = createPrismaClient(connection);
  (globalThis as { prisma?: unknown }).prisma = db;
  const tenantId = randomUUID();
  const where = { tenant_id: tenantId };
  let server: Server | undefined;
  t.after(async () => {
    try {
      // A prova cria eventos append-only. Remova só os eventos da organização sintética antes da varredura com FKs ativas.
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
        await tx.$executeRaw`DELETE FROM custody_events WHERE tenant_id = ${tenantId}::uuid`;
      });
      await sweepTenant(db, tenantId, []);
    } finally {
      await db.$disconnect();
    }
  });
  try {
    const [
      { createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken },
      { createPrismaLegacyImportRunTarget }, { ApprovalService, createWorkOrderReadScope }, { RlsPrismaApprovalRepository },
      { RlsPrismaChargeRepository }, { assertLegacyBilledPeriodConfirmedTx },
    ] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/legacy-import/legacy-import-run-prisma.js"),
      import("../src/modules/work-orders/approval.service.js"),
      import("../src/modules/work-orders/approval-prisma.repository.js"),
      import("../src/modules/charging/charge-prisma.repository.js"),
      import("../src/modules/release/release-legacy-billed-period.js"),
    ]);

    const keys = ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:promote", "impound:create"] as const;
    const role = await ensureSharedGlobalRole(db, { key: "tenant_admin", scope: "tenant" });
    const permissions = await Promise.all(keys.map((key) => ensurePermission(db, key)));
    const { requester, approver, session, branch, yard, profile, record, excluded, issue, batch } =
      await withTenantRls(db, tenantId, async (tx) => {
        await tx.tenant.create({ data: { id: tenantId, slug: tenantId, name: "Pátio sintético F6", modules: ["patios"] } });
        const createAdmin = async (tag: string) => {
          const user = await tx.user.create({
            data: { ...where, name: tag, status: "active", email: `${tag}-${tenantId}@example.invalid` },
          });
          await tx.userRoleAssignment.create({ data: { ...where, user_id: user.id, role_id: role.id } });
          await tx.userAccessScope.create({
            data: { ...where, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
          });
          return user;
        };
        const requester = await createAdmin("solicitante");
        const approver = await createAdmin("aprovador");
        await tx.userPermissionGrant.createMany({
          data: permissions.map(({ id }) => ({
            ...where, user_id: requester.id, permission_id: id, effect: "allow", reason: "Teste sintético",
            expires_at: new Date(Date.now() + 3_600_000), created_by: requester.id, updated_by: requester.id,
          })),
        });
        const session = await tx.authSession.create({
          data: { ...where, user_id: requester.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) },
        });
        const branch = await tx.branch.create({ data: { ...where, code: "F6", name: "Filial sintética" } });
        const yard = await tx.yard.create({
          data: { ...where, branch_id: branch.id, name: "Pátio sintético", address: "Endereço sintético", timezone: "America/Sao_Paulo" },
        });
        const profile = await tx.jurisdictionProfile.create({
          data: { ...where, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT", release_requirements: [] },
        });
        const batch = await tx.legacyImportBatch.create({
          data: {
            ...where, source_snapshot: "f6-http", extractor_version: "v1", transformer_version: "v1",
            dictionary_version: "v1", scope: "archive", source_organization_map_version: "filiais@1", state: "done",
          },
        });
        const makeRecord = (sourceKey: string, deletionMark: string) => tx.historicalRecord.create({
          data: {
            ...where, source_system: "patio_legacy", source_table: "veiculos", source_key: sourceKey,
            import_batch_id: batch.id, branch_id: branch.id, record_class: "historical",
            period_state: "closed", payload_schema_version: "veiculos@2",
            payload: {
              ve_status: "9", ve_apagado: deletionMark, ve_confirmado: "S", ve_data_entrada: "2020-04-12",
              ve_data_saida: "2020-04-13", ve_empresa: "1", ve_patio: "1",
            },
          },
        });
        const record = await makeRecord("42", "N");
        const excluded = await makeRecord("43", "S");
        const issue = await tx.legacyImportIssue.create({
          data: {
            ...where, import_batch_id: batch.id, source_table: "veiculos",
            source_key_ref: legacyIssueKeyRef("patio_legacy", "veiculos", record.source_key),
            issue_code: "AMBIGUOUS_OPEN_STATE", severity: "review", reason: "saida_registrada_com_situacao_aberta",
          },
        });
        return { requester, approver, session, branch, yard, profile, record, excluded, issue, batch };
      });

    const statusMap = compileM01StatusMap(parseM01Delimited(
      readFileSync(new URL("../docs/migracao-legado/m01/estados.csv", import.meta.url), "utf8"), M01_STATUS_CSV_HEADER,
    ));
    const approvalSource: LegacyImportSourceApproval = {
      tenantId, reference: "f6-http-approved", sourceSystem: "patio_legacy", sourceSnapshot: "f6-http",
      extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
      sourceOrganizationMapVersion: "filiais@1", sourceOrganizationMap: { "1": branch.id },
      m01Projection: {
        contractVersion: M01_LOAD_CONTRACT_VERSION, statusMapVersion: M01_STATUS_MAP_VERSION, cutoverDate: "2024-01-01",
        statusMap, yardMap: new Map([["1", yard.id]]), branchMap: new Map([["1", branch.id]]), testYardKeys: new Set(),
        unmappedYardKeys: new Set(), unmappedBranchKeys: new Set(),
        profileByYardMap: new Map([["1", profile.id]]), originAuthorityMap: new Map(),
        excludedSignals: new Map([[excluded.source_key, []]]),
      },
    };
    const approvals = new ApprovalService(new RlsPrismaApprovalRepository(db), undefined, createWorkOrderReadScope());
    const app = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(db), db), {
      legacyImportRun: {
        approvedSource: {
          async findApproval(tenant) { return tenant === tenantId ? approvalSource : null; },
          async readSnapshot() { throw new Error("A F6 deve ler apenas os metadados aprovados."); },
        },
        readCutoverDate: () => "2024-01-01",
        async resolveTarget() { return createPrismaLegacyImportRunTarget(db); },
      },
    });
    server = app.listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);
    const jwt = await signAccessToken({
      user_id: requester.id, tenant_id: tenantId, email: requester.email, roles: ["tenant_admin"], session_id: session.id,
    });
    const post = async (path: string, body: object) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST", headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: response.status, payload: await response.json() };
    };
    const body = {
      screen: "yard", mode: "include_in_yard", motivo: "Veículo conferido", entry_date: "2020-04-12",
      target: { yard_id: yard.id, profile_id: profile.id, vehicle_plate: "ABC1D23", origin_authority: "Órgão sintético" },
    };
    const requestPath = "/api/v1/approvals/legacy-archive-promotions";
    const requestApproval = async (recordId: string, request = body) => {
      const requested = await post(requestPath, { ...request, record_id: recordId });
      assert.equal(requested.status, 201, JSON.stringify(requested.payload));
      return approvals.approve({ tenantId, userId: approver.id, roles: ["tenant_admin"], permissions: keys }, requested.payload.data.approval.id, {});
    };
    const execute = (recordId: string, approvalId: string, request = body) =>
      post(`/api/v1/legacy-archive/records/${recordId}/promotions`, { ...request, approval_id: approvalId });
    const snapshot = () => withTenantRls(db, tenantId, async (tx) => ({
      processes: await tx.impoundProcess.count({ where }),
      maps: await tx.legacyRecordMap.count({ where }),
      links: await tx.historicalLink.count({ where }),
      restrictions: await tx.processLegalRestriction.count({ where }),
      events: await tx.custodyEvent.count({ where }),
      charges: await tx.processCharge.count({ where }),
      successfulInclusions: await tx.auditLog.count({ where: { ...where, action: "legacy_archive.inclusion.completed" } }),
      issues: await tx.legacyImportIssue.findMany({ where, orderBy: { id: "asc" } }),
      approvals: await tx.operationalApproval.findMany({ where, orderBy: { id: "asc" } }),
    }));

    const approval = await requestApproval(record.id);
    await withTenantRls(db, tenantId, (tx) => tx.legacyImportIssue.delete({ where: { id: issue.id } }));
    const beforeFailure = await snapshot();
    const failed = await execute(record.id, approval.id);
    assert.equal(failed.status, 409, JSON.stringify(failed.payload));
    assert.equal(failed.payload.error.reason, "inclusion_pending_issue_changed");
    assert.deepEqual(await snapshot(), beforeFailure);

    await withTenantRls(db, tenantId, (tx) => tx.legacyImportIssue.create({
      data: {
        ...where, import_batch_id: batch.id, source_table: "veiculos", source_key_ref: issue.source_key_ref,
        issue_code: "AMBIGUOUS_OPEN_STATE", severity: "review", reason: "saida_registrada_com_situacao_aberta",
      },
    }));
    const created = await execute(record.id, approval.id);
    assert.equal(created.status, 201, JSON.stringify(created.payload));
    const processId = created.payload.data.process_id;
    const saved = await snapshot();
    assert.equal(saved.processes, 1);
    assert.equal(saved.links, 1);
    assert.equal(saved.maps, 1);
    assert.equal(saved.events, 1);
    assert.equal(saved.successfulInclusions, 1);
    assert.equal(saved.charges, 0);
    assert.equal(saved.issues[0]?.state, "promoted");
    const process = await withTenantRls(db, tenantId, (tx) => tx.impoundProcess.findFirstOrThrow({ where: { ...where, id: processId } }));
    assert.equal(process.status, "RECEPTION");
    assert.equal(process.entered_at?.toISOString(), "2020-04-12T03:00:00.000Z");

    const replay = await execute(record.id, approval.id);
    assert.equal(replay.status, 200, JSON.stringify(replay.payload));
    assert.equal(replay.payload.data.process_id, processId);
    assert.deepEqual(await snapshot(), saved);
    const duplicateApproval = await requestApproval(excluded.id);
    const beforeDuplicate = await snapshot();
    const duplicate = await execute(excluded.id, duplicateApproval.id);
    assert.equal(duplicate.status, 409, JSON.stringify(duplicate.payload));
    assert.equal(duplicate.payload.error.reason, "open_process_same_identity");
    assert.deepEqual(duplicate.payload.error.existing_process, {
      process_id: processId, yard_name: yard.name, status: "RECEPTION", entered_at: "2020-04-12T03:00:00.000Z",
    });
    assert.deepEqual(await snapshot(), beforeDuplicate);

    const differentVehicle = { ...body, target: { ...body.target, vehicle_plate: "DEF1A23" } };
    const excludedApproval = await requestApproval(excluded.id, differentVehicle);
    assert.ok(excludedApproval.decidedAt);
    const includedExcluded = await execute(excluded.id, excludedApproval.id, differentVehicle);
    assert.equal(includedExcluded.status, 201, JSON.stringify(includedExcluded.payload));
    const excludedProcess = await withTenantRls(db, tenantId, (tx) => tx.impoundProcess.findFirstOrThrow({
      where: { ...where, id: includedExcluded.payload.data.process_id },
    }));
    assert.equal(excludedProcess.status, "RECEPTION");
    assert.equal(excludedProcess.entered_at?.toISOString(), excludedApproval.decidedAt.toISOString());
    assert.equal(excludedProcess.declared_entered_at?.toISOString(), "2020-04-12T03:00:00.000Z");
    assert.equal((await snapshot()).charges, 0);

    // T-18: a inclusão aciona os portões reais de diária e liberação nos dois modos de origem.
    const charges = new RlsPrismaChargeRepository(db);
    for (const [included, expectedEntry] of [
      [process, "2020-04-12T03:00:00.000Z"],
      [excludedProcess, excludedApproval.decidedAt.toISOString()],
    ] as const) {
      const readReleaseGate = () => withTenantRls(db, tenantId, (tx) =>
        assertLegacyBilledPeriodConfirmedTx(tx, tenantId, included.id, "start"));

      assert.equal((await charges.loadAccrualContext(tenantId, included.id))?.legacyHold, true);
      await assert.rejects(readReleaseGate, { reason: "legacy_billed_period_unconfirmed" });

      // A conferência sintética declara que nada foi cobrado e não altera o marco da inclusão.
      await withTenantRls(db, tenantId, (tx) => tx.legacyBilledPeriodCheck.create({
        data: {
          ...where,
          impound_process_id: included.id,
          status: "confirmed",
          checked_by: approver.id,
          other_charges: "none",
        },
      }));

      const accrual = await charges.loadAccrualContext(tenantId, included.id);
      assert.equal(accrual?.legacyHold, false);
      assert.equal(accrual?.enteredAt?.toISOString(), expectedEntry);
      assert.equal((await readReleaseGate()).status, "confirmed");
    }
  } finally {
    if (server) await closeServer(server);
  }
});
