import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { getMemoryBranchRepositoryForTests, resetBranchRuntimeForTests } from "../src/modules/branches/branch.service.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryServiceCatalogRepositoryForTests, resetServiceCatalogRuntimeForTests } from "../src/modules/service-catalog/service-catalog.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { resetVehicleTypeRuntimeForTests } from "../src/modules/vehicle-types/vehicle-types.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { memoryVehicleTypeId } from "./helpers/tipo-de-veiculo.js";

// B-FECHA-RECEPCAO-TELA F0 — T-REC-12 (CA-12): quem não lança cobrança (sem charging:create) só abre a entrada com o
// item que o servidor sugere, pelo preço do servidor; quem não vê preço (sem charging:read) não recebe nem manda valor.
// As permissões de cada papel vêm do catálogo, nunca escritas à mão. Dados sintéticos; preços fictícios.

const OPERADOR = "legacy_yard_operator";
const LIBERACAO = "legacy_release_operator";
const SEM_PRECO = "operador sem ver preço";
// A tela que faz a chamada: o cliente web manda o caminho da página em X-Screen-Path, e o servidor confere tela × rota.
const SCREEN = "/patios/processos";
const REMOVAL_PRICE = "317.43";
const DAILY_PRICE = "41.87";

type Json = Record<string, any>;
type Ctx = {
  readonly tenantId: string;
  readonly userId: string;
  readonly profileId: string;
  readonly yardId: string;
  readonly otherYardId: string;
  readonly removalCatalogId: string;
  readonly additionalCatalogId: string;
  readonly removalTariffId: string;
  readonly additionalTariffId: string;
};

let server: Server;
let base = "";
let scopes: readonly PersistedUserAccessScope[] = [];

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/v1",
    attachAuthenticatedActor(),
    createImpoundRouter(async () => new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, { listByUserForTenant: async () => scopes })),
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function seedTariff(tenantId: string, serviceCatalogId: string, unitPrice: number, billingMode: "AMOUNT" | "DAILY"): Promise<string> {
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", version: 1, status: "published" });
  const tariff = await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId, name: `Tarifa ${randomUUID().slice(0, 4)}`, unitPrice, currency: "BRL", origin: "test", status: "active", billingMode,
  });
  return tariff.id;
}

async function scenario(options: { readonly withRemoval?: boolean } = {}): Promise<Ctx> {
  for (const reset of [
    resetImpoundRuntimeForTests, resetBranchRuntimeForTests, resetVehicleTypeRuntimeForTests, resetChargeRuntimeForTests,
    resetPriceTableRuntimeForTests, resetTariffRuntimeForTests, resetServiceCatalogRuntimeForTests,
  ]) reset();
  const tenantId = randomUUID();
  const [profileId, yardId, otherYardId] = [randomUUID(), randomUUID(), randomUUID()];
  for (const id of [yardId, otherYardId]) getMemoryBranchRepositoryForTests().registerYardForTests(tenantId, id);
  const catalog = async (name: string) =>
    (await getMemoryServiceCatalogRepositoryForTests().create({ tenantId, name, requiresDestination: false, status: "active" })).id;
  const removalCatalogId = await catalog("Remoção");
  const additionalCatalogId = await catalog("Adicional de pátio");
  const dailyCatalogId = await catalog("Diária");
  if (options.withRemoval !== false) getMemoryImpoundRepositoryForTests().linkRemovalCatalogForTests(tenantId, profileId, removalCatalogId);
  getMemoryImpoundRepositoryForTests().setEntryPricingProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", dailyServiceCatalogId: dailyCatalogId });
  const removalTariffId = await seedTariff(tenantId, removalCatalogId, Number(REMOVAL_PRICE), "AMOUNT");
  const additionalTariffId = await seedTariff(tenantId, additionalCatalogId, 35.5, "AMOUNT");
  await seedTariff(tenantId, dailyCatalogId, Number(DAILY_PRICE), "DAILY");
  scopes = [{ scope_type: "YARD", yard_id: yardId }];
  return { tenantId, userId: randomUUID(), profileId, yardId, otherYardId, removalCatalogId, additionalCatalogId, removalTariffId, additionalTariffId };
}

