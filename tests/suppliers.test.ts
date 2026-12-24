import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemorySupplierService,
  getMemorySupplierRepositoryForTests,
  resetSupplierRuntimeForTests,
} from "../src/modules/suppliers/supplier.service.js";
import { SupplierError, type SupplierActorContext } from "../src/modules/suppliers/supplier.types.js";

function actor(tenantId = randomUUID()): SupplierActorContext {
  const ctx = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["suppliers:read", "suppliers:create", "suppliers:update"] };
  // B-LEG-M09-03a-v (R3): concessão ORGANIZATION explícita semeada no arranjo (memória é fail-closed, R4).
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, ctx.userId, { type: "ORGANIZATION", resourceId: null });
  return ctx;
}

// CA-F12-4: o cadastro do prestador exige documento + contato + ≥1 vínculo (pátio/filial) SEMPRE.
// O diretório de memória precisa conhecer o alvo do vínculo (fail-closed, R4) — registramos uma
// filial sintética por organização.
function body(tenantId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const branchId = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.registerTarget(tenantId, "BRANCH", branchId);
  return {
    name: "Fornecedor",
    document: "12345678000190",
    email: "fornecedor@example.invalid",
    accessScopes: [{ type: "BRANCH", resourceId: branchId }],
    ...overrides,
  };
}

function service() {
  resetSupplierRuntimeForTests();
  return createMemorySupplierService();
}

const isErr = (status: number, reason?: string) => (e: unknown) =>
  e instanceof SupplierError && e.statusCode === status && (reason === undefined || e.reason === reason);

test("cria Fornecedor com defaults (status active, is_active true)", async () => {
  const svc = service();
  const ctx = actor();
  const supplier = await svc.create(ctx, body(ctx.tenantId, { name: "Auto Peças Silva" }));
  assert.equal(supplier.name, "Auto Peças Silva");
  assert.equal(supplier.status, "active");
  assert.equal(supplier.isActive, true);
  assert.equal(supplier.createdBy, ctx.userId);
});

test("cria Fornecedor completo e normaliza email para minúsculas", async () => {
  const svc = service();
  const ctx = actor();
  const supplier = await svc.create(ctx, body(ctx.tenantId, {
    name: "Guinchos União",
    document: "12.345.678/0001-90",
    email: "Contato@Uniao.COM.br",
    phone: "+55 11 99999-0000",
    address: "Av. Principal, 100 — São Paulo/SP",
    category: "guincho",
    notes: "Atende 24h",
  }));
  assert.equal(supplier.email, "contato@uniao.com.br");
  assert.equal(supplier.document, "12.345.678/0001-90");
  assert.equal(supplier.category, "guincho");
});

test("name vazio → 400 required_field", async () => {
  const svc = service();
  await assert.rejects(() => svc.create(actor(), {}), isErr(400, "required_field"));
});

test("documento/contato/vínculo obrigatórios sempre (CA-F12-4)", async () => {
  const svc = service();
  const ctx = actor();
  const branchId = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.registerTarget(ctx.tenantId, "BRANCH", branchId);
  const scopes = [{ type: "BRANCH", resourceId: branchId }];

  await assert.rejects(() => svc.create(ctx, { name: "Sem vínculo", document: "12345678000190", email: "a@b.example" }), isErr(422, "access_scope_required"));
  await assert.rejects(() => svc.create(ctx, { name: "Sem documento", email: "a@b.example", accessScopes: scopes }), isErr(422, "supplier_incomplete"));
  await assert.rejects(() => svc.create(ctx, { name: "Sem contato", document: "12345678000190", accessScopes: scopes }), isErr(422, "supplier_incomplete"));
  // Telefone conta como contato; e-mail opcional.
  assert.equal((await svc.create(ctx, { name: "Com telefone", document: "12345678000190", phone: "(11) 99999-0000", accessScopes: scopes })).name, "Com telefone");
});

test("prestador só com vínculo de órgão (AUTHORITY) → 422 precisa de pátio ou filial (CA-F12-4)", async () => {
  const svc = service();
  const ctx = actor();
  const authorityId = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.registerTarget(ctx.tenantId, "AUTHORITY", authorityId);
  await assert.rejects(
    () => svc.create(ctx, {
      name: "Só órgão",
      document: "12345678000190",
      email: "a@b.example",
      accessScopes: [{ type: "AUTHORITY", resourceId: authorityId }],
    }),
    isErr(422, "access_scope_requires_yard_or_branch"),
  );
});

test("limites de tamanho: document > 20, phone > 40, address > 300, category > 80, notes > 2000 → 400", async () => {
  const svc = service();
  const ctx = actor();
  await assert.rejects(() => svc.create(ctx, body(ctx.tenantId, { name: "A", document: "1".repeat(21) })), (e: unknown) => e instanceof SupplierError && e.statusCode === 400);
  await assert.rejects(() => svc.create(ctx, body(ctx.tenantId, { name: "B", phone: "9".repeat(41) })), (e: unknown) => e instanceof SupplierError && e.statusCode === 400);
  await assert.rejects(() => svc.create(ctx, body(ctx.tenantId, { name: "C", address: "r".repeat(301) })), (e: unknown) => e instanceof SupplierError && e.statusCode === 400);
  await assert.rejects(() => svc.create(ctx, body(ctx.tenantId, { name: "D", category: "c".repeat(81) })), (e: unknown) => e instanceof SupplierError && e.statusCode === 400);
  await assert.rejects(() => svc.create(ctx, body(ctx.tenantId, { name: "E", notes: "n".repeat(2001) })), (e: unknown) => e instanceof SupplierError && e.statusCode === 400);
});

