import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import {
  deterministicLegacyUserId,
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
  { name: "M11 histórico bloqueado", input: decision({ row: { us_status: "N" } }), target: null, status: "blocked_historical" },
  { name: "M11 revisão de autoridade", input: decision({ row: { us_autoridade: "42" }, hasActivity: false }), target: null, status: "authority_review" },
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

    const isCommonBatch = "target" in scenario && scenario.target === null;
    assert.equal(saved?.status ?? null, isCommonBatch ? scenario.status : null);
    assert.equal(saved?.user_id ?? null, null);
    if (!("reason" in scenario)) assert.equal(scenario.input.status, scenario.status);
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

function reconciliationStore(emailOwnerId?: string) {
  let savedDecision: Prisma.LegacyUserReconciliationUncheckedCreateInput | undefined;
  const issues: Prisma.LegacyImportIssueUncheckedCreateInput[] = [];
  const users: string[] = [];
  const maps: string[] = [];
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
        savedDecision = { ...data, id: "reconciliation" };
        return savedDecision;
      },
      update: async ({ data, where }: Prisma.LegacyUserReconciliationUpdateArgs) => {
        assert.equal(where.tenant_id_id?.id, savedDecision?.id);
        assert.equal(where.tenant_id_id?.tenant_id, tenantId);
        assert.ok(savedDecision);
        savedDecision = { ...savedDecision, ...data } as typeof savedDecision;
        return savedDecision;
      },
    },
    historicalRecord: { upsert: async () => ({ id: "historical" }) },
    user: {
      findFirst: async () => {
        const id = emailOwnerId ?? users[0];
        return id === undefined ? null : { id };
      },
      upsert: async ({ create }: Prisma.UserUpsertArgs) => {
        assert.ok(create.id);
        users.push(create.id);
        return { id: create.id };
      },
    },
    legacyRecordMap: {
      upsert: async ({ create }: Prisma.LegacyRecordMapUpsertArgs) => {
        if (!maps.includes(create.target_model)) maps.push(create.target_model);
      },
    },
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
  return {
    issues,
    users,
    maps,
    readDecision: () => savedDecision,
    seedOldCutover: async (input: ReturnType<typeof decision>) => {
      await tx.legacyUserReconciliation.create({ data: {
        id: "reconciliation", tenant_id: tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
        source_table: "usuarios", source_key: input.sourceKey, status: input.status, reason: input.reason,
        next_action: input.nextAction, cutoff_at: input.cutoffAt, business_timezone: businessTimeZone,
        historical_record_id: "historical", user_id: null, import_batch_id: "yard-a",
      } });
      maps.push("HistoricalRecord");
      issues.push({
        tenant_id: tenantId, import_batch_id: "yard-a", source_table: "usuarios",
        source_key_ref: legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", input.sourceKey),
        issue_code: "hold_missing_criteria", severity: "review", reason: input.reason,
      });
    },
    persist: (importBatchId: string, input: ReturnType<typeof decision>) =>
      repo.persist(tenantId, { importBatchId, businessTimeZone, decision: input }),
  };
}

function issueRows(issues: Prisma.LegacyImportIssueUncheckedCreateInput[]) {
  return issues.map((issue) => [
    issue.import_batch_id, issue.source_table, issue.source_key_ref, issue.issue_code, issue.severity, issue.reason,
  ]);
}

function expectedIssue(batchId: string, sourceKey: string, reason: string) {
  return [
    batchId, "usuarios", legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", sourceKey),
    "hold_missing_criteria", "review", reason,
  ];
}

for (const { name, batches, yardBatches } of batchSequences) {
  test(`J1-1 · CA-F10-4: ${name}`, async () => {
    const store = reconciliationStore();
    const pending = decision({ hasYard: false });

    for (const importBatchId of batches) {
      const saved = await store.persist(importBatchId, pending);
      if (importBatchId === "common") {
        assert.equal(saved?.import_batch_id, "common");
        assert.equal(saved?.status, "scope_pending");
        assert.equal(saved?.user_id, null);
      } else {
        assert.equal(saved, null);
      }
    }

    assert.deepEqual(issueRows(store.issues), yardBatches.map((batchId) =>
      expectedIssue(batchId, pending.sourceKey, "operational_scope_unresolved")));
  });
}

const cutoverCases = [
  { name: "completo", input: decision(), reason: null },
  { name: "falta identidade", input: decision({ row: { us_nome: null } }), reason: "name_missing" },
  { name: "falta pátio", input: decision({ hasYard: false }), reason: "operational_scope_unresolved" },
  { name: "falta permissão", input: decision({ hasProfile: false }), reason: "permission_mapping_unresolved" },
] as const;
const m11Cases = [
  { name: "sem M11", input: null },
  { name: "M11 awaiting_invitation", input: decision() },
  { name: "M11 permission_pending", input: decision({ hasProfile: false }) },
  { name: "M11 completa no histórico", input: decision({ row: { us_status: "N" } }) },
] as const;

