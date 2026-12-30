import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { resetFinancialAccountRuntimeForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/index.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/index.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

async function json(baseUrl: string, path: string, tenantId: string, method = "GET", body?: unknown) {
  const userId = randomUUID();
  await grantOrganizationScope(tenantId, userId);
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "finance" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: JSON.parse(await response.text()) };
}

test("rotas e listas expõem abatimento sem somá-lo ao caixa", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  resetFinancialEntryRuntimeForTests(); resetFinancialAccountRuntimeForTests(); resetFinancialTitleRuntimeForTests();
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Org abatimento", modules: ["finance"] });
  const other = core.createTenant({ name: "Outra org", modules: ["finance"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const account = await json(baseUrl, "/api/v1/financial-accounts", tenant.id, "POST", { name: "Caixa" });
    const title = await json(baseUrl, "/api/v1/financial-titles", tenant.id, "POST", { account_id: account.body.data.id, direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 100, issue_date: "2026-12-01", due_date: "2026-12-20" });
    const paid = await json(baseUrl, `/api/v1/financial-titles/${title.body.data.id}/pay`, tenant.id, "POST", { amount: 60, abatement_amount: 40, abatement_reason: "Motivo privado", account_id: account.body.data.id, payment_method: "pix", client_action_id: randomUUID() });
    assert.equal(paid.status, 201);
    assert.equal(JSON.stringify(paid.body).includes("Motivo privado"), false, "motivo não vaza no corpo/auditoria pública");

    const detail = await json(baseUrl, `/api/v1/financial-titles/${title.body.data.id}`, tenant.id);
    assert.equal(detail.body.data.paidAmount, 60);
    assert.equal(detail.body.data.abatementAmount, 40);
    const settlements = await json(baseUrl, "/api/v1/financial-settlements?view=received", tenant.id);
    assert.equal(settlements.status, 200);
    assert.equal(settlements.body.items[0].amountCents, 6000);
    assert.equal(settlements.body.items[0].abatementCents, 4000);
    assert.equal(settlements.body.aggregate.amountCents, 6000, "total soma só dinheiro");

    const hidden = await json(baseUrl, `/api/v1/financial-titles/${title.body.data.id}`, other.id);
    assert.equal(hidden.status, 404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetFinancialEntryRuntimeForTests(); resetFinancialAccountRuntimeForTests(); resetFinancialTitleRuntimeForTests();
  }
});
