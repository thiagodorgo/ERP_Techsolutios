import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryBranchRepositoryForTests, resetBranchRuntimeForTests } from "../src/modules/branches/branch.service.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import {
  ENTRY_DATE_MINUTE_MS,
  ImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import {
  getMemoryServiceCatalogRepositoryForTests,
  resetServiceCatalogRuntimeForTests,
} from "../src/modules/service-catalog/service-catalog.service.js";
import type { TariffResolver } from "../src/modules/tariffs/tariff-resolution.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { resetVehicleTypeRuntimeForTests } from "../src/modules/vehicle-types/vehicle-types.service.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

// B-LEG-M12-12C (fatia 2) — itens de cobrança da entrada: o cliente devolve a tarifa que viu na prévia; o servidor
// recarrega a tarifa e grava SEMPRE o preço dela, com um evento CHARGE_ACCRUAL por item na cadeia do processo.
// Dados sintéticos; preços fictícios.

type Ctx = {
  readonly actor: ImpoundActorContext;
  readonly profileId: string;
  readonly yardId: string;
  readonly removalCatalogId: string;
  readonly additionalCatalogId: string;
  readonly removalTariffId: string;
  readonly additionalTariffId: string;
};

function actor(permissions: readonly string[] = ["impound:read", "impound:create", "charging:read", "charging:create"]): ImpoundActorContext {
  return { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: permissions as ImpoundActorContext["permissions"] };
}

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetBranchRuntimeForTests();
  resetVehicleTypeRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetServiceCatalogRuntimeForTests();
}

function service(tariffResolver?: TariffResolver): ImpoundService {
  return new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, undefined, undefined, undefined, undefined, undefined, tariffResolver);
}

async function seedCatalog(tenantId: string, name: string): Promise<string> {
  const created = await getMemoryServiceCatalogRepositoryForTests().create({ tenantId, name, requiresDestination: false, status: "active" });
  return created.id;
}

async function seedTariff(
  tenantId: string,
  serviceCatalogId: string,
  unitPrice: number,
  options: { readonly validFrom?: Date; readonly billingMode?: "AMOUNT" | "DAILY" | "UNIT" } = {},
): Promise<string> {
  const table = await getMemoryPriceTableRepositoryForTests().create({
    tenantId,
    name: `Tabela ${randomUUID().slice(0, 6)}`,
    currency: "BRL",
    version: 1,
    status: "published",
    validFrom: options.validFrom,
  });
  const tariff = await getMemoryTariffRepositoryForTests().create({
    tenantId,
    priceTableId: table.id,
    serviceCatalogId,
    name: `Tarifa ${randomUUID().slice(0, 4)}`,
    unitPrice,
    currency: "BRL",
    origin: "test",
    status: "active",
    billingMode: options.billingMode ?? "AMOUNT",
  });
  return tariff.id;
}

async function scenario(permissions?: readonly string[]): Promise<Ctx> {
  resetAll();
  const a = actor(permissions);
  const profileId = randomUUID();
  const yardId = randomUUID();
  getMemoryBranchRepositoryForTests().registerYardForTests(a.tenantId, yardId);
  const removalCatalogId = await seedCatalog(a.tenantId, "Remoção");
  const additionalCatalogId = await seedCatalog(a.tenantId, "Adicional de pátio");
  getMemoryImpoundRepositoryForTests().linkRemovalCatalogForTests(a.tenantId, profileId, removalCatalogId);
  getMemoryImpoundRepositoryForTests().setEntryPricingProfileForTests(a.tenantId, profileId, { scope: "PUBLIC_AGREEMENT" });
  const removalTariffId = await seedTariff(a.tenantId, removalCatalogId, 210);
  const additionalTariffId = await seedTariff(a.tenantId, additionalCatalogId, 35.5);
  return { actor: a, profileId, yardId, removalCatalogId, additionalCatalogId, removalTariffId, additionalTariffId };
}

function entry(ctx: Ctx, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    profile_id: ctx.profileId,
    yard_id: ctx.yardId,
    origin_authority: "Autoridade Municipal",
    vehicle_plate: "ABC1D23",
    vehicle_brand: "Fabricante",
    owner_name: "Proprietario de teste",
    vehicle_model: "Modelo",
    vehicle_color: "Cor",
    removal_document_number: "REM-0001",
    ...overrides,
  };
}

function removalItem(ctx: Ctx, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { source: "PROFILE_REMOVAL", kind: "REMOVAL", tariff_id: ctx.removalTariffId, service_catalog_id: ctx.removalCatalogId, quantity: "1", unit_amount: "210.00", ...overrides };
}

function additionalItem(ctx: Ctx, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: "ADDITIONAL", tariff_id: ctx.additionalTariffId, service_catalog_id: ctx.additionalCatalogId, quantity: "2", ...overrides };
}

