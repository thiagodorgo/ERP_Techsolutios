// B-LEG-M06-08 08g (conserto d16leofix) — regularização de venda importada (desfazer/encerrar) — Postgres 16,
// pela porta de produção. DOIS atos gravados pelo servidor: PEDIR (evento da custódia com actor_id de quem pede)
// e APROVAR (outro tenant_admin; self → 409; sem pedido/já usado/outra ação/outra organização → 404). Nenhum
// lançamento financeiro. Dados sintéticos, instantes fixos, sem relógio, sem skip. Roda no job backend-postgres.

import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LegacySaleRegularizationService } from "../src/modules/impound/legacy-sale-regularization.service.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "DATABASE_URL é obrigatória em backend-postgres");
const db = createPrismaClient(connectionString);
const createdTenants: string[] = [];

type Seeded = {
  readonly tenantId: string;
  readonly requesterId: string;
  readonly approverId: string;
  readonly otherApproverId: string;
  readonly processId: string;
  readonly attemptId: string;
};

async function seedLegacySale(tag: string, withExit: boolean): Promise<Seeded> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenantId = (await db.tenant.create({ data: { name: `Regulariza ${tag} ${suffix}`, slug: `regul-${tag}-${suffix}` } })).id;
  createdTenants.push(tenantId);

  const [requester, approver, otherApprover] = await withTenantRls(db, tenantId, (tx) =>
    Promise.all([
      tx.user.create({ data: { tenant_id: tenantId, name: `Pedido ${tag}`, email: `pedido-${tag}-${suffix}@example.test` } }),
      tx.user.create({ data: { tenant_id: tenantId, name: `Aprovador ${tag}`, email: `aprov-${tag}-${suffix}@example.test` } }),
      tx.user.create({ data: { tenant_id: tenantId, name: `Aprovador2 ${tag}`, email: `aprov2-${tag}-${suffix}@example.test` } }),
    ]),
  );

  const { processId, attemptId } = await withTenantRls(db, tenantId, async (tx) => {
    await tx.userAccessScope.createMany({
      data: [requester.id, approver.id, otherApprover.id].map((userId) => ({
        tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION",
        created_by: requester.id, updated_by: requester.id,
      })),
    });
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
        billing_entry_locked_at: new Date("2025-03-01T00:00:00.000Z"),
        billing_entered_at: new Date("2025-01-01T00:00:00.000Z"),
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
        recorded_by: requester.id,
      },
    });
    if (withExit) {
      await tx.processExit.create({
        data: {
          tenant_id: tenantId,
          process_id: process.id,
          kind: "OTHER_DESTINATION",
          destination_type: "OTHER",
          destination_label: "Destino sintético",
          exit_at: new Date("2025-04-01T00:00:00.000Z"),
          recorded_at: new Date("2025-04-01T00:00:00.000Z"),
        },
      });
    }
    return { processId: process.id, attemptId: attempt.id };
  });

  return {
    tenantId,
    requesterId: requester.id,
    approverId: approver.id,
    otherApproverId: otherApprover.id,
    processId,
    attemptId,
  };
}

function admin(tenantId: string, userId: string) {
  return { tenantId, userId, roles: ["tenant_admin"] };
}

function newService() {
  return new LegacySaleRegularizationService(() => new Date("2025-05-01T00:00:00.000Z"));
}

async function financialRows(tenantId: string): Promise<{ charges: number; settlements: number; suspensions: number }> {
  return withTenantRls(db, tenantId, async (tx) => ({
    charges: await tx.processCharge.count({ where: { tenant_id: tenantId } }),
    settlements: await tx.settlement.count({ where: { tenant_id: tenantId } }),
    suspensions: await tx.impoundDailySuspension.count({ where: { tenant_id: tenantId } }),
  }));
}

function reasonOf(error: unknown): string {
  return (error as { reason?: string }).reason ?? "";
}

function statusOf(error: unknown): number {
  return (error as { statusCode?: number }).statusCode ?? 0;
}

