import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

test("expense routes list policies and categories with RBAC", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const policyResponse = await fetch(`${baseUrl}/api/v1/expense-policies`, {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });
    const policyBody = await readJson(policyResponse);

    assert.equal(policyResponse.status, 200);
    assert.equal(policyBody.pagination?.total, 1);
    assert.equal((policyBody.items as Array<Record<string, unknown>>)[0]?.status, "active");

    const categoryResponse = await fetch(`${baseUrl}/api/v1/expense-categories`, {
      headers: authHeaders(seed.tenantA, seed.technicianA, "technician"),
    });
    const categoryBody = await readJson(categoryResponse);

    assert.equal(categoryResponse.status, 200);
    assert.ok((categoryBody.items as unknown[]).length > 0);
  });
});

test("T-75 política exige critérios, escreve nova versão e protege a política padrão", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const path = `${baseUrl}/api/v1/expense-policies`;
    const send = (url: string, role: "tenant_admin" | "viewer", method: string, body: unknown) =>
      fetch(url, { method, headers: jsonHeaders(seed.tenantA, role === "tenant_admin" ? seed.adminA : seed.viewerA, role), body: JSON.stringify(body) });
    const denied = await send(path, "viewer", "POST", { name: "Gestão", no_limits: true });
    assert.equal(denied.status, 403);
    for (const body of [{ name: "Gestão" }, { name: "Gestão", limits: { fuel: -1 } }]) {
      const invalid = await send(path, "tenant_admin", "POST", body);
      assert.equal(invalid.status, 422);
      assert.equal((await invalid.json()).error.reason, "expense_policy_incomplete");
    }
    const firstReply = await send(path, "tenant_admin", "POST", { name: "Gestão", limits: { fuel: 300 } });
    assert.equal(firstReply.status, 201, await firstReply.clone().text());
    const first = (await firstReply.json()).data;
    const nextReply = await send(`${path}/${first.id}`, "tenant_admin", "PATCH", { name: "Gestão revista", no_limits: true });
    assert.equal(nextReply.status, 201, await nextReply.clone().text());
    const next = (await nextReply.json()).data;
    assert.notEqual(next.version, first.version);
    assert.deepEqual(next.limits, { noLimits: true });
    const list = await fetch(path, { headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin") });
    const { items } = await list.json();
    assert.equal(items.length, 3);
    assert.deepEqual(items.find((item: { id: string }) => item.id === first.id).limits, { fuel: 300 });
    assert.deepEqual(items.find((item: { version: string }) => item.version === "default").limits, {});
  });
});

test("T-86 POST de relatório exige a decisão de centro de custo", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const path = `${baseUrl}/api/v1/expense-reports`;
    const headers = jsonHeaders(seed.tenantA, seed.adminA, "tenant_admin");
    const post = (body: unknown) => fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    const payload = { period_start: "2026-06-01", period_end: "2026-06-30", origin: "manual" };
    const refused = await post(payload);
    assert.equal(refused.status, 422);
    const error = (await refused.json()).error;
    assert.equal(error.reason, "expense_report_incomplete");
    assert.equal(error.field, "cost_center");
    const empty = await fetch(path, { headers });
    assert.equal((await empty.json()).pagination.total, 0);
    const accepted = await post({ ...payload, cost_center_not_applicable: true });
    assert.equal(accepted.status, 201);
    assert.equal((await accepted.json()).data.costCenter, "Não se aplica");
    const missing = await fetch(`${path}?missing_cost_center=true`, { headers });
    assert.equal((await missing.json()).pagination.total, 0);
  });
});

test("T-F5-RDV — gestor aprova uma vez, com o saldo conferido e sem autoaprovação", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const { getMemoryExpenseManagementRepositoryForTests } = await import("../src/modules/expense-management/expense-management.service.js");
    const report = await createReport(baseUrl, seed.tenantA, seed.technicianA, "technician");
    const own = await createReport(baseUrl, seed.tenantA, seed.managerA, "manager");
    const send = (id: unknown, suffix: string, user: User, role: string, body?: object) =>
      fetch(`${baseUrl}/api/v1/expense-reports/${id}/${suffix}`, {
        method: "POST", headers: jsonHeaders(seed.tenantA, user, role),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const decide = (id: unknown, user: User, role: string) => send(id, "manager-approval", user, role);

    assert.equal((await decide(report.id, seed.managerA, "manager")).status, 409);
    for (const [id, user, role] of [[report.id, seed.technicianA, "technician"], [own.id, seed.managerA, "manager"]] as const) {
      const item = { categoryKey: "meal", spentAt: "2026-06-11T10:00:00Z", amount: 120 };
      assert.equal((await send(id, "items", user, role, item)).status, 201);
      assert.equal((await send(id, "submit", user, role)).status, 200);
    }

    const self = await decide(own.id, seed.managerA, "manager");
    assert.equal(self.status, 403);
    assert.equal((await self.json()).error.reason, "self_approval_forbidden");

    for (let attempt = 0; attempt < 2; attempt++) {
      const accepted = await decide(report.id, seed.managerA, "manager");
      assert.equal(accepted.status, 200, await accepted.clone().text());
      const { data } = await readJson(accepted);
      assert.equal(data?.status, "approved_manager");
      assert.equal(data?.reimbursementAmount, 70);
    }

    const events = getMemoryExpenseManagementRepositoryForTests().listEventsForTests(seed.tenantA.id)
      .filter((event) => event.eventType === "expense_report.approved_manager");
    assert.deepEqual(events.map(({ aggregateId, actorUserId }) => [aggregateId, actorUserId]), [[report.id, seed.managerA.id]]);
  });
});

test("T-F5-SALDO — aprovação separa adiantamento a devolver de reembolso a pagar", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const report = await createReport(baseUrl, seed.tenantA, seed.technicianA, "technician");
    const path = `${baseUrl}/api/v1/expense-reports/${report.id}`;
    const actorHeaders = jsonHeaders(seed.tenantA, seed.technicianA, "technician");
    const item = await fetch(`${path}/items`, {
      method: "POST", headers: actorHeaders,
      body: JSON.stringify({ categoryKey: "meal", spentAt: "2026-06-11T10:00:00Z", amount: 30 }),
    });
    assert.equal(item.status, 201, await item.clone().text());
    const submitted = await fetch(`${path}/submit`, { method: "POST", headers: actorHeaders });
    assert.equal(submitted.status, 200, await submitted.clone().text());
    const approved = await fetch(`${path}/manager-approval`, {
      method: "POST", headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
    });
    assert.equal(approved.status, 200, await approved.clone().text());
    const { data } = await readJson(approved);
    assert.equal(data?.status, "approved_manager");
    assert.equal(data?.totalAmount, 30);
    assert.equal(data?.advanceAmount, 50);
    assert.equal(data?.reimbursementAmount, 0);
    assert.equal(data?.advanceReturnAmount, 20);
  });
});

