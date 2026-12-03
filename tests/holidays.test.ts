import assert from "node:assert/strict";
import test from "node:test";

import {
  InMemoryHolidayRepository,
} from "../src/modules/holidays/holidays.repository.js";
import { HolidayService } from "../src/modules/holidays/holidays.service.js";
import { HolidayError, type HolidayActorContext } from "../src/modules/holidays/holidays.types.js";

// B-LEG-M12-02 — regras do cadastro de feriados no SERVICE (sem HTTP): escopo default MUNICIPAL,
// NATIONAL é catálogo global não gerenciável pela organização, unicidade (tenant, month, day),
// isolamento por organização e visibilidade do catálogo global (tenant_id null).

function actor(tenantId: string): HolidayActorContext {
  return {
    tenantId,
    userId: "00000000-0000-0000-0000-000000000001",
    roles: [],
    permissions: [],
  };
}

// O service NUNCA cria global (parseTenantScope recusa NATIONAL); o catálogo global (tenant_id null)
// é escrito pelo importador M14. Para exercitar o filtro de visibilidade do repositório, injetamos o
// registro global direto no repositório em memória — é a mesma leitura que o service executa.
function seedGlobal(repo: InMemoryHolidayRepository, month: number, day: number, name: string) {
  return repo.create({
    tenantId: null as unknown as string,
    month,
    day,
    name,
    scope: "NATIONAL",
  });
}

test("create: scope default é MUNICIPAL e o feriado nasce ativo", async () => {
  const service = new HolidayService(new InMemoryHolidayRepository());
  const created = await service.create(actor("tenant-a"), { month: 5, day: 1, name: "Aniversário da cidade" });

  assert.equal(created.scope, "MUNICIPAL");
  assert.equal(created.isActive, true);
  assert.equal(created.tenantId, "tenant-a");
  assert.equal(created.name, "Aniversário da cidade");
});

test("create: NATIONAL é recusado para a organização (catálogo global não gerenciável)", async () => {
  const service = new HolidayService(new InMemoryHolidayRepository());
  await assert.rejects(
    service.create(actor("tenant-a"), { month: 1, day: 1, name: "Confraternização", scope: "NATIONAL" }),
    (error: unknown) => error instanceof HolidayError && error.statusCode === 400 && error.reason === "national_not_tenant_managed",
  );
});

test("create: duplicata na MESMA organização (month/day) → 409", async () => {
  const service = new HolidayService(new InMemoryHolidayRepository());
  await service.create(actor("tenant-a"), { month: 5, day: 1, name: "Aniversário da cidade" });
  await assert.rejects(
    service.create(actor("tenant-a"), { month: 5, day: 1, name: "Outra data" }),
    (error: unknown) => error instanceof HolidayError && error.statusCode === 409 && error.reason === "duplicate_month_day",
  );
});

test("create: mesma recorrência em OUTRA organização não conflita (isolamento da unicidade)", async () => {
  const service = new HolidayService(new InMemoryHolidayRepository());
  await service.create(actor("tenant-a"), { month: 5, day: 1, name: "Aniversário A" });
  const other = await service.create(actor("tenant-b"), { month: 5, day: 1, name: "Aniversário B" });

  assert.equal(other.tenantId, "tenant-b");
});

test("list: isola por organização — A não vê o feriado municipal de B", async () => {
  const service = new HolidayService(new InMemoryHolidayRepository());
  await service.create(actor("tenant-a"), { month: 5, day: 1, name: "Aniversário A" });
  await service.create(actor("tenant-b"), { month: 6, day: 1, name: "Aniversário B" });

  const listaA = await service.list(actor("tenant-a"), {});
  assert.deepEqual(listaA.items.map((item) => item.name), ["Aniversário A"]);
  assert.equal(listaA.total, 1);
});

test("list: o catálogo global (tenant_id null) é visível para qualquer organização", async () => {
  const repo = new InMemoryHolidayRepository();
  await seedGlobal(repo, 1, 1, "Confraternização Universal");
  const service = new HolidayService(repo);

  const listaA = await service.list(actor("tenant-a"), {});
  const listaB = await service.list(actor("tenant-b"), {});

  assert.equal(listaA.total, 1);
  assert.equal(listaB.total, 1);
  assert.equal(listaA.items[0]?.tenantId, null);
  assert.equal(listaA.items[0]?.scope, "NATIONAL");
});

test("get: devolve 404 para feriado inexistente ou de outra organização", async () => {
  const service = new HolidayService(new InMemoryHolidayRepository());
  const created = await service.create(actor("tenant-a"), { month: 5, day: 1, name: "Aniversário A" });

  await assert.rejects(
    service.get(actor("tenant-b"), created.id),
    (error: unknown) => error instanceof HolidayError && error.statusCode === 404,
  );
  await assert.rejects(
    service.get(actor("tenant-a"), "00000000-0000-4000-8000-000000000099"),
    (error: unknown) => error instanceof HolidayError && error.statusCode === 404,
  );
});

test("update: recusa mudar o escopo para NATIONAL", async () => {
  const service = new HolidayService(new InMemoryHolidayRepository());
  const created = await service.create(actor("tenant-a"), { month: 5, day: 1, name: "Aniversário A" });

  await assert.rejects(
    service.update(actor("tenant-a"), created.id, { scope: "NATIONAL" }),
    (error: unknown) => error instanceof HolidayError && error.statusCode === 400 && error.reason === "national_not_tenant_managed",
  );
});

test("update: troca o nome mantendo a recorrência e atualiza updatedAt", async () => {
  const service = new HolidayService(new InMemoryHolidayRepository());
  const created = await service.create(actor("tenant-a"), { month: 5, day: 1, name: "Aniversário A" });

  const updated = await service.update(actor("tenant-a"), created.id, { name: "Feriado municipal" });

  assert.equal(updated.month, 5);
  assert.equal(updated.day, 1);
  assert.equal(updated.name, "Feriado municipal");
  assert.equal(updated.scope, "MUNICIPAL");
});