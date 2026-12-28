import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import {
  decideCutoverUser,
  deterministicLegacyUserId,
  legacyUserPermissionSheet,
  legacyUserReviewState,
  LEGACY_USER_COLUMNS,
  LEGACY_USER_RECONCILIATION_STATUSES,
  reconcileLegacyUser,
  type LegacyUserReconciliationStatus,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const profileMap = syntheticLegacyProfileMap([{ legacyProfileKey: "PERFIL-A", categories: "CONS" }]);
const tenantId = "tenant";
const importBatchId = "batch";
const businessTimeZone = "America/Sao_Paulo";

function cutoverAuditStore() {
  const rows: Prisma.AuditLogUncheckedCreateInput[] = [];
  return {
    rows,
    delegate: {
      findFirst: async ({ where }: Prisma.AuditLogFindFirstArgs) =>
        rows.find((row) => row.id === where?.id && row.tenant_id === where?.tenant_id && row.action === where?.action) ?? null,
      findMany: async ({ where }: Prisma.AuditLogFindManyArgs) =>
        rows.filter((row) => row.tenant_id === where?.tenant_id && row.action === where?.action &&
          row.entity === where?.entity && row.entity_id === where?.entity_id),
      create: async ({ data }: { data: Prisma.AuditLogUncheckedCreateInput }) => {
        if (data.id !== undefined) assert.equal(rows.some(({ id }) => id === data.id), false);
        rows.push(data);
      },
    },
  };
}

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
  { name: "revisão de autoridade", input: decision({ row: { us_autoridade: "42" }, hasActivity: false }), status: "authority_review", reason: "authority_without_recent_proof" },
  { name: "M11 histórico bloqueado", input: decision({ row: { us_status: "N" } }), target: null, status: "blocked_historical" },
  { name: "M11 revisão de autoridade", input: decision({ row: { us_autoridade: "42" }, hasActivity: false }), target: null, status: "authority_review", reason: "authority_without_recent_proof" },
] as const;