async function call(ctx: Ctx, asRole: string, method: string, path: string, body?: Json, screen = SCREEN): Promise<{ status: number; body: Json; text: string }> {
  // SEM_PRECO: o Operador com `charging:read` negada à pessoa. O cabeçalho só retira permissão do perfil, nunca acrescenta.
  const role = asRole === SEM_PRECO ? OPERADOR : asRole;
  const kept = asRole === SEM_PRECO ? { "x-permissions": (ROLE_PERMISSIONS as Record<string, readonly string[]>)[OPERADOR]!.filter((key) => key !== "charging:read").join(",") } : {};
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-tenant-id": ctx.tenantId, "x-user-id": ctx.userId, "x-role": role, "x-screen-path": screen, ...kept },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Json, text };
}

const entry = (ctx: Ctx, overrides: Json = {}): Json => ({
  vehicle_type_id: memoryVehicleTypeId(ctx.tenantId), profile_id: ctx.profileId, yard_id: ctx.yardId, origin_authority: "Autoridade Municipal", vehicle_plate: "ABC1D23",
  owner_name: "Proprietario de teste", vehicle_brand: "Fabricante", vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "REM-0001", ...overrides,
});
const suggestedItem = (ctx: Ctx, overrides: Json = {}): Json => ({
  kind: "REMOVAL", tariff_id: ctx.removalTariffId, service_catalog_id: ctx.removalCatalogId, quantity: "1", ...overrides,
});
const create = (ctx: Ctx, role: string, items?: readonly Json[], overrides: Json = {}) =>
  call(ctx, role, "POST", "/impound-processes", entry(ctx, { ...(items ? { charge_items: items } : {}), ...overrides }));
const suggestionPath = (ctx: Ctx, yardId = ctx.yardId) => `/impound-processes/entry-charge-suggestion?profile_id=${ctx.profileId}&yard_id=${yardId}`;

async function recorded(ctx: Ctx): Promise<{ processes: number; charges: Json[] }> {
  const reader: ImpoundActorContext = { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["manager"], permissions: ["impound:read"] };
  const list = await new ImpoundService(getMemoryImpoundRepositoryForTests()).list(reader, {});
  const charges: Json[] = [];
  for (const process of list.items) charges.push(...(await getMemoryChargeRepositoryForTests().listCharges({ tenantId: ctx.tenantId, processId: process.id })));
  return { processes: list.total, charges };
}

/** Todo caminho de campo da resposta, para comparar a lista INTEIRA (campo novo com valor aparece). */
function fieldPaths(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return [...new Set(value.flatMap((item) => fieldPaths(item, `${prefix}[]`)))];
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, child]) => fieldPaths(child, prefix ? `${prefix}.${key}` : key));
  return [prefix];
}
const MONEY_FIELD = /amount|price|total|currency|value|daily|debt|balance|billing|(?:^|\W)valor/i;
// O preço vazado sai como VALOR JSON (entre aspas: "41.87"). Procurar o texto cru inteiro dá FALSO VERMELHO quando
// createdAt/updatedAt (ISO-8601) contêm "41.87"/"4187" por acaso (ex.: "...T16:05:41.870Z"), dependendo da hora
// do dia — é o relógio, não a regra. Delimitar por aspas mantém a detecção do valor vazado e tira essa dependência.
function assertNoMoney(response: { body: Json; text: string }, label: string): void {
  assert.deepEqual(fieldPaths(response.body).filter((path) => MONEY_FIELD.test(path)), [], `${label}: nenhum campo de valor`);
  for (const price of [REMOVAL_PRICE, DAILY_PRICE]) {
    for (const shape of [price, price.replace(".", ","), price.replace(".", "")]) assert.ok(!response.text.includes(`"${shape}"`), `${label}: ${shape} não aparece`);
  }
}

