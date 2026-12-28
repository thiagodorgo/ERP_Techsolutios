import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { PayoutLedgerFilter, PayoutLedgerReach, PayoutLedgerReader } from "../src/modules/payouts/payout-ledger.types.js";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

type Scope = { scopeType: "ORGANIZATION" } | { scopeType: "YARD"; resourceId: string };

async function setup(scopes: Scope[]) {
  const [{ default: express }, { createPayoutRouter }, { PayoutLedgerService }, { EmptyPayoutLedgerReader }, { getMemoryUserAccessScopeStoreForTests }] = await Promise.all([
    import("express"), import("../src/modules/payouts/payout.routes.js"), import("../src/modules/payouts/payout-ledger.service.js"),
    import("../src/modules/payouts/payout-ledger.types.js"), import("../src/modules/core-saas/services/user-access-scope.service.js"),
  ]);
  const tenantId = randomUUID(), userId = randomUUID();
  if (scopes.length > 0) await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: scopes as never });
  const empty = new EmptyPayoutLedgerReader();
  const reads: { reach: PayoutLedgerReach; filter?: PayoutLedgerFilter }[] = [];
  const reader: PayoutLedgerReader = {
    list: async (reach, filter) => { reads.push({ reach, filter }); return empty.list(); },
    summary: async (reach) => { reads.push({ reach }); return empty.summary(); },
    find: async (reach) => { reads.push({ reach }); return empty.find(); },
  };
  const app = express();
  app.use("/api/v1", createPayoutRouter(undefined, async () => new PayoutLedgerService(reader)));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts`;
  return {
    tenantId, reads,
    get: async (role: string, path = "") => {
      const response = await fetch(`${url}${path}`, { headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role } });
      return { status: response.status, body: await response.json() as Record<string, any> };
    },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

test("B-LEG-M05-10 (F1): a organização vem da sessão e quem é de um pátio só lê esse pátio", async () => {
  const yardId = randomUUID(), other = randomUUID();
  for (const [scopes, yardIds] of [[[{ scopeType: "YARD", resourceId: yardId }], [yardId]], [[{ scopeType: "ORGANIZATION" }], undefined], [[], []]] as [Scope[], string[] | undefined][]) {
    const h = await setup(scopes);
    try {
      const list = await h.get("finance", `?view=retained&yardId=${other}&plate=abc-1d23&month=2026-07&page=2&pageSize=10`);
      assert.deepEqual([list.status, list.body], [200, { items: [], page: 2, pageSize: 10, total: 0 }]);
      assert.equal((await h.get("finance", "/summary")).status, 200);
      assert.equal((await h.get("finance", `/${randomUUID()}`)).status, 404);
      assert.equal(h.reads.length, 3);
      for (const { reach } of h.reads) assert.deepEqual([reach.tenantId, reach.yardIds], [h.tenantId, yardIds]);
      assert.deepEqual(h.reads[0]!.filter, { view: "retained", yardId: other, plate: "ABC1D23", month: "2026-07", page: 2, pageSize: 10 });
    } finally { await h.close(); }
  }
});

test("B-LEG-M05-10 (F1): papel sem a permissão e identidade de plataforma são recusados antes de ler", async () => {
  const h = await setup([{ scopeType: "ORGANIZATION" }]);
  try {
    for (const path of ["", "/summary", `/${randomUUID()}`]) {
      for (const role of ["operator", "field_technician", "inventory", "super_admin", "platform_admin"]) assert.equal((await h.get(role, path)).status, 403, `${role} ${path}`);
      // A recusa da plataforma é pela identidade, não só pela falta da permissão: conceder a chave por engano não abre a leitura.
      for (const role of ["super_admin", "platform_admin"]) assert.equal((await h.get(role, path)).body.error.reason, "platform_identity_forbidden", `${role} ${path}`);
    }
    assert.equal(h.reads.length, 0);
    for (const role of ["tenant_admin", "finance", "manager", "auditor"]) assert.equal((await h.get(role, "/summary")).status, 200, role);
  } finally { await h.close(); }
});

test("B-LEG-M05-10 (F1): filtro desconhecido ou fora do formato é recusado, nunca ignorado", async () => {
  const h = await setup([{ scopeType: "ORGANIZATION" }]);
  try {
    for (const query of ["view=tudo", "yardId=1", "plate=---", "month=2026-13", "page=0", "pageSize=101", `tenantId=${randomUUID()}`]) assert.equal((await h.get("finance", `?${query}`)).status, 422, query);
    assert.equal((await h.get("finance", "/summary?view=retained")).status, 422);
    assert.equal((await h.get("finance", "/nao-e-um-id")).status, 404);
    assert.equal(h.reads.length, 0);
  } finally { await h.close(); }
});
