import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import type { PlansRepository } from "../src/modules/subscription-billing/plans/plans.repository.js";
import type { SubscriptionPlanVersion, TenantSubscription } from "../src/modules/subscription-billing/plans/plan-types.js";
import type { SubscriptionsRepository } from "../src/modules/subscription-billing/plans/subscriptions.repository.js";
import {
  EMPTY_BINDINGS_SOURCE,
  RepositoryStatementInputsProvider,
  type UsageSource,
} from "../src/modules/subscription-billing/statements/statement.inputs-provider.js";
import type { UsageDayRow } from "../src/modules/subscription-billing/statements/statement.inputs.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementError } from "../src/modules/subscription-billing/statements/statement.types.js";

const beforeMidnight = new Date("2026-11-01T02:59:59Z");
const afterMidnight = new Date("2026-11-01T03:00:00Z");
const validFrom = new Date("2026-09-01T03:00:00Z");
const closeInput = { tenantId: "org-a", period: "2026-10", now: afterMidnight, actorId: null, source: "manual" } as const;

const usageDay = (activeUsers: number): UsageDayRow => ({
  date: "2026-10-31", activeUsers, dbBytesEstimated: null, filesBytes: 0n,
});
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const fingerprint = (activeUsers: number) => digest(`2026-10-31|${activeUsers}|-|0`);
const busy = (error: unknown) => error instanceof StatementError && error.statusCode === 409 && error.reason === "statement_busy";

function provider(usage: UsageSource) {
  const subscription = {
    id: "sub", planId: "plan", validFrom, validTo: null, dueDays: 10,
    monthlyPriceOverrideCents: null, includedUsersOverride: null, includedStorageGbOverride: null,
    extraUserPriceOverrideCents: null, extraGbPriceOverrideCents: null,
  } as TenantSubscription;
  const version = {
    id: "version", planId: "plan", validFrom, validTo: null, monthlyPriceCents: 31_000,
    includedUsers: 1, includedStorageGb: 5, extraUserPriceCents: 200, extraGbPriceCents: 300,
    perVehiclePriceCents: null,
  } as SubscriptionPlanVersion;
  return new RepositoryStatementInputsProvider(
    { async listSubscriptions() { return [subscription]; }, async listAddons() { return []; } } as Pick<SubscriptionsRepository, "listSubscriptions" | "listAddons"> as SubscriptionsRepository,
    { async listVersions() { return [version]; } } as Pick<PlansRepository, "listVersions"> as PlansRepository,
    { async getTenantById() { return null; } },
    usage,
    EMPTY_BINDINGS_SOURCE,
  );
}

test("T-N9-1 · provedor ready inclui impressão ordenada, exata e também no mês vazio", async () => {
  let rows: UsageDayRow[] = [
    usageDay(2),
    { date: "2026-10-01", activeUsers: null, dbBytesEstimated: 9007199254740993n, filesBytes: null },
    { ...usageDay(99), date: "2026-11-01" },
  ];
  const inputs = provider({ async listUsageDays() { return rows; } });
  const resolved = await inputs.resolve(closeInput.tenantId, closeInput.period, { pin: null });
  assert.equal(resolved.kind, "ready");
  assert.equal(resolved.usageFingerprint, digest("2026-10-01|-|9007199254740993|-\n2026-10-31|2|-|0"));
  rows = [];
  const empty = await inputs.resolve(closeInput.tenantId, closeInput.period, { pin: null });
  assert.equal(empty.kind, "ready");
  assert.equal(empty.usageFingerprint, digest(""));
});

test("T-N9-2 · trava de medição ocupada dá 409 antes de criar o demonstrativo", async () => {
  const repository = new InMemoryStatementRepository(() => afterMidnight, () => ({ locked: false, fingerprint: null }));
  const service = new StatementService(repository, provider({ async listUsageDays() { return [usageDay(2)]; } }), { async record() {} });
  await assert.rejects(service.close(closeInput), busy);
  assert.deepEqual(await repository.listStatements(closeInput.tenantId), []);
});

test("T-N9-3 · uso gravado entre a leitura e a trava dá 409, e a repetição cobra o valor maior", async () => {
  let measuredUsers = 2;
  const inputs = provider({ async listUsageDays() { return [usageDay(measuredUsers)]; } });
  const repository = new InMemoryStatementRepository(() => afterMidnight, () => {
    measuredUsers = 5;
    return { locked: true, fingerprint: fingerprint(measuredUsers) };
  });
  const service = new StatementService(repository, inputs, { async record() {} });
  await assert.rejects(service.close(closeInput), busy);
  assert.deepEqual(await repository.listStatements(closeInput.tenantId), []);
  const retry = await service.close(closeInput);
  assert.equal(retry.kind, "closed");
  assert.equal(retry.statement.totalCents, 31_800);
  const repeat = await service.close(closeInput);
  assert.equal(repeat.kind, "already_closed");
  assert.deepEqual(repeat.statement, retry.statement);
});