for (const scenario of cases) {
  test(`CA-F10-4: ${scenario.name}`, async () => {
    const issues: Prisma.LegacyImportIssueUncheckedCreateInput[] = [];
    const maps: string[] = [];
    const tx = {
      $executeRaw: async () => 0,
      $queryRaw: async () => [],
      auditLog: cutoverAuditStore().delegate,
      legacyImportBatch: {
        findUnique: async () => ({ target_yard_legacy_id: "target" in scenario ? scenario.target : "7", dry_run: false }),
      },
      legacyUserReconciliation: {
        findFirst: async () => null,
        create: async ({ data }: Prisma.LegacyUserReconciliationCreateArgs) => data,
      },
      user: { findUnique: async () => null, findFirst: async () => "collision" in scenario ? { id: "current-user" } : null },
      historicalRecord: { upsert: async () => ({ id: "historical" }) },
      legacyRecordMap: {
        findFirst: async () => null,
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
    assert.equal(saved?.status ?? null, isCommonBatch || scenario.status === "authority_review" ? scenario.status : null);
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

type StoredIssue = Prisma.LegacyImportIssueUncheckedCreateInput & { id: string; state: string };

function isAuthorityReason(reason: string) {
  return reason.split(";").some((part) =>
    part === "authority_without_recent_proof" || part === "authority_requires_individual_review");
}

function reconciliationStore(emailOwnerId?: string) {
  let savedDecision: Prisma.LegacyUserReconciliationUncheckedCreateInput | undefined;
  let reconciliationUpdates = 0;
  const issues: StoredIssue[] = [];
  const users: string[] = [];
  const maps: string[] = [];
  const mapRows: Prisma.LegacyRecordMapUncheckedCreateInput[] = [];
  const audit = cutoverAuditStore();
  let mappedUserId: string | undefined;
  const archived = new Map<string, Prisma.InputJsonValue>();
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async (_query: TemplateStringsArray, organization: string, _system: string, archiveTenant: string, _archiveSystem: string,
      email: string | null, code: string | null, sourceKey: string, issueTenant: string, sourceRef: string) => {
      assert.equal(organization, tenantId);
      assert.equal(issueTenant, tenantId);
      assert.equal(archiveTenant, tenantId);
      const matching = new Set([sourceRef]);
      const linkedIds = new Set(mapRows.filter((row) => row.source_key === sourceKey && row.target_model === "User").map((row) => row.target_id));
      const addOrigin = (key: string) => matching.add(legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", key));
      for (const [key, payload] of archived) {
        const fields = payload as Record<string, unknown>;
        if ((email && fields.us_email === email) || (code && fields.us_cod === code)) addOrigin(key);
      }
      for (const row of mapRows) {
        if (row.target_model === "User" && linkedIds.has(row.target_id)) addOrigin(row.source_key);
      }
      return issues.filter((issue) => issue.tenant_id === issueTenant &&
        matching.has(issue.source_key_ref) && isAuthorityReason(issue.reason)).map((issue) => {
        const decisions = [...audit.rows].reverse().filter((row) => row.tenant_id === issueTenant &&
          row.entity === "legacy_import_issue" && row.entity_id === issue.id &&
          row.action === "legacy_import.issue.decided" && row.actor_user_id != null).flatMap((event) => {
          const metadata = event.metadata as { next_state: string; permission_review?: ReturnType<typeof reviewMetadata> };
          const review = metadata.permission_review;
          return metadata.next_state === "resolved" && review ? [{
            source_key_ref: review.source_key_ref,
            decided_at: review.decided_at,
            actor_user_id: event.actor_user_id,
            review,
          }] : [];
        });
        return { ...issue, decisions };
      });
    },
    auditLog: audit.delegate,
    legacyImportBatch: {
      findUnique: async ({ where }: Prisma.LegacyImportBatchFindUniqueArgs) => ({
        target_yard_legacy_id: where.tenant_id_id?.id === "common" ? null : "7",
        dry_run: false,
      }),
    },
    legacyUserReconciliation: {
      findMany: async ({ where }: Prisma.LegacyUserReconciliationFindManyArgs) => {
        if (!savedDecision || where?.tenant_id !== savedDecision.tenant_id) return [];
        if (where.OR && savedDecision.user_id === null && savedDecision.import_batch_id !== "common") return [];
        return [{ ...savedDecision, historical_record: { payload: {} } }];
      },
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
        reconciliationUpdates += 1;
        savedDecision = { ...savedDecision, ...data } as typeof savedDecision;
        return savedDecision;
      },
    },
    historicalRecord: {
      upsert: async ({ create }: Prisma.HistoricalRecordUpsertArgs) => {
        if (!archived.has(create.source_key)) archived.set(create.source_key, create.payload as Prisma.InputJsonValue);
        return { id: "historical" };
      },
    },
    user: {
      findUnique: async ({ where }: Prisma.UserFindUniqueArgs) => {
        const id = where.tenant_id_id?.id;
        return id && users.includes(id) ? { id } : null;
      },
      findFirst: async () => {
        const id = emailOwnerId ?? users[0];
        return id === undefined ? null : { id };
      },
      upsert: async ({ create }: Prisma.UserUpsertArgs) => {
        assert.ok(create.id);
        if (!users.includes(create.id)) users.push(create.id);
        return { id: create.id };
      },
    },
    legacyRecordMap: {
      findFirst: async ({ where }: Prisma.LegacyRecordMapFindFirstArgs) => {
        if (where?.target_model === "User" && mappedUserId) return { target_id: mappedUserId };
        return mapRows.find((row) => where && Object.entries(where).every(([key, value]) =>
          row[key as keyof typeof row] === value)) ?? null;
      },
      upsert: async ({ create }: Prisma.LegacyRecordMapUpsertArgs) => {
        const data = create as Prisma.LegacyRecordMapUncheckedCreateInput;
        if (!mapRows.some((row) => row.source_key === data.source_key &&
          row.target_model === data.target_model && row.target_id === data.target_id)) mapRows.push(data);
        if (!maps.includes(create.target_model)) maps.push(create.target_model);
        if (create.target_model === "User") mappedUserId = create.target_id;
      },
    },
    legacyImportIssue: {
      findFirstOrThrow: async ({ where }: Prisma.LegacyImportIssueFindFirstArgs) => {
        const issue = issues.find(({ id, tenant_id }) => id === where?.id && tenant_id === where?.tenant_id);
        assert.ok(issue);
        return issue;
      },
      findFirst: async ({ where }: Prisma.LegacyImportIssueFindFirstArgs) =>
        issues.find((issue) => where && Object.entries(where).every(([key, value]) =>
          issue[key as keyof typeof issue] === value)) ?? null,
      create: async ({ data }: { data: Prisma.LegacyImportIssueUncheckedCreateInput }) => {
        assert.equal(issues.some((issue) => issue.import_batch_id === data.import_batch_id &&
          issue.source_key_ref === data.source_key_ref && issue.issue_code === data.issue_code), false);
        issues.push({ ...data, id: `issue-${issues.length}`, state: "open" });
      },
      updateMany: async ({ where, data }: Prisma.LegacyImportIssueUpdateManyArgs) => {
        const matching = issues.filter((issue) => where && Object.entries(where).every(([key, value]) =>
          key === "NOT" ? !isAuthorityReason(issue.reason) : issue[key as keyof StoredIssue] === value));
        for (const issue of matching) Object.assign(issue, data);
        return { count: matching.length };
      },
    },
  };
  const client = { $transaction: async (work: (transaction: typeof tx) => unknown) => work(tx) };
  const prisma = client as unknown as PrismaClient;
  const repo = new PrismaLegacyUserReconciliationRepository(prisma);
  const issueRepo = new PrismaLegacyImportIssueRepository(prisma);
  return {
    issues,
    users,
    maps,
    auditRows: audit.rows,
    readDecision: () => savedDecision,
    resolveReview: (issueId: string, permissionReview: ReturnType<typeof reviewMetadata>) => issueRepo.resolveIssue(
      tenantId, issueId, { state: "resolved", actorUserId: "reviewer", resolutionNote: "Ficha conferida",
        canReconcilePayouts: false, permissionReview },
    ),
    reconciliationUpdates: () => reconciliationUpdates,
    listM11: () => repo.listByTenant(tenantId),
    addUser: (id: string) => { users.push(id); },
    mapUser: (id: string) => { mappedUserId = id; },
    seedMap: (batchId: string, sourceKey: string, model: "User" | "HistoricalRecord", id: string) => {
      maps.push(model);
      mapRows.push({
        tenant_id: tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios",
        source_key: sourceKey, source_key_normalized: sourceKey, target_model: model,
        target_id: id, relation_type: "1:N", import_batch_id: batchId,
      });
    },
    forgetCutoverReceipts: () => { audit.rows.length = 0; },
    seedOldCutover: async (input: ReturnType<typeof decision>, userId: string | null = null) => {
      await tx.legacyUserReconciliation.create({ data: {
        id: "reconciliation", tenant_id: tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
        source_table: "usuarios", source_key: input.sourceKey, status: input.status, reason: input.reason,
        next_action: input.nextAction, cutoff_at: input.cutoffAt, business_timezone: businessTimeZone,
        historical_record_id: "historical", user_id: userId, import_batch_id: "yard-a",
      } });
      maps.push("HistoricalRecord");
      if (userId !== null) {
        users.push(userId);
        maps.push("User");
        mappedUserId = userId;
        return;
      }
      issues.push({
        id: "old-issue", state: "open",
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

for (const { name, initial, changed, userCount } of [
  { name: "arquivado → conta", initial: decision({ hasActivity: false }), changed: decision(), userCount: 0 },
  { name: "conta → arquivado", initial: decision(), changed: decision({ hasActivity: false }), userCount: 1 },
  {
    name: "conta → conta com outra evidência",
    initial: decision(),
    changed: { ...decision(), activitySourceRef: "outro-evento" },
    userCount: 1,
  },
]) {
  test(`J1-6 · CA-F10-4: ${name}`, async () => {
    const store = reconciliationStore();
    const first = await store.persist("yard-a", initial);
    assert.equal(first?.status ?? null, userCount ? "awaiting_invitation" : null);
    assert.equal(store.users.length, userCount);
    const originalMaps = [...store.maps];
    assert.deepEqual(await store.persist("yard-a", initial), first);
    const originalReceipts = structuredClone(store.auditRows);
    assert.equal(originalReceipts.length, 1);

    const replay = await store.persist("yard-a", changed).then(
      (result) => ({ status: result?.status ?? null }),
      (error: Error) => ({ refusal: error.message }),
    );
    assert.deepEqual(
      { replay, users: store.users.length, maps: store.maps },
      { replay: { refusal: "legacy_user_cutover_replay_divergence" }, users: userCount, maps: originalMaps },
    );
    assert.deepEqual(store.issues, []);
    assert.deepEqual(store.auditRows, originalReceipts);
    assert.equal(store.readDecision(), undefined);
    assert.deepEqual(await store.persist("yard-a", initial), first);
    assert.equal((await store.persist("yard-b", changed))?.status, "awaiting_invitation");
    assert.equal(store.auditRows.length, 2);
  });
}

test("J1-6: lote antigo arquivado e sem resumo da evidência recusa replay", async () => {
  const store = reconciliationStore();
  await store.persist("yard-a", decision({ hasActivity: false }));
  store.forgetCutoverReceipts();
  await assert.rejects(store.persist("yard-a", decision()), { message: "legacy_user_cutover_replay_unverifiable" });
  assert.deepEqual(store.users, []);
  assert.deepEqual(store.maps, ["HistoricalRecord"]);
});

function expectedIssue(batchId: string, sourceKey: string, reason: string) {
  return [
    batchId, "usuarios", legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", sourceKey),
    "hold_missing_criteria", "review", reason,
  ];
}

const unknownStatus = "unknown_status" as LegacyUserReconciliationStatus;
const cutoverClassificationCases = {
  awaiting_invitation: { origin: decision(), unlinked: "create", reason: null },
  blocked_historical: { origin: decision({ hasActivity: false }), unlinked: "archive", reason: null },
  identity_pending: { origin: decision({ row: { us_nome: null } }), unlinked: "hold", reason: "name_missing" },
  permission_pending: { origin: decision({ hasProfile: false }), unlinked: "hold", reason: "permission_mapping_unresolved" },
  scope_pending: { origin: decision({ hasYard: false }), unlinked: "hold", reason: "operational_scope_unresolved" },
  authority_review: {
    origin: decision({ row: { us_autoridade: "42" }, hasActivity: false }),
    unlinked: "review", reason: "authority_without_recent_proof",
  },
} as const satisfies Record<LegacyUserReconciliationStatus, {
  origin: ReturnType<typeof decision>;
  unlinked: "create" | "archive" | "hold" | "review";
  reason: string | null;
}>;

for (const status of [...LEGACY_USER_RECONCILIATION_STATUSES, unknownStatus]) {
  const { origin, unlinked, reason } = cutoverClassificationCases[status] ?? {
    origin: { ...decision(), status }, unlinked: "hold", reason: "legacy_user_status_unrecognized",
  };
  for (const { name, map, linked } of [
    { name: "sem mapa", map: null, linked: false },
    { name: "mapa User", map: { model: "User", batch: "common" }, linked: true },
    { name: "mapa HistoricalRecord", map: { model: "HistoricalRecord", batch: "common" }, linked: false },
    { name: "mapa User de outra virada", map: { model: "User", batch: "yard-b" }, linked: true },
  ] as const) {
    test(`J1-2 · classificação × mapa: ${status} · ${name}`, async () => {
      assert.equal(origin.status, status);
      const store = reconciliationStore();
      const priorUserId = "usuario-vinculado";
      const targetUserId = deterministicLegacyUserId(tenantId, origin.sourceKey);
      if (map) store.seedMap(map.batch, origin.sourceKey, map.model, linked ? priorUserId : "historical");
      if (linked) store.addUser(priorUserId);

      // CA-F10-4: autoridade exige revisão e classificação desconhecida vai para espera.
      // O vínculo só antecipa o restante das decisões conhecidas.
      const review = unlinked === "review";
      const eligible = !review && status !== unknownStatus && (linked || unlinked === "create");
      const expectedUserId = eligible ? linked ? priorUserId : targetUserId : null;
      const expectedStatus = review ? "authority_review" : eligible ? "awaiting_invitation" : null;
      const expectedHold = review || (!eligible && unlinked === "hold");
      const first = await store.persist("yard-a", origin);
      assert.deepEqual(first, expectedStatus === null ? null : {
        import_batch_id: "yard-a", status: expectedStatus, user_id: expectedUserId,
        reason: review ? reason : "legacy_user_linked",
        next_action: review ? "review_authority_individually" : "invite_in_m11_05",
      });
      assert.deepEqual(await store.persist("yard-a", origin), first);
      assert.deepEqual(issueRows(store.issues), expectedHold ? [expectedIssue("yard-a", origin.sourceKey, reason!)] : []);
      assert.ok(store.issues.every(({ state }) => state === "open"));
      assert.deepEqual(store.users, linked ? [priorUserId] : expectedUserId ? [expectedUserId] : []);
      assert.ok(store.maps.includes("HistoricalRecord"));
      assert.equal(store.maps.filter((model) => model === "User").length, linked || eligible ? 1 : 0);
      assert.equal(store.auditRows.length, 1);
      assert.equal(store.readDecision(), undefined);
    });
  }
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

const criteria = [
  { name: "completo", options: {}, reason: null },
  { name: "falta identidade", options: { row: { us_nome: null } }, reason: "name_missing" },
  { name: "falta pátio", options: { hasYard: false }, reason: "operational_scope_unresolved" },
  { name: "falta permissão", options: { hasProfile: false }, reason: "permission_mapping_unresolved" },
  { name: "e-mail ocupado", options: {}, collision: true, reason: "email_conflicts_with_current_user" },
  { name: "histórico bloqueado", options: { row: { us_status: "N" } }, reason: null },
  { name: "sem atividade recente", options: { hasActivity: false }, reason: null },
] as const;
const cutoverCases = [false, true].flatMap((authority) => criteria.map((scenario) => {
  const options: NonNullable<Parameters<typeof decision>[0]> = scenario.options;
  return {
    name: `${authority ? "autoridade" : "empresa"} · ${scenario.name}`,
    input: decision({ ...options, row: { ...options.row, us_autoridade: authority ? "42" : null } }),
    authority,
    collision: "collision" in scenario,
    reason: authority
      ? scenario.name === "sem atividade recente" ? "authority_without_recent_proof" : "authority_requires_individual_review"
      : scenario.reason,
  };
}));
const m11Cases = [
  { name: "sem M11", input: null },
  { name: "M11 awaiting_invitation", input: decision() },
  { name: "M11 permission_pending", input: decision({ hasProfile: false }) },
  { name: "M11 completa no histórico", input: decision({ row: { us_status: "N" } }) },
  { name: "M11 authority_review", input: decision({ row: { us_autoridade: "42" }, hasActivity: false }) },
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
    for (const order of ["M11–virada", "virada–M11", "M11–virada–M11", "virada–M11–virada", "virada–virada", "usuário entre viradas", "mapa entre viradas"] as const) {
      for (const mode of batchModes) {
        test(`J1-1/J1-2/J1-3 matriz: ${m11.name} · ${order} · ${cutover.name} · ${mode.name}`, async () => {
          const collision = mode.batches.some((batch) => batch.collision)
            ? "current-user"
            : undefined;
          const store = reconciliationStore(collision);
          const isolated = reconciliationStore(collision);
          const common = m11.input ? [{ id: "common", input: m11.input, reason: null }] : [];
          const isolatedM11 = m11.input ? await isolated.persist("common", m11.input) : null;
          const sequence = {
            "M11–virada": [...common, ...mode.batches],
            "virada–M11": [...mode.batches, ...common],
            "M11–virada–M11": [...common, ...mode.batches, ...common],
            "virada–M11–virada": [firstBatch, ...common, ...mode.batches],
            "virada–virada": [firstBatch, ...mode.batches],
            "usuário entre viradas": [...common, firstBatch, "user", ...mode.batches, ...common],
            "mapa entre viradas": [...common, firstBatch, "map", ...mode.batches, ...common],
          }[order] as readonly (typeof mode.batches[number] | typeof common[number] | "user" | "map")[];
          const expectedIssues = new Map<string, { row: string[]; state: string }>();
          const cutoverResults = new Map<string, Awaited<ReturnType<typeof store.persist>>>();
          const originUserId = deterministicLegacyUserId(tenantId, firstBatch.input.sourceKey);
          let userId: string | null = null;
          let expectedM11: typeof isolatedM11 = null;
          let hasUserMap = false;

          for (const step of sequence) {
            if (step === "user" || step === "map") {
              if (!userId) {
                userId = step === "user" ? originUserId : "previously-mapped-user";
                store.addUser(userId);
              }
              if (step === "map") store.mapUser(userId);
              continue;
            }
            const { id, input } = step;
            const saved = await store.persist(id, input);
            const openReview = [...expectedIssues.values()].find(({ row, state }) =>
              state === "open" && isAuthorityReason(row[5]));
            if (openReview && id === "common" && expectedM11?.status === "authority_review") {
              assert.deepEqual(saved, isolatedM11);
            } else if (openReview) {
              assert.deepEqual(saved, {
                import_batch_id: openReview.row[0],
                status: "authority_review",
                reason: openReview.row[5],
                next_action: "review_authority_individually",
                user_id: null,
              });
            } else if (id === "common") {
              assert.deepEqual(saved, isolatedM11, "M11 deve decidir como na execução isolada");
              expectedM11 = isolatedM11;
              if (isolatedM11?.status === "authority_review") {
                expectedIssues.set(id, { row: expectedIssue(id, input.sourceKey, isolatedM11.reason), state: "open" });
              }
              if (isolatedM11?.user_id) {
                userId = isolatedM11.user_id;
                hasUserMap = true;
              }
            } else if (cutoverResults.has(id)) {
              assert.deepEqual(saved, cutoverResults.get(id), "replay retorna a decisão original sem alterar a espera");
            } else if (expectedM11?.status === "authority_review") {
              assert.equal(saved?.status, "authority_review");
              assert.equal(saved?.reason, expectedM11.reason);
              assert.equal(saved?.import_batch_id, "common");
              assert.equal(saved?.user_id, null);
            } else {
              const authority = "authority" in step && step.authority;
              const previous = expectedIssues.get(id);
              const reason = step.reason ?? (collision && input.status === "awaiting_invitation"
                ? "email_conflicts_with_current_user"
                : null);
              if (!previous && !userId && !authority && reason === null && input.status === "awaiting_invitation") {
                userId = originUserId;
                hasUserMap = true;
              }
              if (authority) {
                if (!previous) expectedIssues.set(id, { row: expectedIssue(id, input.sourceKey, reason!), state: "open" });
                assert.equal(saved?.status, "authority_review");
                assert.equal(saved?.reason, reason);
                assert.equal(saved?.next_action, "review_authority_individually");
                assert.equal(saved?.user_id, null);
              } else if (userId) {
                assert.equal(saved?.status, "awaiting_invitation");
                assert.equal(saved?.reason, "legacy_user_linked");
                assert.equal(saved?.user_id, userId);
                for (const issue of expectedIssues.values()) issue.state = "resolved";
              } else {
                if (!previous && reason !== null) {
                  expectedIssues.set(id, { row: expectedIssue(id, input.sourceKey, reason), state: "open" });
                }
                assert.equal(saved, null, "a espera e o histórico permanecem no lote");
              }
              cutoverResults.set(id, saved);
            }

            assert.deepEqual(issueRows(store.issues), [...expectedIssues.values()].map(({ row }) => row), `após processar ${id}`);
            assert.deepEqual(store.issues.map(({ state }) => state), [...expectedIssues.values()].map(({ state }) => state));
            assert.deepEqual(store.readDecision() ?? null, expectedM11, "só M11 ocupa a decisão da origem");
            assert.deepEqual(store.users, userId ? [userId] : []);
            assert.deepEqual(store.maps, hasUserMap ? ["HistoricalRecord", "User"] : ["HistoricalRecord"]);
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
  await store.persist("yard-a", ready);

  await assert.rejects(store.persist("yard-a", decision({ hasProfile: false })), { message: "legacy_user_cutover_replay_divergence" });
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

  await assert.rejects(store.persist("yard-a", pending), { message: "legacy_user_cutover_replay_unverifiable" });
  const expected = await isolated.persist("common", ready);
  assert.deepEqual(await store.persist("common", ready), expected);
  assert.deepEqual(await store.persist("common", ready), expected);
  await assert.rejects(store.persist("yard-a", pending), { message: "legacy_user_cutover_replay_unverifiable" });
  const nextBatch = await store.persist("yard-b", pending);
  assert.equal(nextBatch?.status, "awaiting_invitation");
  assert.equal(nextBatch?.user_id, expected?.user_id);
  assert.deepEqual(store.issues.map(({ state }) => state), ["resolved"]);
  assert.deepEqual(store.readDecision(), expected);
  assert.deepEqual(store.users, isolated.users);
  assert.deepEqual(store.maps, isolated.maps);
  assert.deepEqual(issueRows(store.issues), [
    expectedIssue("yard-a", pending.sourceKey, "permission_mapping_unresolved"),
  ]);
});

test("J1-1: a listagem M11 oculta a decisão antiga de uma virada pendente", async () => {
  const store = reconciliationStore();
  const pending = decision({ hasProfile: false });
  await store.seedOldCutover(pending);

  assert.deepEqual(await store.listM11(), []);

  const common = await store.persist("common", pending);
  assert.equal((await store.listM11())[0]?.id, common?.id);
});

for (const origin of ["virada antiga", "M11 anterior"] as const) {
  for (const linked of [false, true]) {
    for (const currentBatch of ["common", "yard-b"] as const) {
      test(`J1-4: ${origin} · ${linked ? "com usuário" : "sem usuário"} · lote atual ${currentBatch}`, async () => {
        const store = reconciliationStore();
        const pending = decision({ hasYard: false });
        const previous = linked ? decision() : decision({ hasProfile: false });
        const userId = linked ? deterministicLegacyUserId(tenantId, previous.sourceKey) : null;

        if (origin === "virada antiga") await store.seedOldCutover(previous, userId);
        else await store.persist("common", previous);
        const original = store.readDecision();
        assert.ok(original);
        assert.equal(original.user_id, userId);
        const snapshot = { ...original };

        const result = await store.persist(currentBatch, pending);
        if (currentBatch === "common") {
          if (origin === "virada antiga" && !linked) {
            assert.equal(store.reconciliationUpdates(), 1);
            assert.equal(result?.id, snapshot.id);
            assert.equal(result?.import_batch_id, "common");
            assert.equal(result?.status, "scope_pending");
            assert.equal(result?.reason, "operational_scope_unresolved");
            assert.equal(result?.user_id, null);
          } else {
            assert.deepEqual(result, snapshot);
            assert.equal(store.reconciliationUpdates(), 0);
            assert.deepEqual(store.readDecision(), snapshot);
          }
        } else {
          assert.equal(store.reconciliationUpdates(), 0);
          assert.deepEqual(store.readDecision(), snapshot);
          if (linked) {
            assert.equal(result?.status, "awaiting_invitation");
            assert.equal(result?.user_id, userId);
            assert.deepEqual(issueRows(store.issues), []);
          } else {
            assert.equal(result, null);
            assert.deepEqual(issueRows(store.issues.filter((issue) => issue.import_batch_id === currentBatch)), [
              expectedIssue(currentBatch, pending.sourceKey, "operational_scope_unresolved"),
            ]);
          }
        }
      });
    }
  }
}

test("J1-4: a decisão pura preserva o usuário vinculado mesmo com pátio pendente e espera anterior", () => {
  const origin = decision({ hasYard: false });
  const input = {
    origin,
    targetUserId: deterministicLegacyUserId(tenantId, origin.sourceKey),
    emailOwnerId: null,
  };
  assert.deepEqual(decideCutoverUser({
    ...input, existingUserId: "usuario-vinculado", previousHoldReason: "permission_mapping_unresolved",
  }), { kind: "existing_user", userId: "usuario-vinculado" });
  assert.deepEqual(decideCutoverUser({
    ...input, existingUserId: null, previousHoldReason: null,
  }), { kind: "hold", reason: "operational_scope_unresolved" });
});

test("J1-2 · classificação × mapa: colisão, vínculo direto e espera anterior", () => {
  const ready = decision();
  const authority = cutoverClassificationCases.authority_review.origin;
  const input = {
    origin: ready,
    targetUserId: "usuario-da-origem",
    existingUserId: null,
    emailOwnerId: null,
    previousHoldReason: null,
  };
  for (const { name, overrides, expected } of [
    { name: "e-mail de outra pessoa", overrides: { emailOwnerId: "outro-usuario" },
      expected: { kind: "hold", reason: "email_conflicts_with_current_user" } },
    { name: "e-mail do próprio usuário", overrides: { emailOwnerId: input.targetUserId },
      expected: { kind: "existing_user", userId: input.targetUserId } },
    { name: "permissão sem papel", overrides: { origin: { ...ready, mappedRoleKeys: [] } },
      expected: { kind: "hold", reason: "permission_mapping_unresolved" } },
    { name: "espera anterior", overrides: { previousHoldReason: "name_missing" },
      expected: { kind: "replay" } },
    { name: "revisão anterior", overrides: { origin: authority, previousHoldReason: "authority_without_recent_proof" },
      expected: { kind: "authority_review", reason: "authority_without_recent_proof", writeHold: false } },
    { name: "revisão anterior sem nova classificação de autoridade",
      overrides: { previousHoldReason: "authority_requires_individual_review" },
      expected: { kind: "authority_review", reason: "authority_requires_individual_review", writeHold: false } },
    { name: "classificação de autoridade sem a flag", overrides: { origin: { ...authority, isAuthority: false } },
      expected: { kind: "authority_review", reason: "authority_without_recent_proof", writeHold: true } },
    { name: "autoridade com usuário da origem", overrides: { origin: authority, emailOwnerId: input.targetUserId },
      expected: { kind: "authority_review", reason: "authority_without_recent_proof", writeHold: true } },
    { name: "autoridade com espera por outro critério", overrides: { origin: authority, previousHoldReason: "name_missing" },
      expected: { kind: "authority_review", reason: "authority_without_recent_proof", writeHold: true } },
  ]) {
    assert.deepEqual(decideCutoverUser({ ...input, ...overrides }), expected, name);
  }
});

test("J1-2: uma revisão individual aberta acompanha a origem para outro lote", async () => {
  const store = reconciliationStore();
  const source = decision({});
  const authority = { ...source, status: "authority_review" as const, reason: "authority_without_recent_proof" };
  const prior = await store.persist("yard-a", authority);
  const issues = structuredClone(store.issues);

  assert.deepEqual(await store.persist("yard-b", source), prior);
  assert.deepEqual(store.issues, issues);
  assert.deepEqual(store.users, []);
  assert.deepEqual(store.maps, ["HistoricalRecord"]);
});

for (const prior of ["nenhuma", "aberta", "aprovada", "recusada", "encerrada pela carga", "colisão", "espera comum"] as const) {
  for (const status of LEGACY_USER_RECONCILIATION_STATUSES) {
    for (const lot of ["yard-a", "yard-b"]) {
      test(`J1-2 · decisão humana: ${prior} × ${status} × ${lot}`, async () => {
        const store = reconciliationStore(prior === "colisão" ? "current-user" : undefined);
        const previousBatch = "yard-a";
        const authorityReason = "authority_without_recent_proof";
        const previousReview = ["aberta", "aprovada", "recusada", "encerrada pela carga"].includes(prior);
        const origin = decision();
        if (prior !== "nenhuma") {
          store.issues.push({
            id: "prior", tenant_id: tenantId, import_batch_id: previousBatch,
            source_table: "usuarios", source_key_ref: legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", origin.sourceKey),
            issue_code: "hold_missing_criteria", severity: "review",
            reason: previousReview ? authorityReason : prior === "colisão"
              ? "email_conflicts_with_current_user" : "permission_mapping_unresolved",
            state: prior === "aprovada" || prior === "encerrada pela carga" ? "resolved" : prior === "recusada" ? "accepted" : "open",
            resolved_by: prior === "aprovada" || prior === "recusada" ? "reviewer" : null,
          });
        }
        if (prior === "aprovada") {
          const resolvedAt = new Date();
          store.issues[0]!.resolved_at = resolvedAt;
          seedPermissionReview(store, reviewMetadata(origin, resolvedAt));
        }
        const initial = structuredClone(store.issues);
        const input = { ...origin, status, reason: status === "authority_review" ? authorityReason : "fixture_reason" };
        if (prior === "aberta" || prior === "recusada" || prior === "encerrada pela carga") {
          const expected = { import_batch_id: previousBatch, reason: authorityReason,
            status: "authority_review", next_action: "review_authority_individually", user_id: null };
          assert.deepEqual(await store.persist(lot, input), expected);
          assert.deepEqual(await store.persist(lot, input), expected);
          assertReopenedReview(store.issues, initial[0]!);
          assert.deepEqual(store.users, []);
          assert.deepEqual(store.maps, []);
          assert.deepEqual(store.auditRows, []);
          return;
        }
        if (lot === previousBatch && initial.length > 0) {
          await assert.rejects(store.persist(lot, input), { message: "legacy_user_cutover_replay_unverifiable" });
          assert.deepEqual(store.issues, initial);
          assert.deepEqual(store.users, []);
          return;
        }
        const control = reconciliationStore(prior === "colisão" ? "current-user" : undefined);
        const expected = await control.persist(lot, input);
        assert.deepEqual(await store.persist(lot, input), expected);
        assert.deepEqual(await store.persist(lot, input), expected);
        assert.deepEqual(store.users, control.users);
        assert.deepEqual(store.maps, control.maps);
        if (prior === "aprovada" && status === "authority_review") {
          assert.equal(store.issues.length, 1);
          assert.equal(store.issues[0]!.state, "resolved");
        } else {
          assert.deepEqual(issueRows(store.issues.slice(initial.length)), issueRows(control.issues));
        }
        if (prior === "aprovada") assert.deepEqual(store.issues[0], initial[0]);
      });
    }
  }
}
function reviewMetadata(origin: ReturnType<typeof decision>, date: Date) {
  const sheet = legacyUserPermissionSheet(origin);
  return {
    sheet_version: sheet.version,
    source_key_ref: legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", origin.sourceKey),
    decided_at: date.toISOString(),
    permissions: sheet.permissions.map((key) => ({ key, decision: "approved" })),
  };
}

function seedPermissionReview(store: ReturnType<typeof reconciliationStore>, review?: ReturnType<typeof reviewMetadata>) {
  store.auditRows.push({
    tenant_id: tenantId, entity: "legacy_import_issue", entity_id: store.issues[0]!.id,
    actor_user_id: "reviewer", action: "legacy_import.issue.decided",
    metadata: { next_state: "resolved", ...(review && { permission_review: review }) },
  });
}

function assertReopenedReview(issues: StoredIssue[], previous: StoredIssue) {
  const open = previous.state === "open" ? previous : {
    ...previous, state: "open", resolved_by: null, resolved_at: null, resolution_note: null, updated_by: null,
  };
  assert.deepEqual(issues, [open]);
}

for (const lot of ["common", "yard-b"]) {
  for (const closure of ["genérico", "incompleto", "outra versão", "outra origem", "completo"]) {
    test(`J1-2 07:57 · encerramento ${closure} · ${lot}`, async () => {
      const store = reconciliationStore();
      const origin = decision();
      const review = await store.persist("yard-a", {
        ...origin, status: "authority_review", reason: "authority_without_recent_proof",
      });
      const date = new Date();
      const recorded = reviewMetadata(origin, date);
      assert.ok(recorded.permissions.length > 0);
      if (closure === "incompleto") recorded.permissions.pop();
      if (closure === "outra versão") recorded.sheet_version = "f".repeat(64);
      if (closure === "outra origem") recorded.source_key_ref = "outra-origem";
      if (closure === "completo") recorded.permissions[0]!.decision = "denied";
      Object.assign(store.issues[0]!, { state: "resolved", resolved_by: "reviewer", resolved_at: date });
      seedPermissionReview(store, closure === "genérico" ? undefined : recorded);
      const before = structuredClone(store.issues);

      const outcome = await store.persist(lot, origin);
      assert.deepEqual(await store.persist(lot, origin), outcome);
      if (closure === "completo") {
        assert.equal(outcome?.status, "awaiting_invitation");
        assert.equal(store.users.length, 1);
        assert.ok(store.maps.includes("User"));
        assert.deepEqual(store.issues, before);
      } else {
        assert.deepEqual(outcome, review);
        assert.deepEqual(store.users, []);
        assert.deepEqual(store.maps, ["HistoricalRecord"]);
        assertReopenedReview(store.issues, before[0]!);
      }
    });
  }
}

for (const order of [["common", "yard-a"], ["yard-a", "common"], ["common", "yard-a", "common", "yard-a"]]) {
  for (const closure of ["ausente", "completa", "incompleta", "genérica"]) {
    test(`J1-2 08:11 · ${order.join(" → ")} · decisão ${closure}`, async () => {
      const store = reconciliationStore();
      const origin = decision();
      const authority = { ...origin, status: "authority_review" as const, reason: "authority_without_recent_proof" };
      for (const batch of order) {
        assert.equal((await store.persist(batch, authority))?.status, "authority_review");
        assert.deepEqual(issueRows(store.issues), [expectedIssue(order[0]!, origin.sourceKey, authority.reason)]);
      }
      const issue = store.issues[0]!;
      assert.equal(issue.state, "open");
      if (closure !== "ausente") {
        const date = new Date();
        Object.assign(issue, { state: "resolved", resolved_by: "reviewer", resolved_at: date });
        const record = reviewMetadata(origin, date);
        if (closure === "incompleta") record.permissions.pop();
        seedPermissionReview(store, closure === "genérica" ? undefined : record);
      }
      const before = structuredClone(store.issues);
      const approved = closure === "completa";
      for (let run = 0; run < 2; run++) {
        const outcome = await store.persist("yard-b", origin);
        assert.equal(outcome?.status, approved ? "awaiting_invitation" : "authority_review");
        assert.equal(store.users.length, approved ? 1 : 0);
        assert.equal(store.maps.includes("User"), approved);
        if (approved) assert.deepEqual(store.issues, before);
        else assertReopenedReview(store.issues, before[0]!);
      }
    });
  }
}

test("J1-2 08:11 · virada recupera revisão M11 legada sem fila", async () => {
  const store = reconciliationStore();
  const origin = decision();
  const authority = { ...origin, status: "authority_review" as const, reason: "authority_without_recent_proof" };
  await store.persist("common", authority);
  store.issues.splice(0);
  for (const lot of ["yard-a", "yard-a", "yard-b"]) {
    assert.equal((await store.persist(lot, origin))?.status, "authority_review");
    assert.deepEqual(issueRows(store.issues), [expectedIssue("common", origin.sourceKey, authority.reason)]);
    assert.equal(store.issues[0]?.state, "open");
    assert.deepEqual(store.users, []);
  }
});

test("J1-2 · revisão legada recupera a pendência genérica encerrada da mesma origem", async () => {
  const store = reconciliationStore();
  const origin = decision();
  const authority = { ...origin, status: "authority_review" as const, reason: "authority_without_recent_proof" };
  await store.persist("common", authority);
  const issue = store.issues[0]!;
  Object.assign(issue, {
    reason: "permission_mapping_unresolved", state: "accepted", resolved_by: "reviewer",
    resolved_at: new Date(), resolution_note: "Encerramento genérico",
  });

  for (const batch of ["yard-a", "common", "yard-a"]) {
    assert.equal((await store.persist(batch, origin))?.status, "authority_review");
    assert.equal(store.issues.length, 1);
    assert.equal(store.issues[0]!.id, issue.id);
    assert.equal(store.issues[0]!.state, "open");
    assert.equal(store.issues[0]!.reason, "permission_mapping_unresolved;authority_without_recent_proof");
    assert.deepEqual(store.users, []);
    assert.deepEqual(store.maps, ["HistoricalRecord"]);
  }
  await store.resolveReview(issue.id, reviewMetadata(origin, new Date()));
  assert.equal((await store.persist("yard-a", origin))?.status, "awaiting_invitation");
});

test("J1-2 08:25 · ficha aprovada atualiza a reconciliação M11 anterior", async () => {
  const store = reconciliationStore();
  const origin = decision();
  await store.persist("common", { ...origin, status: "authority_review", reason: "authority_without_recent_proof" });
  const date = new Date();
  Object.assign(store.issues[0]!, { state: "resolved", resolved_by: "reviewer", resolved_at: date });
  seedPermissionReview(store, reviewMetadata(origin, date));

  assert.equal((await store.persist("common", origin))?.status, "awaiting_invitation");
  assert.equal(store.readDecision()?.status, "awaiting_invitation");
  assert.equal(store.issues.filter(({ state }) => state === "open").length, 0);
});

test("J1-2 08:25 · accepted sem decisão individual volta à fila", async () => {
  const store = reconciliationStore();
  const origin = decision();
  const authority = { ...origin, status: "authority_review" as const, reason: "authority_without_recent_proof" };
  await store.persist("yard-a", authority);
  Object.assign(store.issues[0]!, { state: "accepted", resolved_by: "reviewer", resolved_at: new Date() });

  for (const batch of ["common", "yard-a", "common"]) {
    assert.equal((await store.persist(batch, batch === "common" ? origin : authority))?.status, "authority_review");
    assert.equal(store.issues.filter(({ state }) => state === "open").length, 1);
    assert.equal(store.users.length, 0);
  }
});

test("J1-2 08:25 · decisão individual pode complementar accepted pela operação humana", async () => {
  const store = reconciliationStore();
  const origin = decision();
  await store.persist("common", { ...origin, status: "authority_review", reason: "authority_without_recent_proof" });
  const issue = store.issues[0]!;
  Object.assign(issue, { state: "accepted", resolved_by: "reviewer", resolved_at: new Date() });

  const result = await store.resolveReview(issue.id, reviewMetadata(origin, new Date()));
  assert.equal(result.state, "resolved");
  assert.deepEqual(store.users, []);
  assert.equal((await store.persist("common", origin))?.status, "awaiting_invitation");
  assert.equal(store.issues.filter(({ state }) => state === "open").length, 0);
});

const sheetCases = {
  incompleta: decision({ hasProfile: false }),
  completa: decision(),
  "nova versão": { ...decision(), organizationMappingVersion: "v2" },
};
const decisionCases = ["nenhuma", "parcial", "completa", "outra versão"] as const;
const issueStates = [null, "open", "accepted", "resolved"] as const;
const reviewOrigins = ["M11", "virada", "ambas"] as const;

for (const [sheetCase, candidate] of Object.entries(sheetCases)) {
  for (const decisionCase of decisionCases) {
    for (const issueState of issueStates) {
      for (const reviewOrigin of reviewOrigins) {
        for (const batches of [["common", "yard-a"], ["yard-a", "common"]]) {
          test(`J1-2 08:25 matriz · ${sheetCase} · ${decisionCase} · ${issueState} · ${reviewOrigin} · ${batches.join(" → ")}`, async () => {
            const date = new Date("2026-12-27T12:00:00Z");
            const sheet = legacyUserPermissionSheet(candidate);
            const record = reviewMetadata(candidate, date);
            if (decisionCase === "parcial") record.permissions.pop();
            if (decisionCase === "outra versão") record.sheet_version = "f".repeat(64);
            const approved = sheetCase !== "incompleta" && decisionCase === "completa";
            const state = legacyUserReviewState({
              sheet: { ...sheet, complete: sheetCase !== "incompleta", meetsCriteria: sheetCase !== "incompleta" },
              sourceRef: record.source_key_ref,
              decisions: decisionCase === "nenhuma" ? [] : [{
                source_key_ref: record.source_key_ref, decided_at: record.decided_at, actor_user_id: "reviewer", review: record,
              }],
              requiresReview: true, linked: false, issueState,
            });
            assert.equal(state.state, approved ? "eligible" : "waiting");
            assert.equal(state.queue, approved ? issueState === "open" ? "close" : "none"
              : issueState === null ? "create" : issueState === "open" ? "keep" : "reopen");

            const store = reconciliationStore();
            const authority = { ...decision(), status: "authority_review" as const, reason: "authority_without_recent_proof" };
            if (issueState === null) {
              // Uma revisão legada do M11 pode não ter pendência nem decisão auditada.
              if (reviewOrigin !== "virada") {
                await store.persist("common", authority);
                store.issues.splice(0);
              }
              for (const batch of batches) {
                assert.equal((await store.persist(batch, authority))?.status, "authority_review");
                assert.equal(store.issues.filter(({ state }) => state === "open").length, 1);
                assert.equal(store.users.length, 0);
              }
              return;
            }
            for (const batch of batches) {
              if (reviewOrigin === "ambas" || (reviewOrigin === "M11" ? batch === "common" : batch === "yard-a")) {
                assert.equal((await store.persist(batch, authority))?.status, "authority_review");
              }
            }
            assert.equal(store.issues.length, 1);
            Object.assign(store.issues[0]!, { state: issueState });
            if (issueState !== "open") Object.assign(store.issues[0]!, { resolved_by: "reviewer", resolved_at: date });
            if (decisionCase !== "nenhuma") seedPermissionReview(store, record);
            const replay = batches.map((batch) => batch === "common" ? batch : "yard-b");
            for (const batch of [...replay, ...replay]) {
              assert.equal((await store.persist(batch, candidate))?.status, approved ? "awaiting_invitation" : "authority_review");
              assert.equal(store.issues.filter(({ state }) => state === "open").length, approved ? 0 : 1);
              assert.equal(store.users.length, approved ? 1 : 0);
            }
            if (reviewOrigin === "M11" || (reviewOrigin === "ambas" && batches[0] === "common")) {
              assert.equal(store.readDecision()?.status, approved ? "awaiting_invitation" : "authority_review");
            }
          });
        }
      }
    }
  }
}

test("J1-2 08:25 · ficha comum corrigida sai da espera sem revisão individual", async () => {
  const store = reconciliationStore();
  assert.equal((await store.persist("common", decision({ hasProfile: false })))?.status, "permission_pending");
  assert.equal((await store.persist("common", decision()))?.status, "awaiting_invitation");
  assert.equal((await store.persist("yard-a", decision()))?.status, "awaiting_invitation");
  assert.deepEqual(store.issues, []);
  assert.equal(store.users.length, 1);
});

test("J1-2 08:25 · reprocessamento do mesmo lote após deliberação individual", async () => {
  const store = reconciliationStore();
  const origin = { ...decision(), isAuthority: true };
  assert.equal((await store.persist("yard-a", origin))?.status, "authority_review");
  assert.equal((await store.persist("yard-a", origin))?.status, "authority_review");
  assert.equal(store.users.length, 0);

  await store.resolveReview(store.issues[0]!.id, reviewMetadata(origin, new Date()));
  const result = await store.persist("yard-a", origin);
  assert.ok(result);
  assert.equal(result.status, "awaiting_invitation");
  assert.deepEqual(await store.persist("yard-a", origin), result);
  assert.deepEqual(store.users, [result.user_id]);
  assert.equal(store.issues.length, 1);
  assert.equal(store.issues[0]!.state, "resolved");
  assert.equal(store.auditRows.length, 2);
});
