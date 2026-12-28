import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import type { InclusionExecutionInput } from "../src/modules/legacy-archive/legacy-archive-promotion.repository.js";
import { PROMOTION_LINK_RELATION } from "../src/modules/legacy-archive/legacy-archive-promotion.types.js";

if (!process.env.DATABASE_URL) {
  test("F6 inclusão em recepção exige Postgres migrado", { skip: "Executado no backend-postgres." });
} else {
  const { prisma } = await import("../src/database/prisma.js");
  const { PrismaLegacyArchivePromotionRepository } = await import("../src/modules/legacy-archive/legacy-archive-promotion.repository.js");
  const repository = new PrismaLegacyArchivePromotionRepository(prisma);
  after(() => prisma.$disconnect());

  test("F6 primeiro ato grava recepção, datas da origem, vínculo, mapa, restrição, evento e baixa", async () => {
    await withFixture(prisma, async ({ tenantId, input, where }) => {
      const startedAt = Date.now();
      const first = await repository.executeInclusion(tenantId, input);
      assert.equal(first.reused, false);

      const excluded = await repository.executeInclusion(tenantId, inputForSecondRecord(input, {
        historicalRecordId: input.fixtureExcludedRecordId, sourceKey: "24", plate: "DEF1A23",
      }));
      assert.equal(excluded.reused, false);
      await withTenantRls(prisma, tenantId, async (tx) => {
        const waitingProcess = await tx.impoundProcess.findFirstOrThrow({ where: { ...where, id: first.processId } });
        const excludedProcess = await tx.impoundProcess.findFirstOrThrow({ where: { ...where, id: excluded.processId } });
        const declared = "2020-04-12T03:00:00.000Z";
        assert.equal(waitingProcess.status, "RECEPTION");
        assert.equal(excludedProcess.status, "RECEPTION");
        assert.equal(waitingProcess.entered_at?.toISOString(), declared);
        assert.equal(waitingProcess.declared_entered_at?.toISOString(), declared);
        assert.equal(excludedProcess.entered_at?.toISOString(), input.approval.decidedAt.toISOString());
        assert.equal(excludedProcess.declared_entered_at?.toISOString(), declared);
        assert.equal(waitingProcess.removal_document_number, "A-42");
        assert.equal(await tx.intakeInspection.count({ where }), 0);
        assert.equal(await tx.processCharge.count({ where }), 0);

        const link = await tx.historicalLink.findFirstOrThrow({
          where: { ...where, historical_record_id: input.historicalRecordId },
        });
        assert.equal(link.relation, PROMOTION_LINK_RELATION);
        assert.equal(link.target_entity_id, first.processId);
        const map = await tx.legacyRecordMap.findFirstOrThrow({ where: { ...where, target_id: first.processId } });
        assert.equal(map.target_model, "ImpoundProcess");
        assert.equal(map.source_system, "patio_legacy");
        assert.equal(map.source_key, "42");
        assert.equal(map.import_batch_id, link.import_batch_id);
        const restrictions = await tx.processLegalRestriction.findMany({ where });
        assert.deepEqual(restrictions.map(({ process_id, type, origin }) => [process_id, type, origin]),
          [[first.processId, "RENAJUD", "MANUAL"]]);
        const event = await tx.custodyEvent.findFirstOrThrow({ where: { ...where, process_id: first.processId } });
        assert.equal(event.type, "STATUS_CHANGE");
        assert.deepEqual(event.payload, { from: null, to: "RECEPTION", reason: "legacy_inclusion" });
        assert.ok(event.occurred_at.getTime() >= startedAt && event.occurred_at.getTime() <= Date.now());
        assert.equal(waitingProcess.custody_seq_head, 1);
        assert.equal(waitingProcess.custody_hash_head, event.hash);
        const audit = await tx.auditLog.findFirstOrThrow({
          where: { ...where, action: "legacy_archive.inclusion.completed", entity_id: input.approval.id },
        });
        assert.equal(audit.actor_user_id, input.approval.requesterUserId);
        const issue = await tx.legacyImportIssue.findFirstOrThrow({ where: { ...where, id: input.pendingIssueId } });
        assert.equal(issue.state, "promoted");
        assert.equal(issue.resolved_by, input.approval.requesterUserId);
        assert.ok(issue.resolved_at);
      });
    });
  });

  test("F6 replay do mesmo ato devolve o resultado registrado e outro ato recebe 409", async () => {
    await withFixture(prisma, async ({ tenantId, input, snapshot }) => {
      const first = await repository.executeInclusion(tenantId, input);
      const saved = await snapshot();
      assert.deepEqual(await repository.executeInclusion(tenantId, input), { processId: first.processId, reused: true });
      await assert.rejects(
        repository.executeInclusion(tenantId, { ...input, approval: { ...input.approval, id: randomUUID() } }),
        { statusCode: 409, reason: "promotion_already_executed" },
      );
      await assert.rejects(
        repository.executeInclusion(tenantId, { ...input, request: { ...input.request, entryDate: "2020-04-13" } }),
        { statusCode: 409, reason: "promotion_already_executed" },
      );
      assert.deepEqual(await snapshot(), saved);
    });
  });

  test("F6 identidade aberta retorna 409 e o identificador só aparece dentro do alcance", async () => {
    await withFixture(prisma, async ({ tenantId, input, snapshot }) => {
      const first = await repository.executeInclusion(tenantId, input);
      const other = inputForSecondRecord(input, {
        historicalRecordId: input.fixtureExcludedRecordId, sourceKey: "24", plate: "ABC1D23",
      });
      const saved = await snapshot();
      await assert.rejects(repository.executeInclusion(tenantId, other), {
        reason: "open_process_same_identity", statusCode: 409, processId: first.processId,
      });
      await assert.rejects(repository.executeInclusion(tenantId, {
        ...other,
        request: { ...other.request, target: { ...other.request.target, yardId: input.fixtureOtherYardId } },
        actorScope: { ...other.actorScope, organizationWide: false, yardIds: new Set([input.fixtureOtherYardId]) },
      }), { reason: "open_process_same_identity", statusCode: 409, processId: undefined });
      assert.deepEqual(await snapshot(), saved);
    });
  });

  test("F6 falha na baixa da pendência reverte todas as gravações da inclusão", async () => {
    await withFixture(prisma, async ({ tenantId, input, snapshot }) => {
      const before = await snapshot();
      await assert.rejects(repository.executeInclusion(tenantId, { ...input, pendingIssueId: randomUUID() }), {
        reason: "inclusion_pending_issue_changed",
      });
      assert.deepEqual(await snapshot(), before);
      assert.equal((await repository.executeInclusion(tenantId, input)).reused, false);
    });
  });
}

