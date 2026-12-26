import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { PrismaCustomerRepository } from "../src/modules/customers/customer-prisma.repository.js";
import { getMemoryCustomerRepositoryForTests, resetCustomerRuntimeForTests } from "../src/modules/customers/index.js";
import { PrismaSupplierRepository } from "../src/modules/suppliers/supplier-prisma.repository.js";
import { getMemorySupplierRepositoryForTests, resetSupplierRuntimeForTests } from "../src/modules/suppliers/index.js";

// B-LEG-M04-01 (A-SEG-02) — o reuso determinístico do cadastro rápido consulta por documento DENTRO da
// organização. Cada teste nomeia um predicado: retirar `tenantId` casa pessoa de outra organização;
// retirar `document` casa pessoa de outro documento. Os casos de Prisma exercitam o `where` enviado ao
// banco com um executor que FILTRA pelas chaves recebidas — a RLS não mascara a ausência do predicado.

type CustomerRow = {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly document: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly address: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly zip_code: string | null;
  readonly is_active: boolean;
  readonly notes: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

type SupplierRow = {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly document: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly address: string | null;
  readonly category: string | null;
  readonly notes: string | null;
  readonly status: string;
  readonly is_active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function customerRow(tenantId: string, name: string, document: string | null): CustomerRow {
  const now = new Date("2026-07-10T00:00:00.000Z");
  return {
    id: randomUUID(), tenant_id: tenantId, name, document,
    phone: null, email: null, address: null, city: null, state: null, zip_code: null,
    is_active: true, notes: null, created_by: null, updated_by: null, created_at: now, updated_at: now,
  };
}

function supplierRow(tenantId: string, name: string, document: string | null): SupplierRow {
  const now = new Date("2026-07-10T00:00:00.000Z");
  return {
    id: randomUUID(), tenant_id: tenantId, name, document,
    email: null, phone: null, address: null, category: null, notes: null, status: "active",
    is_active: true, created_by: null, updated_by: null, created_at: now, updated_at: now,
  };
}

function matchesWhere(row: { tenant_id: string; document: string | null }, where: Record<string, unknown>): boolean {
  if ("tenant_id" in where && where.tenant_id !== row.tenant_id) return false;
  if ("document" in where) {
    const wanted = where.document as string | { readonly in: readonly string[] };
    // O cliente consulta as formas do mesmo documento com `in`; o fornecedor, por igualdade.
    if (typeof wanted === "object" ? !wanted.in.includes(row.document ?? "") : wanted !== row.document) return false;
  }
  return true;
}

function fakeCustomerClient(rows: readonly CustomerRow[]): PrismaClient {
  return {
    customer: {
      findMany: async (args: { where: Record<string, unknown> }) => rows.filter((row) => matchesWhere(row, args.where)),
    },
  } as unknown as PrismaClient;
}

function fakeSupplierClient(rows: readonly SupplierRow[]): PrismaClient {
  return {
    supplier: {
      findMany: async (args: { where: Record<string, unknown> }) => rows.filter((row) => matchesWhere(row, args.where)),
    },
  } as unknown as PrismaClient;
}

test("A-SEG-02 · findByDocument do CLIENTE (memória) casa documento E organização", async () => {
  resetCustomerRuntimeForTests();
  const repository = getMemoryCustomerRepositoryForTests();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const document = "12345678901";
  const otherDocument = "98765432100";
  const a = await repository.create({ tenantId: tenantA, name: "Cliente A", document, isActive: true });
  const b = await repository.create({ tenantId: tenantB, name: "Cliente B", document, isActive: true });
  const other = await repository.create({ tenantId: tenantA, name: "Cliente Outro Documento", document: otherDocument, isActive: true });

  assert.deepEqual((await repository.findByDocument(tenantA, document)).map((item) => item.id), [a.id]);
  assert.deepEqual((await repository.findByDocument(tenantB, document)).map((item) => item.id), [b.id]);
  assert.deepEqual((await repository.findByDocument(tenantA, otherDocument)).map((item) => item.id), [other.id]);
  assert.deepEqual(await repository.findByDocument(randomUUID(), document), []);
});

test("A-SEG-02 · findByDocument do FORNECEDOR (memória) casa documento E organização", async () => {
  resetSupplierRuntimeForTests();
  const repository = getMemorySupplierRepositoryForTests();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const document = "55566677788";
  const otherDocument = "44555666777";
  const a1 = await repository.create({ tenantId: tenantA, name: "Fornecedor A1", document, status: "active", isActive: true });
  const a2 = await repository.create({ tenantId: tenantA, name: "Fornecedor A2", document, status: "active", isActive: true });
  const b1 = await repository.create({ tenantId: tenantB, name: "Fornecedor B1", document, status: "active", isActive: true });
  const bOther = await repository.create({ tenantId: tenantB, name: "Fornecedor B Outro", document: otherDocument, status: "active", isActive: true });

  assert.deepEqual((await repository.findByDocument(tenantA, document)).map((item) => item.id).sort(), [a1.id, a2.id].sort());
  assert.deepEqual((await repository.findByDocument(tenantB, document)).map((item) => item.id), [b1.id]);
  assert.deepEqual((await repository.findByDocument(tenantB, otherDocument)).map((item) => item.id), [bOther.id]);
  assert.deepEqual(await repository.findByDocument(randomUUID(), document), []);
});

test("A-SEG-02 · findByDocument do CLIENTE (Prisma) manda tenant_id E document no where", async () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const document = "12345678901";
  const rowA = customerRow(tenantA, "Cliente A", document);
  const rowB = customerRow(tenantB, "Cliente B", document);
  const rowOther = customerRow(tenantB, "Cliente Outro Documento", "98765432100");
  const repository = new PrismaCustomerRepository(fakeCustomerClient([rowA, rowB, rowOther]));

  const foundInB = await repository.findByDocument(tenantB, document);
  assert.deepEqual(foundInB.map((item) => item.id), [rowB.id]);
  assert.deepEqual(foundInB.map((item) => item.tenantId), [tenantB]);

  const foundInA = await repository.findByDocument(tenantA, document);
  assert.deepEqual(foundInA.map((item) => item.id), [rowA.id]);
  assert.deepEqual(await repository.findByDocument(randomUUID(), document), []);
});

test("A-SEG-02 · findByDocument do FORNECEDOR (Prisma) manda tenant_id E document no where", async () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const document = "55566677788";
  const rowA1 = supplierRow(tenantA, "Fornecedor A1", document);
  const rowA2 = supplierRow(tenantA, "Fornecedor A2", document);
  const rowB = supplierRow(tenantB, "Fornecedor B1", document);
  const rowOther = supplierRow(tenantB, "Fornecedor B Outro", "44555666777");
  const repository = new PrismaSupplierRepository(fakeSupplierClient([rowA1, rowA2, rowB, rowOther]));

  const foundInB = await repository.findByDocument(tenantB, document);
  assert.deepEqual(foundInB.map((item) => item.id), [rowB.id]);
  assert.deepEqual(foundInB.map((item) => item.tenantId), [tenantB]);

  const foundInA = await repository.findByDocument(tenantA, document);
  assert.deepEqual(foundInA.map((item) => item.id).sort(), [rowA1.id, rowA2.id].sort());
  assert.deepEqual(await repository.findByDocument(randomUUID(), document), []);
});
