// B-GRAVE-ASS-ADDON-ATOMICO — assinatura, add-on e `tenants.modules` gravados num ATO SÓ (dinheiro).
// T-ASS-ATOM-1..5. Molde de montagem: `tests/ass-02-plans-modules-db.test.ts` (limpeza escopada por
// tenantIds/planIds), com o cliente construído pela fábrica única de conexão (B-DB-FUSO-UTC).
//
// Como a propriedade é provada: a falha é injetada no MÉTODO DO PRODUTO (repositório/escritor
// Prisma) DENTRO da transação do ato — delega primeiro, lança depois. É a ROTA que prova o
// rollback, nunca uma asserção de ordem física de varredura (lição #659). O que se afirma é o
// ESTADO no banco depois do erro: em erro, nada mudou.
//
// CARDINALIDADE DE ADD-ONS (divergência plano × domínio registrada no diário do bloco, emenda
// proposta E4): `PLAN_KINDS` é `["base","addon_tracking"]` (plan-types.ts:5) e `resolveAddons`
// recusa mais de um add-on de rastreamento por assinatura (subscriptions.service.ts:354-361, regra
// travada por T-PL-22 e T-ADD-7). O ato portanto tem SEMPRE 1 add-on, e a falha é injetada na 1ª
// chamada. A classe "escrita anterior do mesmo tipo é desfeita quando uma posterior falha" é
// coberta por T-ASS-ATOM-4 (2 organizações, falha na 2ª `writeModules`).
//
// O papel é efêmero NOSUPERUSER NOBYPASSRLS (como `tests/ass-08-lock-order-db.test.ts`): é o único
// arranjo em que a RLS existe de verdade, então a costura só fica verde se o GUC de tenant for
// setado na transação ambiente. As contagens de conferência usam a conexão administradora.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { withTenantRls } from "../src/database/rls.js";
import type { TenantSubscriptionAddon } from "../src/modules/subscription-billing/plans/plan-types.js";
import { PrismaPlansRepository } from "../src/modules/subscription-billing/plans/plans-prisma.repository.js";
import { PrismaSubscriptionsRepository } from "../src/modules/subscription-billing/plans/subscriptions-prisma.repository.js";
import type {
  CreateAddonRecord,
  SubscriptionsRepository,
} from "../src/modules/subscription-billing/plans/subscriptions.repository.js";
import { SubscriptionsService } from "../src/modules/subscription-billing/plans/subscriptions.service.js";
import { PrismaTenantLookup } from "../src/modules/subscription-billing/plans/tenant-lookup.prisma.js";
import { PrismaTenantModulesWriter } from "../src/modules/subscription-billing/plans/tenant-modules.prisma.js";
import {
  TenantModulesSynchronizer,
  type TenantModulesWriter,
} from "../src/modules/subscription-billing/plans/tenant-modules.sync.js";

const connectionString = process.env.DATABASE_URL;
const NOW = new Date("2026-11-05T12:00:00-03:00");
const YESTERDAY = new Date("2026-11-04T12:00:00-03:00");
const TOMORROW = new Date("2026-11-06T12:00:00-03:00");
const FAILURE_MESSAGE = "falha criada para o teste";

/** Estende o repositório de verdade e lança na N-ésima chamada do método alvo, DEPOIS de delegar. */
class FailingSubscriptionsRepository extends PrismaSubscriptionsRepository {
  failCreateAddonAt = 0;
  failCloseAddonAt = 0;
  createAddonCalls = 0;
  closeAddonCalls = 0;

  async createAddon(
    input: CreateAddonRecord,
    tx?: Prisma.TransactionClient,
  ): Promise<TenantSubscriptionAddon> {
    this.createAddonCalls += 1;
    const created = await super.createAddon(input, tx);
    if (this.failCreateAddonAt === this.createAddonCalls) throw new Error(FAILURE_MESSAGE);
    return created;
  }

  async closeAddon(
    tenantId: string,
    addonId: string,
    validTo: Date,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    this.closeAddonCalls += 1;
    await super.closeAddon(tenantId, addonId, validTo, tx);
    if (this.failCloseAddonAt === this.closeAddonCalls) throw new Error(FAILURE_MESSAGE);
  }
}

/** Estende o escritor de verdade e lança na N-ésima `writeModules`, DEPOIS de delegar. */
class FailingTenantModulesWriter extends PrismaTenantModulesWriter {
  failAt = 0;
  calls = 0;

  async writeModules(
    tenantId: string,
    modules: readonly string[],
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    this.calls += 1;
    await super.writeModules(tenantId, modules, tx);
    if (this.failAt === this.calls) throw new Error(FAILURE_MESSAGE);
  }
}

