import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Request } from "express";

import type { FinancialTitle } from "../src/modules/financial-titles/financial-title.types.js";
import type { FinancialTitleService } from "../src/modules/financial-titles/index.js";

import { cleanupIdentityFixture, createOrgWithUser } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-01 (A-04) — o cadastro rápido de pessoa (POST /financial-titles com `party`) cria a
// pessoa pelo REPOSITÓRIO (ponte), fora dos controllers normais de cliente/fornecedor que emitem
// customer.created/supplier.created. O controller do título só emitia financial_title.created.
// Aqui provamos, contra audit_logs REAL (Postgres), que pessoa nova também emite o evento próprio.
// Reuso (created=false) não é criação e não emite. Prova de persistência, não de string.
// -----------------------------------------------------------------------------------------------

if (!connectionString) {
  test("leg-m04-01 audit party requires DATABASE_URL", {
    skip: "Set DATABASE_URL to verify the quick-party audit trail against PostgreSQL.",
  });
} else {
  test("A-04 · cadastro rápido de CLIENTE emite customer.created além de financial_title.created", async () => {
    process.env.LOG_LEVEL = "silent";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const [{ PrismaPg }, { PrismaClient }, { FinancialTitleController }] = await Promise.all([
      import("@prisma/adapter-pg"),
      import("@prisma/client"),
      import("../src/modules/financial-titles/index.js"),
    ]);

    const adminClient = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const org = await createOrgWithUser(adminClient, {
      name: `Audit M04 ${suffix}`,
      slug: `audit-m04-${suffix}`,
      email: `audit-m04-${suffix}@example.com`,
      password: "SenhaAuditM04-123!",
    });
    const customerId = randomUUID();
    const titleId = randomUUID();

    try {
      const now = new Date();
      const title = {
        id: titleId,
        tenantId: org.tenantId,
        direction: "receivable",
        partyType: "customer",
        partyId: customerId,
        partyName: "Cliente Auditado",
        amount: 100,
        currency: "BRL",
        issueDate: now,
        dueDate: now,
        paidAmount: 0,
        status: "open",
        competencia: "2026-07",
        createdAt: now,
        updatedAt: now,
      } as FinancialTitle;
      const party = { type: "customer" as const, id: customerId, name: "Cliente Auditado", created: true };

      const controller = new FinancialTitleController(async () => ({
        createWithParty: async () => ({ title, party }),
      }) as unknown as FinancialTitleService);
      const request = {
        tenantContext: { tenantId: org.tenantId, userId: org.userId, roles: [], permissions: [] },
        actor: { userId: org.userId, email: org.email },
        ip: "127.0.0.1",
        header: () => undefined,
        log: undefined,
        body: { party: { name: "Cliente Auditado" } },
        params: {},
      } as unknown as Request;

      await controller.create(request);

      const rows = (await adminClient.$queryRawUnsafe(
        `SELECT action, entity, entity_id FROM audit_logs WHERE tenant_id = $1::uuid ORDER BY created_at`,
        org.tenantId,
      )) as Array<{ action: string; entity: string; entity_id: string | null }>;
      const signatures = rows.map((row) => `${row.action}|${row.entity}|${row.entity_id}`);
      assert.ok(
        signatures.includes(`customer.created|customer|${customerId}`),
        `audit_logs deve conter customer.created: ${JSON.stringify(signatures)}`,
      );
      assert.ok(
        signatures.includes(`financial_title.created|financial_title|${titleId}`),
        `audit_logs deve conter financial_title.created: ${JSON.stringify(signatures)}`,
      );
      assert.equal(rows.filter((row) => row.action === "customer.created").length, 1, "exatamente um evento de pessoa");
    } finally {
      await cleanupIdentityFixture(adminClient, [org.tenantId]);
      await adminClient.$disconnect();
    }
  });

  test("A-04 · reuso de CLIENTE (created=false) emite somente financial_title.created", async () => {
    process.env.LOG_LEVEL = "silent";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const [{ PrismaPg }, { PrismaClient }, { FinancialTitleController }] = await Promise.all([
      import("@prisma/adapter-pg"),
      import("@prisma/client"),
      import("../src/modules/financial-titles/index.js"),
    ]);

    const adminClient = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const org = await createOrgWithUser(adminClient, {
      name: `Audit M04 ${suffix}`,
      slug: `audit-m04-${suffix}`,
      email: `audit-m04-${suffix}@example.com`,
      password: "SenhaAuditM04-123!",
    });
    const customerId = randomUUID();
    const titleId = randomUUID();

    try {
      const now = new Date();
      const title = {
        id: titleId,
        tenantId: org.tenantId,
        direction: "receivable",
        partyType: "customer",
        partyId: customerId,
        partyName: "Cliente Reusado",
        amount: 50,
        currency: "BRL",
        issueDate: now,
        dueDate: now,
        paidAmount: 0,
        status: "open",
        competencia: "2026-07",
        createdAt: now,
        updatedAt: now,
      } as FinancialTitle;
      const party = { type: "customer" as const, id: customerId, name: "Cliente Reusado", created: false };

      const controller = new FinancialTitleController(async () => ({
        createWithParty: async () => ({ title, party }),
      }) as unknown as FinancialTitleService);
      const request = {
        tenantContext: { tenantId: org.tenantId, userId: org.userId, roles: [], permissions: [] },
        actor: { userId: org.userId, email: org.email },
        ip: "127.0.0.1",
        header: () => undefined,
        log: undefined,
        body: { party: { name: "Cliente Reusado" } },
        params: {},
      } as unknown as Request;

      await controller.create(request);

      const rows = (await adminClient.$queryRawUnsafe(
        `SELECT action, entity, entity_id FROM audit_logs WHERE tenant_id = $1::uuid ORDER BY created_at`,
        org.tenantId,
      )) as Array<{ action: string; entity: string; entity_id: string | null }>;
      const actions = rows.map((row) => row.action);
      assert.ok(actions.includes("financial_title.created"), JSON.stringify(actions));
      assert.equal(actions.includes("customer.created"), false, "reuso não emite customer.created");
    } finally {
      await cleanupIdentityFixture(adminClient, [org.tenantId]);
      await adminClient.$disconnect();
    }
  });
}