test("T-RDV-FIN — o Financeiro avalia: aprova com uma conta só, devolve e recusa com motivo", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const { getMemoryFinancialTitleRepositoryForTests, resetFinancialTitleRuntimeForTests } = await import("../src/modules/financial-titles/financial-title.service.js");
    resetFinancialTitleRuntimeForTests();
    const titles = async () => (await getMemoryFinancialTitleRepositoryForTests().list({ tenantId: seed.tenantA.id, direction: "payable", includeDeleted: false, limit: 50, offset: 0 })).items;
    const send = async (user: User, role: string, path: string, body?: object) => {
      const response = await fetch(`${baseUrl}/api/v1/expense-reports/${path}`, {
        method: body ? "POST" : "GET", headers: jsonHeaders(seed.tenantA, user, role), body: body && JSON.stringify(body),
      });
      const payload = await response.json() as { data?: Record<string, any>; error?: { reason?: string } };
      return { status: response.status, data: payload.data, reason: payload.error?.reason };
    };
    const submitted = async (amount = 120, user = seed.technicianA, role = "technician") => {
      const { id } = await createReport(baseUrl, seed.tenantA, user, role);
      assert.equal((await send(user, role, `${id}/items`, { categoryKey: "maintenance", maintenanceDescription: "Conserto de pneu", spentAt: "2026-06-11T10:00:00Z", amount })).status, 201);
      assert.equal((await send(user, role, `${id}/submit`, {})).status, 200);
      return String(id);
    };
    const finance = (path: string, body?: object) => send(seed.financeA, "finance", path, body);
    const manager = (path: string, body?: object) => send(seed.managerA, "manager", path, body);

    const id = await submitted();
    assert.deepEqual((await manager(`${id}?view=review`)).data?.actions, ["approve_manager", "return"]);
    assert.deepEqual((await finance(`${id}?view=review`)).data?.actions, ["return", "reject"]);
    assert.equal((await finance(`${id}/finance-approval`, { dueDate: "2026-07-10" })).reason, "manager_approval_required");
    assert.equal((await manager(`${id}/finance-approval`, { dueDate: "2026-07-10" })).status, 403);
    assert.equal((await send(seed.technicianA, "technician", `${id}/finance-approval`, { dueDate: "2026-07-10" })).status, 403);
    assert.equal((await manager(`${id}/manager-approval`, {})).status, 200);
    assert.equal((await finance(`${id}/finance-approval`, {})).reason, "due_date_required");
    assert.equal((await finance(`${id}/finance-approval`, { dueDate: "2026-02-30" })).reason, "invalid_due_date");
    assert.deepEqual(await titles(), []);

    const replies = await Promise.all([1, 2].map(() => finance(`${id}/finance-approval`, { dueDate: "2026-07-10" })));
    for (const reply of replies) {
      assert.equal(reply.status, 200);
      assert.equal(reply.data?.status, "approved_finance");
      assert.deepEqual(reply.data?.actions, []);
      assert.equal(reply.data?.reimbursement.dueDate, "2026-07-10");
    }
    const launched = await titles();
    assert.deepEqual(launched.map(({ amount, sourceType, sourceId, status }) => [amount, sourceType, sourceId, status]), [[70, "expense_report", id, "open"]]);
    assert.equal((await finance(`${id}/return`, { reason: "Tarde demais" })).reason, "status_not_decidable");

    const covered = await submitted(30);
    await manager(`${covered}/manager-approval`, {});
    assert.equal((await finance(`${covered}/finance-approval`, {})).data?.reimbursement, null);
    assert.equal((await titles()).length, 1, "adiantamento cobre o gasto: sem conta a pagar");

    const back = await submitted();
    assert.equal((await manager(`${back}/return`, {})).reason, "reason_required");
    const returned = await manager(`${back}/return`, { reason: "Falta o recibo" });
    assert.equal(returned.data?.status, "returned");
    assert.equal(returned.data?.lastDecision.reason, "Falta o recibo");
    assert.equal((await send(seed.technicianA, "technician", `${back}/submit`, {})).status, 200, "devolvido volta a ser editável");
    assert.equal((await manager(`${back}/rejection`, { reason: "Não" })).status, 403);
    assert.equal((await finance(`${back}/rejection`, { reason: "Gasto pessoal" })).data?.status, "rejected");
    assert.equal((await finance(`${back}/finance-approval`, { dueDate: "2026-07-10" })).status, 409);

    const own = await submitted(120, seed.adminA, "tenant_admin");
    assert.deepEqual((await send(seed.adminA, "tenant_admin", `${own}?view=review`)).data?.actions, []);
    assert.equal((await send(seed.adminA, "tenant_admin", `${own}/return`, { reason: "Eu mesmo" })).reason, "self_approval_forbidden");
    assert.equal((await titles()).length, 1);

    const foreign = await fetch(`${baseUrl}/api/v1/expense-reports/${id}?view=review`, { headers: authHeaders(seed.tenantB, seed.adminB, "tenant_admin") });
    assert.equal(foreign.status, 404);
  });
});

test("T-RDV-LISTA — Gastos de campo mostram toda categoria e filtram pela situação da avaliação", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const report = await createReport(baseUrl, seed.tenantA, seed.technicianA, "technician");
    for (const body of [
      { categoryKey: "fuel" }, { categoryKey: "maintenance", maintenanceDescription: "Conserto de pneu" },
      { categoryKey: "damage", damageDescription: "Retrovisor quebrado" }, { categoryKey: "toll" },
    ]) {
      const created = await fetch(`${baseUrl}/api/v1/expense-reports/${report.id}/items`, {
        method: "POST", headers: jsonHeaders(seed.tenantA, seed.technicianA, "technician"),
        body: JSON.stringify({ ...body, spentAt: "2026-06-11T10:00:00Z", amount: 10 }),
      });
      assert.equal(created.status, 201, await created.clone().text());
    }
    const list = async (query = "") => {
      const response = await fetch(`${baseUrl}/api/v1/expense-reports?view=field${query}`, { headers: authHeaders(seed.tenantA, seed.financeA, "finance") });
      return { status: response.status, body: await response.json() as { items: { category: string }[]; summary: Record<string, number> } };
    };
    assert.deepEqual((await list()).body.items.map(({ category }) => category).sort(), ["damage", "fuel", "maintenance", "other"]);
    assert.deepEqual((await list("&category=damage")).body.items.map(({ category }) => category), ["damage"]);
    assert.equal((await list("&report_status=submitted")).body.items.length, 0);
    await fetch(`${baseUrl}/api/v1/expense-reports/${report.id}/submit`, { method: "POST", headers: authHeaders(seed.tenantA, seed.technicianA, "technician") });
    const waiting = await list("&report_status=submitted");
    assert.equal(waiting.body.items.length, 4);
    assert.deepEqual(waiting.body.summary, { submitted: 4, approved_manager: 0, approved_finance: 0, returned: 0, rejected: 0 });
    assert.equal((await list("&report_status=qualquer")).status, 400);
  });
});