async function nothingRecorded(ctx: Ctx): Promise<void> {
  const list = await service().list(ctx.actor, {});
  assert.equal(list.total, 0, "nenhum processo gravado");
  const ledger = getMemoryChargeRepositoryForTests();
  for (const process of list.items) {
    assert.equal((await ledger.listCharges({ tenantId: ctx.actor.tenantId, processId: process.id })).length, 0);
  }
}

const isError = (status: number, reason: string, field?: string) => (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { statusCode?: number }).statusCode === status &&
  (error as { reason?: string }).reason === reason &&
  (field === undefined || (error as { field?: string }).field === field);

test("T-P12-01: quantidade acima do Decimal(12,2) retorna 422 com campo antes de gravar", async () => {
  const ctx = await scenario();
  await assert.rejects(
    service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, {
      charge_items: [additionalItem(ctx, { quantity: "10000000000.00" })],
    }))),
    isError(422, "informed_quantity_out_of_range", "quantity"),
  );
  await nothingRecorded(ctx);
});

test("T-P12-02: total calculado acima do Decimal(12,2) retorna 422 com campo antes de gravar", async () => {
  const ctx = await scenario();
  await assert.rejects(
    service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, {
      charge_items: [additionalItem(ctx, { quantity: "9999999999.99" })],
    }))),
    isError(422, "total_amount_out_of_range", "totalAmount"),
  );
  await nothingRecorded(ctx);
});

test("T-U10: 1 REMOVAL + 1 ADDITIONAL ⇒ 2 encargos com kind, quantidade, unitário, total e tariff_id corretos", async () => {
  const ctx = await scenario();
  const created = await service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx), additionalItem(ctx)] })));
  const charges = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.actor.tenantId, processId: created.id });
  assert.equal(charges.length, 2);
  const removal = charges.find((charge) => charge.kind === "REMOVAL");
  const additional = charges.find((charge) => charge.kind === "ADDITIONAL");
  assert.deepEqual(
    { quantity: removal?.quantity, unitAmount: removal?.unitAmount, totalAmount: removal?.totalAmount, currency: removal?.currency, tariffId: removal?.tariffId },
    { quantity: "1.00", unitAmount: "210.00", totalAmount: "210.00", currency: "BRL", tariffId: ctx.removalTariffId },
  );
  assert.deepEqual(
    { quantity: additional?.quantity, unitAmount: additional?.unitAmount, totalAmount: additional?.totalAmount, tariffId: additional?.tariffId },
    { quantity: "2.00", unitAmount: "35.50", totalAmount: "71.00", tariffId: ctx.additionalTariffId },
  );
});

test("T-U11: total = quantidade × preço da tarifa, mesmo quando o body manda outro total", async () => {
  const ctx = await scenario();
  const created = await service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, {
    charge_items: [removalItem(ctx), additionalItem(ctx, { quantity: "3", total_amount: "1.00", totalAmount: "1.00" })],
  })));
  const charges = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.actor.tenantId, processId: created.id });
  const additional = charges.find((charge) => charge.kind === "ADDITIONAL");
  assert.equal(additional?.unitAmount, "35.50");
  assert.equal(additional?.totalAmount, "106.50");
});

test("T-U12: item DAILY ⇒ 422 daily_is_engine_only e nenhum encargo", async () => {
  const ctx = await scenario();
  await assert.rejects(() => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx, { kind: "DAILY" })] }))), isError(422, "daily_is_engine_only"));
  await nothingRecorded(ctx);
});

test("T-U13: item ADJUSTMENT ⇒ 422 adjustment_not_allowed_on_create", async () => {
  const ctx = await scenario();
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [additionalItem(ctx, { kind: "ADJUSTMENT" })] }))),
    isError(422, "adjustment_not_allowed_on_create"),
  );
  await nothingRecorded(ctx);
});

test("T-U14: dois itens REMOVAL ⇒ 422 removal_duplicated", async () => {
  const ctx = await scenario();
  const otherRemovalTariff = await seedTariff(ctx.actor.tenantId, ctx.additionalCatalogId, 99);
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, {
      charge_items: [removalItem(ctx), removalItem(ctx, { tariff_id: otherRemovalTariff, service_catalog_id: ctx.additionalCatalogId, unit_amount: "99.00" })],
    }))),
    isError(422, "removal_duplicated"),
  );
  await nothingRecorded(ctx);
});

test("T-U15: 13 itens ⇒ 422 too_many_charge_items", async () => {
  const ctx = await scenario();
  const items = Array.from({ length: 13 }, () => additionalItem(ctx, { tariff_id: randomUUID() }));
  await assert.rejects(() => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: items }))), isError(422, "too_many_charge_items"));
  await nothingRecorded(ctx);
});

