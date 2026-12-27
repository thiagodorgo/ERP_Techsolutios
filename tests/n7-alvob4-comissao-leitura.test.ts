import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaCommissionRepository } from "../src/modules/commissions/commission-prisma.repository.js";
import { InMemoryCommissionRepository } from "../src/modules/commissions/commission.repository.js";
import { CommissionService } from "../src/modules/commissions/commission.service.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryExternalLookupRepository } from "../src/modules/parties/external-lookup/external-lookup.repository.js";
import { ExternalLookupService } from "../src/modules/parties/external-lookup/external-lookup.service.js";

const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"] as const, permissions: [] };
const local = randomUUID();
const other = randomUUID();
const shared = randomUUID();
const missing = randomUUID();
const yard = randomUUID();
const otherYard = randomUUID();
const empty = resolveUserAccessScope([]);
const localScope = { ...empty, yardIds: new Set([yard]) };
const lookup = async () => ({
  actorScope: localScope,
  scopeOf: (id: string) => id === local ? localScope
    : id === other ? { ...empty, yardIds: new Set([otherYard]) }
    : id === shared ? { ...empty, yardIds: new Set([yard, otherYard]) }
    : empty,
});
const wide = async () => ({ actorScope: { ...empty, organizationWide: true }, scopeOf: () => empty });
const rate = { rateType: "percent", rateValue: "12.50", reason: "Taxa sintética", expectedRuleId: null };
const date = new Date("2026-06-05T12:00:00Z");
const query = { from: "2026-06-01", to: "2026-06-30" };

async function commission() {
  const repository = new InMemoryCommissionRepository();
  const service = new CommissionService(repository, undefined, lookup);
  const organization = new CommissionService(repository, undefined, wide);
  const events = new Map<string, string>();
  for (const [id, amount] of [[actor.userId, 1.23], [local, 2.34], [other, 9.99], [shared, 3.45]] as const) {
    repository.registerTenantUserForTests(actor.tenantId, id);
    await organization.upsertPayeeRate(actor, id, rate);
    const event = await repository.createBasisEvent({
      tenantId: actor.tenantId, sourceType: "fixture", sourceId: id,
      sourceEventName: "fixture.created", idempotencyKey: id,
      payload: {}, occurredAt: date, status: "received",
    });
    events.set(id, event.id);
    repository.seedStatementForTests({
      id: randomUUID(), tenantId: actor.tenantId, payeeId: id,
      periodStart: date, periodEnd: date, status: "open", totalAmount: amount,
      currency: "BRL", createdAt: date, updatedAt: date,
    });
    repository.seedCalculationForTests({
      tenantId: actor.tenantId, payeeId: id, amount, basisEventId: event.id, createdAt: date,
    });
  }
  return { repository, service, organization, events };
}

const visible = [actor.userId, local, shared].sort();

test("T-USR-40 basis events aplica o alcance antes da paginação", async () => {
  const { service, organization, events } = await commission();
  const result = await service.listBasisEvents(actor, { limit: 2 });
  assert.equal(result.total, 3);
  assert.equal(result.items.length, 2);
  const rest = await service.listBasisEvents(actor, { limit: 2, offset: 2 });
  assert.deepEqual([...result.items, ...rest.items].map(row => row.id).sort(), visible.map(id => events.get(id)).sort());
  assert.equal((await organization.listBasisEvents(actor, {})).total, 4);
});

test("T-USR-40 cálculos e favorecidos aplicam o alcance no total", async () => {
  const { service, organization } = await commission();
  for (const list of ["listCalculations", "listPayees", "listStatements"] as const) {
    const items = await service[list](actor, query);
    assert.equal(items.total, 3, list);
    assert.deepEqual(items.items.map(row => row.payeeId).sort(), visible);
    assert.equal((await organization[list](actor, query)).total, 4, list);
  }
  assert.equal((await service.listCalculations(actor, { ...query, payeeId: other })).total, 0);
  assert.deepEqual((await service.listMyCalculations(actor, query)).items.map(row => row.payeeId), [actor.userId]);
});