test("expense routes deny missing permission", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const response = await fetch(`${baseUrl}/api/v1/expense-policies`, {
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
    });

    assert.equal(response.status, 403);
    assert.match(await response.text(), /expense_policy:read|permission_required/);
  });
});

test("expense reports create draft, list by tenant, add item and submit", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const created = await createReport(baseUrl, seed.tenantA, seed.technicianA, "technician");

    assert.equal(created.status, "draft");
    assert.equal(created.totalAmount, 0);

    const itemResponse = await fetch(`${baseUrl}/api/v1/expense-reports/${created.id}/items`, {
      method: "POST",
      headers: jsonHeaders(seed.tenantA, seed.technicianA, "technician"),
      body: JSON.stringify({
        categoryKey: "fuel",
        spentAt: "2026-06-11T10:00:00.000Z",
        amount: 120,
        currency: "BRL",
      }),
    });
    const itemBody = await readJson(itemResponse);

    assert.equal(itemResponse.status, 201);
    assert.equal(itemBody.data?.amount, 120);

    const financeResponse = await fetch(`${baseUrl}/api/v1/expense-reports?view=fuel`, {
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin"),
    });
    const financeBody = await readJson(financeResponse);
    assert.equal(financeResponse.status, 200);
    assert.deepEqual(financeBody.items, [{
      id: itemBody.data?.id, reportId: created.id, spentAt: "2026-06-11T10:00:00.000Z",
      amount: 120, currency: "BRL", yardId: null,
    }]);
    assert.equal(financeBody.pagination?.total, 1);

    const detailResponse = await fetch(`${baseUrl}/api/v1/expense-reports/${created.id}`, {
      headers: authHeaders(seed.tenantA, seed.technicianA, "technician"),
    });
    const detailBody = await readJson(detailResponse);

    assert.equal(detailResponse.status, 200);
    assert.equal(detailBody.data?.totalAmount, 120);
    assert.equal(detailBody.data?.reimbursementAmount, 70);

    const submitResponse = await fetch(`${baseUrl}/api/v1/expense-reports/${created.id}/submit`, {
      method: "POST",
      headers: jsonHeaders(seed.tenantA, seed.technicianA, "technician"),
    });
    const submitBody = await readJson(submitResponse);

    assert.equal(submitResponse.status, 200);
    assert.equal(submitBody.data?.status, "submitted");

    const tenantBList = await fetch(`${baseUrl}/api/v1/expense-reports`, {
      headers: authHeaders(seed.tenantB, seed.adminB, "tenant_admin"),
    });
    const tenantBBody = await readJson(tenantBList);

    assert.equal(tenantBList.status, 200);
    assert.equal(tenantBBody.pagination?.total, 0);
  });
});

test("expense read_own does not see another user report", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    await createReport(baseUrl, seed.tenantA, seed.technicianA, "technician");

    const listResponse = await fetch(`${baseUrl}/api/v1/expense-reports`, {
      headers: authHeaders(seed.tenantA, seed.otherTechnicianA, "technician"),
    });
    const listBody = await readJson(listResponse);

    assert.equal(listResponse.status, 200);
    assert.equal(listBody.pagination?.total, 0);
  });
});

test("expense mobile sync is idempotent and ignores cross-scope tenant payload", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const body = {
      actions: [
        {
          clientActionId: "sync-create-pc-1",
          type: "expense_report.create",
          payload: {
            tenantId: seed.tenantB.id,
            employeeUserId: seed.adminB.id,
            periodStart: "2026-06-01",
            periodEnd: "2026-06-30",
            origin: "field", cost_center: "Operacao",
            advanceAmount: 10,
          },
        },
      ],
    };

    const firstResponse = await fetch(`${baseUrl}/api/v1/mobile/sync/expense-actions`, {
      method: "POST",
      headers: jsonHeaders(seed.tenantA, seed.technicianA, "technician"),
      body: JSON.stringify(body),
    });
    const firstBody = await readJson(firstResponse);
    const secondResponse = await fetch(`${baseUrl}/api/v1/mobile/sync/expense-actions`, {
      method: "POST",
      headers: jsonHeaders(seed.tenantA, seed.technicianA, "technician"),
      body: JSON.stringify(body),
    });
    const secondBody = await readJson(secondResponse);

    assert.equal(firstResponse.status, 200);
    assert.equal(secondResponse.status, 200);
    assert.equal(firstBody.data?.results?.[0]?.resultRef, secondBody.data?.results?.[0]?.resultRef);
    assert.equal(secondBody.data?.results?.[0]?.replayed, true);

    const tenantAList = await fetch(`${baseUrl}/api/v1/expense-reports`, {
      headers: authHeaders(seed.tenantA, seed.technicianA, "technician"),
    });
    const tenantAListBody = await readJson(tenantAList);
    const tenantBList = await fetch(`${baseUrl}/api/v1/expense-reports`, {
      headers: authHeaders(seed.tenantB, seed.adminB, "tenant_admin"),
    });
    const tenantBListBody = await readJson(tenantBList);

    assert.equal(tenantAListBody.pagination?.total, 1);
    assert.equal(tenantBListBody.pagination?.total, 0);
  });
});

test("expense mobile sync without permission is blocked", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const response = await fetch(`${baseUrl}/api/v1/mobile/sync/expense-actions`, {
      method: "POST",
      headers: jsonHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: JSON.stringify({ actions: [] }),
    });

    assert.equal(response.status, 403);
  });
});

// -----------------------------------------------------------------------------------------------
// B-O6R-03a — T-B (plano v2 §3 + emenda v3): o contrato HTTP do sync de despesas, em memória.
// Memória não prova transação real (isso é o T-A, contra o Postgres); aqui se prova o CONTRATO por ação, o
// 400 antes de qualquer transação, o rollback honesto da memória e o transporte dos erros.
// D-03a-MESMA-CHAVE-OUTRO-ATOR = A: a mesma ação pertence a quem a enviou primeiro; outro ator → conflito.
// -----------------------------------------------------------------------------------------------

