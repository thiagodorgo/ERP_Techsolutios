import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

grantFleetScreensForRouteTests();

const DATA_INFRACAO = "2026-06-01T10:00:00.000Z";
const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

test("POST /fines cria multa e retorna 201 com objeto completo", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "ABC1D23");

    const created = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: {
        vehicle_id: vehicleId,
        driver_id: seed.driverA.id,
        numero_auto: "AI-0001",
        data_infracao: DATA_INFRACAO,
        orgao: "DETRAN-SP",
        descricao: "Excesso de velocidade.",
        valor: 195.23,
        pontos: 5,
        prazo_pagamento: "2026-07-20T00:00:00.000Z",
      },
    });

    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.vehicleId, vehicleId);
    assert.equal(created.body.data.driverId, seed.driverA.id);
    assert.equal(created.body.data.numeroAuto, "AI-0001");
    assert.equal(created.body.data.orgao, "DETRAN-SP");
    assert.equal(created.body.data.valor, 195.23);
    assert.equal(created.body.data.pontos, 5);
    assert.equal(created.body.data.status, "recebida");
    assert.equal(created.body.data.isActive, true);
    assert.equal(created.body.data.tenant_id, undefined);
    assert.equal(created.body.data.tenantId, undefined);
    assert.ok(created.body.data.id);
  });
});

test("GET /fines filtra por viatura, condutor e status", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleV = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "AAA1A11");
    const vehicleW = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "BBB2B22");

    await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleV, numero_auto: "F-V1", driver_id: seed.driverA.id });
    await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleV, numero_auto: "F-V2" });
    await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleW, numero_auto: "F-W1" });

    const byVehicle = await requestJson(baseUrl, `/api/v1/fines?vehicle_id=${vehicleV}`, {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    const byDriver = await requestJson(baseUrl, `/api/v1/fines?driver_id=${seed.driverA.id}`, {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    const byStatus = await requestJson(baseUrl, "/api/v1/fines?status=recebida", {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });

    assert.equal(byVehicle.body.pagination.total, 2);
    assert.ok(byVehicle.body.items.every((item: { vehicleId: string }) => item.vehicleId === vehicleV));
    assert.equal(byDriver.body.pagination.total, 1);
    assert.equal(byDriver.body.items[0].numeroAuto, "F-V1");
    assert.equal(byStatus.body.pagination.total, 3);
  });
});

test("GET /fines/:id retorna a multa; busca cross-tenant retorna 404", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "CCC3C33");
    const created = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "F-DET", orgao: "PRF" });

    const detailed = await requestJson(baseUrl, `/api/v1/fines/${created.id}`, {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    const crossTenant = await requestJson(baseUrl, `/api/v1/fines/${created.id}`, {
      headers: authHeaders(seed.tenantB, seed.financeB, "finance"),
    });

    assert.equal(detailed.status, 200);
    assert.equal(detailed.body.data.id, created.id);
    assert.equal(detailed.body.data.orgao, "PRF");
    assert.equal(crossTenant.status, 404);
    assert.equal(crossTenant.body.error.reason, "not_found");
  });
});

test("PATCH /fines/:id atualiza campos e desativa logicamente", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "DDD4D44");
    const created = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "F-UP", orgao: "DETRAN" });

    const updated = await requestJson(baseUrl, `/api/v1/fines/${created.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { orgao: "DER", descricao: "Revisada.", valor: 500 },
    });
    const deactivated = await requestJson(baseUrl, `/api/v1/fines/${created.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { is_active: false },
    });
    const inactiveList = await requestJson(baseUrl, "/api/v1/fines?is_active=false", {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    const activeList = await requestJson(baseUrl, "/api/v1/fines?is_active=true", {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });

    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.orgao, "DER");
    assert.equal(updated.body.data.valor, 500);
    assert.equal(deactivated.body.data.isActive, false);
    assert.equal(inactiveList.body.items.length, 1);
    assert.equal(inactiveList.body.items[0].id, created.id);
    assert.equal(activeList.body.items.length, 0);
  });
});

