import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { toServiceQuoteDto, toServiceQuoteListDto } from "../src/modules/service-quotes/service-quote.dto.js";
import { InMemoryServiceQuoteRepository } from "../src/modules/service-quotes/service-quote.repository.js";
import { ServiceQuoteService } from "../src/modules/service-quotes/service-quote.service.js";
import { ServiceQuoteError, type ServiceQuoteActorContext } from "../src/modules/service-quotes/service-quote.types.js";
import { completeQuoteFields, seedQuoteServiceCatalog } from "./helpers/service-quote-complete.js";

const actor: ServiceQuoteActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: [] };
const body = { service_catalog_id: await seedQuoteServiceCatalog(actor), price_source: "manual", unit_price: 50, currency: "BRL" };
const reason = (expected: string) => (error: unknown) => error instanceof ServiceQuoteError && error.reason === expected;

function setup() {
  const repository = new InMemoryServiceQuoteRepository();
  return new ServiceQuoteService(repository, async () => undefined);
}

test("[CA-01] a criação incompleta não grava orçamento", async () => {
  const service = setup();
  await assert.rejects(service.create(actor, body), (error: unknown) => {
    assert.ok(error instanceof ServiceQuoteError);
    assert.equal(error.reason, "quote_incomplete");
    assert.deepEqual(error.details?.missing, ["vehicle_plate", "vehicle_model", "vehicle_color", "owner_name", "yard_id", "origin", "destination"]);
    return true;
  });
  assert.equal((await service.list(actor, {})).total, 0);
});

test("[CA-02] lista e detalhe normalizam a placa e devolvem os campos completos", async () => {
  const service = setup();
  const created = await service.create(actor, { ...body, ...completeQuoteFields(), vehicle_plate: " abc1d23 " });
  const detail = toServiceQuoteDto(await service.get(actor, created.id));
  const [listed] = toServiceQuoteListDto(await service.list(actor, {})).items;
  assert.equal(detail.vehiclePlate, "ABC1D23");
  assert.deepEqual(detail.missingFields, []);
  assert.equal(detail.version, 1);
  assert.equal(listed?.vehiclePlate, detail.vehiclePlate);
  assert.deepEqual(listed?.missingFields, detail.missingFields);
  assert.equal(listed?.ownerName, detail.ownerName);
  assert.equal(listed?.destinationAddress, detail.destinationAddress);
});

test("[CA-01] a resposta identifica cada requisito ausente e rejeita ponto 0/0", async () => {
  const service = setup();
  for (const [field, missing] of [
    ["vehicle_plate", "vehicle_plate"], ["vehicle_model", "vehicle_model"], ["vehicle_color", "vehicle_color"],
    ["owner_name", "owner_name"], ["yard_id", "yard_id"], ["service_address", "origin"],
    ["destination_address", "destination"],
  ] as const) {
    const candidate = { ...body, ...completeQuoteFields(), [field]: " " };
    await assert.rejects(service.create(actor, candidate), (error: unknown) => {
      assert.ok(error instanceof ServiceQuoteError);
      assert.equal(error.reason, "quote_incomplete");
      assert.deepEqual(error.details?.missing, [missing]);
      return true;
    });
  }
  await assert.rejects(service.create(actor, {
    ...body, ...completeQuoteFields(), service_address: "", service_latitude: 0, service_longitude: 0,
  }), reason("quote_incomplete"));
  assert.equal((await service.list(actor, {})).total, 0);
});

test("[CA-06] a OS nasce só com os dados do orçamento", async () => {
  const { createMemoryServiceCatalogService } = await import("../src/modules/service-catalog/service-catalog.service.js");
  const { createMemoryWorkOrderService } = await import("../src/modules/work-orders/work-order.service.js");
  const { exigenciasDoServico } = await import("./helpers/service-requirements.js");
  const catalog = await createMemoryServiceCatalogService().create(actor, exigenciasDoServico({ name: "Serviço de teste", is_vehicle_service: true }));
  const service = setup();
  const stored = completeQuoteFields();
  const quote = await service.create(actor, { ...body, ...stored, service_catalog_id: catalog.id, number: "ORC-01" });
  const result = await service.approve(actor, quote.id, {
    expected_version: 1, yard_id: randomUUID(), vehiclePlate: "ZZZ9Z99", title: "Título do corpo",
    priority: "high", destinationAddress: "Outro destino",
  });
  const order = await createMemoryWorkOrderService().get(actor, result.workOrderId);
  assert.equal(order.yardId, stored.yard_id);
  assert.equal(order.serviceDetails?.plate, stored.vehicle_plate);
  assert.equal(order.customerName, stored.owner_name);
  assert.equal(order.serviceAddress, stored.service_address);
  assert.equal(order.destinationAddress, stored.destination_address);
  assert.equal(order.title, "OS do orçamento ORC-01");
  assert.equal(order.priority, "medium");
});

test("[CA-08] recusar exige motivo e a rota de situação só anula", async () => {
  const service = setup();
  const quote = await service.create(actor, { ...body, ...completeQuoteFields() });
  for (const status of ["rejected", "approved"]) {
    await assert.rejects(service.updateStatus(actor, quote.id, { status }), reason("decision_route_required"));
  }
  await assert.rejects(service.reject(actor, quote.id, { reason: "  ", expected_version: 1 }), reason("rejection_reason_required"));
  const rejected = await service.reject(actor, quote.id, { reason: "  Serviço dispensado  ", expected_version: 1 });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.rejectionReason, "Serviço dispensado");
  assert.equal(rejected.rejectedBy, actor.userId);
  assert.ok(rejected.rejectedAt instanceof Date);
  await assert.rejects(service.reject(actor, quote.id, { reason: "Outro motivo", expected_version: 1 }), reason("quote_already_rejected"));
  assert.equal((await service.get(actor, quote.id)).rejectionReason, rejected.rejectionReason);
  assert.equal((await service.updateStatus(actor, quote.id, { status: "void" })).status, "void");
});