test("premissa: Operador e Liberação veem cobrança e não lançam; os dois abrem o processo", () => {
  const has = (role: string, key: string) => (ROLE_PERMISSIONS as Record<string, readonly string[]>)[role]!.includes(key);
  assert.deepEqual([OPERADOR, LIBERACAO].map((role) => ["impound:create", "charging:read", "charging:create"].map((key) => has(role, key))), [
    [true, true, false],
    [true, true, false],
  ]);
});

test("T-REC-12a: Operador e Liberação criam com o item sugerido e o preço é o do servidor", async () => {
  for (const role of [OPERADOR, LIBERACAO, SEM_PRECO]) {
    const ctx = await scenario();
    const suggestion = await call(ctx, role, "GET", suggestionPath(ctx));
    assert.equal(suggestion.status, 200, suggestion.text);
    assert.deepEqual(suggestion.body, {
      data: { items: [{ tariffId: ctx.removalTariffId, serviceCatalogId: ctx.removalCatalogId, serviceCatalogName: "Remoção", kind: "REMOVAL", kindLabel: "Remoção", quantity: "1" }] },
    });
    const [item] = suggestion.body.data.items;
    const created = await create(ctx, role, [{ kind: item.kind, tariff_id: item.tariffId, service_catalog_id: item.serviceCatalogId, quantity: item.quantity, unit_amount: "" }]);
    assert.equal(created.status, 201, `${role}: ${created.text}`);
    if (role === SEM_PRECO) {
      assertNoMoney(suggestion, "sugestão");
      assertNoMoney(created, "criação");
    }
    const saved = await recorded(ctx);
    assert.equal(saved.processes, 1);
    assert.deepEqual(
      saved.charges.map((charge) => [charge.kind, charge.tariffId, charge.quantity, charge.unitAmount, charge.totalAmount]),
      [["REMOVAL", ctx.removalTariffId, "1.00", REMOVAL_PRICE, REMOVAL_PRICE]],
    );
  }
});

test("T-REC-12b: qualquer coisa diferente do item sugerido é 403, campo a campo, e nada é gravado", async () => {
  const variants: ReadonlyArray<readonly [string, (ctx: Ctx) => readonly Json[]]> = [
    ["outra tarifa", (ctx) => [suggestedItem(ctx, { tariff_id: ctx.additionalTariffId })]],
    ["tarifa que não existe", (ctx) => [suggestedItem(ctx, { tariff_id: randomUUID() })]],
    ["outro serviço", (ctx) => [suggestedItem(ctx, { service_catalog_id: ctx.additionalCatalogId })]],
    ["outro item inteiro", (ctx) => [suggestedItem(ctx, { tariff_id: ctx.additionalTariffId, service_catalog_id: ctx.additionalCatalogId })]],
    ["outro tipo", (ctx) => [suggestedItem(ctx, { kind: "ADDITIONAL" })]],
    ["quantidade 2", (ctx) => [suggestedItem(ctx, { quantity: "2" })]],
    ["quantidade 0,5", (ctx) => [suggestedItem(ctx, { quantity: "0.5" })]],
    ["descrição própria", (ctx) => [suggestedItem(ctx, { description: "Taxa avulsa" })]],
    ["o sugerido e mais um", (ctx) => [suggestedItem(ctx), suggestedItem(ctx, { kind: "ADDITIONAL", tariff_id: ctx.additionalTariffId, service_catalog_id: ctx.additionalCatalogId })]],
  ];
  for (const role of [OPERADOR, LIBERACAO]) {
    for (const [label, items] of variants) {
      const ctx = await scenario();
      const response = await create(ctx, role, items(ctx));
      assert.deepEqual([response.status, response.body.error?.reason], [403, "charge_items_forbidden"], `${role} · ${label}: ${response.text}`);
      assert.deepEqual(await recorded(ctx), { processes: 0, charges: [] }, `${role} · ${label}: nada gravado`);
    }
  }
});