test("[R3.1] fluxo valido recebida -> em_recurso -> indeferida -> paga", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "FFF6F66");
    const created = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "F-FSM" });

    const recurso = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", created.id, { status: "em_recurso" });
    const indeferida = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", created.id, { status: "indeferida" });
    const paga = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", created.id, { status: "paga" });

    assert.equal(recurso.body.data.status, "em_recurso");
    assert.equal(indeferida.body.data.status, "indeferida");
    assert.equal(paga.body.data.status, "paga");
  });
});

test("[R3.1] cada transicao invalida retorna 422 invalid_status_transition", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "GGG7G77");

    // recebida -> deferida (pula em_recurso) inválido.
    const o1 = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "I-1" });
    const skipDeferida = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", o1.id, { status: "deferida" });

    // recebida -> indeferida inválido.
    const o2 = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "I-2" });
    const skipIndeferida = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", o2.id, { status: "indeferida" });

    // em_recurso -> paga inválido (precisa deferir/indeferir antes).
    const o3 = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "I-3" });
    await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", o3.id, { status: "em_recurso" });
    const recursoToPaga = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", o3.id, { status: "paga" });

    // deferida -> paga inválido (deferida só cancela).
    const o4 = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "I-4" });
    await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", o4.id, { status: "em_recurso" });
    await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", o4.id, { status: "deferida" });
    const deferidaToPaga = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", o4.id, { status: "paga" });

    // paga é terminal.
    const o5 = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "I-5" });
    await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", o5.id, { status: "paga" });
    const fromPaga = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", o5.id, { status: "em_recurso" });

    for (const response of [skipDeferida, skipIndeferida, recursoToPaga, deferidaToPaga, fromPaga]) {
      assert.equal(response.status, 422, JSON.stringify(response.body));
      assert.equal(response.body.error.reason, "invalid_status_transition");
      assert.equal(response.body.error.code, "FINE_INVALID");
    }
  });
});

test("[cancelamento] cancelar exige admin: finance 403; tenant_admin ok", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "HHH8H88");

    const forManager = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "C-1" });
    const byManager = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", forManager.id, { status: "cancelada" });

    const forAdmin = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "C-2" });
    const byAdmin = await patchStatus(baseUrl, seed.tenantA, seed.adminA, "tenant_admin", forAdmin.id, { status: "cancelada" });

    assert.equal(byManager.status, 403, JSON.stringify(byManager.body));
    assert.equal(byManager.body.error.reason, "cancel_requires_admin");
    assert.equal(byAdmin.status, 200, JSON.stringify(byAdmin.body));
    assert.equal(byAdmin.body.data.status, "cancelada");
  });
});

test("[R3.3] numero_auto duplicado no mesmo tenant retorna 409; mesmo numero em outro tenant retorna 201 (P6)", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleA = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "AAA9A99");
    const vehicleB = await createVehicle(baseUrl, seed.tenantB, seed.managerB, "BBB9B99");

    const first = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleA, numero_auto: "DUP-001", driver_id: seed.driverA.id }),
    });
    const duplicate = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleA, numero_auto: "DUP-001", driver_id: seed.driverA.id }),
    });
    const otherTenant = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantB, seed.financeB, "finance"),
      body: fineBody({ vehicle_id: vehicleB, numero_auto: "DUP-001", driver_id: seed.driverB.id }),
    });

    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
    assert.equal(duplicate.body.error.reason, "duplicate_numero_auto");
    assert.equal(otherTenant.status, 201, JSON.stringify(otherTenant.body));
  });
});

test("[driver] driver_id de outra organizacao retorna 400 invalid_driver_reference", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "III1I11");

    const crossDriver = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "DRV-X", driver_id: seed.driverB.id }),
    });

    assert.equal(crossDriver.status, 400, JSON.stringify(crossDriver.body));
    assert.equal(crossDriver.body.error.reason, "invalid_driver_reference");
  });
});

