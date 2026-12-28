import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import {
  LEGACY_USER_COLUMNS,
  reconcileLegacyUser,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const profileMap = syntheticLegacyProfileMap([{ legacyProfileKey: "PERFIL-A", categories: "CONS" }]);
const tenantId = "tenant";
const importBatchId = "batch";
const businessTimeZone = "America/Sao_Paulo";

function decision({
  row: overrides,
  hasProfile = true,
  hasYard = true,
  hasActivity = true,
}: {
  row?: Partial<LegacyUserRow>;
  hasProfile?: boolean;
  hasYard?: boolean;
  hasActivity?: boolean;
} = {}) {
  const row: LegacyUserRow = {
    ...Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow,
    us_id: "42",
    us_nome: "Pessoa Sintética",
    us_status: "S",
    us_email: "sintetico@example.invalid",
    us_nivel: "PERFIL-A",
    ...overrides,
  };
  return reconcileLegacyUser(row, {
    businessTimeZone,
    cutoverAt: new Date("2026-12-01T15:00:00Z"),
    activityEvidence: hasActivity
      ? { occurredAt: new Date("2026-12-01T14:00:00Z"), sourceRef: "evento", unambiguous: true }
      : undefined,
    organizationMapping: { version: "v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
    permissionMapping: resolveLegacyPermissionMapping(row, hasProfile ? profileMap : undefined),
    operationalScopeResolved: hasYard,
  });
}

const cases = [
  { name: "e-mail já ocupado", input: decision(), collision: true, status: "identity_pending", reason: "email_conflicts_with_current_user" },
  { name: "nome ausente", input: decision({ row: { us_nome: null } }), status: "identity_pending", reason: "name_missing" },
  { name: "pátio pendente", input: decision({ hasYard: false }), status: "scope_pending", reason: "operational_scope_unresolved" },
  { name: "perfil pendente", input: decision({ hasProfile: false }), status: "permission_pending", reason: "permission_mapping_unresolved" },
  { name: "lote comum", input: decision({ hasYard: false }), target: null, status: "scope_pending" },
  { name: "histórico bloqueado", input: decision({ row: { us_status: "N" } }), status: "blocked_historical" },
  { name: "revisão de autoridade", input: decision({ row: { us_autoridade: "42" }, hasActivity: false }), status: "authority_review" },
] as const;

for (const scenario of cases) {
  test(`CA-F10-4: ${scenario.name}`, async () => {
    const issues: Prisma.LegacyImportIssueUncheckedCreateInput[] = [];
    const maps: string[] = [];
    const tx = {
      $executeRaw: async () => 0,
      legacyImportBatch: {
        findUnique: async () => ({ target_yard_legacy_id: "target" in scenario ? scenario.target : "7", dry_run: false }),
      },
      legacyUserReconciliation: {
        findFirst: async () => null,
        create: async ({ data }: Prisma.LegacyUserReconciliationCreateArgs) => data,
      },
      user: { findFirst: async () => "collision" in scenario ? { id: "current-user" } : null },
      historicalRecord: { upsert: async () => ({ id: "historical" }) },
      legacyRecordMap: {
        upsert: async ({ create }: Prisma.LegacyRecordMapUpsertArgs) => {
          maps.push(create.target_model);
        },
      },
      legacyImportIssue: {
        findFirst: async () => null,
        create: async ({ data }: { data: Prisma.LegacyImportIssueUncheckedCreateInput }) => {
          issues.push(data);
        },
      },
    };
    const client = { $transaction: async (work: (transaction: typeof tx) => unknown) => work(tx) };
    const repo = new PrismaLegacyUserReconciliationRepository(client as unknown as PrismaClient);
    const saved = await repo.persist(tenantId, { importBatchId, businessTimeZone, decision: scenario.input });

    assert.equal(saved.status, scenario.status);
    assert.equal(saved.user_id, null);
    assert.deepEqual(maps, ["HistoricalRecord"]);
    assert.deepEqual(issues, "reason" in scenario ? [{
      tenant_id: tenantId,
      import_batch_id: importBatchId,
      source_table: "usuarios",
      source_key_ref: legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", scenario.input.sourceKey),
      issue_code: "hold_missing_criteria",
      severity: "review",
      reason: scenario.reason,
      created_by: null,
      updated_by: null,
    }] : []);
  });
}

const batchSequences = [
  { name: "M11 antes da virada", batches: ["common", "yard-a"], yardBatches: ["yard-a"] },
  { name: "virada antes do M11", batches: ["yard-a", "common"], yardBatches: ["yard-a"] },
  { name: "repetição do lote", batches: ["common", "yard-a", "yard-a"], yardBatches: ["yard-a"] },
  { name: "dois lotes da virada", batches: ["yard-a", "yard-b"], yardBatches: ["yard-a", "yard-b"] },
];

for (const { name, batches, yardBatches } of batchSequences) {
  test(`J1-1 · CA-F10-4: ${name}`, async () => {
    let savedDecision: Prisma.LegacyUserReconciliationUncheckedCreateInput | undefined;
    const issues: Prisma.LegacyImportIssueUncheckedCreateInput[] = [];
    const tx = {
      $executeRaw: async () => 0,
      legacyImportBatch: {
        findUnique: async ({ where }: Prisma.LegacyImportBatchFindUniqueArgs) => ({
          target_yard_legacy_id: where.tenant_id_id?.id === "common" ? null : "7",
          dry_run: false,
        }),
      },
      legacyUserReconciliation: {
        findFirst: async ({ where }: Prisma.LegacyUserReconciliationFindFirstArgs) =>
          savedDecision && where && Object.entries(where).every(([key, value]) =>
            savedDecision?.[key as keyof typeof savedDecision] === value) ? savedDecision : null,
        create: async ({ data }: { data: Prisma.LegacyUserReconciliationUncheckedCreateInput }) => {
          assert.equal(savedDecision, undefined, "a chave da reconciliação é única por origem");
          savedDecision = data;
          return data;
        },
      },
      historicalRecord: { upsert: async () => ({ id: "historical" }) },
      legacyRecordMap: { upsert: async () => undefined },
      legacyImportIssue: {
        findFirst: async ({ where }: Prisma.LegacyImportIssueFindFirstArgs) =>
          issues.find((issue) => where && Object.entries(where).every(([key, value]) =>
            issue[key as keyof typeof issue] === value)) ?? null,
        create: async ({ data }: { data: Prisma.LegacyImportIssueUncheckedCreateInput }) => {
          issues.push(data);
        },
      },
    };
    const client = { $transaction: async (work: (transaction: typeof tx) => unknown) => work(tx) };
    const repo = new PrismaLegacyUserReconciliationRepository(client as unknown as PrismaClient);
    const pending = decision({ hasYard: false });

    for (const importBatchId of batches) {
      const saved = await repo.persist(tenantId, { importBatchId, businessTimeZone, decision: pending });
      assert.equal(saved.import_batch_id, batches[0]);
      assert.equal(saved.status, "scope_pending");
      assert.equal(saved.user_id, null);
    }

    assert.deepEqual(issues.map((issue) => [
      issue.import_batch_id, issue.source_table, issue.source_key_ref, issue.issue_code, issue.severity, issue.reason,
    ]), yardBatches.map((batchId) => [
      batchId, "usuarios", legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", pending.sourceKey),
      "hold_missing_criteria", "review", "operational_scope_unresolved",
    ]));
  });
}
