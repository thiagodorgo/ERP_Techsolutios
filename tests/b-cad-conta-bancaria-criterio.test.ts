import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

const bankDetails = { bankName: "Banco de Teste", agency: "0123", accountNumber: "0456-7" };
let server: Server | undefined;
let accountsUrl: string;
let token: string;
let tenantId: string;

before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Critérios da conta bancária", modules: ["dashboard", "finance"] });
  tenantId = tenant.id;
  const user = core.createUser({ tenantId, name: "Administração", email: "conta-criterio@example.com", roles: ["tenant_admin"] });
  await grantOrganizationScope(tenantId, user.id);
  token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: ["tenant_admin"] });

  const listener = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  server = listener;
  await new Promise<void>((resolve, reject) => {
    listener.once("listening", resolve);
    listener.once("error", reject);
  });
  accountsUrl = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/api/v1/financial-accounts`;
});

after(async () => {
  const listener = server;
  if (listener) {
    await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  }
});

async function request(method: string, body?: Record<string, unknown>, suffix = "") {
  const response = await fetch(`${accountsUrl}${suffix}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

for (const [property, criterion] of [["bankName", "bank"], ["agency", "agency"], ["accountNumber", "number"]] as const) {
  test(`T-32 · POST de conta bancária sem ${criterion} responde 422 e não grava`, async () => {
    const name = `Banco sem ${criterion}`;
    const details: Partial<typeof bankDetails> = { ...bankDetails };
    delete details[property];

    const created = await request("POST", { name, kind: "bank", ...details });
    const listed = await request("GET", undefined, `?include_inactive=true&search=${encodeURIComponent(name)}`);
    assert.equal(listed.status, 200);
    assert.equal(created.status, 422, `POST retornou ${created.status}; contas encontradas: ${listed.body.pagination.total}`);
    assert.equal(created.body.error.reason, "creation_requirement_missing");
    assert.equal(created.body.error.field, criterion);
    assert.deepEqual(listed.body.items, []);
    assert.equal(listed.body.pagination.total, 0);
  });
}

test("T-32 · POST de conta bancária completa preserva os dados e o saldo inicial", async () => {
  const created = await request("POST", { name: "Banco completo", kind: " BANK ", opening_balance: 150.25, ...bankDetails });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { kind, bankName, agency, accountNumber, openingBalance } = created.body.data;
  assert.equal(kind, "bank");
  assert.deepEqual({ bankName, agency, accountNumber }, bankDetails);
  assert.equal(openingBalance, 150.25);
});

test("T-32 · POST de carteira dispensa dados bancários", async () => {
  const created = await request("POST", { name: "Carteira digital", kind: "wallet" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.kind, "wallet");
});

test("T-32 · PATCH renomeia conta bancária antiga sem exigir os dados bancários", async () => {
  const { getMemoryFinancialAccountRepositoryForTests } = await import("../src/modules/financial-accounts/financial-account.service.js");
  const legacy = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Banco legado", kind: "bank", currency: "BRL", openingBalance: 50, status: "active", isActive: true,
  });

  const updated = await request("PATCH", { name: "Banco legado renomeado" }, `/${legacy.id}`);
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.data.name, "Banco legado renomeado");
  assert.equal(updated.body.data.kind, "bank");
  assert.equal(updated.body.data.openingBalance, 50);
});
