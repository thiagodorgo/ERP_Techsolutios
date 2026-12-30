import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { completeLegacyYardInTransaction } from "../src/modules/legacy-import/legacy-import-yard-completion-prisma.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const sourceSystem = "legado-teste";
const sourceTable = "patios";
const scope = { organizationWide: true };
const issueCode = "hold_missing_criteria";
const attempt = "legacy_import.issue.complete_after_decision";

function connect() {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "T-17 exige PostgreSQL");
  return createPrismaClient(url);
}

async function setup(client: PrismaClient, keys: readonly string[]) {
  const tenant = await client.tenant.create({
    data: { name: "Virada de pátios", slug: `virada-patios-${randomUUID()}` },
  });
  const tenantId = tenant.id;
  return withTenantRls(client, tenantId, async (tx) => {
    const where = { tenant_id: tenantId };
    const operator = await tx.user.create({
      data: { ...where, name: "Operador", email: `${randomUUID()}@example.test` },
    });
    const reviewer = await tx.user.create({
      data: { ...where, name: "Revisor", email: `${randomUUID()}@example.test` },
    });
    const actor: AuthenticatedActor = {
      tenantId,
      userId: operator.id,
      roles: ["tenant_admin"],
      permissions: ["legacy_import:run", "legacy_import:hold_resolve", "yard:create"],
      explicitPermissions: false,
    };
    const createBatch = () => tx.legacyImportBatch.create({
      data: {
        ...where, source_snapshot: randomUUID(), extractor_version: "1", transformer_version: "1",
        dictionary_version: "1", scope: "archive",
      },
    });
    const waitBatch = await createBatch();
    const otherBatch = await createBatch();
    const holds = [];
    for (const key of keys) {
      await tx.historicalRecord.create({
        data: {
          ...where, import_batch_id: waitBatch.id, source_system: sourceSystem, source_table: sourceTable,
          source_key: key, record_class: "historical", period_state: "open", payload_schema_version: "patios@1",
          payload: { pa_id: key, pa_descricao: "Pátio do acervo", pa_endereco: null, pa_apagado: "S" },
        },
      });
      holds.push(await tx.legacyImportIssue.create({
        data: {
          ...where, import_batch_id: waitBatch.id, source_table: sourceTable,
          source_key_ref: legacyIssueKeyRef(sourceSystem, sourceTable, key),
          issue_code: issueCode, severity: "review", reason: "Falta o campo address.",
        },
      }));
    }
    return { actor, reviewer, otherBatch, holds, where };
  });
}

async function putMap(tx: Prisma.TransactionClient, tenantId: string, batchId: string, key: string, targetId: string) {
  await tx.legacyRecordMap.create({
    data: {
      tenant_id: tenantId, import_batch_id: batchId, source_system: sourceSystem, source_table: sourceTable,
      source_key: key, source_key_normalized: key, target_model: "Yard", target_id: targetId, relation_type: "1:1",
    },
  });
}

test("T-17-db: decisão anterior sem mapa conserva a decisão e confirma só o histórico", async () => {
  const client = connect();
  try {
    const { actor, reviewer, holds: [hold], where } = await setup(client, ["007"]);
    const repository = new PrismaLegacyImportIssueRepository(client);
    const before = await repository.resolveIssue(actor.tenantId, hold!.id, {
      state: "accepted", actorUserId: reviewer.id, resolutionNote: "Decisão do revisor",
      canReconcilePayouts: false,
    });
    let creations = 0;
    const result = await withTenantRls(client, actor.tenantId, (tx) =>
      completeLegacyYardInTransaction(tx, { actor, scope, issueId: before.id }, async () => { creations++; }),
    );
    assert.deepEqual(result, { kind: "already_decided", yardId: null });
    assert.equal(creations, 0);
    await withTenantRls(client, actor.tenantId, async (tx) => {
      assert.deepEqual(await tx.legacyImportIssue.findFirst({ where: { ...where, id: before.id } }), before);
      assert.deepEqual(await tx.auditLog.findMany({
        where: { ...where, entity_id: before.id, action: attempt },
        select: { tenant_id: true, actor_user_id: true, entity: true, metadata: true },
      }), [{
        ...where, actor_user_id: actor.userId, entity: "legacy_import_issue",
        metadata: { issue_code: issueCode, state: "accepted" },
      }]);
      assert.equal(await tx.yard.count({ where }), 0);
      assert.equal(await tx.legacyRecordMap.count({ where }), 0);
    });
  } finally {
    await client.$disconnect();
  }
});

