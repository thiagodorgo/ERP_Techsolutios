// B-LEG-M06-08 08g — regularização de venda importada (desfazer/encerrar) — Postgres 16, pela porta de produção.
// T-08G-01..05 do plano plano-B-LEG-M06-08-08g-2812.md. Nenhum lançamento financeiro; pedido/aprovação por
// administradores distintos; self-approval → 409; desfazer volta a ACTIVE_CUSTODY sem apagar a venda; encerrar só
// para já retirado (ProcessExit). Dados sintéticos, instantes fixos, sem relógio, sem skip.

import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LegacySaleRegularizationService } from "../src/modules/impound/legacy-sale-regularization.service.js";

const db = createPrismaClient();
const createdTenants: string[] = [];

type Seeded = {
  readonly tenantId: string;
  readonly approverId: string;
  readonly requesterId: string;
  readonly processId: string;
  readonly attemptId: string;
};

async function seedLegacySale(tag: string, withExit: boolean): Promise<Seeded> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenantId = (await db.tenant.create({ data: { name: `Regulariza ${tag} ${suffix}`, slug: `regul-${tag}-${suffix}` } })).id;
  createdTenants.push(tenantId);

  const [approver, requester] = await withTenantRls(db, tenantId, (tx) =>
    Promise.all([
      tx.user.create({ data: { tenant_id: tenantId, name: `Aprovador ${tag}`, email: `aprov-${tag}-${suffix}@example.test` } }),
      tx.user.create({ data: { tenant_id: tenantId, name: `Pedido ${tag}`, email: `pedido-${tag}-${suffix}@example.test` } }),
    ]),
  );

  const { processId, attemptId } = await withTenantRls(db, tenantId, async (tx) => {
    const service = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: `Diaria ${tag} ${suffix}` } });
    const profile = await tx.jurisdictionProfile.create({
      data: {
        tenant_id: tenantId,
        name: `Perfil ${tag} ${suffix}`,
        scope: "PUBLIC_AGREEMENT",
        daily_model: "ROLLING_24H",
        daily_cap: "SIX_MONTHS",
        daily_service_catalog_id: service.id,
      },
    });
    const process = await tx.impoundProcess.create({
      data: {
        tenant_id: tenantId,
        profile_id: profile.id,
        origin_authority: "Autoridade sintética",
        vehicle_unidentified: true,
        unidentified_reason: "Em identificação",
        status: "AUCTION_CLOSED",
        frozen_at: new Date("2025-03-01T00:00:00.000Z"),
        entered_at: new Date("2025-01-01T00:00:00.000Z"),
        custody_seq_head: 0,
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS",
        regime_daily_service_catalog_id: service.id,
        regime_release_requirements: [],
      },
    });
    const attempt = await tx.auctionAttempt.create({
      data: {
        tenant_id: tenantId,
        process_id: process.id,
        round_number: 1,
        outcome: "SOLD",
        origin: "LEGACY_IMPORT",
        sold_amount: "100.00",
        recorded_by: approver.id,
      },
    });
    if (withExit) {
      await tx.processExit.create({
        data: {
          tenant_id: tenantId,
          process_id: process.id,
          kind: "OTHER",
          destination_type: "OTHER",
          destination_label: "Destino sintético",
          exit_at: new Date("2025-04-01T00:00:00.000Z"),
          recorded_at: new Date("2025-04-01T00:00:00.000Z"),
        },
      });
    }
    return { processId: process.id, attemptId: attempt.id };
  });

  return { tenantId, approverId: approver.id, requesterId: requester.id, processId, attemptId };
}

function admin(tenantId: string, userId: string) {
  return { tenantId, userId, roles: ["tenant_admin"] };
}

async function financialRows(tenantId: string): Promise<{ charges: number; settlements: number; suspensions: number }> {
  return withTenantRls(db, tenantId, async (tx) => ({
    charges: await tx.processCharge.count({ where: { tenant_id: tenantId } }),
    settlements: await tx.settlement.count({ where: { tenant_id: tenantId } }),
    suspensions: await tx.impoundDailySuspension.count({ where: { tenant_id: tenantId } }),
  }));
}

test("T-08G-01: desfazer volta a ACTIVE_CUSTODY, não apaga a venda e não lança dinheiro", async () => {
  const s = await seedLegacySale("undo", false);
  const service = new LegacySaleRegularizationService(() => new Date("2025-05-01T00:00:00.000Z"));
  const before = await financialRows(s.tenantId);

  const result = await service.regularize(db, admin(s.tenantId, s.approverId), s.processId, {
    action: "undo",
    requested_by_user_id: s.requesterId,
    reason: "Veículo voltou ao pátio",
  });

  assert.equal(result.toStatus, "ACTIVE_CUSTODY");
  await withTenantRls(db, s.tenantId, async (tx) => {
    const process = await tx.impoundProcess.findUniqueOrThrow({ where: { tenant_id: s.tenantId, id: s.processId } });
    assert.equal(process.status, "ACTIVE_CUSTODY");
    assert.equal(process.frozen_at?.toISOString(), "2025-03-01T00:00:00.000Z", "congelamento da diária permanece até a conferência");
    const attempt = await tx.auctionAttempt.findUniqueOrThrow({ where: { tenant_id: s.tenantId, id: s.attemptId } });
    assert.equal(attempt.outcome, "SOLD", "a venda importada NÃO é apagada");
    const event = await tx.custodyEvent.findFirstOrThrow({ where: { tenant_id: s.tenantId, process_id: s.processId, type: "STATUS_CHANGE" } });
    assert.equal((event.payload as { reason?: string }).reason, "legacy_sale_undone");
  });
  const after = await financialRows(s.tenantId);
  assert.deepEqual(after, before, "zero lançamento financeiro");
});

