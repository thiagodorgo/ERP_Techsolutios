import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { dropHarnessObjects, runHarnessDdl } from "./helpers/pg-barrier.js";
import { garantirPatioDaOs } from "./helpers/work-order-yard.js";

// B-APP-ACEITE-DESPACHO — o que só o PostgreSQL REAL prova sobre a decisão do técnico enviada pelo app
// (`POST /api/v1/mobile/sync/dispatch-actions`, `syncMobileDispatchActions`):
//   T-03  a transição e o evento com o recibo interno são UMA transação: replay idêntico não cria segundo evento, o
//         mesmo id com outro payload é conflito sem escrita, dois envios simultâneos da mesma ação gravam um evento só,
//         e uma falha injetada no INSERT do evento deixa despacho e recibo intactos (o reenvio depois aplica);
//   T-04  reatribuído entre a decisão e o envio: o ex-técnico recebe conflito, nada é gravado; quem nunca foi, rejected;
//   T-05  recusa válida grava `failed` + código canônico + motivo; inválida não escreve; aceite grava só `accepted`;
//   T-06  outra organização não acha o despacho nem o recibo — tudo sob um papel NOSUPERUSER NOBYPASSRLS, o mesmo
//         caminho de produção (serviço padrão → repositório com RLS), com a postura do papel medida.
//
// Cada caso cria organizações DESCARTÁVEIS e as remove no `finally`, pelo id que semeou (nunca curinga).
// Sem DATABASE_URL, o arquivo se declara pulado (forma canônica do runner).

const connectionString = process.env.DATABASE_URL;
const RULE_CODE = "dispatch_declined_by_technician";