test("B1′ · (v3) sequência real do app: create + item(report_local_id) dá 400 depois do create; o reenvio sob u2 não lança de novo", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const actionId = "3f1c2a9e-7b4d-4e2a-9c1f-0a1b2c3d4e5f";
    const appBatch = {
      actions: [
        {
          clientActionId: actionId,
          type: "expense_report.create",
          payload: { local_id: "PC-local-1", employeeUserId: seed.technicianA.id, periodStart: "2026-10-11T10:00:00.000Z", periodEnd: "2026-10-11T10:00:00.000Z", origin: "mobile", cost_center: "Operacao", advanceAmount: 100 },
        },
        { clientActionId: "c0ffee00-1111-4222-8333-444455556666", type: "expense_item.create", payload: { report_local_id: "PC-local-1", category_id: "fuel", amount: 10 } },
      ],
    };

    const first = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", appBatch);
    assert.equal(first.status, 400, "o item do app não tem reportId: o lote volta 400…");
    assert.equal(await countTenantReports(baseUrl, seed), 1, "…mas o create da ação 1 já confirmou (uma transação por ação)");

    const resent = await postSync(baseUrl, seed.tenantA, seed.managerA, "manager", appBatch);
    assert.equal(resent.status, 400, "o reenvio do mesmo lote sob u2 continua 400 no item");
    assert.equal(await countTenantReports(baseUrl, seed), 1, "e NÃO lança um segundo relatório");

    const onlyCreate = await postSync(baseUrl, seed.tenantA, seed.managerA, "manager", { actions: [appBatch.actions[0]] });
    assert.equal(onlyCreate.status, 200);
    assert.deepEqual(pick(onlyCreate.body.data?.results?.[0]), {
      clientActionId: actionId,
      status: "conflict",
      errorCode: "action_owned_by_other_actor",
      resultRef: null,
      replayed: true,
    });
    assert.equal(await countTenantReports(baseUrl, seed), 1);

    const ownReplay = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", { actions: [appBatch.actions[0]] });
    assert.equal(ownReplay.body.data?.results?.[0]?.status, "processed", "o dono continua reconhecido como replay fiel");
    assert.equal(ownReplay.body.data?.results?.[0]?.replayed, true);
  });
});

test("B2 · divergência de valor, período ou tipo na mesma ação → conflict payload_mismatch, resultado original, dinheiro intacto", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const create = (overrides: Record<string, unknown> = {}) => ({
      clientActionId: "b2-create",
      type: "expense_report.create",
      payload: { periodStart: "2026-06-01", periodEnd: "2026-06-30", origin: "field", cost_center: "Operacao", advanceAmount: 100, ...overrides },
    });
    const original = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", { actions: [create()] });
    const reportId = original.body.data?.results?.[0]?.resultRef;
    assert.equal(typeof reportId, "string");

    for (const divergent of [create({ advanceAmount: 999 }), create({ periodEnd: "2026-07-31" }), { clientActionId: "b2-create", type: "expense_report.submit", payload: { reportId } }]) {
      const response = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", { actions: [divergent] });
      assert.equal(response.status, 200);
      assert.deepEqual(pick(response.body.data?.results?.[0]), {
        clientActionId: "b2-create",
        status: "conflict",
        errorCode: "payload_mismatch",
        resultRef: reportId,
        replayed: true,
      });
    }

    const report = await getReport(baseUrl, seed.tenantA, seed.technicianA, "technician", String(reportId));
    assert.equal(report.advanceAmount, 100, "o valor divergente NÃO foi aplicado");
    assert.equal(report.periodEnd, "2026-06-30");
    assert.equal(report.status, "draft", "o submit divergente não rodou");
    assert.equal(await countTenantReports(baseUrl, seed), 1);
  });
});

test("B3 · os três tipos funcionam pelo sync (UUID canônico aceito) e o replay de submit já submetido não refaz a transição", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const createAction = { clientActionId: "b3-create", type: "expense_report.create", payload: { periodStart: "2026-06-01", periodEnd: "2026-06-30", origin: "field", cost_center: "Operacao", advanceAmount: 50 } };
    const created = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", { actions: [createAction] });
    const reportId = String(created.body.data?.results?.[0]?.resultRef);
    assert.match(reportId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "o id do relatório é UUID v4 canônico");

    const itemAction = { clientActionId: "b3-item", type: "expense_item.create", payload: { reportId, categoryKey: "fuel", spentAt: "2026-06-11T10:00:00.000Z", amount: 120 } };
    const submitAction = { clientActionId: "b3-submit", type: "expense_report.submit", payload: { reportId } };
    const batch = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", { actions: [itemAction, submitAction] });
    assert.equal(batch.status, 200, "o item com reportId canônico não é mais 400 invalid_uuid");
    const [item, submit] = batch.body.data?.results ?? [];
    assert.equal(item?.status, "processed");
    assert.equal(submit?.status, "processed");
    assert.equal(submit?.resultRef, reportId);

    const report = await getReport(baseUrl, seed.tenantA, seed.technicianA, "technician", reportId);
    assert.equal(report.totalAmount, 120, "total recalculado");
    assert.equal(report.status, "submitted");

    const replay = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", { actions: [createAction, itemAction, submitAction] });
    assert.equal(replay.status, 200, "replay do submit já submetido não vira 409");
    assert.deepEqual(
      (replay.body.data?.results ?? []).map((result) => [result.status, result.replayed, result.errorCode, result.resultRef]),
      [
        ["processed", true, null, reportId],
        ["processed", true, null, item?.resultRef],
        ["processed", true, null, reportId],
      ],
    );
    const after = await getReport(baseUrl, seed.tenantA, seed.technicianA, "technician", reportId);
    assert.equal(after.totalAmount, 120, "nenhum item a mais");
    assert.equal((after.items as unknown[]).length, 1);
  });
});

test("B3b · o 404 work_order_not_found do repositório chega ao HTTP no create e no update REST e no sync, sem gravar nada", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const { getMemoryExpenseManagementRepositoryForTests, workOrderNotFoundError } = await import("../src/modules/expense-management/index.js");
    const repository = getMemoryExpenseManagementRepositoryForTests();
    const workOrderId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const originalCreate = repository.createReport;
    const originalUpdate = repository.updateReport;
    repository.createReport = async () => {
      throw workOrderNotFoundError();
    };
    repository.updateReport = async () => {
      throw workOrderNotFoundError();
    };
    try {
      const restCreate = await fetch(`${baseUrl}/api/v1/expense-reports`, {
        method: "POST",
        headers: jsonHeaders(seed.tenantA, seed.technicianA, "technician"),
        body: JSON.stringify({ periodStart: "2026-06-01", periodEnd: "2026-06-30", origin: "field", cost_center: "Operacao", workOrderId }),
      });
      assert.equal(restCreate.status, 404);
      assert.deepEqual(pickError(await restCreate.json()), { code: "EXPENSE_NOT_FOUND", reason: "work_order_not_found" });

      const sync = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", {
        actions: [{ clientActionId: "b3b", type: "expense_report.create", payload: { periodStart: "2026-06-01", periodEnd: "2026-06-30", origin: "field", cost_center: "Operacao", workOrderId } }],
      });
      assert.equal(sync.status, 404);
      assert.deepEqual(pickError(sync.body), { code: "EXPENSE_NOT_FOUND", reason: "work_order_not_found" });
      assert.equal(repository.listReceiptsForTests(seed.tenantA.id).length, 0, "o claim rolou para trás junto");
    } finally {
      repository.createReport = originalCreate;
    }

    const created = await createReport(baseUrl, seed.tenantA, seed.technicianA, "technician");
    try {
      const restUpdate = await fetch(`${baseUrl}/api/v1/expense-reports/${created.id}`, {
        method: "PATCH",
        headers: jsonHeaders(seed.tenantA, seed.technicianA, "technician"),
        body: JSON.stringify({ workOrderId }),
      });
      assert.equal(restUpdate.status, 404);
      assert.deepEqual(pickError(await restUpdate.json()), { code: "EXPENSE_NOT_FOUND", reason: "work_order_not_found" });
    } finally {
      repository.updateReport = originalUpdate;
    }
  });
});

