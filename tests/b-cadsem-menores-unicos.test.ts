import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFaqRepository } from "../src/modules/support/faq/faq.repository.js";
import { FaqService } from "../src/modules/support/faq/faq.service.js";
import { InMemoryHolidayRepository } from "../src/modules/holidays/holidays.repository.js";
import { HolidayService } from "../src/modules/holidays/holidays.service.js";

const actor = { tenantId: "tenant-a", userId: "user-a", roles: [], permissions: [] } as const;
test("FAQ: tópico ativo único e autor, inativo libera tópico", async () => {
  const service = new FaqService(new InMemoryFaqRepository());
  const first = await service.create(actor, { topic: "Prazo", subject: "S", answer: "A" });
  assert.equal(first.createdBy, actor.userId);
  await assert.rejects(service.create(actor, { topic: "Prazo", subject: "S", answer: "A" }), (e: any) => e.statusCode === 409 && e.reason === "faq_topic_exists");
  await service.update(actor, first.id, { is_active: false });
  await service.create(actor, { topic: "Prazo", subject: "S", answer: "A" });
});
test("feriado: escopo e data únicos entre ativos, inativo libera data", async () => {
  const service = new HolidayService(new InMemoryHolidayRepository());
  const first = await service.create(actor, { month: 5, day: 1, name: "Feriado" });
  await assert.rejects(service.create(actor, { month: 5, day: 1, name: "Outro" }), (e: any) => e.statusCode === 409 && e.reason === "holiday_exists");
  await service.update(actor, first.id, { is_active: false });
  await service.create(actor, { month: 5, day: 1, name: "Outro" });
});