test("T-08G-02: encerrar (já retirado) vai a CLOSED e não lança dinheiro", async () => {
  const s = await seedLegacySale("close", true);
  const service = new LegacySaleRegularizationService(() => new Date("2025-05-01T00:00:00.000Z"));
  const before = await financialRows(s.tenantId);

  const result = await service.regularize(db, admin(s.tenantId, s.approverId), s.processId, {
    action: "close",
    requested_by_user_id: s.requesterId,
    reason: "Retirado no sistema antigo",
    document_reference: "DOC-1",
  });

  assert.equal(result.toStatus, "CLOSED");
  await withTenantRls(db, s.tenantId, async (tx) => {
    const process = await tx.impoundProcess.findUniqueOrThrow({ where: { tenant_id: s.tenantId, id: s.processId } });
    assert.equal(process.status, "CLOSED");
    const event = await tx.custodyEvent.findFirstOrThrow({ where: { tenant_id: s.tenantId, process_id: s.processId, type: "STATUS_CHANGE" } });
    assert.equal((event.payload as { reason?: string }).reason, "legacy_sale_closed");
  });
  const after = await financialRows(s.tenantId);
  assert.deepEqual(after, before, "zero lançamento financeiro");
});

test("T-08G-03: pedido e aprovação ficam na auditoria com actor_user_id de cada um", async () => {
  const s = await seedLegacySale("audit", false);
  const service = new LegacySaleRegularizationService(() => new Date("2025-05-01T00:00:00.000Z"));
  await service.regularize(db, admin(s.tenantId, s.approverId), s.processId, {
    action: "undo",
    requested_by_user_id: s.requesterId,
    reason: "Motivo de auditoria",
  });

  await withTenantRls(db, s.tenantId, async (tx) => {
    const rows = await tx.auditLog.findMany({
      where: { tenant_id: s.tenantId, entity: "impound_process", entity_id: s.processId },
      orderBy: { created_at: "asc" },
    });
    const requested = rows.find((r) => r.action === "impound.legacy_sale_regularization.requested");
    const approved = rows.find((r) => r.action === "impound.legacy_sale_regularization.approved");
    assert.ok(requested, "pedido auditado");
    assert.ok(approved, "aprovação auditada");
    assert.equal(requested!.actor_user_id, s.requesterId);
    assert.equal(approved!.actor_user_id, s.approverId);
  });
});

test("T-08G-04: auto-aprovação é recusada com 409 e zero escrita", async () => {
  const s = await seedLegacySale("self", false);
  const service = new LegacySaleRegularizationService(() => new Date("2025-05-01T00:00:00.000Z"));

  await assert.rejects(
    () => service.regularize(db, admin(s.tenantId, s.approverId), s.processId, {
      action: "undo",
      requested_by_user_id: s.approverId,
      reason: "Pedido e aprovação pela mesma pessoa",
    }),
    (error: unknown) => {
      const e = error as { reason?: string; statusCode?: number };
      return e.reason === "self_approval_forbidden" && e.statusCode === 409;
    },
  );

  await withTenantRls(db, s.tenantId, async (tx) => {
    const process = await tx.impoundProcess.findUniqueOrThrow({ where: { tenant_id: s.tenantId, id: s.processId } });
    assert.equal(process.status, "AUCTION_CLOSED", "nada mudou após a auto-aprovação recusada");
    const events = await tx.custodyEvent.count({ where: { tenant_id: s.tenantId, process_id: s.processId } });
    assert.equal(events, 0, "nenhum evento de custódia na recusa");
  });
});

test("T-08G-05: desfazer exige ainda no pátio; encerrar exige já retirado", async () => {
  const notRetired = await seedLegacySale("notretired", false);
  const retired = await seedLegacySale("retired", true);
  const service = new LegacySaleRegularizationService(() => new Date("2025-05-01T00:00:00.000Z"));

  await assert.rejects(
    () => service.regularize(db, admin(notRetired.tenantId, notRetired.approverId), notRetired.processId, {
      action: "close",
      requested_by_user_id: notRetired.requesterId,
      reason: "Tentativa de encerrar sem saída física",
    }),
    (error: unknown) => (error as { reason?: string }).reason === "not_retired_requires_undo",
  );

  await assert.rejects(
    () => service.regularize(db, admin(retired.tenantId, retired.approverId), retired.processId, {
      action: "undo",
      requested_by_user_id: retired.requesterId,
      reason: "Tentativa de desfazer quem já saiu",
    }),
    (error: unknown) => (error as { reason?: string }).reason === "already_retired_requires_close",
  );
});

after(async () => {
  for (const tenantId of createdTenants) {
    try {
      // Limpeza em cascata pelo tenant (Restrict só em FKs de processo; apagar o tenant varre as linhas sintéticas).
      await db.tenant.deleteMany({ where: { id: tenantId } });
    } catch {
      // A permanência de uma organização sintética não derruba a suíte; o banco é descartável no CI.
    }
  }
  await db.$disconnect();
});