test("B4 · tipo não suportado (expense_receipt.attach) e payload inválido → 400 SEM abrir transação de sync", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const { getMemoryExpenseManagementRepositoryForTests } = await import("../src/modules/expense-management/index.js");
    const repository = getMemoryExpenseManagementRepositoryForTests();
    const original = repository.withSyncTransaction;
    let transactions = 0;
    repository.withSyncTransaction = function (this: typeof repository, ...args: Parameters<typeof original>) {
      transactions += 1;
      return original.apply(this, args);
    } as typeof original;
    try {
      const cases: Array<[unknown, string, string]> = [
        [{ clientActionId: "b4-1", type: "expense_receipt.attach", payload: { itemId: "x" } }, "EXPENSE_SYNC_INVALID", "unsupported_action"],
        [{ clientActionId: "b4-2", type: "expense_report.create", payload: { periodEnd: "2026-06-30", origin: "field", cost_center: "Operacao" } }, "EXPENSE_INVALID", "required_field"],
        [{ clientActionId: "b4-3", type: "expense_item.create", payload: { report_local_id: "PC-1", amount: 10 } }, "EXPENSE_INVALID", "required_field"],
        [{ clientActionId: "b4-4", type: "expense_item.create", payload: { reportId: "nao-e-uuid", categoryKey: "fuel", spentAt: "2026-06-11", amount: 1 } }, "EXPENSE_INVALID", "invalid_uuid"],
        [{ type: "expense_report.create", payload: {} }, "EXPENSE_INVALID", "required_field"],
        ["nao-e-objeto", "EXPENSE_SYNC_INVALID", "invalid_action"],
      ];
      for (const [action, code, reason] of cases) {
        const response = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", { actions: [action] });
        assert.equal(response.status, 400, JSON.stringify(action));
        assert.deepEqual(pickError(response.body), { code, reason });
      }
      assert.equal(transactions, 0, "erro sintático é recusado ANTES de qualquer withSyncTransaction");
      assert.equal(repository.listReceiptsForTests(seed.tenantA.id).length, 0);
    } finally {
      repository.withSyncTransaction = original;
    }
  });
});

test("B5 · rollback honesto em memória: duas transações sobrepostas, a que falha restaura os cinco mapas e a que confirma sobrevive", async () => {
  const { InMemoryExpenseManagementRepository } = await import("../src/modules/expense-management/index.js");
  const repository = new InMemoryExpenseManagementRepository();
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const before = repository.countsForTests();
  const report = (tenant: string) => ({
    tenantId: tenant,
    employeeUserId: "u1",
    periodStart: new Date("2026-06-01"),
    periodEnd: new Date("2026-06-30"),
    origin: "field",
    advanceAmount: 0,
    currency: "BRL",
    createdBy: "u1",
  });

  let releaseFailing!: () => void;
  const failingMayFinish = new Promise<void>((resolve) => {
    releaseFailing = resolve;
  });
  let signalWritten!: () => void;
  const failingWrote = new Promise<void>((resolve) => {
    signalWritten = resolve;
  });
  let committingRan = false;

  const failing = repository
    .withSyncTransaction(tenantId, async (tx) => {
      await tx.listPolicies({ tenantId, limit: 10, offset: 0 });
      const created = await tx.createReport(report(tenantId));
      await tx.addItem({ tenantId, reportId: created.id, categoryKey: "fuel", spentAt: new Date(), amount: 10, currency: "BRL" });
      await tx.claimMobileActionReceipt({ tenantId, receiptKey: "b5-key", actorUserId: "u1", actionType: "expense_report.create" });
      await tx.createEvent({ tenantId, aggregateId: created.id, eventType: "x", payloadHash: "h", actorUserId: "u1" });
      signalWritten();
      await failingMayFinish;
      throw new Error("falha injetada B5");
    })
    .then(
      () => "fulfilled",
      (error: Error) => error.message,
    );
  await failingWrote;

  const committing = repository.withSyncTransaction(other, async (tx) => {
    committingRan = true;
    return tx.createReport(report(other));
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(committingRan, false, "a segunda transação ESPERA a primeira (fila por instância)");

  releaseFailing();
  assert.equal(await failing, "falha injetada B5");
  const committed = await committing;

  const after = repository.countsForTests();
  assert.deepEqual(
    { policies: after.policies, items: after.items, receipts: after.receipts, events: after.events },
    { policies: before.policies, items: before.items, receipts: before.receipts, events: before.events },
    "a transação que falhou não deixou NADA nos cinco mapas",
  );
  assert.equal(after.reports, before.reports + 1, "só o relatório da transação confirmada");
  assert.equal((await repository.getReport({ tenantId: other, reportId: committed.id }))?.id, committed.id, "o commit da outra chamada sobreviveu ao restore");
});

test("B6 · recibo legado (chave crua, sem prova de payload) nas 4 formas de id → conflito, 1 efeito, nenhum recibo K2t nem evento novo", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const { getMemoryExpenseManagementRepositoryForTests, resetExpenseManagementRuntimeForTests, hashExpensePayload, parseCreateReportCommand } = await import(
      "../src/modules/expense-management/index.js"
    );
    const forms: Array<[string, string]> = [
      ["uuid v4 do app", "3f1c2a9e-7b4d-4e2a-9c1f-0a1b2c3d4e5f"],
      ["local:42", "local:42"],
      ["160 sem ':'", "z".repeat(160)],
      ["<uuid>:x", `${seed.otherTechnicianA.id}:x`],
    ];
    const payload = { periodStart: "2026-06-01", periodEnd: "2026-06-30", origin: "field", cost_center: "Operacao", advanceAmount: 10 };
    for (const [label, legacyId] of forms) {
      resetExpenseManagementRuntimeForTests();
      const repository = getMemoryExpenseManagementRepositoryForTests();
      const actorContext = { tenantId: seed.tenantA.id, userId: seed.technicianA.id, roles: [], permissions: [] };
      let legacyReportId = "";
      await repository.withSyncTransaction(seed.tenantA.id, async (tx) => {
        const report = await tx.createReport(parseCreateReportCommand(actorContext, payload));
        legacyReportId = report.id;
        const claim = await tx.claimMobileActionReceipt({ tenantId: seed.tenantA.id, receiptKey: legacyId, actorUserId: seed.technicianA.id, actionType: "expense_report.create" });
        await tx.completeMobileActionReceipt(claim, { resultRef: report.id, processedAt: new Date() });
        await tx.createEvent({
          tenantId: seed.tenantA.id,
          aggregateId: report.id,
          eventType: "expense_report.synced_from_mobile",
          payloadHash: hashExpensePayload({ type: "expense_report.create", clientActionId: legacyId }),
          actorUserId: seed.technicianA.id,
        });
      });
      const countsBefore = repository.countsForTests();

      for (const [variant, expectedCode] of [
        [{ ...payload }, "legacy_payload_unverifiable"],
        [{ ...payload }, "legacy_payload_unverifiable"],
        [{ ...payload, advanceAmount: 999 }, "legacy_payload_unverifiable"],
      ] as const) {
        const response = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", {
          actions: [{ clientActionId: legacyId, type: "expense_report.create", payload: variant }],
        });
        assert.equal(response.status, 200, label);
        assert.deepEqual(pick(response.body.data?.results?.[0]), {
          clientActionId: legacyId,
          status: "conflict",
          errorCode: expectedCode,
          resultRef: legacyReportId,
          replayed: true,
        }, label);
      }
      const typeDivergent = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", {
        actions: [{ clientActionId: legacyId, type: "expense_report.submit", payload: { reportId: legacyReportId } }],
      });
      assert.equal(typeDivergent.body.data?.results?.[0]?.errorCode, "payload_mismatch", label);

      assert.deepEqual(repository.countsForTests(), countsBefore, `${label}: nenhum relatório, recibo (nem K2t) ou evento a mais`);
    }
  });
});

