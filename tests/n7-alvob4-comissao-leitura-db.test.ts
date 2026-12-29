import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador } from "./helpers/users-seg-desativado-sessao.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const databaseUrl = process.env.DATABASE_URL;
const date = new Date("2026-06-05T12:00:00Z");

test("T-USR-40 e T-USR-41: listas, cifras e gravação por alcance via sessão real", async (t) => {
  assert.ok(databaseUrl, "DATABASE_URL é necessária para a suíte postgres");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const h = await montarSessaoReal(databaseUrl);
  t.after(() => desmontarSessaoReal(h));
  const { admin } = h;
  const { tenantId: tenant_id } = await novaOrganizacao(h, "alvob4");
  await admin.tenant.update({
    where: { id: tenant_id }, data: { modules: ["dashboard", "commissions", "finance", "patios"] },
  });

  const role = await admin.role.create({ data: { tenant_id, key: "manager", name: "Gestão", scope: "tenant" } });
  for (const key of ["commissions:read", "commissions:manage_policy", "tenant_settings:update"]) {
    const permission = await ensurePermission(admin, key);
    await admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
  }
  const restricted = await novoUsuario(h, tenant_id, "restrito", "manager");
  const wide = await novoUsuario(h, tenant_id, "amplo", "manager");
  const fixtureBranchId = await insertFilialSql(admin, tenant_id);
  const [yardA, yardB] = await Promise.all(["A", "B"].map(name =>
    admin.yard.create({ data: { tenant_id, branch_id: fixtureBranchId, name, address: "Rua de teste" } }),
  ));
  async function grant(user_id: string, ...yards: string[]) {
    if (yards.length === 0) {
      await admin.userAccessScope.create({
        data: { tenant_id, user_id, scope_type: "ORGANIZATION", created_by: user_id, updated_by: user_id },
      });
      return;
    }
    for (const yard_id of yards) {
      await admin.userAccessScope.create({
        data: { tenant_id, user_id, scope_type: "YARD", yard_id, created_by: user_id, updated_by: user_id },
      });
    }
  }
  await grant(restricted.userId, yardA.id);
  await grant(wide.userId);
  async function target(name: string, ...yards: string[]) {
    const { id } = await admin.user.create({
      data: { tenant_id, name, email: randomUUID() + "@example.invalid", status: "active" },
    });
    await grant(id, ...yards);
    return id;
  }
  const hidden = await target("A", yardB.id);
  const local = await target("B", yardA.id);
  const shared = await target("C", yardA.id, yardB.id);
  const visible = [restricted.userId, local, shared].sort();
  const missing = randomUUID();

  const session = await entrar(h, { tenantId: tenant_id, email: restricted.email, password: restricted.password });
  const organization = await entrar(h, { tenantId: tenant_id, email: wide.email, password: wide.password });
  async function request(path: string, body?: object, token = session.accessToken) {
    const response = await fetch(h.baseUrl + "/api/v1" + path, {
      method: body ? "PUT" : "GET",
      headers: { ...portador(token), "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  async function ok(path: string, body?: object, token?: string) {
    const response = await request(path, body, token);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body;
  }
  const rate = { rateType: "percent", rateValue: "12.50", reason: "Taxa sintética", expectedRuleId: null };
  const ratePath = (id: string) => "/commissions/rates/payees/" + id;
  const limitsPath = "/parties/external-lookups/limits";
  const policy = await admin.commissionPolicy.create({
    data: { tenant_id, name: "Teste", scope: "tenant", vertical: "field_services", effective_from: date },
  });
  const events = new Map<string, string>();
  async function calculation(payee_id: string, amount: string, status: string, created_at: Date, pendingReview = false) {
    const evt = await admin.commissionBasisEvent.create({ data: {
      tenant_id, source_type: "fixture", source_id: randomUUID(), source_event_name: "manual",
      idempotency_key: pendingReview ? "engine:wo:" + randomUUID() : randomUUID(),
      occurred_at: date, status: pendingReview ? "pending_review" : "received", payload: {},
    } });
    await admin.commissionCalculation.create({ data: {
      tenant_id, basis_event_id: evt.id, policy_id: policy.id, payee_id, amount,
      status, calculation_snapshot: {}, idempotency_key: randomUUID(), created_at,
    } });
    return evt.id;
  }

  const payees = [[restricted.userId, "1.23"], [local, "2.34"], [hidden, "9.99"], [shared, "3.45"]] as const;
  for (const [index, [id, amount]] of payees.entries()) {
    const createdAt = new Date(date.getTime() + index * 1_000);
    events.set(id, await calculation(id, amount, "approved", createdAt));
    await admin.commissionStatement.create({ data: {
      tenant_id, payee_id: id, period_start: date, period_end: date, total_amount: amount, created_at: createdAt,
    } });
    await ok(ratePath(id), rate, organization.accessToken);
    await ok(limitsPath + "/" + id, { daily_limit: 4 }, organization.accessToken);
  }

  const basis = await ok("/commissions/basis-events");
  assert.equal(basis.pagination.total, 3);
  assert.deepEqual(basis.items.map((row: { id: string }) => row.id).sort(), visible.map(id => events.get(id)).sort());
  for (const path of ["/commissions/calculations", "/commissions/payees", "/commissions/statements"]) {
    const page = await ok(path + "?limit=2");
    const next = await ok(path + "?limit=2&offset=2");
    assert.equal(page.pagination.total, 3, path);
    assert.equal(page.items.length, 2, path);
    assert.deepEqual([...page.items, ...next.items].map(row => row.payeeId).sort(), visible, path);
    assert.equal((await ok(path, undefined, organization.accessToken)).pagination.total, 4, path);
  }
  const rates = await ok("/commissions/rates");
  assert.deepEqual(rates.items.map((row: { payeeUserId: string }) => row.payeeUserId).sort(), visible);
  const limits = await ok(limitsPath + "?limit=1");
  assert.equal(limits.data.items.length, 1);
  const rest = await ok(limitsPath + "?limit=2&cursor=" + encodeURIComponent(limits.data.nextCursor));
  assert.deepEqual([...limits.data.items, ...rest.data.items].map(row => row.userId).sort(), visible);
  assert.equal(rest.data.nextCursor, null);

  await calculation(hidden, "0", "rejected", date, true);
  const period = "?from=2026-06-01&to=2026-06-30";
  const overview = (await ok("/commissions/overview" + period)).data;
  assert.equal(overview.toReceiveCents, "702");
  assert.equal(overview.counts.rejected, 0);
  assert.equal(overview.counts.review, 0);
  assert.equal(overview.byMonth.find((row: { month: string }) => row.month === "2026-06")?.calculatedCents, "702");
  assert.deepEqual(overview.topPayees.map((row: { payeeId: string }) => row.payeeId).sort(), visible);
  assert.equal((await ok("/commissions/overview" + period, undefined, organization.accessToken)).data.toReceiveCents, "1701");
  assert.equal((await ok("/commissions/statements/summary" + period)).data.totalCents, "702");
  assert.equal((await ok("/commissions/statements/summary" + period + "&payeeId=" + hidden)).data.totalCents, "0");
  assert.equal((await ok("/commissions/statements/summary" + period, undefined, organization.accessToken)).data.totalCents, "1701");

  const history = (id: string) => ratePath(id) + "/history";
  const detail = (id: string) => "/commissions/payees/" + id + "/overview";
  const beforeRules = () => admin.commissionPolicyRule.findMany({ where: { tenant_id }, orderBy: { id: "asc" } });
  const beforeLimits = () => admin.externalLookupLimit.findMany({ where: { tenant_id }, orderBy: { user_id: "asc" } });
  const before = await Promise.all([beforeRules(), beforeLimits()]);
  for (const [path, body] of [
    [history, undefined], [detail, undefined], [ratePath, rate], [(id: string) => limitsPath + "/" + id, { daily_limit: 9 }],
  ] as const) {
    const absent = await request(path(missing), body);
    assert.equal(absent.status, 404);
    assert.deepEqual(await request(path(hidden), body), absent);
  }
  for (const [path, body] of [[ratePath(shared), rate], [limitsPath + "/" + shared, { daily_limit: null }]] as const) {
    const refused = await request(path, body);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error.reason, "target_not_manageable");
  }
  assert.deepEqual(await Promise.all([beforeRules(), beforeLimits()]), before);
  await ok(history(shared));
  await ok(detail(shared));
  await ok(limitsPath + "/" + local, { daily_limit: 9 });
  const current = (await ok(history(local))).items[0];
  await ok(ratePath(local), { ...rate, rateValue: "13.00", expectedRuleId: current.ruleId });
});