test("T-N9-4 · refechamento também recusa uso alterado e preserva o demonstrativo reaberto", async () => {
  let measuredUsers = 2;
  let commitOnLock = false;
  const repository = new InMemoryStatementRepository(() => afterMidnight, () => {
    if (commitOnLock) measuredUsers = 6;
    return { locked: true, fingerprint: fingerprint(measuredUsers) };
  });
  const service = new StatementService(repository, provider({ async listUsageDays() { return [usageDay(measuredUsers)]; } }), { async record() {} });
  const initial = await service.close(closeInput);
  assert.equal(initial.kind, "closed");
  assert.equal(initial.statement.totalCents, 31_200);
  const reopened = await service.reopen({
    tenantId: closeInput.tenantId, statementId: initial.statement.id, reason: "Revisão das medições",
    actorId: "operator", now: afterMidnight,
  });
  commitOnLock = true;
  const skipped = await service.close({ ...closeInput, source: "job" });
  assert.equal(skipped.kind, "skipped");
  measuredUsers = 2;
  await assert.rejects(service.close(closeInput), busy);
  assert.deepEqual(await repository.listStatements(closeInput.tenantId), [reopened]);
  const retry = await service.close(closeInput);
  assert.equal(retry.kind, "closed");
  assert.equal(retry.statement.totalCents, 32_000);
});

test("T-N9-5 · a segunda organização começa no dia novo e nunca grava no mês anterior", async (t) => {
  const { env } = await import("../src/config/env.js");
  const { runSubscriptionMeasureDaily } = await import("../src/modules/subscription-billing/subscription-billing.jobs.js");
  const original = env.CORE_SAAS_PERSISTENCE;
  const prismaGlobal = globalThis as { prisma?: unknown };
  const originalPrisma = prismaGlobal.prisma;
  const originalUrl = process.env.DATABASE_URL;
  t.after(() => {
    env.CORE_SAAS_PERSISTENCE = original;
    if (originalPrisma === undefined) delete prismaGlobal.prisma;
    else prismaGlobal.prisma = originalPrisma;
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  let clock = beforeMidnight;
  let onLock = (_key: string) => {};
  const writes: string[][] = [];
  const locks: string[] = [];
  const tenants = [{ id: "org-a", slug: "a" }, { id: "org-b", slug: "b" }];
  prismaGlobal.prisma = {
    tenant: { async findMany() { return tenants; } },
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      let tenantId: string;
      return work({
        async $executeRaw(sql: TemplateStringsArray, value: string) {
          if (sql[0].includes("app.current_tenant_id")) tenantId = value;
          if (sql[0].includes("pg_advisory_xact_lock")) {
            locks.push(value);
            onLock(value);
          }
          return 0;
        },
        async $queryRaw(sql: TemplateStringsArray, ...params: unknown[]) {
          const query = sql.join("?");
          if (query.includes("current_setting")) return [{ setting: tenantId }];
          if (query.includes("FROM users")) return [{ tenant_id: tenantId }];
          if (query.includes("FROM vehicle_tracking_bindings")) return [{ n: 0 }];
          if (query.includes("INSERT INTO tenant_usage_daily")) {
            const [id, date] = params as [string, string];
            writes.push([id, date]);
            if (id === "org-a") clock = afterMidnight;
            return [{ tenant_id: id, date: new Date(date) }];
          }
          throw new Error(`SQL inesperado: ${query}`);
        },
        async $executeRawUnsafe() { return 0; },
        async $queryRawUnsafe() { return [{ bytes: 0n, without_size: 0 }]; },
        user: { async count() { return 1; } },
      });
    },
  };
  env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.DATABASE_URL = "postgresql://localhost:1/unused";

  const result = await runSubscriptionMeasureDaily(beforeMidnight, { clock: () => clock });
  assert.deepEqual(result.failures, []);
  assert.deepEqual(writes, [["org-a", "2026-10-31"], ["org-b", "2026-11-01"]]);
  assert.deepEqual(locks, ["subscription_usage:org-a:2026-10", "subscription_usage:org-b:2026-11"]);

  writes.length = 0;
  locks.length = 0;
  clock = beforeMidnight;
  tenants.pop();
  onLock = () => { clock = afterMidnight; };
  const retried = await runSubscriptionMeasureDaily(beforeMidnight, { clock: () => clock });
  assert.deepEqual(retried.failures, []);
  assert.deepEqual(writes, [["org-a", "2026-11-01"]]);
  assert.deepEqual(locks, ["subscription_usage:org-a:2026-10", "subscription_usage:org-a:2026-11"]);

  writes.length = 0;
  locks.length = 0;
  clock = beforeMidnight;
  onLock = () => { clock = locks.length === 1 ? afterMidnight : new Date("2026-11-02T03:00:00Z"); };
  const exhausted = await runSubscriptionMeasureDaily(beforeMidnight, { clock: () => clock });
  assert.deepEqual(exhausted.failures, [{ tenantId: "org-a", code: "usage_day_changed" }]);
  assert.deepEqual(writes, []);
  assert.deepEqual(locks, ["subscription_usage:org-a:2026-10", "subscription_usage:org-a:2026-11"]);
});