test("B7′ · (v3) o mesmo item da fila, reenviado sob u2 com o comando deep-equal ao de u1 → conflito, sem resultado de u1 e total 10", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    process.env.EXPENSE_SYNC_FIXTURES_ONLY = "1";
    const { A12_ITEM_ACTION_FIXTURE } = await import("./expense-sync-fingerprint.test.js");
    const created = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", {
      actions: [{ clientActionId: "b7-create", type: "expense_report.create", payload: { periodStart: "2026-06-01", periodEnd: "2026-06-30", origin: "field", cost_center: "Operacao" } }],
    });
    const reportId = String(created.body.data?.results?.[0]?.resultRef);

    const fromU1 = await postSync(baseUrl, seed.tenantA, seed.technicianA, "technician", {
      actions: [{ clientActionId: "b7-item", type: "expense_item.create", payload: { ...A12_ITEM_ACTION_FIXTURE.fromU1, reportId } }],
    });
    assert.equal(fromU1.body.data?.results?.[0]?.status, "processed");

    const fromU2 = await postSync(baseUrl, seed.tenantA, seed.managerA, "manager", {
      actions: [{ clientActionId: "b7-item", type: "expense_item.create", payload: { ...A12_ITEM_ACTION_FIXTURE.fromU2, reportId } }],
    });
    assert.deepEqual(pick(fromU2.body.data?.results?.[0]), {
      clientActionId: "b7-item",
      status: "conflict",
      errorCode: "action_owned_by_other_actor",
      resultRef: null,
      replayed: true,
    });

    const report = await getReport(baseUrl, seed.tenantA, seed.managerA, "manager", reportId);
    assert.equal(report.totalAmount, 10, "um único item de 10");
    assert.equal((report.items as unknown[]).length, 1);
  });
});

type SyncResponseBody = {
  readonly data?: { readonly results?: Array<Record<string, unknown>> };
  readonly error?: { readonly code?: string; readonly reason?: string };
};

async function postSync(baseUrl: string, tenant: Tenant, user: User, role: string, body: unknown): Promise<{ status: number; body: SyncResponseBody }> {
  const response = await fetch(`${baseUrl}/api/v1/mobile/sync/expense-actions`, {
    method: "POST",
    headers: jsonHeaders(tenant, user, role),
    body: JSON.stringify(body),
  });

  return { status: response.status, body: (await response.json()) as SyncResponseBody };
}

async function getReport(baseUrl: string, tenant: Tenant, user: User, role: string, reportId: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/api/v1/expense-reports/${reportId}`, { headers: authHeaders(tenant, user, role) });
  assert.equal(response.status, 200);
  return ((await response.json()) as { data: Record<string, unknown> }).data;
}

async function countTenantReports(baseUrl: string, seed: SeedData): Promise<number> {
  const response = await fetch(`${baseUrl}/api/v1/expense-reports`, { headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin") });
  const body = (await response.json()) as { pagination?: { total?: number } };
  return Number(body.pagination?.total);
}

function pick(result: Record<string, unknown> | undefined) {
  return {
    clientActionId: result?.clientActionId,
    status: result?.status,
    errorCode: result?.errorCode,
    resultRef: result?.resultRef,
    replayed: result?.replayed,
  };
}

function pickError(body: unknown) {
  const error = (body as SyncResponseBody).error;
  return { code: error?.code, reason: error?.reason };
}

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly adminB: User;
  readonly technicianA: User;
  readonly otherTechnicianA: User;
  readonly viewerA: User;
  readonly financeA: User;
  readonly managerA: User;
};

type ExpenseApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
};

async function withExpenseApi(callback: (context: ExpenseApiContext) => Promise<void>): Promise<void> {
  process.env.NODE_ENV = "test";
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    { resetExpenseManagementRuntimeForTests },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/expense-management/index.js"),
  ]);

  resetExpenseManagementRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    resetExpenseManagementRuntimeForTests();
    await closeServer(server);
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Despesas A", modules: ["dashboard", "expense_management"] });
  const tenantB = service.createTenant({ name: "Tenant Despesas B", modules: ["dashboard", "expense_management"] });
  const adminA = service.createUser({
    tenantId: tenantA.id,
    name: "Admin Despesas A",
    email: "expense-admin-a@example.com",
    roles: ["tenant_admin"],
  });
  const adminB = service.createUser({
    tenantId: tenantB.id,
    name: "Admin Despesas B",
    email: "expense-admin-b@example.com",
    roles: ["tenant_admin"],
  });
  const technicianA = service.createUser({
    tenantId: tenantA.id,
    name: "Tecnico Despesas A",
    email: "expense-tech-a@example.com",
    roles: ["technician"],
  });
  const otherTechnicianA = service.createUser({
    tenantId: tenantA.id,
    name: "Tecnico Despesas A2",
    email: "expense-tech-a2@example.com",
    roles: ["technician"],
  });
  const viewerA = service.createUser({
    tenantId: tenantA.id,
    name: "Viewer Despesas A",
    email: "expense-viewer-a@example.com",
    roles: ["viewer"],
  });
  // B-O6R-03a: gestor (lê todos e sincroniza) — o "u2" do A-04, que reenvia a ação da fila de u1.
  const managerA = service.createUser({
    tenantId: tenantA.id,
    name: "Gestor Despesas A",
    email: "expense-manager-a@example.com",
    roles: ["manager"],
  });

  const financeA = service.createUser({
    tenantId: tenantA.id, name: "Financeiro Despesas A", email: "expense-finance-a@example.com", roles: ["finance"],
  });

  return { tenantA, tenantB, adminA, adminB, technicianA, otherTechnicianA, viewerA, managerA, financeA };
}

async function createReport(baseUrl: string, tenant: Tenant, user: User, role: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/api/v1/expense-reports`, {
    method: "POST",
    headers: jsonHeaders(tenant, user, role),
    body: JSON.stringify({
      periodStart: "2026-06-01",
      periodEnd: "2026-06-30",
      origin: "field", cost_center: "Operacao",
      city: "Sao Paulo",
      advanceAmount: 50,
      policyVersion: "default",
    }),
  });
  const body = await readJson(response);

  assert.equal(response.status, 201);
  return body.data ?? {};
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
  };
}

function jsonHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return {
    ...authHeaders(tenant, user, role),
    "content-type": "application/json",
  };
}

async function readJson(response: Response): Promise<{
  readonly data?: Record<string, unknown> & { readonly results?: Array<Record<string, unknown>> };
  readonly items?: unknown[];
  readonly pagination?: Record<string, unknown>;
}> {
  return (await response.json()) as {
    readonly data?: Record<string, unknown> & { readonly results?: Array<Record<string, unknown>> };
    readonly items?: unknown[];
    readonly pagination?: Record<string, unknown>;
  };
}

async function getBaseUrl(server: Server): Promise<string> {
  const address = await new Promise<AddressInfo>((resolve) => {
    server.on("listening", () => resolve(server.address() as AddressInfo));
  });

  return `http://127.0.0.1:${address.port}`;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

test("T-RDV-SITUACAO — o autor lê só a situação dos próprios relatórios, com o motivo da devolução, e reenvia sem duplicar", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const call = async (user: User, role: string, path: string, body?: object, tenant = seed.tenantA) => {
      const response = await fetch(`${baseUrl}/api/v1/${path}`, {
        method: body ? "POST" : "GET", headers: jsonHeaders(tenant, user, role), body: body && JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    const submitted = async (user = seed.technicianA, role = "technician") => {
      const { id } = await createReport(baseUrl, seed.tenantA, user, role);
      assert.equal((await call(user, role, `expense-reports/${id}/items`, { categoryKey: "meal", spentAt: "2026-06-11T10:00:00Z", amount: 70 })).status, 201);
      assert.equal((await call(user, role, `expense-reports/${id}/submit`, {})).status, 200);
      return String(id);
    };
    const own = (query = "", user = seed.technicianA, role = "technician") => call(user, role, `expense-reports?view=own${query}`);

    const mine = await submitted();
    const admins = await submitted(seed.adminA, "tenant_admin");
    assert.equal((await call(seed.managerA, "manager", `expense-reports/${mine}/return`, { reason: "Falta o recibo" })).status, 200);

    const listed = await own();
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.items.map(({ id }: { id: string }) => id), [mine]);
    const [situation] = listed.body.items;
    assert.deepEqual(Object.keys(situation).sort(), ["id", "lastDecision", "status", "submittedAt", "updatedAt"]);
    assert.deepEqual(Object.keys(situation.lastDecision).sort(), ["decidedAt", "decision", "reason"], "quem decidiu não sai para o autor");
    assert.equal(situation.status, "returned");
    assert.equal(situation.lastDecision.reason, "Falta o recibo");

    // Quem lê todos continua vendo só os próprios nesta visão, mesmo pedindo pelo id de outro.
    assert.deepEqual((await own("", seed.adminA, "tenant_admin")).body.items.map(({ id }: { id: string }) => id), [admins]);
    assert.deepEqual((await own(`&report_ids=${mine}&employee_user_id=${seed.technicianA.id}`, seed.adminA, "tenant_admin")).body.items, []);
    assert.deepEqual((await own("", seed.otherTechnicianA)).body.items, []);
    assert.deepEqual((await call(seed.adminB, "tenant_admin", `expense-reports?view=own&report_ids=${mine}`, undefined, seed.tenantB)).body.items, []);
    assert.equal((await own(`&report_ids=${mine}`)).body.items.length, 1);
    assert.equal((await own("&report_ids=nada")).status, 400);
    assert.equal((await own(`&report_ids=${Array(51).fill(mine).join(",")}`)).status, 400);
    assert.equal((await call(seed.viewerA, "viewer", "expense-reports?view=own")).status, 403);

    const sync = (clientActionId: string, type: string, payload: object) =>
      call(seed.technicianA, "technician", "mobile/sync/expense-actions", { actions: [{ clientActionId, type, payload }] });
    const item = { report_id: mine, categoryKey: "toll", spentAt: "2026-06-12T10:00:00Z", amount: 15 };
    for (let turn = 0; turn < 2; turn += 1) {
      assert.equal((await sync("fix-item", "expense_item.create", item)).status, 200);
      assert.equal((await sync("fix-submit", "expense_report.submit", { report_id: mine })).status, 200);
    }
    const again = (await own()).body.items;
    assert.deepEqual(again.map(({ id, status }: { id: string; status: string }) => [id, status]), [[mine, "submitted"]]);
    assert.equal((await call(seed.technicianA, "technician", `expense-reports/${mine}`)).body.data.totalAmount, 85);
  });
});

