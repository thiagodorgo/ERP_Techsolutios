import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryDocumentTypeService,
  resetDocumentTypeRuntimeForTests,
} from "../src/modules/document-types/document-types.service.js";
import { DocumentTypeError, type DocumentTypeActorContext } from "../src/modules/document-types/document-types.types.js";

function actor(tenantId = randomUUID()): DocumentTypeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["document_types:read", "document_types:manage"] };
}

function service() {
  resetDocumentTypeRuntimeForTests();
  return createMemoryDocumentTypeService();
}

test("cria forma de pagamento com meio fixo e defaults (is_active true, code ausente)", async () => {
  const svc = service();
  const item = await svc.create(actor(), { name: "Pagamento instantâneo", shortName: "PX", paymentMethod: "pix" });
  assert.equal(item.name, "Pagamento instantâneo");
  assert.equal(item.shortName, "PX");
  assert.equal(item.paymentMethod, "pix");
  assert.equal(item.isActive, true);
  assert.equal(item.code, undefined);
  assert.ok(item.createdAt instanceof Date);
});

test("paymentMethod obrigatório e inválido → 400 invalid_payment_method (string livre rejeitada)", async () => {
  const svc = service();
  await assert.rejects(() => svc.create(actor(), { name: "X", shortName: "ZZ" }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 400 && e.reason === "invalid_payment_method");
  await assert.rejects(() => svc.create(actor(), { name: "X", shortName: "ZZ", paymentMethod: "DINHEIRO" }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 400 && e.reason === "invalid_payment_method");
  await assert.rejects(() => svc.create(actor(), { name: "X", shortName: "ZZ", paymentMethod: "crypto" }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 400 && e.reason === "invalid_payment_method");
});

test("paymentMethod normaliza para o app-code minúsculo (PIX → pix)", async () => {
  const svc = service();
  const item = await svc.create(actor(), { name: "PIX", shortName: "PX", paymentMethod: "PIX" });
  assert.equal(item.paymentMethod, "pix");
});

test("shortName normaliza para maiúsculas (px → PX) e limita a 2 letras", async () => {
  const svc = service();
  const item = await svc.create(actor(), { name: "PIX", shortName: "px", paymentMethod: "pix" });
  assert.equal(item.shortName, "PX");
  await assert.rejects(() => svc.create(actor(), { name: "Longa", shortName: "PIX", paymentMethod: "pix" }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 400 && e.reason === "field_too_long");
});

test("name vazio → 400 required_field; name > 80 → 400 field_too_long", async () => {
  const svc = service();
  await assert.rejects(() => svc.create(actor(), { shortName: "PX", paymentMethod: "pix" }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 400 && e.reason === "required_field");
  await assert.rejects(() => svc.create(actor(), { name: "a".repeat(81), shortName: "PX", paymentMethod: "pix" }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 400 && e.reason === "field_too_long");
});

test("shortName duplicado no mesmo tenant → 409 duplicate_short_name", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, { name: "PIX", shortName: "PX", paymentMethod: "pix" });
  await assert.rejects(() => svc.create(ctx, { name: "PIX de novo", shortName: "PX", paymentMethod: "pix" }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 409 && e.reason === "duplicate_short_name");
});

test("mesma shortName em OUTRO tenant → 201 (unicidade composta por tenant)", async () => {
  const svc = service();
  await svc.create(actor(), { name: "PIX", shortName: "PX", paymentMethod: "pix" });
  const other = await svc.create(actor(), { name: "PIX", shortName: "PX", paymentMethod: "pix" });
  assert.equal(other.shortName, "PX");
});

test("code preserva o dc_codigo legado e rejeita não-positivo", async () => {
  const svc = service();
  const item = await svc.create(actor(), { name: "PIX", shortName: "PX", paymentMethod: "pix", code: 1 });
  assert.equal(item.code, 1);
  await assert.rejects(() => svc.create(actor(), { name: "Ruim", shortName: "ZZ", paymentMethod: "cash", code: 0 }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 400 && e.reason === "invalid_code");
});

test("tenant_id forjado no body é IGNORADO; vale o do ator", async () => {
  const svc = service();
  const ctx = actor();
  const forged = randomUUID();
  const item = await svc.create(ctx, { name: "Forjado", shortName: "FF", paymentMethod: "cash", tenant_id: forged, tenantId: forged });
  assert.equal(item.tenantId, ctx.tenantId);
});

test("isolamento: get de outro tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const item = await svc.create(owner, { name: "Do dono", shortName: "DD", paymentMethod: "cash" });
  await assert.rejects(() => svc.get(actor(), item.id), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 404);
});

test("isolamento: update de outro tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const item = await svc.create(owner, { name: "Do dono", shortName: "DD", paymentMethod: "cash" });
  await assert.rejects(() => svc.update(actor(), item.id, { name: "invasor" }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 404);
});

test("list NUNCA retorna forma de outro tenant (3 tenants)", async () => {
  const svc = service();
  const [a, b, c] = [actor(), actor(), actor()];
  await svc.create(a, { name: "Forma A", shortName: "AA", paymentMethod: "cash" });
  await svc.create(b, { name: "Forma B", shortName: "BB", paymentMethod: "pix" });
  await svc.create(c, { name: "Forma C", shortName: "CC", paymentMethod: "card" });
  const listed = await svc.list(a, {});
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0]!.name, "Forma A");
});

test("list filtra por isActive e por paymentMethod", async () => {
  const svc = service();
  const ctx = actor();
  const inactive = await svc.create(ctx, { name: "Forma antiga", shortName: "AA", paymentMethod: "transfer" });
  await svc.create(ctx, { name: "Forma nova", shortName: "BB", paymentMethod: "cash" });
  await svc.update(ctx, inactive.id, { isActive: false });
  const actives = await svc.list(ctx, { isActive: true });
  assert.equal(actives.items.length, 1);
  assert.equal(actives.items[0]!.name, "Forma nova");
  const transfers = await svc.list(ctx, { paymentMethod: "transfer" });
  assert.equal(transfers.total, 1);
  assert.equal(transfers.items[0]!.name, "Forma antiga");
});

test("list pagina com limit/offset e valida filtros", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, { name: "Um", shortName: "AA", paymentMethod: "cash" });
  await svc.create(ctx, { name: "Dois", shortName: "BB", paymentMethod: "cash" });
  await svc.create(ctx, { name: "Tres", shortName: "CC", paymentMethod: "cash" });
  const page = await svc.list(ctx, { limit: "2", offset: "1" });
  assert.equal(page.items.length, 2);
  assert.equal(page.total, 3);
  await assert.rejects(() => svc.list(ctx, { limit: "0" }), (e: unknown) => e instanceof DocumentTypeError && e.statusCode === 400);
});

test("update altera name/shortName/paymentMethod/code/isActive e conserva o resto", async () => {
  const svc = service();
  const ctx = actor();
  const item = await svc.create(ctx, { name: "Antigo", shortName: "AA", paymentMethod: "cash" });
  const updated = await svc.update(ctx, item.id, { name: "Novo", shortName: "BB", paymentMethod: "pix", code: 42, isActive: false });
  assert.equal(updated.name, "Novo");
  assert.equal(updated.shortName, "BB");
  assert.equal(updated.paymentMethod, "pix");
  assert.equal(updated.code, 42);
  assert.equal(updated.isActive, false);
  assert.equal(updated.id, item.id);
});

test("forma inativa não aparece no lançamento novo (isActive=false) mas preserva o registro", async () => {
  const svc = service();
  const ctx = actor();
  const item = await svc.create(ctx, { name: "Encerrar", shortName: "AA", paymentMethod: "cash" });
  const off = await svc.update(ctx, item.id, { isActive: false });
  assert.equal(off.isActive, false);
  const stillThere = await svc.get(ctx, item.id);
  assert.equal(stillThere.isActive, false);
  const actives = await svc.list(ctx, { isActive: true });
  assert.equal(actives.total, 0);
});
