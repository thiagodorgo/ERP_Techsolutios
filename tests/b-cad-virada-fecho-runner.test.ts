import assert from "node:assert/strict";
import test from "node:test";

import type { LegacyImportBatch, LegacyImportIssue, Prisma, PrismaClient } from "@prisma/client";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { completeLegacyUserHold, readLegacyUserCompletionFields } from "../src/modules/legacy-import/legacy-import-user-completion.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";

import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import type { LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";
import { LEGACY_USER_COLUMNS, type LegacyUserRow } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const tenantId = "00000000-0000-4000-8000-000000000001";
const branchId = "00000000-0000-4000-8000-000000000002";
const batchId = "00000000-0000-4000-8000-000000000003";
const yardId = "00000000-0000-4000-8000-000000000004";
const blank = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
const tables = [
  { name: "patios", keyColumns: ["pa_id"], rows: [
    { pa_id: "007", pa_empresa: "10", pa_descricao: "Pátio sintético", pa_endereco: "Rua A" },
    { pa_id: "8", pa_empresa: "10" },
  ] },
  { name: "usuarios", keyColumns: ["us_id"], rows: [
    { ...blank, us_id: "41", us_patio: "7", us_empresa: "10", us_empresa_acesso: "10",
      us_nome: "Pessoa sintética", us_email: "pessoa@example.invalid", us_status: "S", us_nivel: "P1" },
    { ...blank, us_id: "42", us_patio: "7", us_empresa: "10", us_empresa_acesso: "10",
      us_nome: "Pessoa em espera", us_email: "inválido", us_status: "S", us_nivel: "P1" },
    { ...blank, us_id: "43", us_patio: "8", us_empresa: "10" },
  ] },
];
const input: RunLegacyImportInput = {
  tenantId, sourceSystem: "patio_legacy", sourceSnapshot: "fixture",
  extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
  targetYardLegacyId: "7", sourceOrganizationMapVersion: "aprovado", sourceOrganizationMap: { "10": branchId },
  tables, manifest: { patios: 2, usuarios: 3 },
  columns: tables.flatMap(({ name, rows }) => Object.keys(rows[0]!).map((column) => ({
    table: name, column, itemId: column, description: "", usage: "", destination: "historical_record",
  }))),
  yardProjection: { criteriaByCompany: new Map([["10", {
    yardGroupId: yardId, financialAccountId: yardId, cityIbgeCode: "3550308", zipCode: "01001-000", timezone: "America/Sao_Paulo",
  }]]) },
  userProjection: {
    cutoverAt: new Date("2026-12-27T12:00:00Z"), businessTimeZone: "America/Sao_Paulo",
    profileMap: syntheticLegacyProfileMap([{ legacyProfileKey: "P1", categories: "CONS" }]),
    activityByUser: new Map([["41", {
      occurredAt: new Date("2026-12-26T12:00:00Z"), sourceRef: "evento-41", unambiguous: true,
    }]]),
    yardLegacyIdsBySector: new Map(), chosenYardLegacyIdsByUser: new Map(),
  },
};

function completionFixture(profile: string | null = null, key = "41") {
  const actor: AuthenticatedActor = {
    tenantId, userId: branchId, roles: ["tenant_admin"], explicitPermissions: true,
    permissions: ["legacy_import:run", "legacy_import:hold_resolve", "users.manage"],
  };
  const approved = {
    ...input, reference: "fixture", sourceOrganizationMap: input.sourceOrganizationMap!,
    sourceOrganizationMapVersion: input.sourceOrganizationMapVersion!,
    tables: tables.map((table) => table.name === "usuarios"
      ? { ...table, rows: table.rows.map((row) => ({ ...row, us_nivel: profile })) } : table),
    userProjection: {
      ...input.userProjection!,
      profileMap: syntheticLegacyProfileMap([
        { legacyProfileKey: "P1", categories: "CONS" },
        { legacyProfileKey: "P2", categories: "OPER" },
        { legacyProfileKey: "P3", categories: "CONS+PAGAR" },
        { legacyProfileKey: "P4", userKind: "authority", categories: "CONS" },
      ]),
    },
  };
  const source = { async findApproval() { return approved; }, async readSnapshot() { return approved; } };
  const issue = {
    id: yardId, source_table: "usuarios", state: "open", severity: "review", reason: "permission_mapping_unresolved",
    issue_code: "hold_missing_criteria", import_batch_id: batchId, source_key_ref: legacyIssueKeyRef(input.sourceSystem, "usuarios", key),
  } as LegacyImportIssue;
  const writes: string[] = [];
  const tx = {
    async $executeRaw() {},
    async $queryRaw(query: TemplateStringsArray) {
      return query.join("").includes("legacy_import_issues") ? [issue] : [{ source_system: input.sourceSystem, source_key: key }];
    },
    legacyImportBatch: { async findUnique() { return {
      id: batchId, target_yard_legacy_id: "7", dry_run: false, source_snapshot: input.sourceSnapshot,
      extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: input.scope,
      source_organization_map_version: input.sourceOrganizationMapVersion,
    }; } },
    legacyRecordMap: { async findMany() { return [{ target_model: "Yard", target_id: yardId }]; } },
    legacyUserReconciliation: { async findFirst() { return null; } },
    user: { async findMany() { return []; } },
    auditLog: { async create() { writes.push("audit"); } },
  };
  const client = { $transaction: (work: (transaction: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  return { actor, source, issue, tx: tx as unknown as Prisma.TransactionClient, client, writes };
}

test("CA-F10-4: oferece perfis aprovados sem uso por outra ficha e filtra concessões", async () => {
  const { actor, source, issue, tx } = completionFixture();
  const fields = await readLegacyUserCompletionFields(tx, source, actor, [issue]);
  const offer = fields.get(issue.id);
  assert.deepEqual(offer?.profileOptions?.map(({ id }) => id), ["P1", "P2"]);
  assert.deepEqual(offer?.fields, ["legacyProfileKey"]);
  assert.equal(offer?.yardName, "Pátio sintético");
  assert.equal(offer?.yardRef, legacyIssueKeyRef(input.sourceSystem, "patios", "007"));

  const allowed = await readLegacyUserCompletionFields(tx, source, {
    ...actor, permissions: [...actor.permissions, "financial_payables:read", "financial_payables:create",
      "financial_payables:update", "suppliers:read", "suppliers:create", "suppliers:update"],
  }, [issue]);
  assert.deepEqual(allowed.get(issue.id)?.profileOptions?.map(({ id }) => id), ["P1", "P2", "P3"]);
});

test("CA-F10-4: concessão fora da alçada é recusada antes de criar ou auditar", async () => {
  const { actor, source, issue, client, writes } = completionFixture();
  const scope = {
    organizationWide: true, yardIds: new Set<string>(), branchIds: new Set<string>(),
    teamIds: new Set<string>(), authorityIds: new Set<string>(),
  };
  await assert.rejects(completeLegacyUserHold(client, source, actor, issue.id, { legacyProfileKey: "P3" }, scope),
    { statusCode: 403, reason: "legacy_import_user_profile_forbidden" });
  assert.deepEqual(writes, []);
});

test("CA-F10-4: corrigir só o e-mail também exige alçada do perfil já mapeado", async () => {
  const { actor, source, issue, tx, client, writes } = completionFixture("P3", "42");
  const waiting = { ...issue, reason: "email_invalid" };
  assert.equal((await readLegacyUserCompletionFields(tx, source, actor, [waiting])).has(waiting.id), false);
  const scope = {
    organizationWide: true, yardIds: new Set<string>(), branchIds: new Set<string>(),
    teamIds: new Set<string>(), authorityIds: new Set<string>(),
  };
  await assert.rejects(completeLegacyUserHold(client, source, actor, issue.id, { email: "corrigido@example.invalid" }, scope),
    { statusCode: 403, reason: "legacy_import_user_profile_forbidden" });
  assert.deepEqual(writes, []);
});

function harness(swapped = false) {
  const writes: string[] = [];
  const lease = { batchId, generation: 1n, ownerToken: "lease-teste" };
  let batch = {
    id: batchId, tenant_id: tenantId, checkpoint: null, state: "planned",
    rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
  } as LegacyImportBatch;
  const repository = {
    async listTenantBranches() { return [{ id: branchId, kind: "FILIAL", status: "active" }]; },
    async readLegacyImportBranchBinding() { return null; },
    async listRecordMapsBySource() { return []; },
    async createBatchAndAcquireLease() { writes.push("lote/lease"); return { batch, lease }; },
    async commitTable(_tenant, { table, nextTableIndex, counters }) {
      writes.push(table);
      batch = { ...batch, checkpoint: { nextTableIndex }, rows_read: counters.rowsRead, rows_written: counters.rowsWritten };
      return { batch, records: [] };
    },
    async projectYards() {
      writes.push("projeção de pátios");
      return new Map([[swapped ? "41" : "007", yardId]]);
    },
    async persistCutoverUser(_tenant, { decision }) {
      writes.push("projeção de usuário");
      return { kind: decision.status === "awaiting_invitation" ? "entered" : "held", reason: decision.reason };
    },
    async findBatch() { return batch; },
    async countOpenBlockingIssues() { return 0; },
    async finishBatchAndReleaseLease() { writes.push("fecho"); return { ...batch, state: "done" }; },
    async failBatchAndReleaseLease() {
      writes.push("falha");
      batch = { ...batch, state: "failed" };
      return batch;
    },
  } satisfies Partial<LegacyImportRepository>;
  return { repository, runner: new LegacyImportBatchRunner(repository as LegacyImportRepository), writes, batch: () => batch };
}

test("T-19: ensaio projeta pátio e usuários do recorte sem escrever", async () => {
  const { runner, writes } = harness();
  const preview = await runner.preview(input);
  assert.deepEqual(preview.map((table) =>
    [table.sourceTable, table.sourceCount, "wouldCreateCount" in table ? table.wouldCreateCount : table.wouldArchiveCount, table.holdCount]), [
    ["patios", 1, 1, 0],
    ["usuarios", 2, 1, 1],
  ]);
  assert.match(JSON.stringify(preview[1]!.holds), /email_invalid/);
  assert.doesNotMatch(JSON.stringify(preview), /@|Pessoa sintética/);
  assert.deepEqual(writes, []);
});

test("T-19: ensaio usa a leitura de destinos atual e contabiliza a pendencia sem gravar", async () => {
  const { repository, runner, writes } = harness();
  const reads: string[][] = [];
  Object.assign(repository, {
    async previewCutoverUsers(tenant: string, rows: readonly { decision: { sourceKey: string } }[]) {
      assert.equal(tenant, tenantId);
      reads.push(rows.map(({ decision }) => decision.sourceKey));
      return [
        { kind: "held", reason: "email_conflicts_with_current_user" },
        { kind: "held", reason: "email_invalid" },
      ];
    },
  });
  const preview = await runner.preview(input);
  const users = preview.find(({ sourceTable }) => sourceTable === "usuarios");
  assert.deepEqual(reads, [["41", "42"]]);
  assert.equal(users?.holdCount, 2);
  assert.match(JSON.stringify(users?.holds), /email_conflicts_with_current_user/);
  assert.doesNotMatch(JSON.stringify(users), /@|Pessoa sint/);
  assert.deepEqual(writes, []);
});

test("T-19: leitura incompleta recusa a contagem do ensaio", async () => {
  const { repository, runner, writes } = harness();
  Object.assign(repository, { async previewCutoverUsers() { return []; } });
  await assert.rejects(runner.preview(input), { reason: "legacy_import_count_mismatch", sourceTable: "usuarios" });
  assert.deepEqual(writes, []);
});

test("T-19: pre-visualizacao Prisma le revisao e email sem travar ou escrever", async () => {
  const { repository, runner, writes } = harness();
  const reads: string[] = [];
  let pendingReview = false;
  const tx = {
    async $executeRaw(_query: TemplateStringsArray, organization: string) {
      assert.equal(organization, tenantId);
      reads.push("contexto");
    },
    async $queryRaw(query: TemplateStringsArray, ...parameters: readonly unknown[]) {
      assert.doesNotMatch([query.join(" "), ...parameters.map((part) => String((part as { sql?: string } | null)?.sql ?? ""))].join(" "), /FOR UPDATE/);
      reads.push("revisão");
      return pendingReview ? [{
        id: "revisao", import_batch_id: batchId, reason: "authority_requires_individual_review",
        source_key_ref: "outra-origem-da-mesma-ficha", state: "open", decisions: [],
      }] : [];
    },
    legacyUserReconciliation: { async findFirst() { return null; } },
    legacyRecordMap: { async findFirst() { return null; } },
    user: {
      async findUnique() { return null; },
      async findFirst({ where }: { where: { tenant_id: string; email: string } }) {
        reads.push("e-mail");
        assert.deepEqual(where, { tenant_id: tenantId, email: "pessoa@example.invalid" });
        return { id: "conta-existente" };
      },
    },
  };
  const client = {
    async $transaction(work: (executor: typeof tx) => unknown) { return work(tx); },
  } as unknown as PrismaClient;
  const prismaReader = new PrismaLegacyUserReconciliationRepository(client);
  Object.assign(repository, { previewCutoverUsers: prismaReader.previewCutoverUsers.bind(prismaReader) });

  const collision = await runner.preview(input);
  assert.match(JSON.stringify(collision[1]?.holds), /email_conflicts_with_current_user/);
  assert.deepEqual(reads, ["contexto", "revisão", "e-mail", "revisão"]);
  pendingReview = true;
  reads.length = 0;
  const review = await runner.preview(input);
  assert.match(JSON.stringify(review[1]?.holds), /authority_requires_individual_review/);
  assert.deepEqual(reads, ["contexto", "revisão", "revisão"]);
  assert.deepEqual(writes, []);
});

test("T-19: chave de usuário devolvida no tipo pátio recusa o fecho mesmo com total geral fechado", async () => {
  const { runner, writes, batch } = harness(true);
  await assert.rejects(runner.run(input), { reason: "legacy_import_count_mismatch", sourceTable: "patios" });
  assert.equal(batch().rows_read, batch().rows_written + batch().rows_held + batch().rows_skipped_structure_only);
  assert.equal(batch().state, "failed");
  assert.ok(!writes.includes("fecho"));
});