test("[isolamento] lista da organizacao B nunca contem itens da organizacao A", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleA = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "AAA1B11");
    const vehicleB = await createVehicle(baseUrl, seed.tenantB, seed.managerB, "BBB1C22");
    await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleA, numero_auto: "ISO-A1" });
    await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleA, numero_auto: "ISO-A2" });
    await createFine(baseUrl, seed.tenantB, seed.financeB, { vehicle_id: vehicleB, numero_auto: "ISO-B1" });

    const listA = await requestJson(baseUrl, "/api/v1/fines", { headers: authHeaders(seed.tenantA, seed.financeA, "finance") });
    const listB = await requestJson(baseUrl, "/api/v1/fines", { headers: authHeaders(seed.tenantB, seed.financeB, "finance") });

    assert.equal(listA.body.pagination.total, 2);
    assert.equal(listB.body.pagination.total, 1);
    assert.ok(listB.body.items.every((item: { vehicleId: string }) => item.vehicleId === vehicleB));
  });
});

test("[isolamento] POST forjando tenant_id no corpo e ignorado; registro pertence ao claim", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "MMM1M11");
    const created = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({
        vehicle_id: vehicleId,
        numero_auto: "FORGE-1",
        driver_id: seed.driverA.id,
        tenant_id: seed.tenantB.id,
        tenantId: seed.tenantB.id,
      }),
    });

    const fromClaim = await requestJson(baseUrl, `/api/v1/fines/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    const fromForged = await requestJson(baseUrl, `/api/v1/fines/${created.body.data.id}`, {
      headers: authHeaders(seed.tenantB, seed.financeB, "finance"),
    });

    assert.equal(created.status, 201);
    assert.equal(fromClaim.status, 200);
    assert.equal(fromForged.status, 404);
  });
});

test("[isolamento] vehicle_id de outra organizacao retorna 400 invalid_vehicle_reference", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleB = await createVehicle(baseUrl, seed.tenantB, seed.managerB, "NNN1N11");

    const crossVehicle = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleB, numero_auto: "XV-1" }),
    });

    assert.equal(crossVehicle.status, 400);
    assert.equal(crossVehicle.body.error.reason, "invalid_vehicle_reference");
  });
});

test("[rbac] finance cria (201); manager, operator e auditor 403; viewer/anonimo 403", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "OOO1O11");

    const asManager = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.managerA, "manager"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "RBAC-M", driver_id: seed.driverA.id }),
    });
    const asFinance = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "RBAC-F", driver_id: seed.driverA.id }),
    });
    const asOperator = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "RBAC-O" }),
    });
    const asAuditor = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.auditorA, "auditor"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "RBAC-AUD" }),
    });
    const asViewer = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.viewerA, "viewer"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "RBAC-V" }),
    });
    const anonymous = await requestJson(baseUrl, "/api/v1/fines", { method: "POST", body: fineBody({ vehicle_id: vehicleId, numero_auto: "RBAC-AN" }) });

    // Só o auditor consulta; o escritório não.
    const operatorRead = await requestJson(baseUrl, "/api/v1/fines", {
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
    });
    const auditorRead = await requestJson(baseUrl, "/api/v1/fines", {
      headers: authHeaders(seed.tenantA, seed.auditorA, "auditor"),
    });

    // D-DONO-0101-FROTA-TABELA-APROVADA: Multas é do Financeiro e do administrador; Gestor e escritório não a recebem.
    assert.equal(asManager.status, 403);
    assert.equal(asFinance.status, 201, JSON.stringify(asFinance.body));
    assert.equal(asOperator.status, 403);
    assert.equal(asAuditor.status, 403);
    assert.equal(asViewer.status, 403);
    assert.equal(anonymous.status, 403);
    assert.equal(operatorRead.status, 403);
    assert.equal(auditorRead.status, 200);
  });
});

test("[validacao] numero_auto/orgao/valor ausentes e status invalido retornam 400", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "PPP1P11");
    const headers = authHeaders(seed.tenantA, seed.financeA, "finance");

    const missingNumero = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers,
      body: { vehicle_id: vehicleId, data_infracao: DATA_INFRACAO, orgao: "DETRAN", valor: 10 },
    });
    const missingOrgao = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers,
      body: { vehicle_id: vehicleId, numero_auto: "V-NO-ORGAO", data_infracao: DATA_INFRACAO, valor: 10 },
    });
    const missingValor = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers,
      body: { vehicle_id: vehicleId, numero_auto: "V-NO-VALOR", data_infracao: DATA_INFRACAO, orgao: "DETRAN" },
    });
    const created = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "V-ENUM" });
    const badStatus = await patchStatus(baseUrl, seed.tenantA, seed.financeA, "finance", created.id, { status: "arquivada" });

    assert.equal(missingNumero.status, 400);
    assert.equal(missingNumero.body.error.reason, "required_field");
    assert.equal(missingOrgao.status, 400);
    assert.equal(missingOrgao.body.error.reason, "required_field");
    assert.equal(missingValor.status, 400);
    assert.equal(missingValor.body.error.reason, "required_field");
    assert.equal(badStatus.status, 400);
    assert.equal(badStatus.body.error.reason, "invalid_status");
  });
});

test("[R3.2] filtro due_within_days retorna apenas multas a vencer na janela", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "QQQ1Q11");
    const soon = new Date(Date.now() + 3 * MILLIS_PER_DAY).toISOString();
    const far = new Date(Date.now() + 60 * MILLIS_PER_DAY).toISOString();

    const dueSoon = await createFine(baseUrl, seed.tenantA, seed.financeA, {
      vehicle_id: vehicleId,
      numero_auto: "DUE-SOON",
      prazo_pagamento: soon,
    });
    await createFine(baseUrl, seed.tenantA, seed.financeA, {
      vehicle_id: vehicleId,
      numero_auto: "DUE-FAR",
      prazo_pagamento: far,
    });

    const dueWithin7 = await requestJson(baseUrl, "/api/v1/fines?due_within_days=7", {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });

    assert.equal(dueWithin7.body.pagination.total, 1, JSON.stringify(dueWithin7.body));
    assert.equal(dueWithin7.body.items[0].id, dueSoon.id);
  });
});

// ---------- Ω4C PR-07: condutor responsável → extrato · either/or · multa → contas a pagar · §2.8 · MUL-esc ----------

test("[MUL-01] multa com condutor responsável lança débito (fine/debit, amount = valor real) no extrato", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "RSP1A11");
    const operatorProfileId = await createOperatorProfile(baseUrl, seed.tenantA);

    const created = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "RSP-1", valor: 250.75, responsible_operator_profile_id: operatorProfileId }),
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.responsibleOperatorProfileId, operatorProfileId);
    assert.equal(created.body.data.disposition, "statement");

    // O extrato do profissional recebeu 1 débito fine com o valor REAL da multa.
    const ledger = await requestJson(baseUrl, `/api/v1/professional-statements?operatorProfileId=${operatorProfileId}`, {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    assert.equal(ledger.status, 200, JSON.stringify(ledger.body));
    assert.equal(ledger.body.items.length, 1);
    assert.equal(ledger.body.items[0].entryType, "fine");
    assert.equal(ledger.body.items[0].direction, "debit");
    assert.equal(ledger.body.items[0].amount, 250.75);
  });
});

test("[MUL-02] limpar o condutor responsável retira o débito do extrato (reversível)", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "RSP2A22");
    const operatorProfileId = await createOperatorProfile(baseUrl, seed.tenantA);
    const created = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "RSP-2", valor: 120, responsible_operator_profile_id: operatorProfileId }),
    });
    assert.equal(created.status, 201);

    const cleared = await requestJson(baseUrl, `/api/v1/fines/${created.body.data.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { responsible_operator_profile_id: null },
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.data.responsibleOperatorProfileId, null);
    assert.equal(cleared.body.data.disposition, "none");

    const ledger = await requestJson(baseUrl, `/api/v1/professional-statements?operatorProfileId=${operatorProfileId}`, {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    assert.equal(ledger.body.items.length, 0, "o débito foi retirado do extrato");
  });
});