for (const m11 of m11Cases) {
  for (const [index, cutover] of cutoverCases.entries()) {
    const differentCutover = cutoverCases[(index + 1) % cutoverCases.length];
    const firstBatch = { id: "yard-a", ...cutover };
    const batchModes = [
      { name: "um lote", batches: [firstBatch] },
      { name: "dois lotes", batches: [firstBatch, { id: "yard-b", ...differentCutover }] },
      { name: "repetição", batches: [firstBatch, firstBatch] },
    ];
    for (const order of ["antes", "depois", "M11–virada–M11", "virada–M11–virada"] as const) {
      for (const mode of batchModes) {
        test(`J1-1 matriz: ${m11.name} ${order} · ${cutover.name} · ${mode.name}`, async () => {
          const store = reconciliationStore();
          const isolated = reconciliationStore();
          const common = m11.input ? [{ id: "common", input: m11.input, reason: null }] : [];
          const isolatedM11 = m11.input ? await isolated.persist("common", m11.input) : null;
          const sequence = {
            antes: [...common, ...mode.batches],
            depois: [...mode.batches, ...common],
            "M11–virada–M11": [...common, ...mode.batches, ...common],
            "virada–M11–virada": [firstBatch, ...common, ...mode.batches],
          }[order];
          const expectedIssues = new Map<string, string[]>();
          let owner: Awaited<ReturnType<typeof store.persist>> = null;

          for (const { id, input, reason } of sequence) {
            const saved = await store.persist(id, input);
            if (reason !== null) {
              expectedIssues.set(id, expectedIssue(id, input.sourceKey, reason));
              assert.equal(saved, null, "uma espera não devolve uma decisão M11");
            } else if (owner) {
              assert.deepEqual(saved, owner, "uma decisão M11 já gravada fica intacta");
            } else if (id === "common") {
              assert.deepEqual(saved, isolatedM11, "M11 deve decidir como na execução isolada");
              owner = isolatedM11;
            } else {
              assert.equal(saved?.import_batch_id, id);
              assert.equal(saved?.status, "awaiting_invitation");
              assert.equal(saved?.reason, "eligible_recent_activity");
              assert.equal(saved?.user_id, deterministicLegacyUserId(tenantId, input.sourceKey));
              owner = saved;
            }

            assert.deepEqual(issueRows(store.issues), [...expectedIssues.values()], `após processar ${id}`);
            assert.deepEqual(store.readDecision() ?? null, owner, "a espera só ocupa a lista do lote");
            assert.deepEqual(store.users, owner?.user_id ? [owner.user_id] : []);
            assert.deepEqual(store.maps, owner?.user_id ? ["HistoricalRecord", "User"] : ["HistoricalRecord"]);
          }
        });
      }
    }
  }
}

test("J1-1: colisão atual de e-mail é avaliada na virada após M11", async () => {
  const store = reconciliationStore("current-user");
  const pending = decision({ hasProfile: false });
  const ready = decision();
  const original = await store.persist("common", pending);

  for (const input of [ready, ready]) {
    assert.equal(await store.persist("yard-a", input), null);
    assert.deepEqual(store.readDecision(), original);
    assert.deepEqual(issueRows(store.issues), [
      expectedIssue("yard-a", input.sourceKey, "email_conflicts_with_current_user"),
    ]);
  }
  assert.deepEqual(store.users, []);
  assert.deepEqual(store.maps, ["HistoricalRecord"]);
});

test("J1-1: replay com critério diferente preserva a espera original do lote", async () => {
  const store = reconciliationStore("current-user");
  const ready = decision();
  const original = await store.persist("yard-a", ready);

  assert.deepEqual(await store.persist("yard-a", decision({ hasProfile: false })), original);
  assert.deepEqual(issueRows(store.issues), [
    expectedIssue("yard-a", ready.sourceKey, "email_conflicts_with_current_user"),
  ]);
});

test("J1-1: M11 recupera a chave ocupada por uma espera antiga da virada", async () => {
  const store = reconciliationStore();
  const isolated = reconciliationStore();
  const pending = decision({ hasProfile: false });
  const ready = decision();
  await store.seedOldCutover(pending);

  assert.equal(await store.persist("yard-a", pending), null);
  const expected = await isolated.persist("common", ready);
  assert.deepEqual(await store.persist("common", ready), expected);
  assert.deepEqual(await store.persist("common", ready), expected);
  assert.equal(await store.persist("yard-a", pending), null);
  assert.deepEqual(store.readDecision(), expected);
  assert.deepEqual(store.users, isolated.users);
  assert.deepEqual(store.maps, isolated.maps);
  assert.deepEqual(issueRows(store.issues), [
    expectedIssue("yard-a", pending.sourceKey, "permission_mapping_unresolved"),
  ]);
});