// B-FECHA-RECEPCAO-TELA F0: o item SUGERIDO passou a entrar sem charging:create (T-REC-12a); qualquer outro segue recusado.
test("T-U16: ator sem charging:create, com item diferente do sugerido ⇒ 403 charge_items_forbidden, processo NÃO criado", async () => {
  const ctx = await scenario(["impound:read", "impound:create", "charging:read"]);
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [additionalItem(ctx)] }))),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 403 && error.reason === "charge_items_forbidden",
  );
  await nothingRecorded(ctx);
});

test("T-U17: eco de unit_amount divergente do preço da tarifa ⇒ 422 entry_charge_preview_stale, nada gravado", async () => {
  const ctx = await scenario();
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx, { unit_amount: "200.00" })] }))),
    isError(422, "entry_charge_preview_stale"),
  );
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx, { currency: "USD" })] }))),
    isError(422, "entry_charge_preview_stale"),
    "moeda divergente também é prévia velha",
  );
  // A tarifa mudou depois da prévia: o eco antigo é recusado.
  await getMemoryTariffRepositoryForTests().update({ tenantId: ctx.actor.tenantId, tariffId: ctx.removalTariffId, unitPrice: 230 });
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx)] }))),
    isError(422, "entry_charge_preview_stale"),
  );
  await nothingRecorded(ctx);
});

test("T-U18: item sem tariff_id ou sem service_catalog_id ⇒ 422 required_field no campo chargeItems", async () => {
  const ctx = await scenario();
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx, { tariff_id: undefined })] }))),
    isError(422, "required_field", "chargeItems"),
  );
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx, { service_catalog_id: "" })] }))),
    isError(422, "required_field", "chargeItems"),
  );
  await nothingRecorded(ctx);
});

test("T-U19: tariff_id de outra organização ⇒ 404 not_found", async () => {
  const ctx = await scenario();
  const other = randomUUID();
  const otherCatalog = await seedCatalog(other, "Remoção alheia");
  const otherTariff = await seedTariff(other, otherCatalog, 210);
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx, { tariff_id: otherTariff })] }))),
    isError(404, "not_found"),
  );
  await nothingRecorded(ctx);
});

test("T-U20: service_catalog_id diferente do catálogo da tarifa ⇒ 422 charge_item_source_mismatch", async () => {
  const ctx = await scenario();
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx, { service_catalog_id: ctx.additionalCatalogId })] }))),
    isError(422, "charge_item_source_mismatch"),
  );
  await nothingRecorded(ctx);
});

test("T-U21: cadeia — 1 abertura + N CHARGE_ACCRUAL, seq contíguo, verificação verde", async () => {
  const ctx = await scenario();
  const svc = service();
  const created = await svc.create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx), additionalItem(ctx)] })));
  const events = await getMemoryImpoundRepositoryForTests().listEvents(ctx.actor.tenantId, created.id);
  assert.deepEqual(events.map((event) => [event.seq, event.type]), [[1, "STATUS_CHANGE"], [2, "CHARGE_ACCRUAL"], [3, "CHARGE_ACCRUAL"]]);
  const verified = await svc.verify(ctx.actor, created.id);
  assert.equal(verified.valid, true);
  assert.equal(verified.eventCount, 3);
});

test("T-U38: eco igual ao preço da tarifa ⇒ criado com o unitário da tarifa e tariff_id preenchido", async () => {
  const ctx = await scenario();
  const created = await service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx, { unit_amount: "210", currency: "BRL" })] })));
  const [removal] = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.actor.tenantId, processId: created.id });
  assert.equal(removal?.unitAmount, "210.00");
  assert.equal(removal?.totalAmount, "210.00");
  assert.equal(removal?.tariffId, ctx.removalTariffId);
});

test("T-U39: tarifa do tenant que o resolvedor do contexto NÃO escolheria (vigência futura) ⇒ 422 entry_charge_tariff_not_applicable", async () => {
  const ctx = await scenario();
  const futureCatalog = await seedCatalog(ctx.actor.tenantId, "Serviço com tabela futura");
  const futureTariff = await seedTariff(ctx.actor.tenantId, futureCatalog, 50, { validFrom: new Date(Date.now() + 30 * 86_400_000) });
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, {
      charge_items: [removalItem(ctx), additionalItem(ctx, { tariff_id: futureTariff, service_catalog_id: futureCatalog })],
    }))),
    isError(422, "entry_charge_tariff_not_applicable"),
  );
  await nothingRecorded(ctx);
});

test("T-U40: dois itens com o mesmo tariff_id ⇒ 422 charge_item_duplicated", async () => {
  const ctx = await scenario();
  await assert.rejects(
    () => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [additionalItem(ctx), additionalItem(ctx)] }))),
    isError(422, "charge_item_duplicated"),
  );
  await nothingRecorded(ctx);
});

