import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// O orçamento exige destino no cadastro. A OS de reboque copia o endereço ou o ponto gravado.
import { completeQuoteFields } from "./helpers/service-quote-complete.js";
import { exigenciasDoServico } from "./helpers/service-requirements.js";
import {
  createMemoryServiceQuoteService,
  resetServiceQuoteRuntimeForTests,
} from "../src/modules/service-quotes/service-quote.service.js";
import type { ServiceQuoteActorContext } from "../src/modules/service-quotes/service-quote.types.js";
import {
  getMemoryTariffRepositoryForTests,
  resetTariffRuntimeForTests,
} from "../src/modules/tariffs/tariff.service.js";
import {
  getMemoryPriceTableRepositoryForTests,
  resetPriceTableRuntimeForTests,
} from "../src/modules/price-tables/price-table.service.js";
import {
  createMemoryServiceCatalogService,
  resetServiceCatalogRuntimeForTests,
} from "../src/modules/service-catalog/service-catalog.service.js";
import { resetCustomerRuntimeForTests } from "../src/modules/customers/customer.service.js";
import {
  createMemoryWorkOrderService,
  resetWorkOrderRuntimeForTests,
} from "../src/modules/work-orders/work-order.service.js";

function actor(): ServiceQuoteActorContext {
  return {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["service_quotes:read", "service_quotes:create", "service_quotes:update", "service_quotes:approve"],
  };
}

function setup() {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetServiceQuoteRuntimeForTests();
  resetServiceCatalogRuntimeForTests();
  resetCustomerRuntimeForTests();
  resetWorkOrderRuntimeForTests();
  return createMemoryServiceQuoteService();
}

// Serviço de reboque: o catálogo marca `requires_destination: true` (a OS só nasce com destino real).
async function seedTowService(ctx: ServiceQuoteActorContext): Promise<string> {
  const created = await createMemoryServiceCatalogService().create(ctx, exigenciasDoServico({
    name: `Reboque ${randomUUID()}`,
    requires_destination: true,
  }));
  assert.equal(created.requiresDestination, true, "o serviço semeado exige destino");
  return created.id;
}

async function seedTariff(tenantId: string, serviceCatalogId: string, unitPrice: number): Promise<void> {
  const table = await getMemoryPriceTableRepositoryForTests().create({
    tenantId,
    name: `Tabela ${randomUUID()}`,
    currency: "BRL",
    version: 1,
    status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId,
    priceTableId: table.id,
    serviceCatalogId,
    unitPrice,
    currency: "BRL",
    origin: "seed",
    status: "active",
  });
}

async function draftTowQuote(override: Record<string, unknown> = {}) {
  const svc = setup();
  const ctx = actor();
  const serviceCatalogId = await seedTowService(ctx);
  await seedTariff(ctx.tenantId, serviceCatalogId, 380);
  const body = { ...completeQuoteFields(), service_catalog_id: serviceCatalogId, quantity: 1, ...override };
  return { svc, ctx, body };
}

function describeError(error: unknown): string {
  const e = error as { statusCode?: number; reason?: string; message?: string };
  return `${e.statusCode ?? "?"}:${e.reason ?? e.message ?? String(error)}`;
}

test("[P1] cria a OS com o destino, a origem e o modo de acionamento do orçamento", async () => {
  const { svc, ctx, body: draft } = await draftTowQuote({
    destination_address: "Oficina Central, 200",
    service_address: "Rua da Coleta, 10",
    activation_mode: "guincho",
  });
  const quote = await svc.create(ctx, draft);
  const body = { expected_version: quote.version };

  let result: Awaited<ReturnType<typeof svc.approve>>;
  try {
    result = await svc.approve(ctx, quote.id, body);
  } catch (error) {
    assert.fail(`o approve recusou o corpo da web: ${describeError(error)} · corpo=${JSON.stringify(body)}`);
  }
  const wo = await createMemoryWorkOrderService().get(ctx, result.workOrderId);
  assert.equal(wo.destinationAddress, "Oficina Central, 200");
  assert.equal(wo.serviceAddress, "Rua da Coleta, 10");
  assert.equal(wo.serviceDetails?.activation_mode, "guincho");
});

test("[P1-b] criar sem destino retorna 422 e não grava orçamento nem OS", async () => {
  const { svc, ctx, body } = await draftTowQuote({ destination_address: "" });
  await assert.rejects(svc.create(ctx, body), (error: unknown) => {
    assert.equal((error as { reason?: string }).reason, "quote_incomplete", describeError(error));
    assert.equal((error as { statusCode?: number }).statusCode, 422);
    return true;
  });
  assert.equal((await svc.list(ctx, {})).total, 0);
  const wos = await createMemoryWorkOrderService().list(ctx, {});
  assert.equal(wos.items.length, 0, "nenhuma OS nasceu");
});

test("[P1-pino] só a coordenada do destino cria a OS", async () => {
  const { svc, ctx, body: draft } = await draftTowQuote({
    destination_address: "", destination_latitude: "-23.55", destination_longitude: "-46.63",
  });
  const quote = await svc.create(ctx, draft);
  const body = { expected_version: quote.version };

  let result: Awaited<ReturnType<typeof svc.approve>>;
  try {
    result = await svc.approve(ctx, quote.id, body);
  } catch (error) {
    assert.fail(`o approve recusou o pino do destino: ${describeError(error)} · corpo=${JSON.stringify(body)}`);
  }
  const wo = await createMemoryWorkOrderService().get(ctx, result.workOrderId);
  assert.equal(wo.destinationLatitude, -23.55);
  assert.equal(wo.destinationLongitude, -46.63);
  assert.equal(wo.destinationAddress, undefined);
});
