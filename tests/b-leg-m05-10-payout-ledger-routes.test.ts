import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { PersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { PayoutLedgerFilter, PayoutLedgerReach, PayoutLedgerReader } from "../src/modules/payouts/payout-ledger.types.js";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

type Scope = { scopeType: "ORGANIZATION" } | { scopeType: "YARD"; resourceId: string };

async function setup(scopes: Scope[], resolveAuthorization?: PersistentAuthorizationResolver, ledgerReader?: PayoutLedgerReader) {
  const [{ default: express }, { createPayoutRouter }, { PayoutLedgerService }, { EmptyPayoutLedgerReader }, { getMemoryUserAccessScopeStoreForTests }] = await Promise.all([
    import("express"), import("../src/modules/payouts/payout.routes.js"), import("../src/modules/payouts/payout-ledger.service.js"),
    import("../src/modules/payouts/payout-ledger.types.js"), import("../src/modules/core-saas/services/user-access-scope.service.js"),
  ]);
  const tenantId = randomUUID(), userId = randomUUID();
  if (scopes.length > 0) await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: scopes as never });
  const empty = new EmptyPayoutLedgerReader();
  const reads: { reach: PayoutLedgerReach; filter?: PayoutLedgerFilter }[] = [];
  const reader: PayoutLedgerReader = ledgerReader ?? {
    list: async (reach, filter) => { reads.push({ reach, filter }); return empty.list(); },
    summary: async (reach) => { reads.push({ reach }); return empty.summary(); },
    find: async (reach) => { reads.push({ reach }); return empty.find(); },
  };
  const [{ attachAuthenticatedActor }, { signAccessToken }] = await Promise.all([
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createPayoutRouter(
    undefined, async () => new PayoutLedgerService(reader), resolveAuthorization,
  ));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts`;
  return {
    tenantId, reads,
    get: async (role: string, path = "") => {
      const response = await fetch(`${url}${path}`, { headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role } });
      return { status: response.status, body: await response.json() as Record<string, any> };
    },
    getWithSession: async (role: Role, path: string) => {
      const token = await signAccessToken({
        user_id: userId, tenant_id: tenantId, email: "payout-reader@example.invalid", roles: [role],
      });
      const response = await fetch(`${url}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      return response.status;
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
      assert.deepEqual([list.status, list.body], [200, { items: [], page: 2, pageSize: 10, total: 0, totalAmount: "0.00" }]);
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

test("B-LEG-M05-10 (G1): as três rotas exigem operação e tela na sessão moderna ou legada", async () => {
  const read: Permission = "payouts:read";
  const screen: Permission = "screen:finance.payouts";
  let role: Role = "finance";
  let permissions: Permission[] = [];
  // O resolvedor simula o conjunto efetivo entregue pelo RBAC após a autenticação JWT.
  const h = await setup([{ scopeType: "ORGANIZATION" }], async () => ({
    source: "persistent_rbac",
    roles: [role],
    permissions,
  }));
  try {
    const routes = [["", 200], ["/summary", 200], [`/${randomUUID()}`, 404]] as const;
    for (role of ["finance", "legacy_finance"] as const) {
      for (const [path, allowedStatus] of routes) {
        permissions = [read];
        assert.equal(await h.getWithSession(role, path), 403, `${role} ${path}: apenas operação`);
        permissions = [screen];
        assert.equal(await h.getWithSession(role, path), 403, `${role} ${path}: apenas tela`);
        permissions = [read, screen];
        assert.equal(await h.getWithSession(role, path), allowedStatus, `${role} ${path}: ambas`);
      }
    }
    assert.equal(h.reads.length, 6);
  } finally { await h.close(); }
});

test("T-D15SOC-INTENT: lista e detalhe devolvem a referencia da conferencia", async () => {
  const { RlsPrismaPayoutLedgerReader } = await import("../src/modules/payouts/payout-ledger.prisma.js");
  const payoutId = randomUUID();
  const intentId = randomUUID();
  let frozenYardPercentage: string | null = "80.000000";
  const payment = { intent_id: intentId, settled_at: new Date("2026-07-01T12:00:00Z"), paid_amount: "100.00" };
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async ({ text }: Prisma.Sql) => {
      if (text.includes('AS "total"')) return [{ total: 1, total_amount: "100.00" }];
      if (text.includes('AS "payout_id"')) return [{ ...payment, id: randomUUID(), payout_id: payoutId, kind: "share", status: "CALCULATED" }];
      if (text.includes('AS "organization_net"')) return [{ ...payment, id: payoutId, yard_percentage: frozenYardPercentage }];
      return [];
    },
  };
  const prisma = { $transaction: async (work: (db: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  const h = await setup([{ scopeType: "ORGANIZATION" }], undefined, new RlsPrismaPayoutLedgerReader(prisma));
  try {
    const list = await h.get("finance");
    const detail = await h.get("finance", `/${payoutId}`);
    assert.deepEqual([list.status, detail.status], [200, 200]);
    assert.deepEqual([list.body.items[0].payoutId, detail.body.id], [payoutId, payoutId]);
    assert.deepEqual([list.body.items[0].intentId, detail.body.intentId], [intentId, intentId]);
    assert.equal(detail.body.calculation.yardPercentage, "80.000000");
    frozenYardPercentage = "0.000000";
    assert.equal((await h.get("finance", `/${payoutId}`)).body.calculation.yardPercentage, "0.000000");
    frozenYardPercentage = null;
    assert.equal((await h.get("finance", `/${payoutId}`)).body.calculation.yardPercentage, null);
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

test("T-GAVREP-01: resumo publica quedas a partir de 20%, sem arredondar centavos", async () => {
  const { RlsPrismaPayoutLedgerReader } = await import("../src/modules/payouts/payout-ledger.prisma.js");
  const rows = [
    { amount_cents: "8001", previous_amount_cents: "10000", closed: true },
    { amount_cents: "8000", previous_amount_cents: "10000", closed: true },
    { amount_cents: "10001", previous_amount_cents: "10000", closed: true },
    { amount_cents: "0", previous_amount_cents: "0", closed: true },
    { amount_cents: "0", previous_amount_cents: null, closed: true },
    { amount_cents: "0", previous_amount_cents: "10000", closed: false },
    { amount_cents: "8000000000000001", previous_amount_cents: "10000000000000000", closed: true },
  ].map((row, index) => ({
    ...row, yard_id: String(index), month: "2026-06",
  }));
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async ({ text }: Prisma.Sql) => text.includes('AS "previous_amount_cents"') ? rows : [],
  };
  const prisma = { $transaction: async (work: (db: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
  const h = await setup([{ scopeType: "ORGANIZATION" }], undefined, new RlsPrismaPayoutLedgerReader(prisma));
  try {
    const summary = await h.get("finance", "/summary");
    assert.equal(summary.status, 200);
    assert.deepEqual(summary.body.yardMonthlyPayouts?.map(({ dropAlert }: { dropAlert: boolean }) => dropAlert),
      [false, true, false, false, false, false, false]);
    assert.deepEqual(summary.body.yardMonthlyPayouts[1], {
      yardId: "1", month: "2026-06", closed: true, payoutCents: "8000", previousPayoutCents: "10000", dropAlert: true,
    });
    assert.equal(summary.body.yardMonthlyPayouts[6].payoutCents, "8000000000000001");
  } finally { await h.close(); }
});