test("T-REC-12c (R-4): item repetido e segunda remoção param no formato do pedido, 422, e nada é gravado", async () => {
  for (const [reason, second] of [
    ["charge_item_duplicated", {}],
    ["removal_duplicated", { other: true }],
  ] as const) {
    const ctx = await scenario();
    const other = "other" in second ? { tariff_id: ctx.additionalTariffId, service_catalog_id: ctx.additionalCatalogId } : {};
    const response = await create(ctx, OPERADOR, [suggestedItem(ctx), suggestedItem(ctx, other)]);
    assert.deepEqual([response.status, response.body.error?.reason], [422, reason], response.text);
    assert.deepEqual(await recorded(ctx), { processes: 0, charges: [] });
  }
});

test("T-REC-12d (R-3): quem não vê preço não confirma palpite; valor certo e valor errado têm a mesma recusa", async () => {
  const answers: string[] = [];
  for (const amount of [REMOVAL_PRICE, "1.00"]) {
    const ctx = await scenario();
    const response = await create(ctx, SEM_PRECO, [suggestedItem(ctx, { unit_amount: amount })]);
    assert.deepEqual([response.status, response.body.error?.reason], [403, "charge_items_forbidden"], `${amount}: ${response.text}`);
    assert.deepEqual(await recorded(ctx), { processes: 0, charges: [] });
    answers.push(JSON.stringify([response.body.error.code, response.body.error.reason, response.body.error.message]));
  }
  assert.equal(answers[0], answers[1], "a resposta não distingue o palpite certo");
  // Quem vê o preço (Operador e Liberação) manda o valor que viu: certo grava, vencido recusa.
  for (const role of [OPERADOR, LIBERACAO]) {
    const ctx = await scenario();
    const stale = await create(ctx, role, [suggestedItem(ctx, { unit_amount: "300.00" })]);
    assert.deepEqual([stale.status, stale.body.error?.reason], [422, "entry_charge_preview_stale"], role);
    assert.deepEqual(await recorded(ctx), { processes: 0, charges: [] }, role);
    assert.equal((await create(ctx, role, [suggestedItem(ctx, { unit_amount: REMOVAL_PRICE })])).status, 201, role);
  }
});

test("T-REC-12e: sem o item sugerido é 422; sem sugestão, qualquer item é 403 e o processo salva sem item", async () => {
  for (const role of [OPERADOR, LIBERACAO]) {
    const ctx = await scenario();
    const missing = await create(ctx, role);
    assert.deepEqual([missing.status, missing.body.error?.reason], [422, "entry_charge_items_required"], missing.text);
    assert.deepEqual(await recorded(ctx), { processes: 0, charges: [] });

    const bare = await scenario({ withRemoval: false });
    assert.deepEqual((await call(bare, role, "GET", suggestionPath(bare))).body, { data: { items: [] } });
    const refused = await create(bare, role, [suggestedItem(bare)]);
    assert.deepEqual([refused.status, refused.body.error?.reason], [403, "charge_items_forbidden"], refused.text);
    assert.equal((await create(bare, role)).status, 201);
    assert.deepEqual(await recorded(bare), { processes: 1, charges: [] });
  }
});

test("T-REC-12f (R-2): recorte de autoridade igual ao perfil não abre sugestão nem item no pátio alheio", async () => {
  const ctx = await scenario();
  scopes = [{ scope_type: "YARD", yard_id: ctx.yardId }, { scope_type: "AUTHORITY", jurisdiction_profile_id: ctx.profileId }];
  assert.equal((await call(ctx, OPERADOR, "GET", suggestionPath(ctx))).status, 200, "no próprio pátio, abre");
  const suggestion = await call(ctx, OPERADOR, "GET", suggestionPath(ctx, ctx.otherYardId));
  assert.deepEqual([suggestion.status, suggestion.body.error?.reason], [404, "not_found"], suggestion.text);
  const created = await create(ctx, OPERADOR, [suggestedItem(ctx)], { yard_id: ctx.otherYardId });
  assert.deepEqual([created.status, created.body.error?.reason], [404, "not_found"], created.text);
  assert.deepEqual(await recorded(ctx), { processes: 0, charges: [] });
});

