// B-PROV-MODELOS-PATIO — J01: assinatura tudo-ou-nada (teste -db).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import {
  provisionYardChecklistTemplates,
} from "../src/modules/checklists/yard-checklist.provisioning.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-PROV-MODELOS-PATIO-J01 · exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar os testes de J01.",
  });
} else {
  const NOW = new Date("2026-12-01T12:00:00-03:00");

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString!);
    return { admin, tenantIds: [] as string[], planIds: [] as string[] };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      for (const tid of h.tenantIds) {
        await h.admin.$executeRawUnsafe(
          `DELETE FROM tenant_subscription_addons WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(
          `DELETE FROM tenant_subscriptions WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(
          `DELETE FROM checklist_applicability_rules WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(
          `DELETE FROM checklist_template_components WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(
          `DELETE FROM checklist_templates WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = $1::uuid`, tid);
        await h.admin.$executeRawUnsafe(`DELETE FROM tenants WHERE id = $1::uuid`, tid);
      }
      for (const pid of h.planIds) {
        await h.admin.$executeRawUnsafe(
          `DELETE FROM subscription_plan_versions WHERE plan_id = $1::uuid`, pid);
        await h.admin.$executeRawUnsafe(
          `DELETE FROM subscription_plans WHERE id = $1::uuid`, pid);
      }
    } finally {
      await h.admin.$disconnect();
    }
  });

  async function newTenant(h: Harness, tag: string, modules: readonly string[]): Promise<string> {
    const slug = `j01-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, $2::text[]) RETURNING id`,
      slug, [...modules]);
    const id = rows[0]!.id;
    h.tenantIds.push(id);
    return id;
  }

  async function newPlan(
    h: Harness, kind: "base" | "addon_tracking",
    modules: readonly string[], validFrom = NOW,
  ): Promise<{ id: string; code: string }> {
    const code = `j01_${kind}_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO subscription_plans (code, kind, name) VALUES ($1, $2, $1) RETURNING id`,
      code, kind);
    const id = rows[0]!.id;
    h.planIds.push(id);
    await h.admin.$executeRawUnsafe(
      `INSERT INTO subscription_plan_versions
         (plan_id, version, valid_from, monthly_price, included_users, included_storage_gb,
          extra_user_price, extra_gb_price, per_vehicle_price, pricing_unit, modules)
       VALUES ($1::uuid, 1, $2::timestamptz, 1, 1, 1, 1, 1, $3::numeric, $4, $5::text[])`,
      id, validFrom,
      kind === "addon_tracking" ? "1" : null,
      kind === "addon_tracking" ? "per_vehicle" : "flat",
      [...modules]);
    return { id, code };
  }

  async function countSubscriptions(h: Harness, tenantId: string): Promise<number> {
    const rows = await h.admin.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM tenant_subscriptions WHERE tenant_id = $1::uuid`, tenantId);
    return rows[0]!.n;
  }

  async function modulesOf(h: Harness, tenantId: string): Promise<string[]> {
    const rows = await h.admin.$queryRawUnsafe<Array<{ modules: string[] }>>(
      `SELECT modules FROM tenants WHERE id = $1::uuid`, tenantId);
    return [...rows[0]!.modules].sort();
  }

  async function countYardModels(h: Harness, tenantId: string): Promise<number> {
    const rows = await h.admin.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM checklist_templates WHERE tenant_id = $1::uuid AND schema->>'kind' = 'yard_inspection'`,
      tenantId);
    return rows[0]!.n;
  }

  async function buildService(client: PrismaClient, failing: boolean) {
    const [
      { PrismaPlansRepository },
      { PrismaSubscriptionsRepository },
      { PrismaTenantLookup },
      { PrismaTenantModulesWriter },
      { SubscriptionsService },
    ] = await Promise.all([
      import("../src/modules/subscription-billing/plans/plans-prisma.repository.js"),
      import("../src/modules/subscription-billing/plans/subscriptions-prisma.repository.js"),
      import("../src/modules/subscription-billing/plans/tenant-lookup.prisma.js"),
      import("../src/modules/subscription-billing/plans/tenant-modules.prisma.js"),
      import("../src/modules/subscription-billing/plans/subscriptions.service.js"),
    ]);

    const writer = failing
      ? new PrismaTenantModulesWriter(client, async (tx, input) => {
          await provisionYardChecklistTemplates(tx, input);
          throw new Error("falha no meio do provisionamento");
        })
      : new PrismaTenantModulesWriter(client);

    return new SubscriptionsService(
      new PrismaSubscriptionsRepository(client),
      new PrismaPlansRepository(client),
      new PrismaTenantLookup(client),
      writer,
      () => NOW,
      (tenantId: string, work: any) => withTenantRls(client, tenantId, work),
    );
  }

  // J01-1: rollback + nova tentativa
  test("J01-1 · falha no provisionamento reverte a assinatura inteira e nova tentativa resolve", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "j01a", []);
    const base = await newPlan(h, "base", ["dashboard", "patios"]);

    // 1a tentativa: writer que falha
    const service1 = await buildService(h.admin, true);
    await assert.rejects(
      () => service1.putSubscription(tenantId, { planCode: base.code, validFrom: NOW, addons: [] }),
      /falha no meio/,
    );

    // Estado apos falha: NADA gravado
    const subsAfterFail = await countSubscriptions(h, tenantId);
    assert.equal(subsAfterFail, 0,
      `subscriptions deve ser 0 apos rollback, mas e ${subsAfterFail}`);
    const modsAfterFail = await modulesOf(h, tenantId);
    assert.deepEqual(modsAfterFail, [],
      `modules deve ser [] apos rollback, mas e ${JSON.stringify(modsAfterFail)}`);
    const modelsAfterFail = await countYardModels(h, tenantId);
    assert.equal(modelsAfterFail, 0,
      `models deve ser 0 apos rollback, mas e ${modelsAfterFail}`);

    // 2a tentativa: writer REAL resolve
    const service2 = await buildService(h.admin, false);
    await service2.putSubscription(tenantId, { planCode: base.code, validFrom: NOW, addons: [] });

    assert.equal(await countSubscriptions(h, tenantId), 1, "subscriptions deve ser 1");
    const modsAfterOk = await modulesOf(h, tenantId);
    assert.ok(modsAfterOk.includes("patios"), `modules deve conter patios, mas e ${JSON.stringify(modsAfterOk)}`);
    assert.equal(await countYardModels(h, tenantId), 4, "models deve ser 4");
  });

  // J01-2: vigente preservada
  test("J01-2 · falha no provisionamento preserva assinatura vigente", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "j01b", ["dashboard"]);

    // Plano vigente (anterior)
    const oldPlan = await newPlan(h, "base", ["dashboard"],
      new Date("2026-11-01T12:00:00-03:00"));
    await h.admin.$executeRawUnsafe(
      `INSERT INTO tenant_subscriptions (tenant_id, plan_id, valid_from, status, due_days)
       VALUES ($1::uuid, $2::uuid, $3::timestamptz, 'active', 10)`,
      tenantId, oldPlan.id, new Date("2026-11-01T12:00:00-03:00"));
    await h.admin.$executeRawUnsafe(
      `UPDATE tenants SET modules = ARRAY['dashboard']::text[] WHERE id = $1::uuid`, tenantId);

    // Novo plano com patios
    const newPlanRes = await newPlan(h, "base", ["dashboard", "patios"]);

    const service = await buildService(h.admin, true);
    await assert.rejects(
      () => service.putSubscription(tenantId, { planCode: newPlanRes.code, validFrom: NOW, addons: [] }),
      /falha no meio/,
    );

    // A vigente continua ativa
    const subs = await countSubscriptions(h, tenantId);
    assert.equal(subs, 1, `deve continuar com 1 assinatura, mas tem ${subs}`);

    const mods = await modulesOf(h, tenantId);
    assert.deepEqual(mods, ["dashboard"],
      `modules deve continuar ['dashboard'], mas e ${JSON.stringify(mods)}`);

    const models = await countYardModels(h, tenantId);
    assert.equal(models, 0, `models deve ser 0, mas e ${models}`);
  });
}
