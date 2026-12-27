import "dotenv/config";

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import express from "express";

import { acquireNamedLockExclusive } from "../src/database/financial-period-lock.js";
import { withTenantRls, withTenantRlsBudget } from "../src/database/rls.js";
import { usagePeriodLockKey } from "../src/modules/subscription-billing/metering/usage-period-lock.js";
import type { UsageSource } from "../src/modules/subscription-billing/statements/statement.inputs-provider.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const period = "2026-10";
const starts = new Date("2026-10-01T03:00:00Z");
const date = new Date("2026-10-31T00:00:00Z");
const measuredAt = new Date("2026-11-01T03:00:00Z");

type CloseResponse = {
  error?: { reason: string };
  data?: { closed: { id: string; totalAmount: string }[]; alreadyClosed: { id: string; totalAmount: string }[] };
};

function barrier() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { release = resolve; });
  return { reached, release };
}

test("T-N9-db-1 · POST close dá 409 sem gravar na disputa e fecha com a medição confirmada", {
  skip: !connectionString && "Requer DATABASE_URL de PostgreSQL migrado",
  timeout: 60_000,
}, async (t) => {
  const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: connectionString! }) });
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let tenantId: string | undefined;
  let planId: string | undefined;
  let server: Server | undefined;
  try {
    role = await createEphemeralRole(admin, connectionString!);
    const client = role.client;
    const tag = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({ data: { name: `N9 ${tag}`, slug: `n9-${tag}` } });
    tenantId = tenant.id;
    const plan = await admin.subscriptionPlan.create({ data: { code: `n9_${tag}`, kind: "base", name: "N9" } });
    planId = plan.id;
    await admin.subscriptionPlanVersion.create({
      data: {
        plan_id: plan.id, version: 1, valid_from: starts, monthly_price: 100,
        included_users: 1, included_storage_gb: 10, extra_user_price: 5, extra_gb_price: 2,
        pricing_unit: "flat", modules: ["dashboard"],
      },
    });
    await admin.tenantSubscription.create({ data: { tenant_id: tenant.id, plan_id: plan.id, valid_from: starts } });
    const usageKey = { tenant_id: tenant.id, date };
    await admin.tenantUsageDaily.create({
      data: { ...usageKey, active_users: 2, files_bytes: 0n, method_version: 1, measured_at: measuredAt, metadata: {} },
    });

    (globalThis as { prisma?: PrismaClient }).prisma = client;
    const [{ env }, factory, router, vault, { EnvVaultKeyProvider }] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/modules/subscription-billing/statements/statement.factory.js"),
      import("../src/modules/subscription-billing/statements/statements.platform.routes.js"),
      import("../src/modules/subscription-billing/vault/vault.factory.js"),
      import("../src/modules/subscription-billing/vault/vault-keys.js"),
    ]);
    env.CORE_SAAS_PERSISTENCE = "prisma";
    env.BILLING_PROVIDERS_ENABLED = false;
    vault.setVaultKeysForTests(new EnvVaultKeyProvider({
      BILLING_VAULT_KEY: randomBytes(32).toString("base64"), BILLING_VAULT_KEY_VERSION: "1",
    }));
    const { repository, usage } = await factory.createDefaultStatementRuntime();
    const app = express();
    app.use(express.json());
    app.use("/api/v1/platform/billing", router.createStatementsPlatformRouter());
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    const close = async () => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/platform/billing/statements/close`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-user-id": "usr_n9", "x-role": "super_admin" },
        body: JSON.stringify({ tenantId: tenant.id, period }),
      });
      return { status: response.status, body: await response.json() as CloseResponse };
    };

    const held = barrier();
    const finish = barrier();
    const writer = withTenantRlsBudget(client, tenant.id, {
      maxWait: 5_000, timeout: 30_000, lockTimeoutMs: 5_000, statementTimeoutMs: 5_000,
    }, async (tx) => {
      await acquireNamedLockExclusive(tx, usagePeriodLockKey(tenant.id, period));
      held.release();
      await finish.reached;
      await tx.tenantUsageDaily.update({ where: { tenant_id_date: usageKey }, data: { active_users: 5 } });
    });
    try {
      await Promise.race([held.reached, writer]);
      const occupied = await close();
      assert.equal(occupied.status, 409, JSON.stringify(occupied.body));
      assert.equal(occupied.body.error?.reason, "statement_busy");
      assert.deepEqual(await repository.listStatements(tenant.id), []);
    } finally {
      finish.release();
      await writer;
    }

    // Confirma a nova medição depois da leitura real e antes de devolver seu snapshot ao fechamento.
    const readUsage = usage.listUsageDays.bind(usage);
    const staleRead = t.mock.method(usage, "listUsageDays", async (...args: Parameters<UsageSource["listUsageDays"]>) => {
      const old = await readUsage(...args);
      assert.equal(old[0]?.activeUsers, 5);
      await withTenantRls(client, tenant.id, async (tx) => {
        await acquireNamedLockExclusive(tx, usagePeriodLockKey(tenant.id, period));
        await tx.tenantUsageDaily.update({ where: { tenant_id_date: usageKey }, data: { active_users: 8 } });
      });
      return old;
    });
    const stale = await close();
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.error?.reason, "statement_busy");
    staleRead.mock.restore();
    assert.deepEqual(await repository.listStatements(tenant.id), []);

    const closed = await close();
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.data?.closed[0]?.totalAmount, "135.00");
    const repeated = await close();
    assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
    assert.deepEqual(repeated.body.data?.alreadyClosed, closed.body.data?.closed);
  } finally {
    try {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
      if (tenantId) {
        await admin.auditLog.deleteMany({ where: { tenant_id: tenantId } });
        await admin.subscriptionStatement.deleteMany({ where: { tenant_id: tenantId } });
        await admin.tenantUsageDaily.deleteMany({ where: { tenant_id: tenantId } });
        await admin.tenantSubscription.deleteMany({ where: { tenant_id: tenantId } });
        await admin.tenant.delete({ where: { id: tenantId } });
      }
      if (planId) {
        await admin.subscriptionPlanVersion.deleteMany({ where: { plan_id: planId } });
        await admin.subscriptionPlan.delete({ where: { id: planId } });
      }
    } finally {
      try {
        await role?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  }
});