if (!connectionString) {
  test("B-APP-ACEITE-DESPACHO no Postgres exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrações para executar este teste.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "prisma";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    const { prisma } = await import("../src/database/prisma.js");
    await prisma.$disconnect();
    await h.role.drop();
    await h.admin.$disconnect();
  });

  async function bootstrap() {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString!);
    let roleUrl = "";
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!, (url) => {
      roleUrl = url;
      return createPrismaClient(url);
    });
    const posture = (await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Array<{
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>;
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "o produto roda em papel NOSUPERUSER NOBYPASSRLS");
    // O produto (singleton Prisma do serviço) passa a falar com o banco PELO PAPEL sem bypass.
    process.env.DATABASE_URL = roleUrl;
    const [{ resolvePermissionsForRoles }, wo, fd, sync, { env }] = await Promise.all([
      import("../src/modules/core-saas/permissions/catalog.js"),
      import("../src/modules/work-orders/work-order.service.js"),
      import("../src/modules/field-dispatch/field-dispatch.service.js"),
      import("../src/modules/mobile/mobile-dispatch-sync.js"),
      import("../src/config/env.js"),
    ]);
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    wo.resetWorkOrderRuntimeForTests();
    fd.resetFieldDispatchRuntimeForTests();
    const ordens = await wo.createDefaultWorkOrderService();
    const nucleo = { getUserForTenant: async (id: string, tid: string) => ({ id, tenantId: tid, roles: ["field_technician"] }) };
    const despachos = await fd.createDefaultFieldDispatchService(nucleo as never);
    return { admin, role, resolvePermissionsForRoles, ordens, despachos, sync };
  }

  test("[T-03] replay idêntico → already_applied sem novo evento; mesmo id com outro payload → conflito sem escrita", async () => {
    await comCenario(async (c) => {
      const d = await c.despachar(c.tecnicoA);
      const id = randomUUID();
      const r1 = await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" });
      const r2 = await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" });
      const r3 = await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "decline", reasonCode: RULE_CODE, reasonText: "Outra coisa." });
      assert.equal(r1.status, "applied", JSON.stringify(r1));
      assert.equal(r2.status, "already_applied", JSON.stringify(r2));
      assert.equal(r3.status, "conflict");
      assert.equal(r3.conflict.conflict_type, "idempotency_payload_mismatch");
      assert.equal((await c.linha(d)).status, "accepted");
      assert.equal(await c.recibos(id), 1, "exatamente um recibo");
      assert.equal(await c.eventos(d), 2, "criação + um aceite");
    });
  });

  test("[T-03] dois envios simultâneos da mesma ação gravam um evento só e os dois respostas dizem que foi aplicada", async () => {
    await comCenario(async (c) => {
      const d = await c.despachar(c.tecnicoA);
      const id = randomUUID();
      const [a, b] = await Promise.all([
        c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" }),
        c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" }),
      ]);
      assert.deepEqual([a.status, b.status].sort(), ["already_applied", "applied"], `${a.status} ${b.status}`);
      assert.equal(await c.recibos(id), 1);
      assert.equal(await c.eventos(d), 2);
    });
  });

  test("[T-03] falha injetada no INSERT do evento: nada fica (despacho e recibo intactos); o reenvio depois aplica", async () => {
    await comCenario(async (c) => {
      const d = await c.despachar(c.tecnicoA);
      const id = randomUUID();
      const nome = `bapp_aceite_inj_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      await runHarnessDdl(c.admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'BAPP_ACEITE_INJ'; END $f$`);
      let erro: unknown;
      try {
        await runHarnessDdl(
          c.admin,
          `CREATE TRIGGER ${nome} BEFORE INSERT ON field_dispatch_events FOR EACH ROW WHEN (NEW.tenant_id = '${c.tenantId}'::uuid AND NEW.metadata->>'sync_client_action_id' = '${id}') EXECUTE FUNCTION ${nome}()`,
        );
        const falhou = await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" });
        assert.equal(falhou.status, "retryable", JSON.stringify(falhou));
        assert.equal((await c.linha(d)).status, "assigned", "o UPDATE do despacho voltou junto");
        assert.equal((await c.linha(d)).accepted_at, null);
        assert.equal(await c.recibos(id), 0);
      } catch (error) {
        erro = error;
      } finally {
        await dropHarnessObjects(c.admin, erro, [`DROP TRIGGER IF EXISTS ${nome} ON field_dispatch_events`, `DROP FUNCTION IF EXISTS ${nome}()`]);
      }
      if (erro !== undefined) throw erro;
      const depois = await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" });
      assert.equal(depois.status, "applied", JSON.stringify(depois));
      assert.equal(await c.recibos(id), 1);
    });
  });

  test("[T-04] reatribuído entre a decisão e o envio: ex-técnico em conflito, nunca-técnico rejected, banco intacto", async () => {
    await comCenario(async (c) => {
      const d = await c.despachar(c.tecnicoA);
      await c.h.despachos.reassign(c.gestao, d, { operatorUserId: c.tecnicoB, reason: "Troca de turno." });
      const antes = { linha: await c.linha(d), eventos: await c.eventos(d) };
      const ex = await c.decidir(c.tecnicoA, { dispatchId: d, decision: "accept" });
      assert.equal(ex.status, "conflict", JSON.stringify(ex));
      assert.equal(ex.conflict.conflict_type, "assignment_changed_pending_review");
      assert.equal(ex.conflict.retriable, false);
      const nunca = await c.decidir(c.tecnicoC, { dispatchId: d, decision: "accept", expected: "reassigned" });
      assert.equal(nunca.status, "rejected");
      assert.equal(nunca.error.reason, "not_assigned_to_actor");
      assert.deepEqual({ linha: await c.linha(d), eventos: await c.eventos(d) }, antes, "nenhuma escrita");
      // O status esperado errado também é conflito, sem escrita, para o técnico atual.
      const velho = await c.decidir(c.tecnicoB, { dispatchId: d, decision: "accept", expected: "assigned" });
      assert.equal(velho.status, "conflict");
      assert.deepEqual({ linha: await c.linha(d), eventos: await c.eventos(d) }, antes);
    });
  });

  test("[T-05a] recusa válida grava failed com código canônico e motivo obrigatório", async () => {
    await comCenario(async (c) => {
      const d = await c.despachar(c.tecnicoA);
      const r = await c.decidir(c.tecnicoA, { dispatchId: d, decision: "decline", reasonCode: RULE_CODE, reasonText: "  Guincho em manutenção.  " });
      assert.equal(r.status, "applied", JSON.stringify(r));
      const linha = await c.linha(d);
      assert.equal(linha.status, "failed");
      assert.equal(linha.reason, "Guincho em manutenção.");
      const [evento] = await c.sql(
        "SELECT to_status, metadata FROM field_dispatch_events WHERE tenant_id = $1::uuid AND dispatch_id = $2::uuid AND to_status = 'failed'",
        [c.tenantId, d],
      );
      assert.equal(evento.metadata.reason_code, RULE_CODE);
      assert.equal(evento.metadata.reason_text, "Guincho em manutenção.");
      assert.equal(await c.eventos(d), 2, "um evento");
    });
  });

  test("[T-05b] recusa ausente, branca ou acima de 500 rejeita sem escrita", async () => {
    await comCenario(async (c) => {
      const d = await c.despachar(c.tecnicoA);
      const antes = { linha: await c.linha(d), eventos: await c.eventos(d) };
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      const ausente = await c.decidir(c.tecnicoA, { id: ids[0], dispatchId: d, decision: "decline", reasonCode: RULE_CODE });
      const branco = await c.decidir(c.tecnicoA, { id: ids[1], dispatchId: d, decision: "decline", reasonCode: RULE_CODE, reasonText: " \t " });
      const longo = await c.decidir(c.tecnicoA, { id: ids[2], dispatchId: d, decision: "decline", reasonCode: RULE_CODE, reasonText: "a".repeat(501) });
      assert.deepEqual(
        [ausente, branco, longo].map((r) => [r.status, r.error?.reason]),
        [
          ["rejected", "reason_text_required"],
          ["rejected", "reason_text_required"],
          ["rejected", "reason_text_too_long"],
        ],
      );
      assert.deepEqual({ linha: await c.linha(d), eventos: await c.eventos(d) }, antes);
      for (const id of ids) assert.equal(await c.recibos(id), 0);
    });
  });

  test("[T-05c] aceite grava apenas accepted e não inicia a caminho", async () => {
    await comCenario(async (c) => {
      const d = await c.despachar(c.tecnicoA);
      const r = await c.decidir(c.tecnicoA, { dispatchId: d, decision: "accept" });
      assert.equal(r.status, "applied");
      const linha = await c.linha(d);
      assert.equal(linha.status, "accepted");
      assert.notEqual(linha.accepted_at, null);
      assert.equal(linha.on_route_at, null);
      const [{ n }] = await c.sql(
        "SELECT count(*)::int AS n FROM field_dispatch_events WHERE tenant_id = $1::uuid AND dispatch_id = $2::uuid AND to_status = 'on_route'",
        [c.tenantId, d],
      );
      assert.equal(n, 0);
    });
  });

  test("[T-06] outra organização não acha o despacho nem o recibo (papel sem bypass de RLS)", async () => {
    await comCenario(async (c) => {
      await comCenario(async (outra) => {
        const d = await c.despachar(c.tecnicoA);
        const id = randomUUID();
        assert.equal((await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" })).status, "applied");
        // O técnico da outra organização tenta o MESMO id de ação e o MESMO despacho.
        const intruso = await outra.decidir(outra.tecnicoA, { id, dispatchId: d, decision: "accept" });
        assert.equal(intruso.status, "rejected", JSON.stringify(intruso));
        assert.equal(intruso.error.reason, "dispatch_not_found");
        assert.equal(JSON.stringify(intruso).includes(c.tecnicoA), false, "não revela o dono");
        assert.equal(await c.recibos(id), 1, "o recibo da organização A segue um só");
        assert.equal(await outra.recibos(id), 0, "nada nasceu na organização B");
      });
    });
  });

  // ── cenário ────────────────────────────────────────────────────────────────────────────────────────────────

  async function comCenario(callback: (c: Cenario) => Promise<void>): Promise<void> {
    const h = await harness();
    const c = await montarCenario(h);
    try {
      await callback(c);
    } finally {
      await teardown(h.admin, c.tenantId);
    }
  }

  test("P01-DB7 · OS ocupada devolve retryable e REST 503 sem aceite, evento ou recibo parcial", async () => {
    await comCenario(async (c) => {
      const d = await c.despachar(c.tecnicoA);
      const before = { row: await c.linha(d), events: await c.eventos(d) };
      const id = randomUUID();
      await c.admin.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM work_orders WHERE tenant_id = ${c.tenantId}::uuid AND id = ${before.row.work_order_id}::uuid FOR NO KEY UPDATE`;
        const result = await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" });
        assert.equal(result.status, "retryable", JSON.stringify(result));
        assert.equal(result.error.reason, "temporarily_unavailable", JSON.stringify(result));
        assert.equal(result.conflict, undefined);
        await assert.rejects(() => c.h.despachos.changeStatus({ tenantId: c.tenantId, userId: c.tecnicoA,
          roles: ["field_technician"], permissions: c.h.resolvePermissionsForRoles(["field_technician"]) } as never,
        d, { status: "accepted" }), (e: any) => e.statusCode === 503 && e.code === "SERVICE_UNAVAILABLE" && e.reason === "sync_busy");
        assert.deepEqual({ row: await c.linha(d), events: await c.eventos(d) }, before);
        assert.equal(await c.recibos(id), 0);
        const order = await tx.workOrder.findFirstOrThrow({ where: { tenant_id: c.tenantId, id: before.row.work_order_id } });
        assert.equal(order.status, "assigned");
      });
      assert.equal((await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" })).status, "applied");
      assert.equal(await c.recibos(id), 1);
      assert.equal((await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" })).status, "already_applied");
    });
  });

  test("P01-DB8 · redespacho ao mesmo técnico preserva OS avançada no sync e no REST", async (t) => {
    for (const stage of ["on_route", "on_site", "in_progress", "paused"]) {
      for (const entry of ["sync", "rest"]) await t.test(`${entry}/${stage}`, async () => {
        await comCenario(async c => {
          const old = await c.despachar(c.tecnicoA);
          const os = (await c.linha(old)).work_order_id;
          assert.equal((await c.decidir(c.tecnicoA, { dispatchId: old, decision: "accept" })).status, "applied");
          for (const next of ["on_route", "on_site", "in_progress", "paused"]) {
            assert.equal((await c.status(os, next)).summary.accepted, 1);
            if (next === stage) break;
          }
          await c.h.despachos.changeStatus(c.gestao, old, { status: "cancelled", reason: "Redespacho" });
          const d = (await c.h.despachos.create(c.gestao, { workOrderId: os, operatorUserId: c.tecnicoA })).id;
          const before = await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } });
          const eventsBefore = await c.admin.workOrderEvent.count({ where: { work_order_id: os } });
          assert.equal(before.status, stage);
          if (entry === "sync") {
            const id = randomUUID();
            assert.equal((await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" })).status, "applied");
            assert.equal((await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" })).status, "already_applied");
            assert.equal(await c.recibos(id), 1);
          } else {
            await c.h.despachos.changeStatus({ tenantId: c.tenantId, userId: c.tecnicoA,
              roles: ["field_technician"], permissions: c.h.resolvePermissionsForRoles(["field_technician"]) } as never,
            d, { status: "accepted" });
          }
          const dispatch = await c.linha(d);
          assert.equal(dispatch.status, "accepted");
          assert.ok(dispatch.accepted_at);
          assert.equal(await c.eventos(d), 2, "criação e aceite, sem duplicação");
          assert.deepEqual(await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } }), before);
          assert.equal(await c.admin.workOrderEvent.count({ where: { work_order_id: os } }), eventsBefore);
        });
      });
    }
  });

  for (const stage of ["on_route", "arrived", "in_service"] as const) for (const entry of ["rest", "sync"]) {
    test(`P01-A1-DB · ${entry}/${stage}: aceite tardio preserva etapas e repete`, async () => comCenario(async c => {
      const d = await c.despachar(c.tecnicoA);
      const os = (await c.linha(d)).work_order_id;
      const osStage = { on_route: "on_route", arrived: "on_site", in_service: "in_progress" }[stage];
      await c.admin.workOrder.update({ where: { id: os }, data: { status: osStage } });
      await c.admin.fieldDispatch.update({ where: { id: d }, data: { status: stage } });
      const vehicle = await c.admin.vehicle.create({ data: { tenant_id: c.tenantId, plate: `A${randomUUID().slice(0, 6).toUpperCase()}`, type: "tow_truck", model: "Guincho sintético" } });
      await c.admin.fieldDispatch.update({ where: { id: d }, data: { tow_vehicle_id: vehicle.id } });
      const before = await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } });
      const events = await c.eventos(d);
      const id = randomUUID();
      const run = async (actionId: string) => entry === "sync"
        ? (await c.decidir(c.tecnicoA, { id: actionId, dispatchId: d, decision: "accept" })).status
        : (await c.h.despachos.changeStatus({ tenantId: c.tenantId, userId: c.tecnicoA, roles: ["field_technician"],
          permissions: c.h.resolvePermissionsForRoles(["field_technician"]) } as never, d, { status: "accepted" }), "ok");
      const sentAt = Date.now();
      assert.equal(await run(id), entry === "sync" ? "applied" : "ok");
      const accepted = await c.linha(d);
      assert.equal(accepted.status, stage);
      assert.ok(accepted.operator_assigned_at && accepted.accepted_at && accepted.operator_assigned_at <= accepted.accepted_at);
      const { findOperatorsForVehicleAt } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
      const at = (time: Date) => c.admin.$transaction(tx => findOperatorsForVehicleAt(tx, { tenantId: c.tenantId, vehicleId: vehicle.id, at: time }));
      assert.deepEqual(await at(new Date(accepted.accepted_at!.getTime() - 1)), { kind: "none" });
      assert.deepEqual(await at(accepted.accepted_at!), { kind: "single", operatorUserId: c.tecnicoA });
      assert.ok(accepted.accepted_at && accepted.accepted_at.getTime() >= sentAt);
      assert.deepEqual(await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } }), before);
      assert.equal(await run(id), entry === "sync" ? "already_applied" : "ok");
      assert.equal(await run(randomUUID()), entry === "sync" ? "applied" : "ok");
      assert.deepEqual(await c.linha(d), accepted);
      assert.equal(await c.eventos(d), events + 1);
    }));
  }

  for (const entry of ["rest", "sync"]) test(`P01-A8-DB · ${entry}: A aceita, troca para B, OS anda e B aceita sem herdar carimbo`, async () => comCenario(async c => {
    const d = await c.despachar(c.tecnicoA);
    const os = (await c.linha(d)).work_order_id;
    assert.equal((await c.decidir(c.tecnicoA, { dispatchId: d, decision: "accept" })).status, "applied");
    const oldTime = new Date(Date.now() - 60_000);
    await c.admin.fieldDispatch.update({ where: { id: d }, data: { accepted_at: oldTime } });
    await c.h.despachos.reassign(c.gestao, d, { operatorUserId: c.tecnicoB, reason: "Troca antes do atendimento" });
    assert.equal((await c.linha(d)).accepted_at!.getTime(), oldTime.getTime(), "histórico preservado");
    await c.h.ordens.changeStatus(c.gestao, os, { status: "accepted" });
    await c.h.ordens.changeStatus(c.gestao, os, { status: "on_route" });
    assert.equal((await c.linha(d)).accepted_at!.getTime(), oldTime.getTime(), "escritório não cria aceite de B");
    const vehicle = await c.admin.vehicle.create({ data: { tenant_id: c.tenantId, plate: `B${randomUUID().slice(0, 6).toUpperCase()}`, type: "tow_truck", model: "Guincho sintético" } });
    await c.admin.fieldDispatch.update({ where: { id: d }, data: { tow_vehicle_id: vehicle.id } });
    const before = await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } });
    const events = await c.eventos(d);
    const { findOperatorsForVehicleAt } = await import("../src/modules/field-dispatch/field-dispatch-prisma.repository.js");
    const at = (time: Date) => c.admin.$transaction(tx => findOperatorsForVehicleAt(tx, { tenantId: c.tenantId, vehicleId: vehicle.id, at: time }));
    assert.deepEqual(await at(new Date()), { kind: "history_ambiguous" }, "aceite de A não autoriza B");
    const run = async () => entry === "sync"
      ? (await c.decidir(c.tecnicoB, { dispatchId: d, decision: "accept", expected: "reassigned" })).status
      : (await c.h.despachos.changeStatus({ tenantId: c.tenantId, userId: c.tecnicoB, roles: ["field_technician"],
        permissions: c.h.resolvePermissionsForRoles(["field_technician"]) } as never, d, { status: "accepted" }), "ok");
    assert.equal(await run(), entry === "sync" ? "applied" : "ok");
    const accepted = await c.linha(d);
    assert.equal(accepted.status, "on_route");
    assert.ok(accepted.accepted_at && accepted.accepted_at > oldTime && accepted.accepted_at >= accepted.operator_assigned_at!);
    assert.deepEqual(await at(new Date(accepted.accepted_at!.getTime() - 1)), { kind: "none" });
    assert.deepEqual(await at(accepted.accepted_at!), { kind: "single", operatorUserId: c.tecnicoB });
    assert.deepEqual(await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } }), before);
    assert.equal(await c.eventos(d), events + 1);
    assert.equal(await run(), entry === "sync" ? "applied" : "ok");
    assert.deepEqual(await c.linha(d), accepted);
    assert.equal(await c.eventos(d), events + 1);
  }));

  test("P01-A2-DB · sem usuário identificado preserva etapas na atribuição", async () => {
    for (const stage of ["accepted", "on_route", "on_site", "in_progress", "paused"]) for (const identified of ["none", "user", "profile"]) await comCenario(async c => {
      const order = await c.h.ordens.create(c.gestao, { title: "Etapa preservada", serviceDetails: { is_vehicle: false, plate: "ABC1D23" } });
      const operatorId = identified === "profile" ? (await c.admin.operatorProfile.create({ data: { tenant_id: c.tenantId, user_id: c.tecnicoA } })).id
        : identified === "user" ? c.tecnicoA : null;
      await c.admin.workOrder.update({ where: { id: order.id }, data: { status: stage, assigned_user_id: null, assigned_operator_id: operatorId } });
      await c.h.despachos.create(c.gestao, { workOrderId: order.id, operatorUserId: c.tecnicoA });
      const after = await c.admin.workOrder.findUniqueOrThrow({ where: { id: order.id } });
      assert.equal(after.status, stage);
      assert.equal(after.assigned_user_id, c.tecnicoA);
    });
  });

  test("P01-A2-outro-DB · perfil diferente identificado sem usuário exige novo aceite", async () => {
    for (const status of ["accepted", "on_route"]) await comCenario(async c => {
      const order = await c.h.ordens.create(c.gestao, { title: "Troca identificada", serviceDetails: { is_vehicle: false, plate: "ABC1D23" } });
      const profile = await c.admin.operatorProfile.create({ data: { tenant_id: c.tenantId, user_id: c.tecnicoB } });
      await c.admin.workOrder.update({ where: { id: order.id }, data: { status, assigned_user_id: null, assigned_operator_id: profile.id } });
      await c.h.despachos.create(c.gestao, { workOrderId: order.id, operatorUserId: c.tecnicoA });
      assert.equal((await c.admin.workOrder.findUniqueOrThrow({ where: { id: order.id } })).status, "assigned");
    });
  });

  for (const entry of ["rest", "sync"]) for (const profile of [false, true]) test(`P01-A3-DB · ${entry}/perfil=${profile}: operador legítimo aceita e ponte acompanha`, async () => comCenario(async c => {
    const d = await c.despachar(c.tecnicoA);
    const os = (await c.linha(d)).work_order_id;
    const operatorId = profile ? (await c.admin.operatorProfile.create({ data: { tenant_id: c.tenantId, user_id: c.tecnicoA } })).id : c.tecnicoA;
    await c.h.ordens.assign(c.gestao, os, { operatorId });
    if (entry === "sync") assert.equal((await c.decidir(c.tecnicoA, { dispatchId: d, decision: "accept" })).status, "applied");
    else await c.h.despachos.changeStatus({ tenantId: c.tenantId, userId: c.tecnicoA, roles: ["field_technician"],
      permissions: c.h.resolvePermissionsForRoles(["field_technician"]) } as never, d, { status: "accepted" });
    assert.equal((await c.status(os, "on_route")).summary.accepted, 1);
    assert.equal((await c.linha(d)).status, "on_route");
  }));

  for (const entry of ["rest", "sync"]) test(`P01-A1-recusa-DB · ${entry}: recusas não escrevem`, async () => {
    for (const scenario of ["draft", "completed", "cancelled", "failed", "order-open", "order-completed", "order-cancelled", "order-rejected", "other-technician", "reassigned", "other-organization", "other-profile"]) await comCenario(async c => {
      const d = await c.despachar(c.tecnicoA);
      const os = (await c.linha(d)).work_order_id;
      await c.admin.fieldDispatch.update({ where: { id: d }, data: { status: ["draft", "completed", "cancelled", "failed"].includes(scenario) ? scenario : "on_route",
        ...(scenario === "reassigned" ? { operator_user_id: c.tecnicoB } : {}) } });
      if (scenario.startsWith("order-")) await c.admin.workOrder.update({ where: { id: os }, data: { status: scenario.slice(6), ...(scenario === "order-cancelled" ? { financial_cancellation_decision: "zero" } : {}) } });
      if (scenario === "other-profile") {
        const profile = await c.admin.operatorProfile.create({ data: { tenant_id: c.tenantId, user_id: c.tecnicoB } });
        await c.h.ordens.assign(c.gestao, os, { operatorId: profile.id });
      }
      const actorId = scenario === "other-technician" ? c.tecnicoB : c.tecnicoA;
      const tenantId = scenario === "other-organization" ? randomUUID() : c.tenantId;
      const before = { order: await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } }), dispatch: await c.linha(d),
        fdEvents: await c.eventos(d), woEvents: await c.admin.workOrderEvent.count({ where: { work_order_id: os } }) };
      if (entry === "sync" && scenario !== "other-organization") assert.ok(["conflict", "rejected"].includes((await c.decidir(actorId, { dispatchId: d, decision: "accept" })).status), scenario);
      else {
        const actor = { tenantId, userId: actorId, roles: ["field_technician"], permissions: c.h.resolvePermissionsForRoles(["field_technician"]) } as never;
        if (entry === "sync") {
          const r = await c.h.sync.syncMobileDispatchActions(actor, { actions: [{ client_action_id: randomUUID(), type: "field_dispatch_decision", payload: { dispatch_id: d, expected_status: "assigned", decision: "accept" } }] }, c.h.despachos);
          assert.equal(r.results[0].status, "rejected");
        } else await assert.rejects(c.h.despachos.changeStatus(actor, d, { status: "accepted" }), (e: any) => [403, 404, 409].includes(e.statusCode), scenario);
      }
      assert.deepEqual({ order: await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } }), dispatch: await c.linha(d),
        fdEvents: await c.eventos(d), woEvents: await c.admin.workOrderEvent.count({ where: { work_order_id: os } }) }, before, scenario);
    });
  });

  test("P01-S8-DB · conclusão repetida preenche km nulo sem sobrescrever nem duplicar evento", async () => comCenario(async c => {
    const d = await c.despachar(c.tecnicoA);
    const os = (await c.linha(d)).work_order_id;
    await c.admin.workOrder.update({ where: { id: os }, data: { status: "completed" } });
    await c.admin.fieldDispatch.update({ where: { id: d }, data: { status: "completed" } });
    const beforeDispatch = await c.linha(d);
    const beforeEvents = await c.eventos(d);
    const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
    const run = (id: string, start: number, end: number) => syncMobileWorkOrderActions({ tenantId: c.tenantId, userId: c.tecnicoA,
      roles: ["field_technician"], permissions: c.h.resolvePermissionsForRoles(["field_technician"]) } as never, {
      actions: [{ client_action_id: id, type: "field_dispatch.status_change", payload: { dispatch_id: d, status: "completed", mileage_start: start, mileage_end: end } }],
    }, async () => c.h.ordens, { dispatches: async () => c.h.despachos } as never);
    const id = randomUUID();
    assert.equal((await run(id, 10, 25)).summary.accepted, 1);
    const accepted = await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } });
    assert.equal(Number(accepted.mileage_start), 10);
    assert.equal(Number(accepted.mileage_end), 25);
    const eventCount = await c.admin.workOrderEvent.count({ where: { work_order_id: os } });
    await run(id, 10, 25);
    assert.equal((await run(randomUUID(), 30, 45)).summary.accepted, 1);
    assert.deepEqual(await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } }), accepted);
    assert.deepEqual(await c.linha(d), beforeDispatch);
    assert.equal(await c.eventos(d), beforeEvents);
    assert.equal(await c.admin.workOrderEvent.count({ where: { work_order_id: os } }), eventCount);
  }));

  test("P01-DB10 · todos os status de OS no sync e no REST preservam o contrato do aceite", async (t) => {
    const { WORK_ORDER_STATUSES } = await import("../src/modules/work-orders/work-order.types.js");
    for (const stage of WORK_ORDER_STATUSES) for (const entry of ["sync", "rest"]) {
      await t.test(`${entry}/${stage}`, async () => comCenario(async c => {
        const d = await c.despachar(c.tecnicoA);
        const os = (await c.linha(d)).work_order_id;
        // Estado persistido preparado independentemente da porta de aceite.
        await c.admin.workOrder.update({ where: { id: os }, data: {
          status: stage, ...(stage === "cancelled" ? { financial_cancellation_decision: "zero" } : {}),
        } });
        const before = await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } });
        const dispatchBefore = await c.linha(d);
        const eventsBefore = await c.admin.workOrderEvent.count({ where: { work_order_id: os } });
        const refused = ["open", "completed", "cancelled", "rejected"].includes(stage);
        const id = randomUUID();
        if (entry === "sync") {
          const result = await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" });
          assert.equal(result.status, refused ? "conflict" : "applied", JSON.stringify(result));
          assert.equal(await c.recibos(id), refused ? 0 : 1);
          if (!refused) assert.equal((await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" })).status, "already_applied");
        } else {
          const run = () => c.h.despachos.changeStatus({ tenantId: c.tenantId, userId: c.tecnicoA,
            roles: ["field_technician"], permissions: c.h.resolvePermissionsForRoles(["field_technician"]) } as never,
          d, { status: "accepted" });
          if (refused) await assert.rejects(run, (e: any) => e.statusCode === 409 && e.reason === "invalid_status_transition");
          else await run();
        }
        const after = await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } });
        const dispatchAfter = await c.linha(d);
        if (refused) assert.deepEqual(dispatchAfter, dispatchBefore);
        else { assert.equal(dispatchAfter.status, "accepted"); assert.ok(dispatchAfter.accepted_at); }
        assert.equal(await c.eventos(d), refused ? 1 : 2);
        if (stage === "assigned") assert.equal(after.status, "accepted");
        else assert.deepEqual(after, before);
        assert.equal(await c.admin.workOrderEvent.count({ where: { work_order_id: os } }), eventsBefore + (stage === "assigned" ? 1 : 0));
      }));
    }
  });

  test("P01-DB9 · CAS perdido na ponte pede reenvio e desfaz OS e eventos", async () => {
    await comCenario(async c => {
      const d = await c.despachar(c.tecnicoA);
      const os = (await c.linha(d)).work_order_id;
      assert.equal((await c.decidir(c.tecnicoA, { dispatchId: d, decision: "accept" })).status, "applied");
      const before = { order: await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } }), dispatch: await c.linha(d), events: await c.eventos(d) };
      const eventsBefore = await c.admin.workOrderEvent.count({ where: { work_order_id: os } });
      const id = randomUUID();
      const name = `p01_bridge_cas_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      await runHarnessDdl(c.admin, `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NULL; END $f$`);
      let error: unknown;
      try {
        await runHarnessDdl(c.admin, `CREATE TRIGGER ${name} BEFORE UPDATE ON field_dispatches FOR EACH ROW WHEN (NEW.id = '${d}'::uuid AND NEW.status = 'on_route') EXECUTE FUNCTION ${name}()`);
        await assert.rejects(() => c.status(os, "on_route", id), (e: any) => e.statusCode === 503 && e.reason === "sync_busy");
        assert.deepEqual({ order: await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } }), dispatch: await c.linha(d), events: await c.eventos(d) }, before);
        assert.equal(await c.admin.workOrderEvent.count({ where: { work_order_id: os } }), eventsBefore);
      } catch (e) { error = e; }
      finally { await dropHarnessObjects(c.admin, error, [`DROP TRIGGER IF EXISTS ${name} ON field_dispatches`, `DROP FUNCTION IF EXISTS ${name}()`]); }
      if (error !== undefined) throw error;
      assert.equal((await c.status(os, "on_route", id)).summary.accepted, 1);
      assert.equal((await c.linha(d)).status, "on_route");
    });
  });

  test("P01-DB1 · aceite, replay e sync da OS atualizam despacho e duas linhas do tempo", async () => {
    await comCenario(async c => {
      const d = await c.despachar(c.tecnicoA);
      const os = (await c.linha(d)).work_order_id;
      const id = randomUUID();
      assert.equal((await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" })).status, "applied");
      assert.equal((await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" })).status, "already_applied");
      assert.equal((await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } })).status, "accepted");
      assert.equal(await c.admin.workOrderEvent.count({ where: { tenant_id: c.tenantId, work_order_id: os, to_status: "accepted" } }), 1);
      for (const [status, stage] of [["on_route", "on_route"], ["on_site", "arrived"], ["in_progress", "in_service"], ["completed", "completed"]]) {
        const r = await c.status(os, status);
        assert.equal(r.summary.accepted, 1, JSON.stringify(r));
        assert.equal((await c.linha(d)).status, stage);
        assert.equal((await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } })).status, status);
      }
    });
  });

  test("P01-DB2 · par antigo assigned/accepted recupera sem liberar despacho não aceito", async () => {
    await comCenario(async c => {
      const d = await c.despachar(c.tecnicoA);
      const os = (await c.linha(d)).work_order_id;
      assert.equal((await c.status(os, "on_route")).summary.accepted, 0);
      await c.admin.fieldDispatch.update({ where: { id: d }, data: { status: "accepted", accepted_at: new Date() } });
      assert.equal((await c.status(os, "on_route")).summary.accepted, 1);
      assert.equal((await c.linha(d)).status, "on_route");
      const events = await c.admin.workOrderEvent.findMany({ where: { work_order_id: os, to_status: { in: ["accepted", "on_route"] } } });
      assert.deepEqual(events.map(e => [e.from_status, e.to_status]).sort(), [["accepted", "on_route"], ["assigned", "accepted"]]);
    });
  });

  test("P01-DB3 · falha da timeline da OS desfaz aceite, recibo e ambas as entidades", async () => {
    await comCenario(async c => {
      const d = await c.despachar(c.tecnicoA);
      const os = (await c.linha(d)).work_order_id;
      const id = randomUUID();
      const nome = `p01_os_event_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      await runHarnessDdl(c.admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'P01_OS_EVENT'; END $f$`);
      let erro: unknown;
      try {
        await runHarnessDdl(c.admin, `CREATE TRIGGER ${nome} BEFORE INSERT ON work_order_events FOR EACH ROW WHEN (NEW.work_order_id = '${os}'::uuid AND NEW.to_status = 'accepted') EXECUTE FUNCTION ${nome}()`);
        const r = await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" });
        assert.equal(r.status, "retryable", JSON.stringify(r));
        assert.equal((await c.linha(d)).status, "assigned");
        assert.equal((await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } })).status, "assigned");
        assert.equal(await c.recibos(id), 0);
        assert.equal(await c.admin.workOrderEvent.count({ where: { work_order_id: os, to_status: "accepted" } }), 0);
      } catch (error) { erro = error; }
      finally { await dropHarnessObjects(c.admin, erro, [`DROP TRIGGER IF EXISTS ${nome} ON work_order_events`, `DROP FUNCTION IF EXISTS ${nome}()`]); }
      if (erro !== undefined) throw erro;
      assert.equal((await c.decidir(c.tecnicoA, { id, dispatchId: d, decision: "accept" })).status, "applied");
    });
  });

  test("P01-DB4 · falha da timeline do despacho desfaz avanço da OS e seu evento", async () => {
    await comCenario(async c => {
      const d = await c.despachar(c.tecnicoA);
      const os = (await c.linha(d)).work_order_id;
      await c.decidir(c.tecnicoA, { dispatchId: d, decision: "accept" });
      const nome = `p01_dispatch_event_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      await runHarnessDdl(c.admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'P01_DISPATCH_EVENT'; END $f$`);
      let erro: unknown;
      try {
        await runHarnessDdl(c.admin, `CREATE TRIGGER ${nome} BEFORE INSERT ON field_dispatch_events FOR EACH ROW WHEN (NEW.dispatch_id = '${d}'::uuid AND NEW.to_status = 'on_route') EXECUTE FUNCTION ${nome}()`);
        const r = await c.status(os, "on_route");
        assert.equal(r.summary.accepted, 0, JSON.stringify(r));
        assert.equal((await c.linha(d)).status, "accepted");
        assert.equal((await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } })).status, "accepted");
        assert.equal(await c.admin.workOrderEvent.count({ where: { work_order_id: os, to_status: "on_route" } }), 0);
      } catch (error) { erro = error; }
      finally { await dropHarnessObjects(c.admin, erro, [`DROP TRIGGER IF EXISTS ${nome} ON field_dispatch_events`, `DROP FUNCTION IF EXISTS ${nome}()`]); }
      if (erro !== undefined) throw erro;
      assert.equal((await c.status(os, "on_route")).summary.accepted, 1);
    });
  });

  test("P01-DB6 · pré-entrada conclui OS e despacho com recibo idempotente", async () => {
    await comCenario(async c => {
      const d = await c.despachar(c.tecnicoA);
      const os = (await c.linha(d)).work_order_id;
      assert.equal((await c.decidir(c.tecnicoA, { dispatchId: d, decision: "accept" })).status, "applied");
      for (const status of ["on_route", "on_site", "in_progress"]) assert.equal((await c.status(os, status)).summary.accepted, 1);
      const actionId = randomUUID();
      const result = await c.intake(os, actionId);
      assert.equal(result.summary.accepted, 1, JSON.stringify(result));
      assert.equal((await c.linha(d)).status, "completed");
      const events = await c.eventos(d);
      assert.equal((await c.intake(os, actionId)).summary.already_applied, 1);
      assert.equal(await c.eventos(d), events);
      assert.equal((await c.admin.workOrder.findUniqueOrThrow({ where: { id: os } })).status, "completed");
    });
  });

  type Cenario = Awaited<ReturnType<typeof montarCenario>>;

  async function montarCenario(h: Harness) {
    const admin = h.admin;
    const sufixo = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenant = await admin.tenant.create({ data: { name: `Aceite app DB ${sufixo}`, slug: `aceite-app-db-${sufixo}` } });
    const tenantId = tenant.id;
    const usuario = (nome: string) =>
      admin.user.create({ data: { tenant_id: tenantId, name: `${nome} ${sufixo}`, email: `aceite-app-db-${nome}-${sufixo}@example.com` } });
    const [gestor, tecnicoA, tecnicoB, tecnicoC] = [await usuario("gestor"), await usuario("tecnico-a"), await usuario("tecnico-b"), await usuario("tecnico-c")];
    const atorDe = (userId: string, role: "manager" | "field_technician") => ({
      tenantId,
      userId,
      roles: [role],
      permissions: h.resolvePermissionsForRoles([role]),
      explicitPermissions: true,
    });
    await garantirPatioDaOs(admin, tenantId, { userId: gestor.id });
    const gestao = atorDe(gestor.id, "manager") as never;
    const sql = async (texto: string, params: readonly unknown[] = []): Promise<any[]> => admin.$queryRawUnsafe(texto, ...params);

    return {
      h,
      admin,
      tenantId,
      gestao,
      tecnicoA: tecnicoA.id,
      tecnicoB: tecnicoB.id,
      tecnicoC: tecnicoC.id,
      sql,
      async intake(workOrderId: string, actionId: string) {
        const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
        const actor = atorDe(tecnicoA.id, "field_technician");
        return syncMobileWorkOrderActions({ ...actor, permissions: [...actor.permissions, "mobile:tow:access", "mobile:tow:intake"] } as never, {
          actions: [{ client_action_id: actionId, type: "work_order.tow_complete_with_intake", payload: {
            work_order_id: workOrderId, version: "tow_intake_v1", drv_number: "DRV-123",
            vehicle: { plate: "ABC1D23", brand: "Marca", model: "Modelo", color: "branco" },
            driver: { name: "Condutor sintético" }, owner: { name: "Proprietário sintético" },
          } }],
        }, async () => h.ordens);
      },
      async status(workOrderId: string, status: string, clientActionId = randomUUID()) {
        const { syncMobileWorkOrderActions } = await import("../src/modules/mobile/mobile-work-order-sync.js");
        return syncMobileWorkOrderActions(atorDe(tecnicoA.id, "field_technician") as never, {
          actions: [{ client_action_id: clientActionId, type: "work_order.status_change", payload: {
            work_order_id: workOrderId, status, ...(status === "on_site" ? { checkin_confirmation: { last_digits: "23" } } : {}),
          } }],
        }, async () => h.ordens);
      },
      async despachar(tecnico: string): Promise<string> {
        const os = await h.ordens.create(gestao, { title: "OS do aceite no banco", serviceDetails: { is_vehicle: false, plate: "ABC1D23" } });
        const d = await h.despachos.create(gestao, { workOrderId: os.id, operatorUserId: tecnico });
        assert.equal(d.status, "assigned");
        return d.id;
      },
      async decidir(
        tecnico: string,
        a: { id?: string; dispatchId: string; decision: string; reasonCode?: string; reasonText?: string; expected?: string },
      ): Promise<any> {
        const clientActionId = a.id ?? randomUUID();
        const r = await h.sync.syncMobileDispatchActions(atorDe(tecnico, "field_technician") as never, {
          client_batch_id: randomUUID(),
          actions: [
            {
              client_action_id: clientActionId,
              type: "field_dispatch_decision",
              payload: {
                dispatch_id: a.dispatchId,
                decision: a.decision,
                expected_status: a.expected ?? "assigned",
                ...(a.reasonCode !== undefined ? { reason_code: a.reasonCode } : {}),
                ...(a.reasonText !== undefined ? { reason_text: a.reasonText } : {}),
              },
            },
          ],
        }, h.despachos);
        return r.results.find((x) => x.client_action_id === clientActionId);
      },
      async linha(dispatchId: string): Promise<Record<string, any>> {
        const [linha] = await sql(
          "SELECT work_order_id::text, status, operator_user_id::text, reason, operator_assigned_at, accepted_at, on_route_at, failed_at, updated_at FROM field_dispatches WHERE tenant_id = $1::uuid AND id = $2::uuid",
          [tenantId, dispatchId],
        );
        return linha;
      },
      async eventos(dispatchId: string): Promise<number> {
        const [{ n }] = await sql("SELECT count(*)::int AS n FROM field_dispatch_events WHERE tenant_id = $1::uuid AND dispatch_id = $2::uuid", [
          tenantId,
          dispatchId,
        ]);
        return n;
      },
      async recibos(clientActionId: string): Promise<number> {
        const [{ n }] = await sql(
          "SELECT count(*)::int AS n FROM field_dispatch_events WHERE tenant_id = $1::uuid AND metadata->>'sync_client_action_id' = $2",
          [tenantId, clientActionId],
        );
        return n;
      },
    };
  }

  // Teardown ESCOPADO à organização descartável (o idioma de `o6r07c-b-scope-db.test.ts`): toda tabela com `tenant_id`
  // uuid, pelo id que o caso semeou, com gatilhos de FK em modo réplica; depois, zero linha residual.
  async function teardown(admin: PrismaClient, tenantId: string): Promise<void> {
    const tabelas: Array<{ table_name: string }> = await admin.$queryRawUnsafe(
      `SELECT c.table_name FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
        ORDER BY c.table_name`,
    );
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const { table_name } of tabelas) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
      }
      await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
    });
    for (const { table_name } of tabelas) {
      const [{ n }]: Array<{ n: number }> = await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
      assert.equal(n, 0, `teardown deixou ${n} linha(s) em ${table_name} da organização descartável`);
    }
  }
}
