import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { buildApproveBody, buildRejectBody } from "../frontend/src/modules/registry/service-quotes/service-quote-approve.model.js";
import { buildServiceQuoteBody, EMPTY_QUOTE_FORM, quoteFormFrom, validateQuoteForm } from "../frontend/src/modules/registry/service-quotes/service-quote-form.model.js";
import { adaptServiceQuoteResponse } from "../frontend/src/modules/registry/service-quotes/service-quotes.adapter.js";
import { createMemoryServiceCatalogService } from "../src/modules/service-catalog/service-catalog.service.js";
import { toServiceQuoteDto } from "../src/modules/service-quotes/service-quote.dto.js";
import { InMemoryServiceQuoteRepository } from "../src/modules/service-quotes/service-quote.repository.js";
import { ServiceQuoteService } from "../src/modules/service-quotes/service-quote.service.js";
import type { ServiceQuoteActorContext } from "../src/modules/service-quotes/service-quote.types.js";
import { createMemoryWorkOrderService } from "../src/modules/work-orders/work-order.service.js";
import { exigenciasDoServico } from "./helpers/service-requirements.js";

// B-ORCAMENTO-COMPLETO (T-17) — o corpo que a tela monta, entregue ao serviço de verdade: cria, completa, aprova e recusa.
const actor: ServiceQuoteActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: [] };

test("[CA-12] o corpo da web cria e aprova no serviço real", async () => {
  const service = new ServiceQuoteService(new InMemoryServiceQuoteRepository(), async () => undefined);
  const catalog = await createMemoryServiceCatalogService().create(actor, exigenciasDoServico({ name: "Serviço de teste" }));
  const form = {
    ...EMPTY_QUOTE_FORM, serviceCatalogId: catalog.id, priceSource: "manual" as const, unitPrice: "1.250,50", quantity: "2", notes: "Portão azul",
    vehiclePlate: "abc1d23", vehicleModel: "Modelo de teste", vehicleColor: "Cinza", ownerName: "Proprietário de teste", yardId: randomUUID(),
    serviceAddress: "Rua da coleta, 10", serviceCity: "Cidade", serviceState: "SP", serviceZipCode: "01001-000", destinationLatitude: "-23,55", destinationLongitude: "-46.63", activationMode: "Telefone",
  };
  assert.deepEqual(validateQuoteForm(form), {});
  const body = buildServiceQuoteBody(form, { clientActionId: randomUUID() });
  assert.equal(body.activation_mode, "Telefone", "acionamento preenchido vai no POST");
  const blank = buildServiceQuoteBody({ ...form, activationMode: "   " }, { clientActionId: randomUUID() });
  assert.ok(!("activation_mode" in blank), "acionamento em branco não vai no POST");
  const created = await service.create(actor, body);
  assert.equal((await service.get(actor, created.id)).activationMode, "Telefone", "e fica gravado");
  const row = adaptServiceQuoteResponse({ data: JSON.parse(JSON.stringify(toServiceQuoteDto(created))) })!;
  assert.deepEqual([row.frozenTotal, row.vehiclePlate, row.notes, row.destinationLatitude, row.version, row.missingFields], [2501, "ABC1D23", "Portão azul", -23.55, 1, []]);
  assert.equal((await service.createOnce(actor, body)).replayed, true, "o reenvio do mesmo corpo não cria outro");

  const edited = { ...quoteFormFrom(row), vehicleColor: "Preta", destinationLatitude: "", destinationLongitude: "", destinationAddress: "Rua da entrega, 20", activationMode: "" };
  const updated = await service.update(actor, row.id, buildServiceQuoteBody(edited, { expectedVersion: row.version }));
  const fresh = adaptServiceQuoteResponse({ data: JSON.parse(JSON.stringify(toServiceQuoteDto(updated))) })!;
  assert.deepEqual([fresh.vehicleColor, fresh.destinationLatitude, fresh.destinationAddress, fresh.activationMode, fresh.notes, fresh.version], ["Preta", null, "Rua da entrega, 20", null, "Portão azul", 2]);

  const result = await service.approve(actor, fresh.id, buildApproveBody(fresh));
  const order = await createMemoryWorkOrderService().get(actor, result.workOrderId);
  assert.deepEqual([order.serviceDetails?.plate, order.customerName, order.yardId, order.serviceAddress, order.destinationAddress], ["ABC1D23", "Proprietário de teste", form.yardId, "Rua da coleta, 10", "Rua da entrega, 20"]);

  const other = await service.create(actor, buildServiceQuoteBody(form, { clientActionId: randomUUID() }));
  const rejected = await service.reject(actor, other.id, buildRejectBody({ version: other.version }, "  Valor alto  "));
  assert.deepEqual([rejected.status, rejected.rejectionReason], ["rejected", "Valor alto"]);
});