test("email inválido → 400 invalid_email", async () => {
  const svc = service();
  const ctx = actor();
  await assert.rejects(() => svc.create(ctx, body(ctx.tenantId, { name: "X", email: "sem-arroba" })), isErr(400, "invalid_email"));
  await assert.rejects(() => svc.create(ctx, body(ctx.tenantId, { name: "Y", email: "a@b" })), isErr(400, "invalid_email"));
});

test("nome duplicado no mesmo tenant → 409 duplicate_name", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, body(ctx.tenantId, { name: "Igual Ltda" }));
  await assert.rejects(() => svc.create(ctx, body(ctx.tenantId, { name: "Igual Ltda" })), isErr(409, "duplicate_name"));
});

test("mesmo nome em OUTRO tenant → 201 (unicidade composta por tenant)", async () => {
  const svc = service();
  const a = actor();
  await svc.create(a, body(a.tenantId, { name: "Compartilhado SA" }));
  const b = actor();
  const other = await svc.create(b, body(b.tenantId, { name: "Compartilhado SA" }));
  assert.equal(other.name, "Compartilhado SA");
});

test("tenant_id forjado no body é IGNORADO; vale o do ator", async () => {
  const svc = service();
  const ctx = actor();
  const forged = randomUUID();
  const supplier = await svc.create(ctx, { ...body(ctx.tenantId, { name: "Forjado" }), tenant_id: forged, tenantId: forged });
  assert.equal(supplier.tenantId, ctx.tenantId);
});

test("isolamento: get/update de outro tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const supplier = await svc.create(owner, body(owner.tenantId, { name: "Do dono" }));
  const intruder = actor();
  await assert.rejects(() => svc.get(intruder, supplier.id), isErr(404));
  await assert.rejects(() => svc.update(intruder, supplier.id, { notes: "x" }), isErr(404));
});

test("list NUNCA retorna fornecedor de outro tenant (3 tenants)", async () => {
  const svc = service();
  const [a, b, c] = [actor(), actor(), actor()];
  await svc.create(a, body(a.tenantId, { name: "Fornecedor A" }));
  await svc.create(b, body(b.tenantId, { name: "Fornecedor B" }));
  await svc.create(c, body(c.tenantId, { name: "Fornecedor C" }));
  const listed = await svc.list(a, {});
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0]!.name, "Fornecedor A");
});

test("list filtra por is_active e busca por name/document/category", async () => {
  const svc = service();
  const ctx = actor();
  const inativo = await svc.create(ctx, body(ctx.tenantId, { name: "Peças Alfa", document: "111.222.333-44", category: "pecas" }));
  await svc.create(ctx, body(ctx.tenantId, { name: "Serviços Beta", document: "99.888.777/0001-66", category: "servicos" }));
  await svc.update(ctx, inativo.id, { is_active: false });
  const actives = await svc.list(ctx, { is_active: true });
  assert.equal(actives.items.length, 1);
  assert.equal(actives.items[0]!.name, "Serviços Beta");
  const byDocument = await svc.list(ctx, { search: "99.888" });
  assert.equal(byDocument.total, 1);
  const byCategory = await svc.list(ctx, { search: "pecas" });
  assert.equal(byCategory.items[0]!.name, "Peças Alfa");
});

test("list pagina com limit/offset e valida filtros", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, body(ctx.tenantId, { name: "Um" }));
  await svc.create(ctx, body(ctx.tenantId, { name: "Dois" }));
  await svc.create(ctx, body(ctx.tenantId, { name: "Tres" }));
  const page = await svc.list(ctx, { limit: "2", offset: "2" });
  assert.equal(page.items.length, 1);
  assert.equal(page.total, 3);
  await assert.rejects(() => svc.list(ctx, { limit: "101" }), (e: unknown) => e instanceof SupplierError && e.statusCode === 400);
});

test("update altera campos e registra updatedBy do ator", async () => {
  const svc = service();
  const ctx = actor();
  const supplier = await svc.create(ctx, body(ctx.tenantId, { name: "Antigo" }));
  const editor: SupplierActorContext = { ...ctx, userId: randomUUID() };
  getMemorySupplierRepositoryForTests().accessDirectory.grant(ctx.tenantId, editor.userId, { type: "ORGANIZATION", resourceId: null });
  const updated = await svc.update(editor, supplier.id, { name: "Novo", email: "novo@fornecedor.com", category: "logistica" });
  assert.equal(updated.name, "Novo");
  assert.equal(updated.email, "novo@fornecedor.com");
  assert.equal(updated.category, "logistica");
  assert.equal(updated.updatedBy, editor.userId);
  assert.equal(updated.createdBy, ctx.userId);
});

test("desativação lógica via is_active=false (sem delete físico)", async () => {
  const svc = service();
  const ctx = actor();
  const supplier = await svc.create(ctx, body(ctx.tenantId, { name: "Inativar" }));
  const off = await svc.update(ctx, supplier.id, { is_active: false });
  assert.equal(off.isActive, false);
  const stillThere = await svc.get(ctx, supplier.id);
  assert.equal(stillThere.isActive, false);
  const actives = await svc.list(ctx, { is_active: true });
  assert.equal(actives.items.length, 0);
});