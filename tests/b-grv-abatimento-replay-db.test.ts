import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("replay abatido exige DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL para executar a prova PostgreSQL.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = () => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const [{ createPrismaClient }, { createEphemeralRole: createRole }] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("./helpers/auth-identity-fixture.js"),
    ]);
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createRole(admin, connectionString!);
    const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    return { admin, role };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.role.drop();
    await h.admin.$disconnect();
  });

  async function seedTenant(admin: PrismaClient, tag: string, titleAmount = 100) {
    const suffix = randomUUID();
    const tenant = await admin.tenant.create({
      data: { name: `Replay ${tag} ${suffix}`, slug: `replay-${tag}-${suffix}` },
    });
    const user = await admin.user.create({
      data: {
        tenant_id: tenant.id,
        name: `Financeiro ${tag}`,
        email: `replay-${tag}-${suffix}@example.com`,
      },
    });
    // O título nasce sem pátio, e título sem pátio só se paga por quem vê a organização inteira.
    await concederOrganizacao(admin, tenant.id, user.id);
    const account = await admin.financialAccount.create({
      data: {
        tenant_id: tenant.id,
        name: `Conta ${tag}`,
        kind: "cash",
        currency: "BRL",
        is_active: true,
      },
    });
    const title = await admin.financialTitle.create({
      data: {
        tenant_id: tenant.id,
        direction: "receivable",
        party_type: "customer",
        party_name: `Cliente ${tag}`,
        amount: titleAmount,
        currency: "BRL",
        issue_date: new Date("2026-12-01T12:00:00Z"),
        due_date: new Date("2026-12-20T12:00:00Z"),
        status: "open",
        competencia: "2026-12",
        paid_amount: 0,
        abatement_amount: 0,
      },
    });
    return {
      tenantId: tenant.id,
      userId: user.id,
      accountId: account.id,
      titleId: title.id,
      actor: {
        tenantId: tenant.id,
        userId: user.id,
        roles: ["tenant_admin"] as const,
        permissions: [
          "financial_entries:read",
          "financial_entries:create",
          "financial_entries:update",
          "financial_entries:reverse",
          "financial_titles:read",
        ] as const,
      },
    };
  }

  async function runtimeFor(client: PrismaClient) {
    const [entries, entryPrisma, titles, titlePrisma, uow, abatements] = await Promise.all([
      import("../src/modules/financial-entries/financial-entry.service.js"),
      import("../src/modules/financial-entries/financial-entry-prisma.repository.js"),
      import("../src/modules/financial-titles/financial-title.service.js"),
      import("../src/modules/financial-titles/financial-title-prisma.repository.js"),
      import("../src/modules/financial-uow/financial-uow-prisma.js"),
      import("../src/modules/financial-entries/financial-abatement-prisma.repository.js"),
    ]);
    const entryRepository = new entryPrisma.RlsPrismaFinancialEntryRepository(client);
    const periodRepository = new titlePrisma.RlsPrismaFinancialPeriodCloseRepository(client);
    const titleRepository = new titlePrisma.RlsPrismaFinancialTitleRepository(client);
    const titleService = new titles.FinancialTitleService(
      titleRepository,
      periodRepository,
      async () => true,
      async () => new uow.PrismaFinancialUnitOfWork(client),
    );
    const abatementReader = new abatements.RlsPrismaFinancialAbatementRepository(client);
    const service = new entries.FinancialEntryService(
      entryRepository,
      periodRepository,
      new entryPrisma.RlsPrismaAccountReader(client),
      () => Promise.resolve(titleService),
      async () => new uow.PrismaFinancialUnitOfWork(client),
      undefined,
      {
        replayReader: entryRepository,
        abatementReader,
      },
    );
    return { service, abatements };
  }

  test("reexecuções sucessivas e após nova instância aplicam uma vez só", async () => {
    const h = await harness();
    const seed = await seedTenant(h.admin, "reexecucao");
    const body = {
      amount: 60,
      abatement_amount: 40,
      abatement_reason: "Acordo banco",
      account_id: seed.accountId,
      payment_method: "pix",
      client_action_id: randomUUID(),
    };
    const firstRuntime = await runtimeFor(h.role.client);
    const first = await firstRuntime.service.payTitle(seed.actor, seed.titleId, body);
    for (let index = 0; index < 2; index += 1) {
      await assert.rejects(
        () => firstRuntime.service.payTitle(seed.actor, seed.titleId, body),
        (error: unknown) => {
          const domain = error as { statusCode?: number; reason?: string; details?: { entry?: { id?: string } } };
          assert.equal(domain.statusCode, 409);
          assert.equal(domain.reason, "duplicate_payment");
          assert.equal(domain.details?.entry?.id, first.id);
          return true;
        },
      );
    }
    const secondRuntime = await runtimeFor(h.role.client);
    await assert.rejects(
      () => secondRuntime.service.payTitle(seed.actor, seed.titleId, body),
      (error: unknown) => {
        const domain = error as { statusCode?: number; reason?: string; details?: { entry?: { id?: string } } };
        assert.equal(domain.statusCode, 409);
        assert.equal(domain.reason, "duplicate_payment");
        assert.equal(domain.details?.entry?.id, first.id);
        return true;
      },
    );
    assert.equal(await h.admin.financialEntry.count({ where: { tenant_id: seed.tenantId, title_id: seed.titleId } }), 1);
    assert.equal(await h.admin.financialTitleAbatement.count({ where: { tenant_id: seed.tenantId, title_id: seed.titleId } }), 1);
    const title = await h.admin.financialTitle.findUniqueOrThrow({ where: { id: seed.titleId } });
    assert.equal(title.status, "paid");
    assert.equal(title.paid_amount.toFixed(2), "60.00");
    assert.equal(title.abatement_amount.toFixed(2), "40.00");
  });

  test("replay não enxerga abatimento de outra organização", async () => {
    const h = await harness();
    const [a, b, c] = await Promise.all([
      seedTenant(h.admin, "tenant-a"),
      seedTenant(h.admin, "tenant-b"),
      seedTenant(h.admin, "tenant-c"),
    ]);
    const createSettlement = async (seed: Awaited<ReturnType<typeof seedTenant>>, amount: number) => {
      const entry = await h.admin.financialEntry.create({
        data: {
          tenant_id: seed.tenantId,
          account_id: seed.accountId,
          title_id: seed.titleId,
          direction: "in",
          amount,
          currency: "BRL",
          payment_method: "pix",
          occurred_at: new Date("2026-12-15T12:00:00Z"),
          competencia: "2026-12",
          client_action_id: randomUUID(),
          created_by: seed.userId,
          updated_by: seed.userId,
        },
      });
      const abatement = await h.admin.financialTitleAbatement.create({
        data: {
          tenant_id: seed.tenantId,
          title_id: seed.titleId,
          settlement_entry_id: entry.id,
          amount,
          reason: `Abatimento ${seed.tenantId}`,
          created_by: seed.userId,
        },
      });
      return { entry, abatement };
    };
    const [, rowB, rowC] = await Promise.all([
      createSettlement(a, 11),
      createSettlement(b, 22),
      createSettlement(c, 33),
    ]);
    const cBefore = await h.admin.financialTitleAbatement.findUniqueOrThrow({ where: { id: rowC.abatement.id } });
    const { abatements } = await runtimeFor(h.role.client);
    const rlsReader = new abatements.RlsPrismaFinancialAbatementRepository(h.role.client) as {
      findBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<{ amount: number } | undefined>;
    };
    const adminReader = new abatements.PrismaFinancialAbatementRepository(h.admin) as {
      findBySettlementEntry(tenantId: string, settlementEntryId: string): Promise<{ amount: number } | undefined>;
    };
    assert.equal(await rlsReader.findBySettlementEntry(a.tenantId, rowB.entry.id), undefined, "RLS não cruza B");
    assert.equal(await adminReader.findBySettlementEntry(a.tenantId, rowB.entry.id), undefined, "filtro nominal não cruza B");
    assert.deepEqual(
      await h.admin.financialTitleAbatement.findUniqueOrThrow({ where: { id: rowC.abatement.id } }),
      cBefore,
      "organização C permanece controle intacto",
    );
  });
}
