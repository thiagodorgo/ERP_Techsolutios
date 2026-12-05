import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaCustomerRepository } from "../src/modules/customers/customer-prisma.repository.js";
import { PrismaSupplierRepository } from "../src/modules/suppliers/supplier-prisma.repository.js";

import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

// B-LEG-M04-01 (A-SEG-02) — o mesmo fluxo contra o Postgres REAL: duas organizações com o MESMO documento,
// lidas pelo repositório da ponte sob papel NOSUPERUSER (sem BYPASSRLS) e contexto RLS da organização.
// O contrato explícito do `where` (tenant_id + document) é provado em
// tests/leg-m04-01-party-document-tenant-scope.test.ts — a RLS sozinha não provaria o predicado da query.

if (!connectionString) {
  test("leg-m04-01 party document tenant scope requires DATABASE_URL", {
    skip: "Set DATABASE_URL to verify the quick-party document lookup against PostgreSQL.",
  });
} else {
  test("A-SEG-02 · Postgres: documento igual em duas organizações não se reusa (papel NOSUPERUSER, RLS ativa)", async () => {
    process.env.LOG_LEVEL = "silent";

    const adminClient = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const orgA = await createOrgWithUser(adminClient, {
      name: `Escopo M04 A ${suffix}`,
      slug: `escopo-m04-a-${suffix}`,
      email: `escopo-m04-a-${suffix}@example.com`,
      password: "SenhaEscopoM04-123!",
    });
    const orgB = await createOrgWithUser(adminClient, {
      name: `Escopo M04 B ${suffix}`,
      slug: `escopo-m04-b-${suffix}`,
      email: `escopo-m04-b-${suffix}@example.com`,
      password: "SenhaEscopoM04-123!",
    });
    const role = await createEphemeralRole(adminClient, connectionString);
    const document = "12345678901";
    const supplierDocument = "55566677788";

    try {
      const customerA = await withTenantRls(role.client, orgA.tenantId, (tx) =>
        new PrismaCustomerRepository(tx).create({ tenantId: orgA.tenantId, name: "Cliente A", document, isActive: true, createdBy: orgA.userId, updatedBy: orgA.userId }),
      );
      const customerB = await withTenantRls(role.client, orgB.tenantId, (tx) =>
        new PrismaCustomerRepository(tx).create({ tenantId: orgB.tenantId, name: "Cliente B", document, isActive: true, createdBy: orgB.userId, updatedBy: orgB.userId }),
      );
      const supplierA1 = await withTenantRls(role.client, orgA.tenantId, (tx) =>
        new PrismaSupplierRepository(tx).create({ tenantId: orgA.tenantId, name: "Fornecedor A1", document: supplierDocument, status: "active", isActive: true, createdBy: orgA.userId, updatedBy: orgA.userId }),
      );
      const supplierA2 = await withTenantRls(role.client, orgA.tenantId, (tx) =>
        new PrismaSupplierRepository(tx).create({ tenantId: orgA.tenantId, name: "Fornecedor A2", document: supplierDocument, status: "active", isActive: true, createdBy: orgA.userId, updatedBy: orgA.userId }),
      );
      const supplierB = await withTenantRls(role.client, orgB.tenantId, (tx) =>
        new PrismaSupplierRepository(tx).create({ tenantId: orgB.tenantId, name: "Fornecedor B1", document: supplierDocument, status: "active", isActive: true, createdBy: orgB.userId, updatedBy: orgB.userId }),
      );

      const customersInA = await withTenantRls(role.client, orgA.tenantId, (tx) => new PrismaCustomerRepository(tx).findByDocument(orgA.tenantId, document));
      const customersInB = await withTenantRls(role.client, orgB.tenantId, (tx) => new PrismaCustomerRepository(tx).findByDocument(orgB.tenantId, document));
      assert.deepEqual(customersInA.map((item) => item.id), [customerA.id]);
      assert.deepEqual(customersInB.map((item) => item.id), [customerB.id]);
      assert.notEqual(customerA.id, customerB.id);

      const suppliersInA = await withTenantRls(role.client, orgA.tenantId, (tx) => new PrismaSupplierRepository(tx).findByDocument(orgA.tenantId, supplierDocument));
      const suppliersInB = await withTenantRls(role.client, orgB.tenantId, (tx) => new PrismaSupplierRepository(tx).findByDocument(orgB.tenantId, supplierDocument));
      assert.deepEqual(suppliersInA.map((item) => item.id).sort(), [supplierA1.id, supplierA2.id].sort());
      assert.deepEqual(suppliersInB.map((item) => item.id), [supplierB.id]);
    } finally {
      await role.drop();
      await adminClient.supplier.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await adminClient.customer.deleteMany({ where: { tenant_id: { in: [orgA.tenantId, orgB.tenantId] } } });
      await cleanupIdentityFixture(adminClient, [orgA.tenantId, orgB.tenantId]);
      await adminClient.$disconnect();
    }
  });
}
