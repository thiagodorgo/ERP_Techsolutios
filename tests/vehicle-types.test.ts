import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryVehicleTypeService,
  resetVehicleTypeRuntimeForTests,
} from "../src/modules/vehicle-types/vehicle-types.service.js";
import { VehicleTypeError, type VehicleTypeActorContext } from "../src/modules/vehicle-types/vehicle-types.types.js";

function actor(tenantId = randomUUID()): VehicleTypeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["vehicle_types:read", "vehicle_types:manage"] };
}

function service() {
  resetVehicleTypeRuntimeForTests();
  return createMemoryVehicleTypeService();
}

test("cria tipo de veículo com categoria fixa e defaults (is_active true)", async () => {
  const svc = service();
  const item = await svc.create(actor(), { name: "Automóvel de passeio", category: "CAR" });
  assert.equal(item.name, "Automóvel de passeio");
  assert.equal(item.category, "CAR");
  assert.equal(item.isActive, true);
  assert.equal(item.description, undefined);
  assert.ok(item.createdAt instanceof Date);
});

test("category obrigatória e inválida → 400 invalid_category (string livre rejeitada)", async () => {
  const svc = service();
  await assert.rejects(() => svc.create(actor(), { name: "X" }), (e: unknown) => e instanceof VehicleTypeError && e.statusCode === 400 && e.reason === "invalid_category");
  await assert.rejects(() => svc.create(actor(), { name: "X", category: "MOTO" }), (e: unknown) => e instanceof VehicleTypeError && e.statusCode === 400 && e.reason === "invalid_category");
  await assert.rejects(() => svc.create(actor(), { name: "X", category: "HEAVY" }), (e: unknown) => e instanceof VehicleTypeError && e.statusCode === 400 && e.reason === "invalid_category");
});

test("category normaliza para o app-code em maiúsculas (motorcycle → MOTORCYCLE)", async () => {
  const svc = service();
  const item = await svc.create(actor(), { name: "Moto", category: "motorcycle" });
  assert.equal(item.category, "MOTORCYCLE");
});

test("name vazio → 400 required_field; name > 80 → 400 field_too_long", async () => {
  const svc = service();
  await assert.rejects(() => svc.create(actor(), { category: "CAR" }), (e: unknown) => e instanceof VehicleTypeError && e.statusCode === 400 && e.reason === "required_field");
  await assert.rejects(() => svc.create(actor(), { name: "a".repeat(81), category: "CAR" }), (e: unknown) => e instanceof VehicleTypeError && e.statusCode === 400 && e.reason === "field_too_long");
});

test("name duplicado no mesmo tenant → 409 vehicle_type_name_exists", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, { name: "Caminhão", category: "TRUCK" });
  await assert.rejects(() => svc.create(ctx, { name: "Caminhão", category: "TRUCK" }), (e: unknown) => e instanceof VehicleTypeError && e.statusCode === 409 && e.reason === "vehicle_type_name_exists");
});

test("mesmo name em OUTRO tenant → 201 (unicidade composta por tenant)", async () => {
  const svc = service();
  await svc.create(actor(), { name: "Moto", category: "MOTORCYCLE" });
  const other = await svc.create(actor(), { name: "Moto", category: "MOTORCYCLE" });
  assert.equal(other.name, "Moto");
});

test("tenant_id forjado no body é IGNORADO; vale o do ator", async () => {
  const svc = service();
  const ctx = actor();
  const forged = randomUUID();
  const item = await svc.create(ctx, { name: "Forjado", category: "CAR", tenant_id: forged, tenantId: forged });
  assert.equal(item.tenantId, ctx.tenantId);
});

test("isolamento: get de outro tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const item = await svc.create(owner, { name: "Do dono", category: "CAR" });
  await assert.rejects(() => svc.get(actor(), item.id), (e: unknown) => e instanceof VehicleTypeError && e.statusCode === 404);
});

test("isolamento: update de outro tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const item = await svc.create(owner, { name: "Do dono", category: "CAR" });
  await assert.rejects(() => svc.update(actor(), item.id, { name: "invasor" }), (e: unknown) => e instanceof VehicleTypeError && e.statusCode === 404);
});

test("list NUNCA retorna tipo de outro tenant (3 tenants)", async () => {
  const svc = service();
  const [a, b, c] = [actor(), actor(), actor()];
  await svc.create(a, { name: "Tipo A", category: "CAR" });
  await svc.create(b, { name: "Tipo B", category: "CAR" });
  await svc.create(c, { name: "Tipo C", category: "CAR" });
  const listed = await svc.list(a, {});
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0]!.name, "Tipo A");
});

test("list filtra por isActive e por category", async () => {
  const svc = service();
  const ctx = actor();
  const inactive = await svc.create(ctx, { name: "Tipo antigo", category: "TRUCK" });
  await svc.create(ctx, { name: "Tipo novo", category: "CAR" });
  await svc.update(ctx, inactive.id, { isActive: false });
  const actives = await svc.list(ctx, { isActive: true });
  assert.equal(actives.items.length, 1);
  assert.equal(actives.items[0]!.name, "Tipo novo");
  const trucks = await svc.list(ctx, { category: "TRUCK" });
  assert.equal(trucks.total, 1);
  assert.equal(trucks.items[0]!.name, "Tipo antigo");
});

test("list pagina com limit/offset e valida filtros", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, { name: "Um", category: "CAR" });
  await svc.create(ctx, { name: "Dois", category: "CAR" });
  await svc.create(ctx, { name: "Tres", category: "CAR" });
  const page = await svc.list(ctx, { limit: "2", offset: "1" });
  assert.equal(page.items.length, 2);
  assert.equal(page.total, 3);
  await assert.rejects(() => svc.list(ctx, { limit: "0" }), (e: unknown) => e instanceof VehicleTypeError && e.statusCode === 400);
});

test("update altera name/category/description e conserva o resto", async () => {
  const svc = service();
  const ctx = actor();
  const item = await svc.create(ctx, { name: "Antigo", category: "CAR" });
  const updated = await svc.update(ctx, item.id, { name: "Novo", category: "TRUCK", description: "Pesado" });
  assert.equal(updated.name, "Novo");
  assert.equal(updated.category, "TRUCK");
  assert.equal(updated.description, "Pesado");
  assert.equal(updated.isActive, true);
  assert.equal(updated.id, item.id);
});

test("tipo inativo não aparece no lançamento novo (isActive=false) mas preserva o registro", async () => {
  const svc = service();
  const ctx = actor();
  const item = await svc.create(ctx, { name: "Encerrar", category: "CAR" });
  const off = await svc.update(ctx, item.id, { isActive: false });
  assert.equal(off.isActive, false);
  const stillThere = await svc.get(ctx, item.id);
  assert.equal(stillThere.isActive, false);
  const actives = await svc.list(ctx, { isActive: true });
  assert.equal(actives.total, 0);
});