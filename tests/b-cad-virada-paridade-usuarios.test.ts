import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { LegacyUserDecision } from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";

const tenant = "00000000-0000-4000-8000-000000000001";
const batch = "00000000-0000-4000-8000-000000000002";
const yard = "00000000-0000-4000-8000-000000000003";
function fixture() {
  const histories = new Map<string, LegacyUserDecision["historicalPayload"]>();
  const issues = new Map<string, { source_key_ref: string; reason: string; id: string; state: string; decisions: unknown[] }>();
  const receipts = new Map<string, { id: string; metadata: unknown }>();
  const priorHolds = new Set<string>();
  let locks = 0;
  let writes = 0;
  const executor = {
    async $executeRaw(sql: TemplateStringsArray) {
      if (sql.join("").includes("pg_advisory")) locks++;
    },
    async $queryRaw(_sql: TemplateStringsArray, ...parameters: readonly unknown[]) {
      const [, , , , , code, sourceKey] = parameters;
      const visible = [];
      for (const [key, payload] of histories) {
        if (key === sourceKey || payload.us_cod === code) {
          const issue = issues.get(legacyIssueKeyRef("patio_legacy", "usuarios", key));
          if (issue?.reason.startsWith("authority_")) visible.push(issue);
        }
      }
      return visible;
    },
    legacyImportBatch: { async findUnique() { return { target_yard_legacy_id: "7", dry_run: false }; } },
    legacyUserReconciliation: { async findFirst({ where }: { where: { source_key: string } }) {
      return where.source_key === "43" ? { user_id: "vinculo-existente", import_batch_id: "lote-anterior" } : null;
    } },
    auditLog: {
      async findFirst({ where }: { where: { id: string } }) { return receipts.get(where.id) ?? null; },
      async create({ data }: { data: { id: string; metadata: unknown } }) { writes++; receipts.set(data.id, data); },
    },
    legacyImportIssue: {
      async findFirst({ where }: { where: { source_key_ref: string } }) {
        return priorHolds.has(where.source_key_ref) ? { id: where.source_key_ref } : null;
      },
      async create({ data }: { data: { source_key_ref: string; reason: string } }) {
        writes++;
        issues.set(data.source_key_ref, { ...data, id: data.source_key_ref, state: "open", decisions: [] });
      },
      async updateMany() { writes++; return { count: 0 }; },
    },
    legacyRecordMap: { async findFirst() { return null; }, async upsert() { writes++; } },
    user: { async findUnique() { return null; }, async findFirst({ where }: { where: { email: string } }) { return where.email === "repetido@example.invalid" ? { id: "conta-atual" } : null; } },
    historicalRecord: {
      async findUnique({ where }: { where: { tenant_id_source_table_source_key: { source_key: string } } }) {
        const payload = histories.get(where.tenant_id_source_table_source_key.source_key);
        return payload ? { source_system: "patio_legacy", payload } : null;
      },
      async upsert({ create }: { create: { source_key: string; payload: LegacyUserDecision["historicalPayload"] } }) {
        writes++;
        if (!histories.has(create.source_key)) histories.set(create.source_key, create.payload);
        return { id: create.source_key };
      },
    },
  };
  const repo = new PrismaLegacyUserReconciliationRepository({ $transaction: (run: (tx: typeof executor) => Promise<unknown>) => run(executor) } as unknown as PrismaClient);
  return { repo, priorHolds, counts: () => [writes, locks] };
}

const company = (sourceKey: string, code: string): LegacyUserDecision => ({
  sourceKey, name: "Pessoa sintética", normalizedEmail: sourceKey + "@example.invalid",
  status: "awaiting_invitation", reason: "legacy_user_eligible", nextAction: "invite",
  isAuthority: false, lastActivityAt: null, activitySourceRef: null, cutoffAt: null,
  organizationMappingVersion: "1", legacyProfileKey: "P1", permissionMappingVersion: "1",
  permissionMappingIssue: null, withheldCapabilities: [], mappedRoleKeys: ["legacy_consultation"],
  mappedPermissionKeys: [], historicalPayload: { us_cod: code },
});

const authority: LegacyUserDecision = {
  ...company("41", "mesma-ficha"), isAuthority: true,
  status: "authority_review", reason: "authority_requires_individual_review",
};
const sibling = company("42", "mesma-ficha");
const linked = company("43", "outra-ficha");
const noPermission: LegacyUserDecision = {
  ...company("44", "sem-perfil"), mappedRoleKeys: [],
  status: "permission_pending", reason: "permission_mapping_unresolved",
};
const collision = { ...company("45", "colisao"), normalizedEmail: "repetido@example.invalid" };
const access = { yardIds: [yard], assertLease: async () => {} };
const load = (repo: PrismaLegacyUserReconciliationRepository, decision: LegacyUserDecision) =>
  repo.persist(tenant, { importBatchId: batch, businessTimeZone: "UTC", decision }, access);

const preview = (repo: PrismaLegacyUserReconciliationRepository, decisions: readonly LegacyUserDecision[], batchId?: string) =>
  repo.previewCutoverUsers(tenant, decisions.map((decision) => ({ decision, yardIds: access.yardIds, businessTimeZone: "UTC" })), batchId);

test("T-19: a prévia e a carga concordam linha a linha, inclusive entre origens da mesma ficha", async () => {
  const { repo, counts } = fixture();
  const decisions = [authority, sibling, linked, noPermission, collision];
  const projected = await preview(repo, decisions, batch);
  assert.deepEqual(counts(), [0, 0]);
  const loaded = [];
  for (const decision of decisions) loaded.push(await load(repo, decision));
  assert.deepEqual(loaded.map(({ kind, reason }) => [kind, reason]), [
    ["held", "authority_requires_individual_review"],
    ["held", "authority_requires_individual_review"],
    ["entered", "legacy_user_linked"],
    ["held", "permission_mapping_unresolved"],
    ["held", "email_conflicts_with_current_user"],
  ]);
  assert.deepEqual(projected, loaded);
});

test("T-19: a prévia verifica o mesmo recibo que a carga, antes de uma revisão", async () => {
  const { repo, counts } = fixture();
  const authorityOutcome = await load(repo, authority);
  const linkedOutcome = await load(repo, linked);
  const before = counts();
  assert.deepEqual(await preview(repo, [authority, linked], batch), [authorityOutcome, linkedOutcome]);
  const changed = { ...authority, name: "Outra ficha" };
  await assert.rejects(preview(repo, [changed], batch), { message: "legacy_user_cutover_replay_divergence" });
  assert.deepEqual(counts(), before);
  await assert.rejects(load(repo, changed), { message: "legacy_user_cutover_replay_divergence" });
  const pending = { ...noPermission, sourceKey: linked.sourceKey };
  await assert.rejects(preview(repo, [pending], batch), { message: "legacy_user_cutover_replay_divergence" });
  await assert.rejects(load(repo, pending), { message: "legacy_user_cutover_replay_divergence" });
});

test("T-19: a prévia e a carga recusam a repetição não verificável", async () => {
  const { repo, counts, priorHolds } = fixture();
  priorHolds.add(legacyIssueKeyRef("patio_legacy", "usuarios", noPermission.sourceKey));
  await assert.rejects(preview(repo, [noPermission], batch), { message: "legacy_user_cutover_replay_unverifiable" });
  assert.deepEqual(counts(), [0, 0]);
  await assert.rejects(load(repo, noPermission), { message: "legacy_user_cutover_replay_unverifiable" });
});