if (!connectionString) {
  test("B-GRAVE-ASS-ADDON-ATOMICO · atomicidade do ato exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar T-ASS-ATOM-1..5.",
  });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    // A fábrica única (`src/database/pg-connection.ts`) fixa `TimeZone=UTC` na sessão e é o único
    // caminho autorizado para construir o adapter: instanciar o adapter à mão aqui faria a catraca
    // G3 de `tests/db-fuso-utc-pontos-de-conexao.test.ts` crescer.
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const posture = (await admin.$queryRawUnsafe(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
      role.roleName,
    )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(
      posture,
      [{ rolsuper: false, rolbypassrls: false }],
      "o ato roda em papel NOSUPERUSER NOBYPASSRLS",
    );
    return {
      admin,
      client: role.client,
      role,
      tenantIds: [] as string[],
      planIds: [] as string[],
    };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    if (h.tenantIds.length > 0) {
      await h.admin.$executeRawUnsafe(
        `DELETE FROM tenant_subscription_addons WHERE tenant_id = ANY($1::uuid[])`,
        h.tenantIds,
      );
      await h.admin.$executeRawUnsafe(
        `DELETE FROM tenant_subscriptions WHERE tenant_id = ANY($1::uuid[])`,
        h.tenantIds,
      );
      await h.admin.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, h.tenantIds);
    }
    if (h.planIds.length > 0) {
      await h.admin.$executeRawUnsafe(
        `DELETE FROM subscription_plan_versions WHERE plan_id = ANY($1::uuid[])`,
        h.planIds,
      );
      await h.admin.$executeRawUnsafe(
        `DELETE FROM subscription_plans WHERE id = ANY($1::uuid[])`,
        h.planIds,
      );
    }
    await h.role.drop();
    await h.admin.$disconnect();
  });

  async function newTenant(h: Harness, tag: string): Promise<string> {
    const slug = `ass-atom-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY[]::text[]) RETURNING id`,
      slug,
    );
    const id = rows[0]!.id;
    h.tenantIds.push(id);
    return id;
  }

  async function newPlan(
    h: Harness,
    kind: "base" | "addon_tracking",
    modules: readonly string[],
    validFrom = NOW,
  ): Promise<{ id: string; code: string }> {
    const code = `assatom_${kind}_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO subscription_plans (code, kind, name) VALUES ($1, $2, $1) RETURNING id`,
      code,
      kind,
    );
    const id = rows[0]!.id;
    h.planIds.push(id);
    await h.admin.$executeRawUnsafe(
      `INSERT INTO subscription_plan_versions
         (plan_id, version, valid_from, monthly_price, included_users, included_storage_gb,
          extra_user_price, extra_gb_price, per_vehicle_price, pricing_unit, modules)
       VALUES ($1::uuid, 1, $2::timestamptz, 1, 1, 1, 1, 1, $3::numeric, $4, $5::text[])`,
      id,
      validFrom,
      kind === "addon_tracking" ? "1" : null,
      kind === "addon_tracking" ? "per_vehicle" : "flat",
      [...modules],
    );
    return { id, code };
  }

  /** O serviço com a costura REAL do caminho Prisma: uma transação por ato, sob o GUC da organização. */
  function subscriptionsService(
    h: Harness,
    repository: SubscriptionsRepository,
    writer: TenantModulesWriter,
  ): SubscriptionsService {
    return new SubscriptionsService(
      repository,
      new PrismaPlansRepository(h.client),
      new PrismaTenantLookup(h.client),
      writer,
      () => NOW,
      (tenantId, work) => withTenantRls(h.client, tenantId, work),
    );
  }

  /** A ressincronização com a costura real: N organizações da versão, UM ato. */
  function synchronizer(h: Harness, writer: TenantModulesWriter): TenantModulesSynchronizer {
    return new TenantModulesSynchronizer(
      new PrismaSubscriptionsRepository(h.client),
      new PrismaPlansRepository(h.client),
      writer,
      (work) => h.client.$transaction(work),
    );
  }

  async function subscriptionRows(
    h: Harness,
    tenantId: string,
  ): Promise<Array<{ status: string; validTo: Date | null }>> {
    const rows = (await h.admin.$queryRawUnsafe(
      `SELECT status, valid_to FROM tenant_subscriptions WHERE tenant_id = $1::uuid ORDER BY valid_from ASC`,
      tenantId,
    )) as Array<{ status: string; valid_to: Date | null }>;
    return rows.map((row) => ({ status: row.status, validTo: row.valid_to }));
  }

  async function addonValidTos(h: Harness, tenantId: string): Promise<Array<Date | null>> {
    const rows = (await h.admin.$queryRawUnsafe(
      `SELECT valid_to FROM tenant_subscription_addons WHERE tenant_id = $1::uuid ORDER BY valid_from ASC`,
      tenantId,
    )) as Array<{ valid_to: Date | null }>;
    return rows.map((row) => row.valid_to);
  }

  async function modulesOf(h: Harness, tenantId: string): Promise<string[]> {
    const rows = (await h.admin.$queryRawUnsafe(
      `SELECT modules FROM tenants WHERE id = $1::uuid`,
      tenantId,
    )) as Array<{ modules: string[] }>;
    return [...rows[0]!.modules].sort();
  }

  /** O ato rejeita com o ERRO INJETADO — nunca com timeout de transação (E3). */
  function assertInjectedError(error: unknown): boolean {
    assert.ok(error instanceof Error, `o ato rejeita com um Error (veio ${String(error)})`);
    assert.equal(error.constructor.name, "Error", `não é erro de timeout/Prisma (${error.message})`);
    assert.match(
      error.message,
      /falha criada para o teste/,
      `o erro rejeitado é o erro injetado (veio "${error.message}")`,
    );
    return true;
  }

  test("T-ASS-ATOM-1: putSubscription com falha em createAddon reverte o ato inteiro", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "atom1");
    const base = await newPlan(h, "base", ["dashboard", "users"]);
    const addon = await newPlan(h, "addon_tracking", ["tracking"]);
    const repository = new FailingSubscriptionsRepository(h.client);
    repository.failCreateAddonAt = 1;
    const service = subscriptionsService(h, repository, new PrismaTenantModulesWriter(h.client));

    await assert.rejects(
      service.putSubscription(tenantId, {
        planCode: base.code,
        validFrom: NOW,
        addons: [{ planCode: addon.code }],
      }),
      assertInjectedError,
    );

    assert.equal(repository.createAddonCalls, 1, "a chamada de createAddon entrou no ato");
    assert.deepEqual(await subscriptionRows(h, tenantId), [], "nenhuma assinatura fica gravada");
    assert.deepEqual(await addonValidTos(h, tenantId), [], "nenhum add-on fica gravado");
    assert.deepEqual(await modulesOf(h, tenantId), [], "nenhum módulo é entregue");
  });

  test("T-ASS-ATOM-2: putSubscription com vigente preservada sob falha de createAddon", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "atom2");
    const base = await newPlan(h, "base", ["dashboard"]);
    const addonA = await newPlan(h, "addon_tracking", ["tracking"]);
    const addonB = await newPlan(h, "addon_tracking", ["audit"]);
    const healthy = subscriptionsService(
      h,
      new PrismaSubscriptionsRepository(h.client),
      new PrismaTenantModulesWriter(h.client),
    );
    await healthy.putSubscription(tenantId, {
      planCode: base.code,
      validFrom: NOW,
      addons: [{ planCode: addonA.code }],
    });
    assert.deepEqual(await subscriptionRows(h, tenantId), [{ status: "active", validTo: null }]);

    const repository = new FailingSubscriptionsRepository(h.client);
    repository.failCreateAddonAt = 1;
    const service = subscriptionsService(h, repository, new PrismaTenantModulesWriter(h.client));
    await assert.rejects(
      service.putSubscription(tenantId, {
        planCode: base.code,
        validFrom: TOMORROW,
        addons: [{ planCode: addonB.code }],
      }),
      assertInjectedError,
    );

    assert.deepEqual(
      await subscriptionRows(h, tenantId),
      [{ status: "active", validTo: null }],
      "a vigente continua ativa: sem assinatura nova e sem fechamento da anterior",
    );
    assert.deepEqual(
      await addonValidTos(h, tenantId),
      [null],
      "só o add-on vigente existe: não foi fechado e nenhum add-on novo ficou",
    );
    assert.deepEqual(await modulesOf(h, tenantId), ["dashboard", "tracking"]);
  });

  test("T-ASS-ATOM-3: deleteSubscription com falha em closeAddon reverte o cancelamento", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "atom3");
    const base = await newPlan(h, "base", ["dashboard", "users"]);
    const addon = await newPlan(h, "addon_tracking", ["tracking"]);
    const healthy = subscriptionsService(
      h,
      new PrismaSubscriptionsRepository(h.client),
      new PrismaTenantModulesWriter(h.client),
    );
    await healthy.putSubscription(tenantId, {
      planCode: base.code,
      validFrom: NOW,
      addons: [{ planCode: addon.code }],
    });

    const repository = new FailingSubscriptionsRepository(h.client);
    repository.failCloseAddonAt = 1;
    const service = subscriptionsService(h, repository, new PrismaTenantModulesWriter(h.client));
    // valid_to > valid_from é CHECK do banco (tenant_subscriptions_valid_to_check): o encerramento
    // usa TOMORROW, senão quem falha é a constraint e não a falha injetada.
    await assert.rejects(
      service.deleteSubscription(tenantId, { validTo: TOMORROW }),
      assertInjectedError,
    );

    assert.equal(repository.closeAddonCalls, 1, "o closeAddon entrou no ato");
    assert.deepEqual(
      await subscriptionRows(h, tenantId),
      [{ status: "active", validTo: null }],
      "a assinatura continua ativa (nunca ended com add-on vivo)",
    );
    assert.deepEqual(await addonValidTos(h, tenantId), [null], "o add-on segue ativo");
    assert.deepEqual(await modulesOf(h, tenantId), ["dashboard", "tracking", "users"]);
  });

  test("T-ASS-ATOM-4: syncVersionEnteringToday com falha de escrita não ressincroniza nenhuma organização", async () => {
    const h = await harness();
    const tenantA = await newTenant(h, "atom4a");
    const tenantB = await newTenant(h, "atom4b");
    const base = await newPlan(h, "base", ["dashboard"], YESTERDAY);
    for (const tenantId of [tenantA, tenantB]) {
      await h.admin.$executeRawUnsafe(
        `INSERT INTO tenant_subscriptions (tenant_id, plan_id, valid_from)
         VALUES ($1::uuid, $2::uuid, $3::timestamptz)`,
        tenantId,
        base.id,
        YESTERDAY,
      );
      await h.admin.$executeRawUnsafe(
        `UPDATE tenants SET modules = ARRAY['dashboard']::text[] WHERE id = $1::uuid`,
        tenantId,
      );
    }

    const writer = new FailingTenantModulesWriter(h.client);
    writer.failAt = 2;
    await assert.rejects(
      synchronizer(h, writer).syncVersionEnteringToday(base.id, ["dashboard", "reports", "users"], NOW),
      assertInjectedError,
    );

    assert.equal(writer.calls, 2, "as duas organizações entraram no mesmo ato");
    assert.deepEqual(
      await modulesOf(h, tenantA),
      ["dashboard"],
      "nenhuma organização muda de módulos (a ordem de varredura não importa)",
    );
    assert.deepEqual(await modulesOf(h, tenantB), ["dashboard"], "a segunda também não mudou");
  });

  test("T-ASS-ATOM-5: fluxo feliz: PUT com add-on grava tudo; DELETE fecha tudo", async () => {
    const h = await harness();
    const tenantId = await newTenant(h, "atom5");
    const base = await newPlan(h, "base", ["dashboard", "users"]);
    const addon = await newPlan(h, "addon_tracking", ["audit", "tracking"]);
    const service = subscriptionsService(
      h,
      new PrismaSubscriptionsRepository(h.client),
      new PrismaTenantModulesWriter(h.client),
    );

    const view = await service.putSubscription(tenantId, {
      planCode: base.code,
      validFrom: NOW,
      addons: [{ planCode: addon.code }],
    });
    assert.equal(view.addons.length, 1, "o add-on volta na resposta do ato");
    assert.deepEqual(await subscriptionRows(h, tenantId), [{ status: "active", validTo: null }]);
    assert.deepEqual(await addonValidTos(h, tenantId), [null]);
    assert.deepEqual(await modulesOf(h, tenantId), ["audit", "dashboard", "tracking", "users"]);

    await service.deleteSubscription(tenantId, {
      validTo: TOMORROW,
      reason: "cancelado-pelo-teste",
    });
    const ended = await subscriptionRows(h, tenantId);
    assert.equal(ended.length, 1);
    assert.equal(ended[0]!.status, "ended", "a assinatura foi encerrada");
    assert.ok(ended[0]!.validTo instanceof Date, "valid_to foi gravado");
    const closedAddons = await addonValidTos(h, tenantId);
    assert.equal(closedAddons.length, 1);
    assert.ok(closedAddons[0] instanceof Date, "o add-on foi encerrado junto");
    // R-PLAN-3: o DELETE não apaga `tenants.modules`.
    assert.deepEqual(await modulesOf(h, tenantId), ["audit", "dashboard", "tracking", "users"]);
  });
}