test("T-08G-01: desfazer (pedido+aprovação por pessoas distintas) volta a ACTIVE_CUSTODY, sem apagar a venda e sem dinheiro", async () => {
  const s = await seedLegacySale("undo", false);
  const service = newService();
  const before = await financialRows(s.tenantId);

  await service.request(db, admin(s.tenantId, s.requesterId), s.processId, { action: "undo", reason: "Veículo voltou ao pátio" });
  const result = await service.approve(db, admin(s.tenantId, s.approverId), s.processId, { action: "undo" });

  assert.equal(result.toStatus, "ACTIVE_CUSTODY");
  await withTenantRls(db, s.tenantId, async (tx) => {
    const process = await tx.impoundProcess.findUniqueOrThrow({ where: { tenant_id: s.tenantId, id: s.processId } });
    assert.equal(process.status, "ACTIVE_CUSTODY");
    assert.equal(process.frozen_at?.toISOString(), "2025-03-01T00:00:00.000Z", "congelamento da diária permanece até a conferência");
    assert.deepEqual([process.billing_entry_locked_at, process.billing_entered_at], [null, null], "a passagem reaberta não conserva a data presa da cobrança");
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
  const service = newService();
  const before = await financialRows(s.tenantId);

  await service.request(db, admin(s.tenantId, s.requesterId), s.processId, {
    action: "close",
    reason: "Retirado no sistema antigo",
    document_reference: "DOC-1",
  });
  const result = await service.approve(db, admin(s.tenantId, s.approverId), s.processId, { action: "close" });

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

test("T-08G-03: pedido e aprovação ficam na trilha com a identidade de cada ator gravada pelo servidor", async () => {
  const s = await seedLegacySale("audit", false);
  const service = newService();
  await service.request(db, admin(s.tenantId, s.requesterId), s.processId, { action: "undo", reason: "Motivo de auditoria" });
  await service.approve(db, admin(s.tenantId, s.approverId), s.processId, { action: "undo" });

  await withTenantRls(db, s.tenantId, async (tx) => {
    const requestedEvent = await tx.custodyEvent.findFirstOrThrow({
      where: { tenant_id: s.tenantId, process_id: s.processId, type: "LEGACY_SALE_REGULARIZATION_REQUESTED" },
    });
    assert.equal(requestedEvent.actor_id, s.requesterId, "o evento do pedido guarda QUEM pediu (ator autenticado)");
    const approvedEvent = await tx.custodyEvent.findFirstOrThrow({
      where: { tenant_id: s.tenantId, process_id: s.processId, type: "LEGACY_SALE_REGULARIZATION_APPROVED" },
    });
    assert.equal(approvedEvent.actor_id, s.approverId, "o evento da aprovação guarda QUEM aprovou");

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

test("T-08G-04: auto-aprovação é recusada com 409 self_approval_forbidden e nada é aplicado", async () => {
  const s = await seedLegacySale("self", false);
  const service = newService();
  await service.request(db, admin(s.tenantId, s.requesterId), s.processId, { action: "undo", reason: "Pedido do próprio aprovador" });

  await assert.rejects(
    () => service.approve(db, admin(s.tenantId, s.requesterId), s.processId, { action: "undo" }),
    (error: unknown) => reasonOf(error) === "self_approval_forbidden" && statusOf(error) === 409,
  );

  await withTenantRls(db, s.tenantId, async (tx) => {
    const process = await tx.impoundProcess.findUniqueOrThrow({ where: { tenant_id: s.tenantId, id: s.processId } });
    assert.equal(process.status, "AUCTION_CLOSED", "a transição NÃO foi aplicada na auto-aprovação recusada");
    const approved = await tx.custodyEvent.count({ where: { tenant_id: s.tenantId, process_id: s.processId, type: "LEGACY_SALE_REGULARIZATION_APPROVED" } });
    assert.equal(approved, 0, "nenhum evento de aprovação gravado");
  });
});

test("T-08G-05: desfazer exige ainda no pátio; encerrar exige já retirado (recusado no PEDIDO)", async () => {
  const notRetired = await seedLegacySale("notretired", false);
  const retired = await seedLegacySale("retired", true);
  const service = newService();

  await assert.rejects(
    () => service.request(db, admin(notRetired.tenantId, notRetired.requesterId), notRetired.processId, { action: "close", reason: "Tentativa de encerrar sem saída" }),
    (error: unknown) => reasonOf(error) === "not_retired_requires_undo",
  );
  await assert.rejects(
    () => service.request(db, admin(retired.tenantId, retired.requesterId), retired.processId, { action: "undo", reason: "Tentativa de desfazer quem já saiu" }),
    (error: unknown) => reasonOf(error) === "already_retired_requires_close",
  );
});

test("T-08G-06: aprovar sem pedido aberto devolve 404 no_open_request", async () => {
  const s = await seedLegacySale("noreq", false);
  const service = newService();

  await assert.rejects(
    () => service.approve(db, admin(s.tenantId, s.approverId), s.processId, { action: "undo" }),
    (error: unknown) => reasonOf(error) === "no_open_request" && statusOf(error) === 404,
  );
});

test("T-08G-07: aprovar pedido já usado devolve 404 request_already_used", async () => {
  const s = await seedLegacySale("used", false);
  const service = newService();
  await service.request(db, admin(s.tenantId, s.requesterId), s.processId, { action: "undo", reason: "Pedido único" });
  await service.approve(db, admin(s.tenantId, s.approverId), s.processId, { action: "undo" });

  await assert.rejects(
    () => service.approve(db, admin(s.tenantId, s.otherApproverId), s.processId, { action: "undo" }),
    (error: unknown) => reasonOf(error) === "request_already_used" && statusOf(error) === 404,
  );
});

test("T-08G-08: aprovar com ação divergente do pedido aberto devolve 404 request_action_mismatch", async () => {
  const s = await seedLegacySale("mismatch", false);
  const service = newService();
  await service.request(db, admin(s.tenantId, s.requesterId), s.processId, { action: "undo", reason: "Pedido de desfazer" });

  await assert.rejects(
    () => service.approve(db, admin(s.tenantId, s.approverId), s.processId, { action: "close" }),
    (error: unknown) => reasonOf(error) === "request_action_mismatch" && statusOf(error) === 404,
  );
});

test("T-08G-09: aprovar pedido de outra organização devolve 404 (processo invisível ao RLS)", async () => {
  const a = await seedLegacySale("orgA", false);
  const b = await seedLegacySale("orgB", false);
  const service = newService();
  await service.request(db, admin(a.tenantId, a.requesterId), a.processId, { action: "undo", reason: "Pedido da org A" });

  await assert.rejects(
    () => service.approve(db, admin(b.tenantId, b.approverId), a.processId, { action: "undo" }),
    (error: unknown) => reasonOf(error) === "process_not_found" && statusOf(error) === 404,
  );
});

test("T-08G-10: corpo com requested_by_user_id (campo desconhecido) devolve 400 unknown_field", async () => {
  const s = await seedLegacySale("field", false);
  const service = newService();

  await assert.rejects(
    () => service.request(db, admin(s.tenantId, s.requesterId), s.processId, { action: "undo", requested_by_user_id: s.approverId, reason: "x" }),
    (error: unknown) => reasonOf(error) === "unknown_field" && statusOf(error) === 400,
  );
  await assert.rejects(
    () => service.approve(db, admin(s.tenantId, s.approverId), s.processId, { action: "undo", requested_by_user_id: s.requesterId }),
    (error: unknown) => reasonOf(error) === "unknown_field" && statusOf(error) === 400,
  );
  // campo extra no corpo da aprovação também é recusado
  await assert.rejects(
    () => service.approve(db, admin(s.tenantId, s.approverId), s.processId, { action: "undo", reason: "desnecessário" }),
    (error: unknown) => reasonOf(error) === "unknown_field" && statusOf(error) === 400,
  );
});

test("T-08G-11: corrida de duas aprovações — exatamente uma aplica; a outra devolve 404 request_already_used", async () => {
  const s = await seedLegacySale("race", false);
  const service = newService();
  await service.request(db, admin(s.tenantId, s.requesterId), s.processId, { action: "undo", reason: "Pedido em corrida" });

  const outcomes = await Promise.allSettled([
    service.approve(db, admin(s.tenantId, s.approverId), s.processId, { action: "undo" }),
    service.approve(db, admin(s.tenantId, s.otherApproverId), s.processId, { action: "undo" }),
  ]);

  const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
  const rejected = outcomes.filter((o) => o.status === "rejected");
  assert.equal(fulfilled.length, 1, `exatamente uma aprovação aplica: ${JSON.stringify(outcomes)}`);
  assert.equal(rejected.length, 1);
  const error = (rejected[0] as PromiseRejectedResult).reason as { reason?: string; statusCode?: number };
  assert.equal(error.reason, "request_already_used", "o perdedor da corrida vê o pedido usado");
  assert.equal(error.statusCode, 404);

  await withTenantRls(db, s.tenantId, async (tx) => {
    const process = await tx.impoundProcess.findUniqueOrThrow({ where: { tenant_id: s.tenantId, id: s.processId } });
    assert.equal(process.status, "ACTIVE_CUSTODY");
    const approved = await tx.custodyEvent.count({ where: { tenant_id: s.tenantId, process_id: s.processId, type: "LEGACY_SALE_REGULARIZATION_APPROVED" } });
    assert.equal(approved, 1, "um único evento de aprovação");
  });
});

after(async () => {
  for (const tenantId of createdTenants) {
    try {
      // Limpeza em cascata pelo tenant (Restrict só em FKs de processo; apagar o tenant varre as linhas sintéticas).
      await withTenantRls(db, tenantId, (tx) => tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } }));
      await db.tenant.deleteMany({ where: { id: tenantId } });
    } catch {
      // A permanência de uma organização sintética não derruba a suíte; o banco é descartável no CI.
    }
  }
  await db.$disconnect();
});