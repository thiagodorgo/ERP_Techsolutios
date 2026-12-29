import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaFiscalRepository } from "../src/modules/fiscal/fiscal-prisma.repository.js";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// Executar somente no job com banco descartável e migrações aplicadas.
test("criação fiscal concorrente mantém um código e preserva alcance", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório para este teste");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenant = randomUUID();
  const user = randomUUID();
  try {
    await db.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenant}::uuid, 'Organizacao de teste fiscal', ${`fiscal-${tenant}`})`;
    await db.$executeRaw`INSERT INTO users (id, tenant_id, name, email) VALUES (${user}::uuid, ${tenant}::uuid, 'Usuario fiscal', ${`fiscal-${user}@example.test`})`;
    await withTenantRls(db, tenant, (tx) => tx.userAccessScope.create({
      data: { tenant_id: tenant, user_id: user, scope_type: "ORGANIZATION", created_by: user, updated_by: user },
    }));
    const reader = new RlsUserAccessScopeRepository(db);
    const service = new FiscalService(new RlsPrismaFiscalRepository(db), undefined, undefined, undefined, reader);
    const actor = { tenantId: tenant, userId: user, roles: [], permissions: [] };
    const body = { serviceCode: "TESTE", description: "Servico de teste", allBranches: true, effectiveFrom: "2026-01-01" };
    const results = await Promise.allSettled([service.createServiceClassification(actor, body), service.createServiceClassification(actor, body)]);
    assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
    const rejected = results.find((item): item is PromiseRejectedResult => item.status === "rejected");
    assert.equal(rejected?.reason?.reason, "fiscal_service_code_exists");
    const rows = await withTenantRls(db, tenant, (tx) => tx.fiscalServiceClassification.findMany({
      where: { tenant_id: tenant },
      select: { all_branches: true, status: true, legacy_duplicate: true },
    }));
    assert.deepEqual(rows, [{ all_branches: true, status: "DRAFT", legacy_duplicate: false }]);
    await assert.rejects(service.createServiceClassification(actor, { ...body, serviceCode: "SEM-VIGENCIA", effectiveFrom: undefined }), (error: any) => error.statusCode === 422 && error.reason === "fiscal_vigency_required");
    const count = await withTenantRls(db, tenant, (tx) => tx.fiscalServiceClassification.count({ where: { tenant_id: tenant } }));
    assert.equal(count, 1);
    const yard = randomUUID();
    const fixtureBranchId = await insertFilialSql(db, tenant);
    await db.$executeRaw`INSERT INTO yards (id, tenant_id, name, address, branch_id) VALUES (${yard}::uuid, ${tenant}::uuid, 'Patio fiscal', 'Endereco de teste', ${fixtureBranchId}::uuid)`;
    const yardAuthorizer = { async assertAccess() {}, async resolveAccessScope() { return { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() }; } };
    const yardService = new FiscalService(new RlsPrismaFiscalRepository(db), undefined, yardAuthorizer);
    const rule = { scopeType: "YARD", yardId: yard, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1", source: "Lei", effectiveFrom: "2026-01-01" };
    await assert.rejects(yardService.createTaxRule(actor, { ...rule, source: undefined }), (error: any) => error.statusCode === 422 && error.reason === "fiscal_source_required");
    await assert.rejects(yardService.createTaxRule(actor, { ...rule, effectiveFrom: undefined }), (error: any) => error.statusCode === 422 && error.reason === "fiscal_vigency_required");
    assert.equal(await withTenantRls(db, tenant, (tx) => tx.fiscalTaxRule.count({ where: { tenant_id: tenant } })), 0);
    const attempts = await Promise.allSettled([yardService.createTaxRule(actor, rule), yardService.createTaxRule(actor, rule)]);
    assert.equal(attempts.filter((item) => item.status === "fulfilled").length, 1);
    const denied = attempts.find((item): item is PromiseRejectedResult => item.status === "rejected");
    assert.equal(denied?.reason?.reason, "fiscal_tax_rule_ambiguous");
    assert.equal(await withTenantRls(db, tenant, (tx) => tx.fiscalTaxRule.count({ where: { tenant_id: tenant } })), 1);
  } finally {
    await db.$disconnect();
  }
});
