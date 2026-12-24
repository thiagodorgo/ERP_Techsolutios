import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Client } from "pg";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T15 exige DATABASE_URL e PostgreSQL migrado", { skip: "Defina DATABASE_URL para a prova de banco." });
} else {
  test("falha pela rota não grava dinheiro título ou abatimento", async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    const [
      { prisma },
      entryModule,
      { createPrismaFinancialEntryRepository, createPrismaAccountReader },
      { createPrismaFinancialPeriodCloseRepository },
      titleModule,
      { createPrismaFinancialUnitOfWork },
    ] = await Promise.all([
      import("../src/database/prisma.js"),
      import("../src/modules/financial-entries/financial-entry.service.js"),
      import("../src/modules/financial-entries/financial-entry-prisma.repository.js"),
      import("../src/modules/financial-titles/financial-title-prisma.repository.js"),
      import("../src/modules/financial-titles/financial-title.service.js"),
      import("../src/modules/financial-uow/financial-uow-prisma.js"),
    ]);
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const accountId = randomUUID();
    const titleId = randomUUID();
    await prisma.tenant.create({ data: { id: tenantId, name: "T15 abatimento", slug: `t15-${tenantId}` } });
    await prisma.financialAccount.create({ data: { id: accountId, tenant_id: tenantId, name: "Caixa T15" } });
    await concederOrganizacao(prisma, tenantId, actorId); // B-J4: dinheiro sem pátio (D-DONO-2112, item 17)
    await prisma.financialTitle.create({ data: {
      id: titleId, tenant_id: tenantId, direction: "receivable", party_type: "customer", party_name: "Cliente T15",
      amount: 100, currency: "BRL", issue_date: new Date("2026-12-01T12:00:00Z"), due_date: new Date("2026-12-20T12:00:00Z"),
      status: "open", competencia: "2026-12", paid_amount: 0, abatement_amount: 0,
    } });
    const service = await entryModule.createDefaultFinancialEntryService();
    const actor = { tenantId, userId: actorId, roles: ["finance"] as const, permissions: ["financial_entries:create", "financial_entries:update", "financial_titles:read"] as const };
    const entry = await service.payTitle(actor, titleId, { amount: 60, abatement_amount: 40, abatement_reason: "Acordo T15", account_id: accountId, payment_method: "pix", client_action_id: randomUUID() });
    const [storedTitle, abatements] = await Promise.all([
      prisma.financialTitle.findUnique({ where: { id: titleId } }),
      prisma.financialTitleAbatement.findMany({ where: { tenant_id: tenantId } }),
    ]);
    assert.equal(entry.amount, 60);
    assert.equal(Number(storedTitle?.paid_amount), 60);
    assert.equal(Number(storedTitle?.abatement_amount), 40);
    assert.equal(abatements.length, 1);
    assert.equal(Number(abatements[0]?.amount), 40);

    const title2 = await prisma.financialTitle.create({ data: {
      tenant_id: tenantId, direction: "receivable", party_type: "customer", party_name: "Cliente T15 erro",
      amount: 100, currency: "BRL", issue_date: new Date("2026-12-01T12:00:00Z"), due_date: new Date("2026-12-20T12:00:00Z"),
      status: "open", competencia: "2026-12", paid_amount: 0, abatement_amount: 0,
    } });
    await assert.rejects(
      () => service.payTitle(actor, title2.id, { amount: 60, abatement_amount: 20, abatement_reason: "não fecha", account_id: accountId, payment_method: "pix", client_action_id: randomUUID() }),
      (error: unknown) => (error as { reason?: string }).reason === "abatement_must_settle",
    );
    assert.equal(await prisma.financialEntry.count({ where: { tenant_id: tenantId, title_id: title2.id } }), 0);
    assert.equal(await prisma.financialTitleAbatement.count({ where: { tenant_id: tenantId, title_id: title2.id } }), 0);

    const [entryRepository, accountReader, periodRepository, realUow] = await Promise.all([
      createPrismaFinancialEntryRepository(),
      createPrismaAccountReader(),
      createPrismaFinancialPeriodCloseRepository(),
      createPrismaFinancialUnitOfWork(),
    ]);
    const serviceWithUow = (resolveUow: ConstructorParameters<typeof entryModule.FinancialEntryService>[4]) =>
      new entryModule.FinancialEntryService(
        entryRepository,
        periodRepository,
        accountReader,
        titleModule.createDefaultFinancialTitleService,
        resolveUow,
      );
    const title3 = await prisma.financialTitle.create({ data: {
      tenant_id: tenantId, direction: "receivable", party_type: "customer", party_name: "Cliente T15 rollback",
      amount: 100, currency: "BRL", issue_date: new Date("2026-12-01T12:00:00Z"), due_date: new Date("2026-12-20T12:00:00Z"),
      status: "open", competencia: "2026-12", paid_amount: 0, abatement_amount: 0,
    } });
    const failingAbatement = serviceWithUow(async () => ({
      run: (scopedTenantId, work) => realUow.run(scopedTenantId, (ctx) => work({
        ...ctx,
        abatements: {
          ...ctx.abatements,
          create: async () => { throw new Error("falha-abatimento-t15"); },
        },
      })),
    }));
    await assert.rejects(
      () => failingAbatement.payTitle(actor, title3.id, { amount: 60, abatement_amount: 40, abatement_reason: "Falha T15", account_id: accountId, payment_method: "pix", client_action_id: randomUUID() }),
      /falha-abatimento-t15/,
    );
    const title3After = await prisma.financialTitle.findUniqueOrThrow({ where: { id: title3.id } });
    assert.equal(Number(title3After.paid_amount), 0);
    assert.equal(Number(title3After.abatement_amount), 0);
    assert.equal(await prisma.financialEntry.count({ where: { tenant_id: tenantId, title_id: title3.id } }), 0);
    assert.equal(await prisma.financialTitleAbatement.count({ where: { tenant_id: tenantId, title_id: title3.id } }), 0);

    const title4 = await prisma.financialTitle.create({ data: {
      tenant_id: tenantId, direction: "receivable", party_type: "customer", party_name: "Cliente T15 período",
      amount: 100, currency: "BRL", issue_date: new Date("2026-12-01T12:00:00Z"), due_date: new Date("2026-12-20T12:00:00Z"),
      status: "open", competencia: "2026-12", paid_amount: 0, abatement_amount: 0,
    } });
    const closedInsideUow = serviceWithUow(async () => ({
      run: (scopedTenantId, work) => realUow.run(scopedTenantId, (ctx) => work({
        ...ctx,
        assertPeriodOpenShared: async (_competencia, onClosed) => { throw onClosed("2026-12"); },
      })),
    }));
    await assert.rejects(
      () => closedInsideUow.payTitle(actor, title4.id, { amount: 60, abatement_amount: 40, abatement_reason: "Período T15", account_id: accountId, payment_method: "pix", client_action_id: randomUUID() }),
      (error: unknown) => (error as { reason?: string }).reason === "period_closed",
    );
    assert.equal(await prisma.financialEntry.count({ where: { tenant_id: tenantId, title_id: title4.id } }), 0);
    assert.equal(await prisma.financialTitleAbatement.count({ where: { tenant_id: tenantId, title_id: title4.id } }), 0);

    const client = new Client({ connectionString });
    await client.connect();
    try {
      const constraints = await client.query<{ conname: string; definition: string }>(`
        SELECT conname, pg_get_constraintdef(oid, true) AS definition
          FROM pg_constraint
         WHERE conrelid IN ('financial_titles'::regclass, 'financial_title_abatements'::regclass)
           AND conname IN (
             'financial_titles_abatement_settles_check',
             'financial_title_abatements_amount_check',
             'financial_title_abatements_reason_check',
             'financial_title_abatements_tenant_title_fkey',
             'financial_title_abatements_tenant_entry_fkey',
             'financial_title_abatements_tenant_reverse_fkey'
           )
         ORDER BY conname`);
      assert.deepEqual(constraints.rows.map((row) => row.conname), [
        "financial_title_abatements_amount_check",
        "financial_title_abatements_reason_check",
        "financial_title_abatements_tenant_entry_fkey",
        "financial_title_abatements_tenant_reverse_fkey",
        "financial_title_abatements_tenant_title_fkey",
        "financial_titles_abatement_settles_check",
      ]);
      assert.equal(constraints.rows.find((row) => row.conname === "financial_titles_abatement_settles_check")?.definition,
        "CHECK (abatement_amount >= 0::numeric AND (abatement_amount = 0::numeric OR status = 'paid'::text AND (paid_amount + abatement_amount) = amount))");
      const trigger = await client.query<{ definition: string }>("SELECT pg_get_triggerdef(oid, true) AS definition FROM pg_trigger WHERE tgname='financial_title_abatements_block_mutation' AND NOT tgisinternal");
      assert.equal(trigger.rows[0]?.definition, "CREATE TRIGGER financial_title_abatements_block_mutation BEFORE DELETE OR UPDATE ON financial_title_abatements FOR EACH ROW EXECUTE FUNCTION financial_title_abatements_block_mutation()");
      const rls = await client.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='financial_title_abatements'::regclass");
      assert.deepEqual(rls.rows, [{ relrowsecurity: true, relforcerowsecurity: true }]);
    } finally {
      await client.end();
    }
  });
}