test("[MUL-05] multa → contas a pagar por origem: POST 201 · GET badge · DELETE reversível", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "PAY1A11");
    const fine = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "PAY-1" });

    const launched = await requestJson(baseUrl, `/api/v1/fines/${fine.id}/payable`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { party_type: "supplier", party_name: "DETRAN-SP", amount: 100, due_date: "2026-08-01T00:00:00.000Z" },
    });
    assert.equal(launched.status, 201, JSON.stringify(launched.body));

    const badge = await requestJson(baseUrl, `/api/v1/fines/${fine.id}/payable`, {
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    assert.equal(badge.status, 200);
    assert.notEqual(badge.body.data, null);

    // Idempotência: 2º lançamento da MESMA multa → 409 source_already_launched.
    const dup = await requestJson(baseUrl, `/api/v1/fines/${fine.id}/payable`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { party_type: "supplier", party_name: "DETRAN-SP", amount: 100, due_date: "2026-08-01T00:00:00.000Z" },
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.reason, "source_already_launched");

    const retracted = await requestJson(baseUrl, `/api/v1/fines/${fine.id}/payable`, {
      method: "DELETE",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
    });
    assert.equal(retracted.status, 200, JSON.stringify(retracted.body));
  });
});

test("[MUL-01] either/or: com débito no extrato, lançar em contas a pagar → 409 fine_disposition_conflict", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "EOR1A11");
    const operatorProfileId = await createOperatorProfile(baseUrl, seed.tenantA);
    const created = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "EOR-1", responsible_operator_profile_id: operatorProfileId }),
    });
    assert.equal(created.status, 201);

    const payable = await requestJson(baseUrl, `/api/v1/fines/${created.body.data.id}/payable`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { party_type: "supplier", party_name: "DETRAN-SP", amount: 100, due_date: "2026-08-01T00:00:00.000Z" },
    });
    assert.equal(payable.status, 409, JSON.stringify(payable.body));
    assert.equal(payable.body.error.reason, "fine_disposition_conflict");
  });
});