test("A25 (Q8 = A): a prévia sugere a remoção e o POST vem sem itens ⇒ 422 entry_charge_items_required", async () => {
  const ctx = await scenario();
  await assert.rejects(() => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx))), isError(422, "entry_charge_items_required", "chargeItems"));
  await assert.rejects(() => service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [] }))), isError(422, "entry_charge_items_required", "chargeItems"));
  await nothingRecorded(ctx);
});

test("A25 (Q8 = A): sem sugestão na prévia, o POST sem itens segue opcional", async () => {
  const ctx = await scenario();
  const semCatalogo = randomUUID();
  const created = await service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { profile_id: semCatalogo })));
  assert.equal(created.status, "IN_REMOVAL");
  // Catálogo ligado ao perfil, mas sem tarifa vigente: a prévia não sugere nada e o salvamento sem itens segue.
  const ctx2 = await scenario();
  const semTarifa = await seedCatalog(ctx2.actor.tenantId, "Remoção sem tabela");
  const perfil2 = randomUUID();
  getMemoryImpoundRepositoryForTests().linkRemovalCatalogForTests(ctx2.actor.tenantId, perfil2, semTarifa);
  const outro = await service().create(ctx2.actor, withVehicleType(ctx2.actor, entry(ctx2, { profile_id: perfil2 })));
  assert.equal(outro.status, "IN_REMOVAL");
});

test("A17: com o resolvedor de tarifas falhando, o POST sem itens continua criado (a prévia é auxílio, nunca portão)", async () => {
  const ctx = await scenario();
  const failing: TariffResolver = async () => {
    throw new Error("resolvedor indisponível");
  };
  const created = await service(failing).create(ctx.actor, withVehicleType(ctx.actor, entry(ctx)));
  assert.equal(created.status, "IN_REMOVAL");
  assert.equal((await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.actor.tenantId, processId: created.id })).length, 0);
});

test("A24: paridade mínima — data e hora de entrada e ao menos 1 item gravados juntos na criação", async () => {
  const ctx = await scenario();
  const declared = new Date(Math.floor(Date.now() / ENTRY_DATE_MINUTE_MS) * ENTRY_DATE_MINUTE_MS);
  const created = await service().create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { entered_at: declared.toISOString(), charge_items: [removalItem(ctx)] })));
  assert.equal(created.declaredEnteredAt?.toISOString(), declared.toISOString());
  const charges = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.actor.tenantId, processId: created.id });
  assert.equal(charges.length, 1);
});

test("T-B02/T-B03: preentrada simples dispensa a tarifa vigente sem alterar entrada antiga", async () => {
  const ctx = await scenario();
  const legacy = entry(ctx, { vehicle_unidentified: false });
  await assert.rejects(() => service().create(ctx.actor, withVehicleType(ctx.actor, legacy)), isError(422, "entry_charge_items_required"));
  const created = await service().create(ctx.actor, withVehicleType(ctx.actor, { ...legacy, entry_mode: "simple_preentry", owner_name: "Pessoa Teste" }));
  assert.equal(created.status, "IN_REMOVAL");
  assert.equal(created.enteredAt, undefined);
  assert.deepEqual(await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.actor.tenantId, processId: created.id }), []);
  const events = await service().listEvents(ctx.actor, created.id);
  assert.deepEqual(events.map((event) => event.type), ["STATUS_CHANGE"]);
  assert.deepEqual(events[0]?.payload, { from: null, to: "IN_REMOVAL", reason: "simple_preentry_created", source: "RECEPTION_WEB" });
});

test("entrada aceita tarifa geral nova para serviço selecionado e congela o preço", async () => {
  const ctx = await scenario();
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId: ctx.actor.tenantId, name: `Geral ${randomUUID()}`, currency: "BRL", version: 1, status: "published" });
  const general = await getMemoryTariffRepositoryForTests().create({ tenantId: ctx.actor.tenantId, priceTableId: table.id, appliesToAllServices: true, unitPrice: 35.5, currency: "BRL", origin: "test", status: "active", billingMode: "UNIT" });
  const resolver: TariffResolver = async (input) => getMemoryTariffRepositoryForTests().findById(input.tenantId, input.serviceCatalogId === ctx.additionalCatalogId ? general.id : ctx.removalTariffId);
  const created = await service(resolver).create(ctx.actor, withVehicleType(ctx.actor, entry(ctx, { charge_items: [removalItem(ctx), additionalItem(ctx, { tariff_id: general.id })] })));
  const charges = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.actor.tenantId, processId: created.id });
  const additional = charges.find((charge) => charge.kind === "ADDITIONAL");
  assert.equal(additional?.tariffId, general.id);
  assert.equal(additional?.unitAmount, "35.50");
  assert.equal(additional?.totalAmount, "71.00");
});
