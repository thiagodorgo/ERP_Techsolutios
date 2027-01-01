import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

grantFleetScreensForRouteTests();

test("T-33: multa nova exige condutor ou responsável e só o responsável gera débito", async (t) => {
  const { createApp } = await import("../src/app.js");
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenant = core.createTenant({ name: "Critérios da multa", modules: ["dashboard", "work_orders"] });
  const admin = core.createUser({
    tenantId: tenant.id, name: "Admin", email: "fine-criteria-admin@example.com", roles: ["tenant_admin"],
  });
  const manager = core.createUser({
    tenantId: tenant.id, name: "Gestor", email: "fine-criteria-manager@example.com", roles: ["manager"],
  });
  const driver = store.saveUser({
    id: randomUUID(),
    tenantId: tenant.id,
    name: "Condutor",
    email: "fine-criteria-driver@example.com",
    roles: ["field_technician"],
    branchIds: [],
    teams: [],
    status: "active",
    createdAt: new Date(),
  });
  const finance = core.createUser({
    tenantId: tenant.id, name: "Financeiro", email: "fine-criteria-finance@example.com", roles: ["finance"],
  });

  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

  async function request(path: string, user: typeof admin, role: string, body?: unknown) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": tenant.id,
        "x-user-id": user.id,
        "x-role": role,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  const vehicle = await request("/vehicles", manager, "manager", {
    base_yard_id: "00000000-0000-4000-8000-0000000000b1",
    plate: "MUL1A33",
    model: "Caminhão",
  });
  assert.equal(vehicle.status, 201, JSON.stringify(vehicle.body));

  const profile = await request("/operator-profiles", admin, "tenant_admin", {
    user_id: driver.id,
    full_name: driver.name,
    phone: "11999990000",
  });
  assert.equal(profile.status, 201, JSON.stringify(profile.body));
  const operatorProfileId = profile.body.data.id;
  const ledgerPath = `/professional-statements?operatorProfileId=${operatorProfileId}`;
  const fineBody = {
    vehicle_id: vehicle.body.data.id,
    data_infracao: "2026-06-01T10:00:00.000Z",
    orgao: "DETRAN",
    valor: 250.75,
  };

  await t.test("sem os dois campos, retorna 422 e não grava multa nem lançamento", async () => {
    // D-DONO-0101-FROTA-TABELA-APROVADA: Multas é do Financeiro; o Gestor não a recebe.
    const rejected = await request("/fines", finance, "finance", { ...fineBody, numero_auto: "T33-SEM" });
    const fines = await request("/fines", finance, "finance");
    const ledger = await request(ledgerPath, finance, "finance");

    assert.equal(fines.status, 200, JSON.stringify(fines.body));
    assert.equal(ledger.status, 200, JSON.stringify(ledger.body));
    assert.deepEqual(
      [
        rejected.status,
        rejected.body.error?.reason,
        rejected.body.error?.field,
        fines.body.pagination.total,
        ledger.body.items.length,
      ],
      [422, "creation_requirement_missing", "driver_or_responsible", 0, 0],
    );
  });

  await t.test("só condutor retorna 201 e mantém o extrato vazio", async () => {
    const created = await request("/fines", finance, "finance", {
      ...fineBody, numero_auto: "T33-CONDUTOR", driverId: driver.id,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.driverId, driver.id);
    assert.equal(created.body.data.disposition, "none");
    const ledger = await request(ledgerPath, finance, "finance");
    assert.equal(ledger.status, 200, JSON.stringify(ledger.body));
    assert.deepEqual(ledger.body.items, []);
  });

  await t.test("só responsável retorna 201 e lança exatamente um débito da multa", async () => {
    const created = await request("/fines", finance, "finance", {
      ...fineBody, numero_auto: "T33-RESPONSAVEL", responsible_operator_profile_id: operatorProfileId,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.responsibleOperatorProfileId, operatorProfileId);
    assert.equal(created.body.data.disposition, "statement");
    const ledger = await request(ledgerPath, finance, "finance");
    assert.equal(ledger.status, 200, JSON.stringify(ledger.body));
    assert.equal(ledger.body.items.length, 1);
    const entry = ledger.body.items[0];
    assert.deepEqual(
      [entry.entryType, entry.direction, entry.sourceType, entry.description, entry.amount],
      ["fine", "debit", "fine", "Multa T33-RESPONSAVEL (DETRAN)", fineBody.valor],
    );
  });
});