test("T-USR-40 resumo soma somente centavos visíveis", async () => {
  const { service, organization } = await commission();
  const summary = await service.summarizeStatements(actor, query);
  assert.equal(summary.totalCents, "702");
  assert.deepEqual(summary.items.map(row => row.payeeId).sort(), visible);
  assert.equal((await service.summarizeStatements(actor, { ...query, payeeId: other })).totalCents, "0");
  assert.equal((await organization.summarizeStatements(actor, query)).totalCents, "1701");
  assert.equal((await service.summarizeMyStatements(actor, query)).totalCents, "123");
});

test("T-USR-40 visão geral calcula indicadores com os mesmos favorecidos", async () => {
  const { repository, service, organization } = await commission();
  const event = await repository.insertEngineBasisEventIfAbsent({
    tenantId: actor.tenantId, policyId: randomUUID(), workOrderId: randomUUID(),
    sourceEventName: "fixture.review", idempotencyKey: "engine:wo:" + randomUUID(),
    occurredAt: date, status: "pending_review", payload: {},
  });
  assert.ok(event);
  repository.seedCalculationForTests({
    tenantId: actor.tenantId, payeeId: other, amount: 0, basisEventId: event,
    status: "rejected", createdAt: date,
  });
  const overview = await service.getOverview(actor, query);
  assert.equal(overview.reviewCount, 0);
  assert.equal(overview.rejectedCount, 0);
  assert.equal(overview.toReceiveCents, "702");
  assert.equal(overview.byMonth.find(row => row.month === "2026-06")?.calculatedCents, "702");
  assert.deepEqual(overview.topPayees.map(row => row.payeeId).sort(), visible);
  assert.equal((await organization.getOverview(actor, query)).toReceiveCents, "1701");
});

test("T-USR-40 lista taxas alcançáveis e mantém a leitura própria", async () => {
  const { service, organization } = await commission();
  assert.deepEqual((await service.listCurrentRates(actor)).map(row => row.payeeUserId).sort(), visible);
  assert.equal((await organization.listCurrentRates(actor)).length, 4);
  assert.equal((await service.getMyRate(actor))?.payeeUserId, actor.userId);
  assert.equal((await service.getMyOverview(actor, query)).payeeId, actor.userId);
});

function publicError(error: unknown) {
  assert.ok(error instanceof Error);
  assert.ok("statusCode" in error && "code" in error && "reason" in error);
  return { statusCode: error.statusCode, code: error.code, reason: error.reason, message: error.message };
}

async function sameMissing(call: (id: string) => Promise<unknown>, reason: string) {
  const expected = await call(missing).catch(publicError);
  assert.match(JSON.stringify(expected), /"statusCode":404/);
  assert.match(JSON.stringify(expected), new RegExp('"reason":"' + reason + '"'));
  await assert.rejects(call(other), error => {
    assert.deepEqual(publicError(error), expected);
    return true;
  });
}

test("T-USR-40 detalhe da comissão e histórico usam LER", async () => {
  const { service } = await commission();
  await sameMissing(id => service.getPayeeOverview(actor, id, query), "payee_not_found");
  await sameMissing(id => service.listPayeeRateHistory(actor, id), "payee_not_found");
  assert.equal((await service.getPayeeOverview(actor, shared, query)).payeeId, shared);
  assert.equal((await service.listPayeeRateHistory(actor, shared)).length, 1);
});

test("T-USR-40 gravação de taxa exige GERIR e preserva o estado recusado", async () => {
  const { service, organization } = await commission();
  const current = (await organization.listPayeeRateHistory(actor, shared))[0]!;
  const update = { ...rate, rateValue: "22.00", expectedRuleId: current.ruleId };
  const before = await organization.listCurrentRates(actor);
  await assert.rejects(service.upsertPayeeRate(actor, shared, update), { statusCode: 403, reason: "target_not_manageable" });
  assert.deepEqual(await organization.listCurrentRates(actor), before);
  await sameMissing(id => service.upsertPayeeRate(actor, id, rate), "payee_not_found");
  const localRate = (await organization.listPayeeRateHistory(actor, local))[0]!;
  const saved = await service.upsertPayeeRate(actor, local, { ...update, expectedRuleId: localRate.ruleId });
  assert.equal(saved.changed, true);
});

