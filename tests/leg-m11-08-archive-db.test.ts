import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { PrismaLegacyArchiveRepository } from "../src/modules/legacy-archive/legacy-archive.repository.js";
import { LegacyArchiveError, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { payloadSchemaVersion, type LegacyArchiveSourceTable } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { legacyArchiveSelectionHash } from "../src/modules/legacy-archive/legacy-archive.audit.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { LEGACY_USER_COLUMNS, reconcileLegacyUser, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { memoryApprovalService } from "./legacy-archive-test-support.js";

const PROFILE_MAP = syntheticLegacyProfileMap(Array.from({ length: 13 }, (_, index) => ({
  legacyProfileKey: "S" + String(index + 1).padStart(2, "0"),
  categories: "CONS",
})));

const connectionString = process.env.DATABASE_URL;

if (connectionString) {
  test("T-07 banco: S01–S13 preservados sem Permission, RolePermission ou grant", async () => {
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    let tenantId: string | undefined;
    try {
      const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      const globalCounts = async () => {
        const [counts] = await admin.$queryRawUnsafe<Array<{ permissions: number; role_permissions: number; user_permission_grants: number }>>(
          `SELECT (SELECT count(*)::int FROM permissions) permissions,
                  (SELECT count(*)::int FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
                    WHERE r.tenant_id IS NULL OR r.tenant_id = $1::uuid) role_permissions,
                  (SELECT count(*)::int FROM user_permission_grants WHERE tenant_id = $1::uuid) user_permission_grants`,
          // Só o global e o da própria organização: outras suítes concedem a organizações delas em paralelo.
          tenantId ?? null,
        );
        return counts!;
      };
      const before = await globalCounts();
      const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
      const tenant = await admin.tenant.create({ data: { name: "Acervo sintético letras", slug: `m11-08-letters-${suffix}` } });
      tenantId = tenant.id;
      const batch = await new PrismaLegacyImportRepository(role.client).createBatch(tenantId, {
        sourceSnapshot: "snapshot-sintetico", extractorVersion: "1", transformerVersion: "m11-08@1",
        dictionaryVersion: "m14-04@1", scope: "people",
      });
      const repo = new PrismaLegacyUserReconciliationRepository(role.client);
      const createdIds: string[] = [];
      for (let n = 1; n <= 13; n++) {
        const letter = `S${String(n).padStart(2, "0")}`;
        const fields = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null]));
        const row = {
          ...fields, us_id: `LEG-${letter}`, us_nome: `Pessoa sintética ${letter}`,
          us_email: `leg-${letter.toLowerCase()}@example.invalid`, us_status: "S",
          us_empresa: "EMP-A", us_empresa_acesso: "EMP-A", us_nivel: letter,
        } as LegacyUserRow;
        const decision = reconcileLegacyUser(row, {
          cutoverAt: new Date("2026-12-01T15:00:00.000Z"), businessTimeZone: "America/Sao_Paulo",
          activityEvidence: { occurredAt: new Date("2026-12-01T14:00:00.000Z"), sourceRef: "evento-sintetico", unambiguous: true },
          organizationMapping: { version: "mapa-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
          permissionMapping: resolveLegacyPermissionMapping(row, PROFILE_MAP), operationalScopeResolved: true,
        });
        const result = await repo.persist(tenantId, { importBatchId: batch.id, businessTimeZone: "America/Sao_Paulo", decision });
        assert.equal(result.status, "awaiting_invitation", letter);
        assert.ok(result.user_id);
        createdIds.push(result.user_id);
      }
      assert.deepEqual(await globalCounts(), before, "nenhum Permission, RolePermission ou UserPermissionGrant novo");
      const [rows] = await withTenantRls(role.client, tenantId, (tx) => tx.$queryRawUnsafe<Array<{
        reconciliations: number; inactive_users: number; assignments: number; grants: number;
        credentials: number; sessions: number; preserved: number;
      }>>(
        `SELECT (SELECT count(*)::int FROM legacy_user_reconciliations WHERE status='awaiting_invitation') reconciliations,
                (SELECT count(*)::int FROM users WHERE status='inactive') inactive_users,
                (SELECT count(*)::int FROM user_role_assignments WHERE user_id = ANY($1::uuid[])) assignments,
                (SELECT count(*)::int FROM user_permission_grants WHERE user_id = ANY($1::uuid[])) grants,
                (SELECT count(*)::int FROM local_auth_credentials WHERE user_id = ANY($1::uuid[])) credentials,
                (SELECT count(*)::int FROM auth_sessions WHERE user_id = ANY($1::uuid[])) sessions,
                (SELECT count(*)::int FROM historical_records WHERE source_table='usuarios'
                  AND payload->>'us_nivel' = ANY($2::text[])) preserved`,
        createdIds, Array.from({ length: 13 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`),
      ));
      assert.deepEqual(rows, { reconciliations: 13, inactive_users: 13, assignments: 0, grants: 0, credentials: 0, sessions: 0, preserved: 13 });
      const historical = await withTenantRls(role.client, tenantId, (tx) => tx.historicalRecord.findMany({
        where: { tenant_id: tenantId, source_table: "usuarios" }, select: { source_key: true, payload: true },
      }));
      for (const item of historical) {
        const letter = item.source_key.slice(4);
        assert.equal((item.payload as Record<string, unknown>).us_nivel, letter);
      }
    } finally {
      try {
        if (tenantId) {
          for (const table of ["user_permission_grants", "legacy_user_reconciliations", "legacy_record_maps", "historical_records", "legacy_import_batches", "users"]) {
            await admin.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          }
          await admin.tenant.delete({ where: { id: tenantId } });
        }
      } finally {
        await role.drop();
        await admin.$disconnect();
      }
    }
  });

  test("T-05/T-06 banco: três tenants, predicado da lista e FORCE RLS sob NOBYPASSRLS", async () => {
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    const tenantIds: string[] = [];
    try {
      const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
      for (let i = 0; i < 3; i++) {
        const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
        const tenant = await admin.tenant.create({ data: { name: `Acervo sintético ${i}`, slug: `m11-08-${suffix}` } });
        tenantIds.push(tenant.id);
      }
      const writer = new PrismaLegacyArchiveRepository(role.client);
      const records = [];
      for (const [i, tenantId] of tenantIds.entries()) {
        records.push(await writer.createRecord(tenantId!, {
          sourceTable: "usuarios", sourceKey: `synthetic-${i}`, recordClass: "historical", periodState: "closed",
          payload: { us_id: i + 1, us_nome: `Pessoa sintética ${i}` },
        }));
      }
      const reader = new PrismaLegacyArchiveReadRepository(role.client);
      const input = { screen: "people", sourceTable: "usuarios", limit: 50 } as const;
      const page = await reader.list(tenantIds[0]!, input);
      assert.deepEqual(page.records.map((record) => record.id), [records[0]!.id]);
      assert.equal(await reader.findById(tenantIds[0]!, records[1]!.id), null);
      const adminReader = new PrismaLegacyArchiveReadRepository(admin);
      const adminPage = await adminReader.list(tenantIds[0]!, input);
      assert.deepEqual(adminPage.records.map((record) => record.id), [records[0]!.id], "predicado tenant explícito sob cliente que bypassa RLS");
      assert.equal(await adminReader.findById(tenantIds[0]!, records[1]!.id), null);
      const invisible = await role.client.$queryRawUnsafe<Array<{ count: number }>>(
        "SELECT count(*)::int AS count FROM historical_records WHERE tenant_id = $1::uuid", tenantIds[1],
      );
      assert.equal(invisible[0]?.count, 0);
      const visible = await withTenantRls(role.client, tenantIds[1]!, (tx) => tx.historicalRecord.findMany({
        where: { tenant_id: tenantIds[1] }, select: { id: true },
      }));
      assert.deepEqual(visible.map((record) => record.id), [records[1]!.id]);
      const policy = await admin.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean; qual: string | null; with_check: string | null }>>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity, p.qual, p.with_check
           FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname
          WHERE c.relname = 'historical_records' AND p.schemaname = 'public'`,
      );
      assert.equal(policy.length, 1);
      assert.equal(policy[0]?.relrowsecurity, true);
      assert.equal(policy[0]?.relforcerowsecurity, true);
      assert.match(policy[0]?.qual ?? "", /app.current_tenant_id/);
      assert.match(policy[0]?.with_check ?? "", /app.current_tenant_id/);
    } finally {
      try {
        if (tenantIds.length) {
          await admin.historicalRecord.deleteMany({ where: { tenant_id: { in: tenantIds } } });
          await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
        }
      } finally {
        await role.drop();
        await admin.$disconnect();
      }
    }
  });

  test("T-03 banco: acervo recorta filial/null e oculta fontes financeiras e M03 fora de ORGANIZATION", async () => {
    const admin = createPrismaClient(connectionString);
    const role = await createEphemeralRole(admin, connectionString);
    let tenantId: string | undefined;
    try {
      const tenant = await admin.tenant.create({
        data: { name: "Acervo por filial", slug: `archive-scope-${randomUUID()}` },
      });
      tenantId = tenant.id;
      const seeded = await withTenantRls(role.client, tenantId, async (tx) => {
        const branches = await tx.branch.createManyAndReturn({
          data: [
            { tenant_id: tenantId!, name: "Filial X", code: "X" },
            { tenant_id: tenantId!, name: "Filial Y", code: "Y" },
          ],
          select: { id: true, code: true },
        });
        const branchX = branches.find((branch) => branch.code === "X")!;
        const branchY = branches.find((branch) => branch.code === "Y")!;
        const yardA = await tx.yard.create({
          data: { tenant_id: tenantId!, branch_id: branchX.id, name: "Pátio A1", address: "Rua A" },
          select: { id: true },
        });
        const actorUser = await tx.user.create({
          data: { tenant_id: tenantId!, branch_id: branchX.id, name: "Operador", email: `operator-${randomUUID()}@example.invalid` },
          select: { id: true },
        });
        const approverUser = await tx.user.create({
          data: { tenant_id: tenantId!, name: "Aprovador", email: `approver-${randomUUID()}@example.invalid` },
          select: { id: true },
        });
        const createRecord = (
          sourceTable: LegacyArchiveSourceTable,
          sourceKey: string,
          branchId: string | null,
        ) =>
          tx.historicalRecord.create({
            data: {
              tenant_id: tenantId!,
              source_system: "patio_legacy",
              source_table: sourceTable,
              source_key: sourceKey,
              record_class: "historical",
              period_state: "closed",
              branch_id: branchId,
              payload: {},
              payload_schema_version: payloadSchemaVersion(sourceTable),
            },
          });
        const commonX = await createRecord("bloqueios", "common-x", branchX.id);
        const commonY = await createRecord("bloqueios", "common-y", branchY.id);
        const commonNull = await createRecord("bloqueios", "common-null", null);
        const organizationOnlySources = [
          "webhook",
          "itens_planilha_setor_antiga",
          "documentos_fiscais",
          "tabela_servicos",
          "unid_fed",
          "patios",
          "patio_split",
          "itens_planilha_setor_split",
          "pessoas",
          "conta_corrente",
          "itens_planilha",
        ] as const satisfies readonly LegacyArchiveSourceTable[];
        const organizationOnlyRecords = [];
        for (const source of organizationOnlySources) {
          organizationOnlyRecords.push(await createRecord(source, `organization-only-${source}`, branchX.id));
        }
        return {
          branchXId: branchX.id,
          yardAId: yardA.id,
          actorUserId: actorUser.id,
          approverUserId: approverUser.id,
          commonX,
          commonY,
          commonNull,
          organizationOnlySources,
          organizationOnlyRecords,
        };
      });

      const reader = new PrismaLegacyArchiveReadRepository(role.client);
      const yardScoped = new LegacyArchiveService(
        reader,
        async () => memoryApprovalService(),
        undefined,
        undefined,
        { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: seeded.yardAId }] },
      );
      const organizationWide = new LegacyArchiveService(
        reader,
        async () => memoryApprovalService(),
        undefined,
        undefined,
        { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
      );
      const actor = {
        tenantId,
        userId: seeded.actorUserId,
        roles: ["manager" as const],
        permissions: [
          "legacy_archive:read" as const,
          "legacy_archive:read_financial" as const,
          "legacy_archive:export" as const,
        ],
      };
      const commonFilters = { screen: "yard" as const, sourceTable: "bloqueios" as const };

      const page = await yardScoped.list(actor, { ...commonFilters, limit: 50 });
      assert.deepEqual(
        new Set(page.records.map((record) => record.id)),
        new Set([seeded.commonX.id, seeded.commonNull.id]),
        "filial do pátio e branch_id null entram; filial Y fica ausente",
      );
      assert.equal(page.total, 2);
      await assert.rejects(
        () => yardScoped.get(actor, seeded.commonY.id, commonFilters),
        (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === 404 && error.reason === "not_found",
      );
      await assert.rejects(
        () => yardScoped.listAttachments(actor, seeded.commonY.id, commonFilters),
        (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === 404 && error.reason === "not_found",
      );

      const summary = await yardScoped.summary(actor, { screen: "yard" });
      assert.equal(summary.sources.find((source) => source.key === "bloqueios")?.total, 2);
      for (const source of seeded.organizationOnlySources) {
        const entry = summary.sources.find((item) => item.key === source);
        if (source === "patios" || source === "patio_split" || source === "itens_planilha_setor_split") {
          assert.equal(entry?.total, 0, `${source} sem vínculo comprovado não entra na contagem restrita`);
        } else {
          assert.equal(entry, undefined, `${source} não aparece no resumo restrito`);
        }
        const filters = { screen: "yard" as const, sourceTable: source };
        assert.equal((await yardScoped.list(actor, { ...filters, limit: 50 })).total, 0);
        const record = seeded.organizationOnlyRecords.find((item) => item.source_table === source)!;
        await assert.rejects(
          () => yardScoped.get(actor, record.id, filters),
          (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === 404 && error.reason === "not_found",
        );
      }

      const request = await yardScoped.requestExportApproval(actor, commonFilters, "Conferência do recorte");
      assert.equal(request.recordCount, 2);
      const scopedRecords = await reader.listAll(tenantId, commonFilters, {
        organizationWide: false,
        branchIds: [seeded.branchXId],
      });
      const selectionHash = legacyArchiveSelectionHash(commonFilters, scopedRecords.map((record) => record.id));
      const approval = await withTenantRls(role.client, tenantId, (tx) =>
        tx.operationalApproval.create({
          data: {
            tenant_id: tenantId!,
            entity_type: "legacy_archive_export",
            entity_id: selectionHash,
            status: "approved",
            requested_by_user_id: seeded.actorUserId,
            pending_reason: "Conferência do recorte",
            decided_by_user_id: seeded.approverUserId,
            decided_at: new Date(),
          },
        }),
      );
      const exported = await yardScoped.export(actor, commonFilters, approval.id);
      assert.deepEqual(new Set(exported.records.map((record) => record.id)), new Set([seeded.commonX.id, seeded.commonNull.id]));

      assert.equal((await organizationWide.list(actor, { ...commonFilters, limit: 50 })).total, 3);
      for (const source of seeded.organizationOnlySources) {
        assert.equal((await organizationWide.list(actor, { screen: "yard", sourceTable: source, limit: 50 })).total, 1);
      }
    } finally {
      try {
        if (tenantId) {
          await admin.$transaction(async (tx) => {
            await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
            for (const table of ["audit_logs", "operational_approvals", "historical_records", "users", "yards", "branches"]) {
              await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
            }
          });
          await admin.tenant.deleteMany({ where: { id: tenantId } });
        }
      } finally {
        await role.drop();
        await admin.$disconnect();
      }
    }
  });
}