test("T-REC-12g: a prévia com valores abre ao Operador, igual à da Liberação; sem ver preço é negada, sem nenhuma quantia", async () => {
  const ctx = await scenario();
  const preview = (role: string) => call(ctx, role, "GET", `/impound-processes/entry-charge-preview?profile_id=${ctx.profileId}&yard_id=${ctx.yardId}`);
  const [mine, release] = [await preview(OPERADOR), await preview(LIBERACAO)];
  assert.equal(mine.status, 200, mine.text);
  assert.deepEqual([mine.body.data.items[0].unitAmount, mine.body.data.daily.unitAmount], [REMOVAL_PRICE, DAILY_PRICE]);
  assert.deepEqual([mine.body.data.items, mine.body.data.daily], [release.body.data.items, release.body.data.daily]);
  const refused = await preview(SEM_PRECO);
  assert.deepEqual([refused.status, refused.body.error?.reason], [403, "permission_required"], refused.text);
  assertNoMoney(refused, "prévia negada");
});

test("T-REC-F0b: o seletor recebe apenas vagas livres e os dados mínimos", async () => {
  const ctx = await scenario({ withRemoval: false });
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({
    tenantId: ctx.tenantId, branchId: randomUUID(), name: "Patio da recepcao",
    address: "Rua de teste", timezone: "America/Sao_Paulo",
  });
  const otherYard = await yards.createYard({
    tenantId: ctx.tenantId, branchId: yard.branchId, name: "Outro patio",
    address: "Outra rua", timezone: "America/Sao_Paulo",
  });
  const area = await yards.createArea({ tenantId: ctx.tenantId, yardId: yard.id, kind: "BLOCK", name: "A" });
  const free = await yards.createSpot({
    tenantId: ctx.tenantId, areaId: area.id, code: "01", vehicleClass: "CAR", covered: true,
  });
  const blocked = await yards.createSpot({ tenantId: ctx.tenantId, areaId: area.id, code: "02", vehicleClass: "CAR" });
  await yards.updateSpot({ tenantId: ctx.tenantId, spotId: blocked.id, status: "BLOCKED" });
  scopes = [{ scope_type: "YARD", yard_id: yard.id }];
  const path = "/impound-processes/spot-options";
  const detailScreen = "/patios/processos/" + randomUUID();
  const yardOption = { id: yard.id, name: yard.name };

  const list = await call(ctx, OPERADOR, "GET", path, undefined, detailScreen);
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.body.data, { yards: [yardOption], spots: [] });
  for (const role of [OPERADOR, LIBERACAO, "legacy_yard_supervisor"]) {
    const result = await call(ctx, role, "GET", path + "?yard_id=" + yard.id, undefined, detailScreen);
    assert.equal(result.status, 200, result.text);
    assert.deepEqual(result.body.data, {
      yards: [yardOption],
      spots: [{ id: free.id, code: free.code, vehicleClass: "CAR", covered: true }],
    });
  }

  const absent = await call(ctx, OPERADOR, "GET", path + "?yard_id=" + randomUUID(), undefined, detailScreen);
  const outside = await call(ctx, OPERADOR, "GET", path + "?yard_id=" + otherYard.id, undefined, detailScreen);
  assert.deepEqual([outside.status, outside.body.error], [404, absent.body.error]);
  assert.equal(absent.status, 404);
  assert.equal((await call(ctx, "legacy_consultation", "GET", path, undefined, detailScreen)).status, 403);
});