async function limits() {
  const repository = new InMemoryExternalLookupRepository();
  const provider = { ready: false, source: "fixture", unitCost: "0", currency: "BRL", async lookupOwnerByPlate(): Promise<never> { throw new Error("unused"); } };
  const scopes = { listByUserForTenant: async () => [] };
  const organization = new ExternalLookupService(repository, provider, scopes, () => date, wide);
  const service = new ExternalLookupService(repository, provider, scopes, () => date, lookup);
  for (const [index, id] of [other, local, shared, actor.userId].entries()) {
    repository.seedUser(actor.tenantId, id, String(index));
    await organization.configureDailyLimit(actor, id, index + 1);
  }
  return { repository, service, organization, provider, scopes };
}

test("T-USR-41 lista de tetos pagina após aplicar LER", async () => {
  const { service, organization } = await limits();
  const page = await service.listLimits(actor, 1, undefined);
  assert.deepEqual(page.items.map(row => row.userId), [local]);
  const next = await service.listLimits(actor, 2, page.nextCursor);
  assert.deepEqual(next.items.map(row => row.userId).sort(), [actor.userId, shared].sort());
  assert.equal(next.nextCursor, null);
  assert.equal((await organization.listLimits(actor, 10, undefined)).items.length, 4);
});

test("T-USR-41 escrita de teto exige GERIR, preserva o estado e aceita o pátio local", async () => {
  const { service, organization } = await limits();
  const before = await organization.listLimits(actor, 10, undefined);
  await assert.rejects(service.configureDailyLimit(actor, shared, 10), { statusCode: 403, reason: "target_not_manageable" });
  await sameMissing(id => service.configureDailyLimit(actor, id, 10), "not_found");
  assert.deepEqual(await organization.listLimits(actor, 10, undefined), before);
  assert.equal((await service.configureDailyLimit(actor, local, 10)).dailyLimit, 10);
});

test("T-USR-40 e T-USR-41 propagam falha da leitura de alcance", async () => {
  const unavailable = new Error("alcance indisponível");
  const fail = async () => { throw unavailable; };
  const { repository } = await commission();
  const { repository: lookupRepository, provider, scopes } = await limits();
  const commissions = new CommissionService(repository, undefined, fail);
  const external = new ExternalLookupService(lookupRepository, provider, scopes, () => date, fail);
  await assert.rejects(commissions.summarizeStatements(actor, query), unavailable);
  await assert.rejects(commissions.upsertPayeeRate(actor, shared, rate), unavailable);
  await assert.rejects(external.listLimits(actor, 1, undefined), unavailable);
  await assert.rejects(external.configureDailyLimit(actor, shared, 10), unavailable);
});

test("T-USR-40 Prisma inclui o conjunto permitido em cada consulta agregada", async () => {
  const reads = new Map<string, unknown>();
  function capture<T>(name: string, result: T) {
    return async ({ where }: { where: unknown }) => {
      reads.set(name, where);
      return result;
    };
  }
  const tx = {
    $queryRaw: async () => [],
    commissionCalculation: {
      groupBy: capture("summary", []),
      aggregate: capture("receivable", { _sum: { amount: null } }),
      count: capture("rejected", 0),
      findMany: capture("details", []),
    },
    commissionBasisEvent: { count: capture("review", 0) },
  } as unknown as ConstructorParameters<typeof PrismaCommissionRepository>[0];
  const repo = new PrismaCommissionRepository(tx);
  const input = { tenantId: actor.tenantId, allowedPayeeIds: visible };
  await repo.summarizeCalculationsByPayee(input);
  await repo.getOverview(input);
  const payee = { payee_id: { in: visible } };
  assert.deepEqual((reads.get("summary") as { AND?: unknown }).AND, payee, "groupBy do resumo");
  for (const name of ["receivable", "rejected", "details"]) {
    assert.deepEqual((reads.get(name) as { payee_id?: unknown }).payee_id, payee.payee_id, name);
  }
  assert.deepEqual((reads.get("review") as { calculations?: unknown }).calculations, {
    some: payee,
    none: { OR: [{ payee_id: null }, { payee_id: { notIn: visible } }] },
  });

  reads.delete("details");
  await repo.listPayees({ ...input, offset: 0, limit: 10 });
  assert.deepEqual((reads.get("details") as { payee_id?: unknown }).payee_id, payee.payee_id, "base dos totais por favorecido");
});
