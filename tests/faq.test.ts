import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { toFaqDto, toFaqListDto } from "../src/modules/support/faq/index.js";
import { createMemoryFaqService, resetFaqRuntimeForTests } from "../src/modules/support/faq/faq.service.js";
import { FaqError, type FaqActorContext } from "../src/modules/support/faq/faq.types.js";

function actor(tenantId = randomUUID(), roles: readonly string[] = ["manager"]): FaqActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: roles as FaqActorContext["roles"],
    permissions: ["faq:read", "faq:manage"],
  };
}

function platformActor(tenantId = randomUUID()): FaqActorContext {
  return actor(tenantId, ["super_admin"]);
}

function service() {
  resetFaqRuntimeForTests();
  return createMemoryFaqService();
}

test("cria item do tenant com defaults (ativo, não global)", async () => {
  const svc = service();
  const item = await svc.create(actor(), { topic: "Guincho", subject: "Como acionar", answer: "Pela central." });
  assert.equal(item.topic, "Guincho");
  assert.equal(item.isActive, true);
  assert.equal(item.tenantId !== null, true);
});

test("topic/subject/answer vazios → 400 required_field", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), { topic: " ", subject: "x", answer: "y" }),
    (e: unknown) => e instanceof FaqError && e.statusCode === 400 && e.reason === "required_field",
  );
  await assert.rejects(
    () => svc.create(actor(), { topic: "x", subject: "", answer: "y" }),
    (e: unknown) => e instanceof FaqError && e.statusCode === 400 && e.reason === "required_field",
  );
});

test("isolamento: três tenants veem global + próprios, nunca itens dos demais", async () => {
  const svc = service();
  const tenantA = actor();
  const tenantB = actor();
  const tenantC = actor();
  const global = await svc.create(platformActor(), { topic: "Global", subject: "Vale para todas", answer: "Sim", is_global: true });
  await svc.create(tenantA, { topic: "A", subject: "Do A", answer: "1" });
  await svc.create(tenantB, { topic: "B", subject: "Do B", answer: "2" });
  await svc.create(tenantC, { topic: "C", subject: "Do C", answer: "3" });

  const listA = await svc.list(tenantA, {});
  const topicsA = listA.items.map((i) => i.topic);
  assert.ok(topicsA.includes("Global"));
  assert.ok(topicsA.includes("A"));
  assert.ok(!topicsA.includes("B"));
  assert.ok(!topicsA.includes("C"));

  const listB = await svc.list(tenantB, {});
  const topicsB = listB.items.map((i) => i.topic);
  assert.ok(topicsB.includes("Global"));
  assert.ok(topicsB.includes("B"));
  assert.ok(!topicsB.includes("A"));
  assert.ok(!topicsB.includes("C"));

  const listC = await svc.list(tenantC, {});
  const topicsC = listC.items.map((i) => i.topic);
  assert.ok(topicsC.includes("Global"));
  assert.ok(topicsC.includes("C"));
  assert.ok(!topicsC.includes("A"));
  assert.ok(!topicsC.includes("B"));

  assert.equal(global.tenantId, null);
});

test("get cross-tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const intruder = actor();
  const item = await svc.create(owner, { topic: "Privado", subject: "Do dono", answer: "1" });
  await assert.rejects(() => svc.get(intruder, item.id), (e: unknown) => e instanceof FaqError && e.statusCode === 404);
});

test("manager NÃO cria item global; super_admin cria", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), { topic: "G", subject: "S", answer: "A", is_global: true }),
    (e: unknown) => e instanceof FaqError && e.statusCode === 403 && e.reason === "global_requires_platform",
  );
  const global = await svc.create(platformActor(), { topic: "G", subject: "S", answer: "A", is_global: true });
  assert.equal(global.tenantId, null);
});

test("manager NÃO altera item global; super_admin altera", async () => {
  const svc = service();
  const global = await svc.create(platformActor(), { topic: "G", subject: "S", answer: "A", is_global: true });
  await assert.rejects(
    () => svc.update(actor(), global.id, { answer: "mudou" }),
    (e: unknown) => e instanceof FaqError && e.statusCode === 403 && e.reason === "global_requires_platform",
  );
  const updated = await svc.update(platformActor(), global.id, { answer: "mudou" });
  assert.equal(updated.answer, "mudou");
});

test("desativação lógica: is_active=false sai da listagem ativa", async () => {
  const svc = service();
  const ctx = actor();
  const item = await svc.create(ctx, { topic: "Inativar", subject: "S", answer: "A" });
  const off = await svc.update(ctx, item.id, { is_active: false });
  assert.equal(off.isActive, false);
  const actives = await svc.list(ctx, { is_active: true });
  assert.ok(!actives.items.some((i) => i.id === item.id));
  const inactives = await svc.list(ctx, { is_active: false });
  assert.ok(inactives.items.some((i) => i.id === item.id));
});

test("busca por search casa tópico, assunto e resposta", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, { topic: "Pátio", subject: "Vistoria", answer: "Fotos das quatro laterais" });
  await svc.create(ctx, { topic: "Tarifa", subject: "Diária", answer: "Cálculo por categoria" });
  const byAnswer = await svc.list(ctx, { search: "laterais" });
  assert.equal(byAnswer.items.length, 1);
  assert.equal(byAnswer.items[0]!.topic, "Pátio");
  const bySubject = await svc.list(ctx, { search: "diária" });
  assert.equal(bySubject.items.length, 1);
  assert.equal(bySubject.items[0]!.topic, "Tarifa");
});

test("allowlist do DTO: nenhuma chave proibida no payload", async () => {
  const svc = service();
  const ctx = actor();
  const item = await svc.create(ctx, { topic: "T", subject: "S", answer: "A" });
  const list = await svc.list(ctx, {});
  const json = JSON.stringify({ item: toFaqDto(item), list: toFaqListDto(list) });
  for (const forbidden of ["token", "storage_key", "storageKey", "bucket", "base64", "path", "tenant_id"]) {
    assert.ok(!json.includes(forbidden), `chave proibida vazou: ${forbidden}`);
  }
});