test("[MUL-01] either/or reverso: com contas a pagar, atribuir responsável → 409 fine_disposition_conflict", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "EOR2A22");
    const operatorProfileId = await createOperatorProfile(baseUrl, seed.tenantA);
    const fine = await createFine(baseUrl, seed.tenantA, seed.financeA, { vehicle_id: vehicleId, numero_auto: "EOR-2" });

    const payable = await requestJson(baseUrl, `/api/v1/fines/${fine.id}/payable`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { party_type: "supplier", party_name: "DETRAN-SP", amount: 100, due_date: "2026-08-01T00:00:00.000Z" },
    });
    assert.equal(payable.status, 201);

    const assign = await requestJson(baseUrl, `/api/v1/fines/${fine.id}`, {
      method: "PATCH",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: { responsible_operator_profile_id: operatorProfileId },
    });
    assert.equal(assign.status, 409, JSON.stringify(assign.body));
    assert.equal(assign.body.error.reason, "fine_disposition_conflict");
  });
});

test("[MUL-03] condutor responsável de OUTRA organização → 400 invalid_operator_profile_reference", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "XRP1A11");
    const profileB = await createOperatorProfile(baseUrl, seed.tenantB); // pertence ao tenant B

    const crossResponsible = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "XRP-1", responsible_operator_profile_id: profileB }),
    });
    assert.equal(crossResponsible.status, 400, JSON.stringify(crossResponsible.body));
    assert.equal(crossResponsible.body.error.reason, "invalid_operator_profile_reference");
  });
});

test("[MUL-07/§2.8] DTO expõe responsibleOperatorProfileId + disposition; nunca tenant_id/CNH", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "S28A111");
    const operatorProfileId = await createOperatorProfile(baseUrl, seed.tenantA);
    const created = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.financeA, "finance"),
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "S28-1", responsible_operator_profile_id: operatorProfileId }),
    });
    assert.equal(created.status, 201);
    const serialized = JSON.stringify(created.body);
    assert.equal(created.body.data.tenant_id, undefined);
    assert.equal(created.body.data.tenantId, undefined);
    assert.equal(serialized.includes("tenant_id"), false);
    assert.equal(serialized.includes("cnh"), false);
    assert.equal(created.body.data.disposition, "statement");
  });
});

