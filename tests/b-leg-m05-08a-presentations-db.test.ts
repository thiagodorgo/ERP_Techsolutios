import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { toPresentationHistoryDto } from "../src/modules/impound/impound.presentation.dto.js";
import { PrismaPresentationRepository } from "../src/modules/impound/impound.presentation-prisma.repository.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

test("M05-08a T-A02/T-A04: o aviso histórico conta e a baixa não reabre custódia nem cria diária", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url);
  const client = createPrismaClient(url);
  const rollback = new Error("rollback fixture");
  try {
    await assert.rejects(client.$transaction(async tx => {
      const tenantId = randomUUID();
      const profile = randomUUID();
      const yard = randomUUID();
      const due = new Date("2026-12-01T15:00:00Z");
      await tx.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenantId}::uuid, 'Teste', ${tenantId})`;
      await tx.$executeRaw`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope)
        VALUES (${profile}::uuid, ${tenantId}::uuid, 'Teste', 'PUBLIC_AGREEMENT')`;
      const fixtureBranchId = await insertFilialSql(tx, tenantId);
      await tx.$executeRaw`INSERT INTO yards (id, tenant_id, name, address, branch_id)
        VALUES (${yard}::uuid, ${tenantId}::uuid, 'Teste', 'Teste', ${fixtureBranchId}::uuid)`;

      async function seed(index: number, options: { payload?: object; issued?: boolean; outside?: boolean; today?: boolean; versioned?: boolean } = {}) {
        const processId = randomUUID();
        const release = randomUUID();
        const id = randomUUID();
        const dueAt = options.today ? new Date("2026-12-02T03:00:00Z") : new Date(due.getTime() + index * 1000);
        const { payload } = options;
        const notice = options.issued ? randomUUID() : null;
        const key = payload ? id : null;
        const hash = payload ? "b".repeat(64) : null;
        await tx.$executeRaw`INSERT INTO impound_processes
          (id, tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, status, entered_at, vehicle_plate)
          VALUES (${processId}::uuid, ${tenantId}::uuid, ${profile}::uuid, ${options.outside ? null : yard}::uuid,
            'Teste', false, 'RELEASED_FOR_REPAIR', ${due}, 'TST0A01')`;
        await tx.$executeRaw`INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, repair_deadline)
          VALUES (${release}::uuid, ${tenantId}::uuid, ${processId}::uuid, 'FOR_REPAIR', 'AUTHORIZED', ${dueAt})`;
        if (notice) {
          await tx.$executeRaw`INSERT INTO process_notifications
            (id, tenant_id, process_id, kind, status, due_at, issued_at, channel, recipient_ref, issue_note)
            VALUES (${notice}::uuid, ${tenantId}::uuid, ${processId}::uuid, 'REPAIR_PRESENTATION_OVERDUE',
              'ISSUED', ${dueAt}, ${dueAt}, 'POSTAL', 'Teste', 'Teste')`;
        }
        if (payload) {
          await tx.$executeRaw`INSERT INTO historical_records (tenant_id, source_system, source_table, source_key,
            record_class, period_state, payload, payload_schema_version, integrity_sha256, content_ref)
            VALUES (${tenantId}::uuid, 'legacy-erp', 'veiculos_apresentar', ${key}, 'historical',
              'closed', ${JSON.stringify(payload)}::jsonb, 'veiculos_apresentar@1', ${hash}, ${id})`;
        }
        await tx.$executeRaw`INSERT INTO impound_presentations
          (id, tenant_id, process_id, release_id, due_at, notification_id, origin, legacy_source_key, legacy_payload_hash)
          VALUES (${id}::uuid, ${tenantId}::uuid, ${processId}::uuid, ${release}::uuid, ${dueAt}, ${notice}::uuid,
            ${payload ? "LEGACY_IMPORT" : "MANUAL"}, ${key}, ${hash})`;
        if (key) {
          const versionId = randomUUID();
          await tx.$executeRaw`INSERT INTO impound_presentation_versions
            (id, tenant_id, process_id, presentation_id, version, kind, snapshot, previous_due_at, due_at)
            VALUES (${versionId}::uuid, ${tenantId}::uuid, ${processId}::uuid, ${id}::uuid, 1, 'LEGACY_IMPORT',
              jsonb_build_object('origin', 'LEGACY_IMPORT', 'legacySourceKey', ${key}::text,
                'notified', true, 'originLabel', 'importado do sistema antigo'), ${dueAt}, ${dueAt})`;
          if (options.versioned) {
            await tx.$executeRaw`UPDATE impound_presentations SET legacy_notice_version_id = ${versionId}::uuid
              WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`;
          }
        }
        return { id, processId };
      }

      const legacy = await seed(0, { payload: { ve_status: " Notificado " }, versioned: true });
      const flag = await seed(1, { payload: { ve_notificado: "\tS " }, versioned: true });
      const issued = await seed(2, { issued: true });
      const pending = await seed(3);
      const unlinked = await seed(6, { payload: { ve_status: " Notificado " } });
      await seed(4, { outside: true });
      await seed(5, { today: true });
      const repo = new PrismaPresentationRepository(tx);
      const query = {
        tenantId, limit: 10, offset: 0, now: new Date("2026-12-02T15:00:00Z"),
        scope: {
          organizationWide: false, yardIds: new Set([yard]), authorityIds: new Set<string>(),
          branchIds: new Set<string>(), teamIds: new Set<string>(),
        },
      };
      const page = await repo.list({ ...query, limit: 1 });
      const missing = await repo.list({ ...query, overdue: true, notified: false });
      assert.equal(page.summary.overdueWithoutNotice, 2);
      assert.equal(missing.total, page.summary.overdueWithoutNotice);
      assert.deepEqual(missing.items.map(item => item.presentation.id), [pending.id, unlinked.id]);
      const notified = await repo.list({ ...query, notified: true });
      assert.deepEqual(notified.items.map(item => item.presentation.id), [legacy.id, flag.id, issued.id]);
      assert.deepEqual(notified.items.map(item => item.notification?.status), [undefined, undefined, "ISSUED"]);
      assert.ok(notified.items.every(item => item.state === "NOTIFIED" && item.overdue));
      const byState = await repo.list({ ...query, state: "NOTIFIED", limit: 1, offset: 1 });
      assert.equal(byState.total, 3);
      assert.equal(byState.items[0].presentation.id, flag.id);
      const history = await repo.history(tenantId, legacy.processId, legacy.id);
      assert.ok(history);
      assert.deepEqual(toPresentationHistoryDto(history).acts, [{
        kind: "NOTIFIED", occurredAt: null, actorId: null, reason: null, proofId: null,
        originLabel: "importado do sistema antigo",
      }]);
      const withoutVersion = await repo.history(tenantId, unlinked.processId, unlinked.id);
      assert.ok(withoutVersion);
      assert.deepEqual(toPresentationHistoryDto(withoutVersion).acts, []);

      const closedAt = query.now;
      const actorId = randomUUID();
      await tx.user.create({
        data: { id: actorId, tenant_id: tenantId, name: "Operador de teste", email: `${actorId}@example.invalid`, status: "active" },
      });
      const proof = await tx.attachment.create({
        data: {
          tenant_id: tenantId, entity_type: "impound_presentation", entity_id: legacy.id,
          file_url: "https://example.invalid/prova-erp", metadata: {},
        },
        select: { id: true },
      });
      const processScope = { tenant_id: tenantId, process_id: legacy.processId };
      const custodyAndCharges = async () => ({
        process: await tx.impoundProcess.findFirstOrThrow({
          where: { tenant_id: tenantId, id: legacy.processId },
          select: { status: true, yard_id: true, entered_at: true },
        }),
        // A saída física saiu de impound_processes.released_at para o ato imutável process_exits
        // (B-LEG-M01-01a); a custódia reaberta apareceria aqui como um ato novo.
        exits: await tx.processExit.findMany({ where: processScope, orderBy: { id: "asc" } }),
        releases: await tx.impoundRelease.findMany({ where: processScope, orderBy: { id: "asc" } }),
        charges: await tx.processCharge.findMany({ where: processScope, orderBy: { id: "asc" } }),
        spots: await tx.yardSpot.findMany({
          where: { tenant_id: tenantId, current_process_id: legacy.processId }, orderBy: { id: "asc" },
        }),
        ledgers: await tx.impoundPaymentLedger.findMany({
          where: { tenant_id: tenantId, intent: processScope }, orderBy: { id: "asc" },
        }),
      });
      const before = await custodyAndCharges();
      assert.equal(before.process.status, "RELEASED_FOR_REPAIR");
      const beforeEvents = await tx.custodyEvent.count({ where: processScope });
      await repo.complete({
        tenantId, processId: legacy.processId, presentationId: legacy.id, expectedVersion: 1,
        actorId, presentedAt: closedAt, reason: "Baixa comprovada no ERP", proofId: proof.id,
      });
      assert.deepEqual(await custodyAndCharges(), before, "a baixa altera apenas a obrigação e sua trilha");
      const events = await tx.custodyEvent.findMany({ where: processScope, orderBy: { seq: "asc" } });
      assert.equal(events.length, beforeEvents + 1);
      assert.equal(events.at(-1)?.type, "PRESENTATION");
      const closedPage = await repo.list({ ...query, state: "PRESENTED", notified: true, limit: 1 });
      assert.deepEqual([closedPage.total, closedPage.items[0]?.presentation.id], [1, legacy.id]);
      const closed = await repo.historyWithAuthors(tenantId, legacy.processId, legacy.id);
      assert.ok(closed);
      assert.deepEqual(toPresentationHistoryDto(closed).acts, [
        { kind: "NOTIFIED", occurredAt: null, actorId: null, reason: null, proofId: null, originLabel: "importado do sistema antigo" },
        { kind: "PRESENTED", occurredAt: closedAt.toISOString(), actorId, authorName: "Operador de teste", reason: "Baixa comprovada no ERP", proofId: proof.id },
      ]);
      const correctedAt = new Date("2026-12-03T15:00:00.000Z");
      const revisedDueAt = "2026-12-11T23:59:59.999-03:00";
      await repo.correct({
        tenantId, processId: flag.processId, presentationId: flag.id, expectedVersion: 1,
        actorId, occurredAt: correctedAt, reason: "Prazo confirmado no termo", patch: { dueAt: revisedDueAt },
      });
      const corrected = await repo.historyWithAuthors(tenantId, flag.processId, flag.id);
      assert.ok(corrected);
      const versions = toPresentationHistoryDto(corrected).versions;
      assert.deepEqual(versions.map(({ version, kind, authorName }) => ({ version, kind, authorName })), [
        { version: 1, kind: "LEGACY_IMPORT", authorName: undefined },
        { version: 2, kind: "CORRECTION", authorName: "Operador de teste" },
      ]);
      assert.equal(versions[1]?.snapshot.dueAt, revisedDueAt);
      throw rollback;
    }, { timeout: 15000 }), error => error === rollback);
  } finally {
    await client.$disconnect();
  }
});