test("T-17-db: completa uma vez e repete com o mesmo pátio, inclusive mapa de outro lote", async () => {
  const client = connect();
  try {
    const { actor, otherBatch, holds: [hold], where } = await setup(client, ["007"]);
    let creations = 0;
    const input = { actor, scope, issueId: hold!.id };
    const first = await withTenantRls(client, actor.tenantId, (tx) =>
      completeLegacyYardInTransaction(tx, input, async (writer, origin) => {
        creations++;
        const original = await writer.historicalRecord.findFirstOrThrow({
          where: { tenant_id: origin.tenantId, import_batch_id: origin.importBatchId, source_table: sourceTable },
        });
        assert.equal(legacyIssueKeyRef(original.source_system, original.source_table, original.source_key), origin.sourceKeyRef);
        const yard = await writer.yard.create({
          data: { ...where, branch_id: await insertFilialSql(writer, origin.tenantId), name: "Pátio do acervo", address: "Rua do Teste, 7", active: false },
        });
        await putMap(writer, origin.tenantId, otherBatch.id, original.source_key, yard.id);
      }),
    );
    assert.equal(first.kind, "completed");
    assert.ok(first.yardId);
    const readIssue = (tx: Prisma.TransactionClient) =>
      tx.legacyImportIssue.findFirstOrThrow({ where: { ...where, id: input.issueId } });
    const decided = await withTenantRls(client, actor.tenantId, readIssue);
    assert.equal(decided.state, "resolved");
    assert.equal(decided.resolved_by, actor.userId);
    assert.ok(decided.resolution_note);
    assert.ok(decided.resolved_at);
    const repeat = await withTenantRls(client, actor.tenantId, (tx) =>
      completeLegacyYardInTransaction(tx, input, async () => { creations++; }),
    );
    assert.deepEqual(repeat, { kind: "already_decided", yardId: first.yardId });
    assert.equal(creations, 1);
    await withTenantRls(client, actor.tenantId, async (tx) => {
      assert.deepEqual(await readIssue(tx), decided);
      assert.deepEqual(await tx.yard.findMany({ where, select: { id: true, active: true } }), [
        { id: first.yardId, active: false },
      ]);
      assert.equal(await tx.legacyRecordMap.count({ where }), 1);
      assert.equal(await tx.auditLog.count({ where: { ...where, entity_id: input.issueId, action: attempt } }), 1);
      assert.equal(await tx.auditLog.count({
        where: { ...where, entity_id: input.issueId, action: "legacy_import.issue.decided" },
      }), 1);
    });
  } finally {
    await client.$disconnect();
  }
});

test("T-17-db: rejeição da auditoria reverte pátio, mapa e decisão na transação do chamador", async () => {
  const client = connect();
  try {
    const { actor, holds: [hold], where } = await setup(client, ["007"]);
    let yardId: string | undefined;
    const failing = client.$extends({
      query: {
        auditLog: {
          create({ args, query }) {
            // Só esta gravação recebe um ator inexistente, para o banco recusar pela FK.
            return query({
              ...args,
              data: {
                tenant_id: actor.tenantId, actor_user_id: randomUUID(),
                action: args.data.action, entity: args.data.entity, entity_id: args.data.entity_id,
              },
            });
          },
        },
      },
    });
    await assert.rejects(failing.$transaction(async (tx) => {
      await setTenantRlsContext(tx, actor.tenantId);
      return completeLegacyYardInTransaction(tx, { actor, scope, issueId: hold!.id }, async (writer, origin) => {
        const yard = await writer.yard.create({
          data: { ...where, branch_id: await insertFilialSql(writer, origin.tenantId), name: "Pátio do acervo", address: "Rua do Teste, 7", active: false },
        });
        yardId = yard.id;
        await putMap(writer, origin.tenantId, origin.importBatchId, "007", yard.id);
      });
    }), { code: "P2003" });
    assert.ok(yardId);
    await withTenantRls(client, actor.tenantId, async (tx) => {
      assert.deepEqual(await tx.legacyImportIssue.findFirst({ where: { ...where, id: hold!.id } }), hold);
      assert.equal(await tx.yard.count({ where }), 0);
      assert.equal(await tx.legacyRecordMap.count({ where }), 0);
      assert.equal(await tx.auditLog.count({ where: { ...where, entity_id: hold!.id } }), 0);
      assert.equal(await tx.historicalRecord.count({ where }), 1);
    });
  } finally {
    await client.$disconnect();
  }
});