test("[MUL-esc] quem recebeu só multas (fines:create, SEM professional_statements:create) atribui mas o efeito é constrangido", async () => {
  await withFinesApi(async ({ baseUrl, seed }) => {
    const vehicleId = await createVehicle(baseUrl, seed.tenantA, seed.managerA, "ESC1A11");
    // Nenhum perfil da tabela aprovada tem multas sem extrato: o caso é o Financeiro com o acesso reduzido a multas.
    const finesOnly = {
      ...authHeaders(seed.tenantA, seed.financeA, "finance"),
      "x-permissions": "fines:read,fines:create,screen:fleet.fines,professional_statements:read,screen:fleet.statement",
    };
    const operatorProfileId = await createOperatorProfile(baseUrl, seed.tenantA);

    // (1) a pessoa NÃO pode escrever no razão diretamente (POST público exige professional_statements:create) → 403.
    const directWrite = await requestJson(baseUrl, "/api/v1/professional-statements", {
      method: "POST",
      headers: finesOnly,
      body: { operator_profile_id: operatorProfileId, direction: "debit", description: "arbitrário", amount: 9999, first_due_date: "2026-08-10" },
    });
    assert.equal(directWrite.status, 403, "sem professional_statements:create não escreve débito arbitrário");

    // (2) MAS pode atribuir o condutor responsável numa multa → o efeito de domínio (typed fine/debit, amount=valor)
    //     grava o débito, sem escalada (nem tipo/valor arbitrários).
    const created = await requestJson(baseUrl, "/api/v1/fines", {
      method: "POST",
      headers: finesOnly,
      body: fineBody({ vehicle_id: vehicleId, numero_auto: "ESC-1", valor: 77.7, responsible_operator_profile_id: operatorProfileId }),
    });
    assert.equal(created.status, 201);

    const ledger = await requestJson(baseUrl, `/api/v1/professional-statements?operatorProfileId=${operatorProfileId}`, {
      headers: finesOnly, // TEM read
    });
    assert.equal(ledger.status, 200);
    assert.equal(ledger.body.items.length, 1);
    assert.equal(ledger.body.items[0].entryType, "fine");
    assert.equal(ledger.body.items[0].direction, "debit");
    assert.equal(ledger.body.items[0].amount, 77.7, "efeito constrangido ao fine.valor real (não arbitrário)");
  });
});

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly managerA: User;
  readonly managerB: User;
  readonly operatorA: User;
  readonly financeA: User;
  readonly financeB: User;
  readonly auditorA: User;
  readonly viewerA: User;
  readonly driverA: User;
  readonly driverB: User;
};

type FinesApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
};