type FixtureInput = InclusionExecutionInput & {
  readonly fixtureExcludedRecordId: string;
  readonly fixtureOtherYardId: string;
};

function inputForSecondRecord(
  input: InclusionExecutionInput,
  { historicalRecordId, sourceKey, plate }: { historicalRecordId: string; sourceKey: string; plate: string },
): InclusionExecutionInput {
  return {
    ...input,
    historicalRecordId,
    approval: { ...input.approval, id: randomUUID() },
    decision: { kind: "excluded", tenantId: input.decision.tenantId, sourceKey, statusCode: "5", originalPreserved: true },
    request: { ...input.request, target: { ...input.request.target, vehiclePlate: plate } },
    pendingIssueId: undefined,
  };
}

async function seedFixture(db: PrismaClient, tenantId: string) {
  return withTenantRls(db, tenantId, async (tx): Promise<FixtureInput> => {
    await tx.tenant.create({ data: { id: tenantId, slug: tenantId, name: "Inclusão sintética" } });
    const where = { tenant_id: tenantId };
    const createUser = (role: string) => tx.user.create({
      data: { ...where, name: role, email: `${role}-${tenantId}@example.invalid` },
    });
    const requester = await createUser("solicitante");
    const approver = await createUser("aprovador");
    const branch = await tx.branch.create({ data: { ...where, code: "F6", name: "Filial sintética" } });
    const createYard = (name: string) => tx.yard.create({
      data: { ...where, branch_id: branch.id, name, address: "Endereço sintético", timezone: "America/Sao_Paulo" },
    });
    const yard = await createYard("Pátio de destino");
    const otherYard = await createYard("Outro pátio");
    const profile = await tx.jurisdictionProfile.create({
      data: { ...where, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT", release_requirements: [] },
    });
    const batch = await tx.legacyImportBatch.create({
      data: { ...where, source_snapshot: "f6", extractor_version: "v1", transformer_version: "v1", dictionary_version: "v1", scope: "archive" },
    });
    const origin = { ...where, source_system: "patio_legacy", import_batch_id: batch.id, branch_id: branch.id };
    const archiveVehicle = (sourceKey: string, deletionMark: string) => tx.historicalRecord.create({
      data: {
        ...origin, source_table: "veiculos", source_key: sourceKey, record_class: "historical",
        period_state: "undetermined", payload_schema_version: "veiculos@2", payload: { ve_apagado: deletionMark, ve_status: "5" },
      },
    });
    const waiting = await archiveVehicle("42", "N");
    const excluded = await archiveVehicle("24", "S");
    await tx.historicalRecord.createMany({ data: [
      {
        ...origin, source_table: "veiculos_adicional", source_key: "9042", record_class: "historical",
        period_state: "undetermined", payload_schema_version: "veiculos_adicional@1",
        payload: { vea_id_veic: 42, vea_tem_renajud: "S" },
      },
      {
        ...origin, source_table: "veiculos_adicional", source_key: "24", record_class: "historical",
        period_state: "undetermined", payload_schema_version: "veiculos_adicional@1",
        payload: { vea_id_veic: "42", vea_bloqueio: "1" },
      },
    ] });
    const pending = await tx.legacyImportIssue.create({
      data: {
        ...where, import_batch_id: batch.id, source_table: "veiculos",
        source_key_ref: legacyIssueKeyRef(origin.source_system, "veiculos", waiting.source_key),
        issue_code: "AMBIGUOUS_OPEN_STATE", severity: "review", reason: "saida_registrada_com_situacao_aberta",
      },
    });
    return {
      historicalRecordId: waiting.id,
      approval: { id: randomUUID(), requesterUserId: requester.id, approverUserId: approver.id, decidedAt: new Date(Date.now() - 60 * 60 * 1000) },
      pendingIssueId: pending.id,
      decision: {
        kind: "hold", tenantId, sourceKey: waiting.source_key, statusCode: "5", recordClass: "historical",
        reason: "saida_registrada_com_situacao_aberta", issueCode: "AMBIGUOUS_OPEN_STATE", originalPreserved: true,
      },
      projectionContext: {
        statusMap: new Map(), yardMap: new Map(), branchMap: new Map(), testYardKeys: new Set(),
        profileByYardMap: new Map(), originAuthorityMap: new Map(), excludedSignals: new Map(), cutoverDate: "2024-01-01",
      },
      request: {
        mode: "include_in_yard", motivo: "Conferência sintética", entryDate: "2020-04-12",
        target: {
          yardId: yard.id, profileId: profile.id, vehiclePlate: "ABC1D23",
          originAuthority: "Órgão sintético", vehicleUnidentified: false, removalDocumentNumber: "A-42",
        },
      },
      actorScope: {
        organizationWide: true, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set(),
      },
      fixtureExcludedRecordId: excluded.id, fixtureOtherYardId: otherYard.id,
    };
  });
}

async function withFixture(db: PrismaClient, run: (fixture: {
  tenantId: string;
  input: FixtureInput;
  where: { tenant_id: string };
  snapshot: () => Promise<unknown>;
}) => Promise<void>) {
  const tenantId = randomUUID();
  const where = { tenant_id: tenantId };
  const input = await seedFixture(db, tenantId);
  try {
    const snapshot = () => withTenantRls(db, tenantId, async (tx) => ({
      processes: await tx.impoundProcess.count({ where }),
      maps: await tx.legacyRecordMap.count({ where }),
      links: await tx.historicalLink.count({ where }),
      restrictions: await tx.processLegalRestriction.count({ where }),
      events: await tx.custodyEvent.count({ where }),
      audits: await tx.auditLog.count({ where }),
      issues: await tx.legacyImportIssue.findMany({ where, orderBy: { id: "asc" } }),
    }));
    await run({ tenantId, input, where, snapshot });
  } finally {
    await withTenantRls(db, tenantId, async (tx) => {
      // Apenas o descarte da fixture do CI pode remover eventos da cadeia append-only.
      await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
      await tx.auditLog.deleteMany({ where });
      await tx.custodyEvent.deleteMany({ where });
      await tx.processLegalRestriction.deleteMany({ where });
      await tx.historicalLink.deleteMany({ where });
      await tx.legacyRecordMap.deleteMany({ where });
      await tx.impoundProcess.deleteMany({ where });
      await tx.legacyImportIssue.deleteMany({ where });
      await tx.historicalRecord.deleteMany({ where });
      await tx.legacyImportBatch.deleteMany({ where });
      await tx.jurisdictionProfile.deleteMany({ where });
      await tx.yard.deleteMany({ where });
      await tx.user.deleteMany({ where });
      await tx.branch.deleteMany({ where });
      await tx.tenant.delete({ where: { id: tenantId } });
    });
  }
}