test("T-RDV-RETIRADA — só o autor retira gasto de relatório devolvido, com motivo, uma vez; o total cai e o vazio não é reenviado", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const call = async (user: User, role: string, path: string, body?: object, tenant = seed.tenantA) => {
      const response = await fetch(`${baseUrl}/api/v1/${path}`, {
        method: body ? "POST" : "GET", headers: jsonHeaders(tenant, user, role), body: body && JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    const sync = (id: string, type: string, payload: object, user = seed.technicianA, role = "technician", tenant = seed.tenantA) =>
      call(user, role, "mobile/sync/expense-actions", { actions: [{ clientActionId: id, type, payload }] }, tenant);
    const { id } = await createReport(baseUrl, seed.tenantA, seed.technicianA, "technician");
    const mine = String(id);
    const add = async (amount: number) => {
      const created = await call(seed.technicianA, "technician", `expense-reports/${mine}/items`, { categoryKey: "fuel", spentAt: "2026-06-11T10:00:00Z", amount });
      assert.equal(created.status, 201);
      return String(created.body.data.id);
    };
    const wrong = await add(70);
    const right = await add(30);
    const report = async () => (await call(seed.technicianA, "technician", `expense-reports/${mine}`)).body.data;
    const withdraw = (action: string, itemId: string, reason: unknown = "Valor digitado errado") =>
      sync(action, "expense_item.withdraw", { report_id: mine, item_id: itemId, reason });
    const refused = async (result: Promise<{ status: number; body: Record<string, any> }>, status: number, reason: string, total: number) => {
      const answer = await result;
      assert.deepEqual([answer.status, answer.body.error?.reason], [status, reason]);
      const current = await report();
      assert.deepEqual([current.totalAmount, current.withdrawnItems.length], [total, 0]);
    };

    await refused(withdraw("w-draft", wrong), 409, "status_not_withdrawable", 100);
    assert.equal((await call(seed.technicianA, "technician", `expense-reports/${mine}/submit`, {})).status, 200);
    await refused(withdraw("w-submitted", wrong), 409, "status_not_withdrawable", 100);
    assert.equal((await call(seed.managerA, "manager", `expense-reports/${mine}/return`, { reason: "Corrija o valor" })).status, 200);
    await refused(withdraw("w-blank", wrong, "  "), 400, "reason_required", 100);
    await refused(sync("w-other", "expense_item.withdraw", { report_id: mine, item_id: wrong, reason: "x" }, seed.adminA, "tenant_admin"), 403, "author_only", 100);
    await refused(sync("w-org", "expense_item.withdraw", { report_id: mine, item_id: wrong, reason: "x" }, seed.adminB, "tenant_admin", seed.tenantB), 404, "not_found", 100);
    await refused(withdraw("w-none", "11111111-1111-4111-8111-111111111111"), 404, "not_found", 100);

    for (const replayed of [false, true]) {
      const { status, body } = await withdraw("w-ok", wrong);
      assert.deepEqual([status, body.data.results[0].status, body.data.results[0].resultRef, body.data.results[0].replayed], [200, "processed", wrong, replayed]);
    }
    assert.equal((await withdraw("w-ok", wrong, "Outro motivo")).body.data.results[0].errorCode, "payload_mismatch");
    assert.equal((await withdraw("w-again", wrong)).body.error.reason, "item_already_withdrawn");
    let current = await report();
    assert.deepEqual([current.totalAmount, current.reimbursementAmount - Math.max(30 - current.advanceAmount, 0), current.items.map((item: any) => item.id)], [30, 0, [right]]);
    assert.deepEqual(current.withdrawnItems.map((item: any) => [item.id, item.amount, item.withdrawal.reason, typeof item.withdrawal.withdrawnAt]),
      [[wrong, 70, "Valor digitado errado", "string"]]);
    const { getMemoryExpenseManagementRepositoryForTests } = await import("../src/modules/expense-management/expense-management.service.js");
    const events = getMemoryExpenseManagementRepositoryForTests().listEventsForTests(seed.tenantA.id);
    assert.equal(events.filter((event) => event.eventType === "expense_item.withdrawn" && event.actorUserId === seed.technicianA.id).length, 1);

    // A lista de quem avalia não conta o retirado, mas o relatório aberto mostra que houve retirada.
    const field = (await call(seed.managerA, "manager", "expense-reports?view=field")).body;
    assert.deepEqual([field.items.map((item: any) => item.id), field.summary.returned], [[right], 1]);
    const review = (await call(seed.managerA, "manager", `expense-reports/${mine}?view=review`)).body.data;
    assert.deepEqual(review.withdrawnItems.map((item: any) => item.id), [wrong]);

    // Retirar tudo não abre caminho para o relatório vazio; o gasto lançado de novo abre.
    assert.equal((await withdraw("w-last", right)).status, 200);
    assert.equal((await sync("s-empty", "expense_report.submit", { report_id: mine })).body.error.reason, "empty_report");
    assert.equal((await report()).status, "returned");
    await add(45);
    assert.equal((await sync("s-ok", "expense_report.submit", { report_id: mine })).status, 200);
    current = await report();
    assert.deepEqual([current.status, current.totalAmount, current.items.length, current.withdrawnItems.length], ["submitted", 45, 1, 2]);
    assert.equal((await withdraw("w-late", current.items[0].id)).body.error.reason, "status_not_withdrawable");
  });
});

test("o valor retirado vem somado do servidor, exato em centavos e fora do total", async () => {
  await withExpenseApi(async ({ baseUrl, seed }) => {
    const call = async (path: string, body?: object, role = "technician", user = seed.technicianA) => {
      const response = await fetch(`${baseUrl}/api/v1/${path}`, {
        method: body ? "POST" : "GET",
        headers: jsonHeaders(seed.tenantA, user, role),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.ok(response.ok, `${path}: ${response.status}`);
      return ((await response.json()) as Record<string, any>).data;
    };
    const mine = `expense-reports/${String((await createReport(baseUrl, seed.tenantA, seed.technicianA, "technician")).id)}`;
    const add = async (amount: number) =>
      (await call(`${mine}/items`, { categoryKey: "fuel", spentAt: "2026-06-11T10:00:00Z", amount })).id as string;
    const wrong = [await add(0.1), await add(0.2)];
    await add(30);
    await call(`${mine}/submit`, {});
    await call(`${mine}/return`, { reason: "Corrija o valor" }, "manager", seed.managerA);
    const totals = ({ totalAmount, withdrawnAmount }: Record<string, number>) => [totalAmount, withdrawnAmount];
    assert.deepEqual(totals(await call(mine)), [30.3, 0], "nenhum retirado");

    for (const [index, item_id] of wrong.entries()) {
      await call("mobile/sync/expense-actions", { actions: [{
        clientActionId: `w-${index}`, type: "expense_item.withdraw", payload: { report_id: mine.split("/")[1], item_id, reason: "Valor errado" },
      }] });
    }
    assert.notEqual(0.1 + 0.2, 0.3, "em ponto flutuante a soma não fecha");
    assert.deepEqual(totals(await call(mine)), [30, 0.3]);
    assert.deepEqual(totals(await call(`${mine}?view=review`, undefined, "manager", seed.managerA)), [30, 0.3]);
  });
});