async function withFinesApi(callback: (context: FinesApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetFineRuntimeForTests },
    { resetVehicleRuntimeForTests },
    { resetOperatorProfileRuntimeForTests },
    { resetProfessionalStatementRuntimeForTests },
    { resetFinancialTitleRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/fines/index.js"),
    import("../src/modules/vehicles/index.js"),
    import("../src/modules/operator-profiles/index.js"),
    import("../src/modules/professional-statements/index.js"),
    import("../src/modules/financial-titles/financial-title.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  // Ω4C PR-07 — a multa agora aciona efeitos service→service (extrato + contas a pagar por origem). Resetar os
  // runtimes desses módulos entre casos evita vazamento de estado nos singletons de memória compartilhados.
  resetFineRuntimeForTests();
  resetVehicleRuntimeForTests();
  resetOperatorProfileRuntimeForTests();
  resetProfessionalStatementRuntimeForTests();
  resetFinancialTitleRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetFineRuntimeForTests();
    resetVehicleRuntimeForTests();
    resetOperatorProfileRuntimeForTests();
    resetProfessionalStatementRuntimeForTests();
    resetFinancialTitleRuntimeForTests();
  }
}

// Ω4C PR-07 — cria um Profissional (operator_profile) via API (tenant_admin tem operator_profiles:create). O
// extrato/condutor responsável é keyed por operator_profile_id (não driver_id/User). Como o RBAC de memória é
// dirigido pelo header de papel, basta um user id qualquer com papel tenant_admin.
async function createOperatorProfile(baseUrl: string, tenant: Tenant): Promise<string> {
  const created = await requestJson(baseUrl, "/api/v1/operator-profiles", {
    method: "POST",
    headers: { "x-tenant-id": tenant.id, "x-user-id": randomUUID(), "x-role": "tenant_admin" },
    body: { user_id: randomUUID(), full_name: "Condutor Responsável", phone: "11999990000" },
  });
  assert.equal(created.status, 201, `operator profile creation failed: ${JSON.stringify(created.body)}`);
  return created.body.data.id as string;
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string; readonly modules?: readonly string[] }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Fines A", modules: ["dashboard", "work_orders"] });
  const tenantB = service.createTenant({ name: "Tenant Fines B", modules: ["dashboard", "work_orders"] });
  const adminA = service.createUser({ tenantId: tenantA.id, name: "Admin A", email: "fine-admin-a@example.com", roles: ["tenant_admin"] });
  const managerA = service.createUser({ tenantId: tenantA.id, name: "Manager A", email: "fine-manager-a@example.com", roles: ["manager"] });
  const managerB = service.createUser({ tenantId: tenantB.id, name: "Manager B", email: "fine-manager-b@example.com", roles: ["manager"] });
  const operatorA = service.createUser({ tenantId: tenantA.id, name: "Operator A", email: "fine-operator-a@example.com", roles: ["operator"] });
  const financeA = service.createUser({ tenantId: tenantA.id, name: "Finance A", email: "fine-finance-a@example.com", roles: ["finance"] });
  const financeB = service.createUser({ tenantId: tenantB.id, name: "Finance B", email: "fine-finance-b@example.com", roles: ["finance"] });
  const auditorA = service.createUser({ tenantId: tenantA.id, name: "Auditor A", email: "fine-auditor-a@example.com", roles: ["auditor"] });
  const viewerA = service.createUser({ tenantId: tenantA.id, name: "Viewer A", email: "fine-viewer-a@example.com", roles: ["viewer"] });
  const driverA = service.createUser({ tenantId: tenantA.id, name: "Driver A", email: "fine-driver-a@example.com", roles: ["field_technician"] });
  const driverB = service.createUser({ tenantId: tenantB.id, name: "Driver B", email: "fine-driver-b@example.com", roles: ["field_technician"] });

  return { tenantA, tenantB, adminA, managerA, managerB, operatorA, financeA, financeB, auditorA, viewerA, driverA, driverB };
}

function fineBody(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    numero_auto: "AI-DEFAULT",
    data_infracao: DATA_INFRACAO,
    orgao: "DETRAN",
    valor: 100,
    ...overrides,
  };
}

async function createVehicle(baseUrl: string, tenant: Tenant, user: User, plate: string): Promise<string> {
  const created = await requestJson(baseUrl, "/api/v1/vehicles", {
    method: "POST",
    headers: authHeaders(tenant, user, "manager"),
    body: { base_yard_id: "00000000-0000-4000-8000-0000000000b1", plate, model: "Caminhao Guincho" },
  });

  assert.equal(created.status, 201, `vehicle creation failed: ${JSON.stringify(created.body)}`);

  return created.body.data.id as string;
}

async function createFine(
  baseUrl: string,
  tenant: Tenant,
  user: User,
  body: Record<string, unknown>,
): Promise<{ readonly id: string }> {
  const created = await requestJson(baseUrl, "/api/v1/fines", {
    method: "POST",
    headers: authHeaders(tenant, user, "finance"),
    body: fineBody({ driver_id: user.id, ...body }),
  });

  assert.equal(created.status, 201, `fine creation failed: ${JSON.stringify(created.body)}`);

  return { id: created.body.data.id as string };
}

async function patchStatus(
  baseUrl: string,
  tenant: Tenant,
  user: User,
  role: string,
  id: string,
  body: Record<string, unknown>,
) {
  return requestJson(baseUrl, `/api/v1/fines/${id}`, {
    method: "PATCH",
    headers: authHeaders(tenant, user, role),
    body,
  });
}

function authHeaders(tenant: Tenant, user: User, role: string): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
  } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();

  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
  };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.once("listening", resolve);
  });

  const address = server.address();

  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");

  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}
