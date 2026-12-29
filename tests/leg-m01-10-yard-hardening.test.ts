import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { AddressInfo } from "node:net";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { InMemoryYardPriceSheetRepository } from "../src/modules/price-tables/yard-price-sheet.repository.js";
import { createMemoryYardPriceSheetService, resetYardPriceSheetRuntimeForTests } from "../src/modules/price-tables/yard-price-sheet.service.js";
import { YardPriceSheetError, type YardPriceSheetActorContext } from "../src/modules/price-tables/yard-price-sheet.types.js";
import { YardController } from "../src/modules/yard/yard.controller.js";
import { PrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { createMemoryYardService, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { criarPatioComFilial, exigenciasDoPatio, seedMemoryFilial } from "./helpers/yard-branch-memory-seed.js";
import { YardError, type YardActorContext } from "../src/modules/yard/yard.types.js";

// B-LEG-M01-10 — conserto do VOLTA da 2ª revisão do PR #666 (achados 1, 2, 3 e 5). Dados sintéticos.
// 1) valor da planilha (dinheiro): tipo, vazio, negativo, casas decimais, teto da coluna e percentual ≤ 100;
// 2) tipo errado nunca apaga dado fiscal; PATCH de item com campo inválido responde 400;
// 3) isolamento do repositório em memória e paridade da FK do pátio; FK de delegacia/conta com razão própria;
// 5) CPF em `document` só sai para quem gerencia pátios; CNPJ continua público para yard:read.

const SHEET_PERMS = ["price_tables:read", "price_tables:create", "price_tables:update"] as const;

function sheetActor(tenantId = randomUUID()): YardPriceSheetActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [...SHEET_PERMS] };
}

function yardActor(tenantId = randomUUID()): YardActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["yard:read", "yard:create", "yard:update"] };
}

function reset() {
  resetYardRuntimeForTests();
  resetYardPriceSheetRuntimeForTests();
}

async function yardFor(tenantId: string): Promise<string> {
  const yard = await criarPatioComFilial(createMemoryYardService(), yardActor(tenantId), { name: `Pátio ${randomUUID().slice(0, 6)}`, address: "Rua Sintética, 1" });
  return yard.id;
}

async function sheetWithItem(mode: "VALUE" | "PERCENT", value: number) {
  reset();
  const service = createMemoryYardPriceSheetService();
  const ctx = sheetActor();
  const sheet = await service.createSheet(ctx, { yardId: await yardFor(ctx.tenantId), vehicleCategory: "CARRO" });
  const item = await service.createItem(ctx, sheet.id, { name: "Diária", pricingMode: mode, value });
  return { service, ctx, sheet, item };
}

const isSheetError = (status: number, reason: string) => (error: unknown) =>
  error instanceof YardPriceSheetError && error.statusCode === status && error.reason === reason;

// ------------------------------------------------------------------------------------------------
// Achado 1 — valor da planilha
// ------------------------------------------------------------------------------------------------

test("achado 1 · valor da planilha recusa booleano, vazio, espaço, negativo, vírgula crua e lixo com 400", async () => {
  const { service, ctx, sheet } = await sheetWithItem("VALUE", 10);
  const cases: ReadonlyArray<readonly [unknown, string]> = [
    [true, "invalid_value"],
    [false, "invalid_value"],
    ["   ", "required_field"],
    ["", "required_field"],
    [null, "required_field"],
    [-0.01, "invalid_value"],
    ["-5", "invalid_value"],
    ["120,50", "invalid_value"],
    ["12abc", "invalid_value"],
    [{ amount: 1 }, "invalid_value"],
    [Number.NaN, "invalid_value"],
    [Number.POSITIVE_INFINITY, "invalid_value"],
  ];
  for (const [value, reason] of cases) {
    await assert.rejects(
      () => service.createItem(ctx, sheet.id, { name: `Item ${String(value)}`, pricingMode: "VALUE", value }),
      isSheetError(400, reason),
      `valor ${JSON.stringify(value)} deveria responder 400 ${reason}`,
    );
  }
  const items = await service.listItems(ctx, sheet.id);
  assert.equal(items.length, 1, "nenhum item inválido foi gravado");
});

test("achado 1 · valor negativo isolado → 400 (a mutação que tira `parsed < 0` fica vermelha)", async () => {
  const { service, ctx, sheet } = await sheetWithItem("VALUE", 10);
  await assert.rejects(() => service.createItem(ctx, sheet.id, { name: "Desconto", pricingMode: "VALUE", value: -10 }), isSheetError(400, "invalid_value"));
  await assert.rejects(() => service.createItem(ctx, sheet.id, { name: "Desconto", pricingMode: "PERCENT", value: -1 }), isSheetError(400, "invalid_value"));
});

test("achado 1 · teto da coluna DECIMAL(12,2) e no máximo 2 casas decimais — 400, nunca 500/P2020", async () => {
  const { service, ctx, sheet } = await sheetWithItem("VALUE", 10);
  await assert.rejects(() => service.createItem(ctx, sheet.id, { name: "Teto+", pricingMode: "VALUE", value: 10_000_000_000 }), isSheetError(400, "invalid_value"));
  await assert.rejects(() => service.createItem(ctx, sheet.id, { name: "Casas", pricingMode: "VALUE", value: 1.005 }), isSheetError(400, "invalid_value"));
  const teto = await service.createItem(ctx, sheet.id, { name: "Teto", pricingMode: "VALUE", value: 9_999_999_999.99 });
  assert.equal(teto.value, 9_999_999_999.99);
  const texto = await service.createItem(ctx, sheet.id, { name: "Texto", pricingMode: "VALUE", value: "120.5" });
  assert.equal(texto.value, 120.5, "texto numérico com ponto continua aceito");
});

test("achado 1 · percentual vai de 0 a 100 (criar e alterar)", async () => {
  const { service, ctx, sheet, item } = await sheetWithItem("VALUE", 150);
  await assert.rejects(() => service.createItem(ctx, sheet.id, { name: "Taxa", pricingMode: "PERCENT", value: 500 }), isSheetError(400, "invalid_value"));
  const cem = await service.createItem(ctx, sheet.id, { name: "Taxa cheia", pricingMode: "PERCENT", value: 100 });
  assert.equal(cem.value, 100);

  // Trocar SÓ o modo para PERCENT com o valor gravado 150 → 400, e o item fica como estava.
  await assert.rejects(() => service.updateItem(ctx, item.id, { pricingMode: "PERCENT" }), isSheetError(400, "invalid_value"));
  // Subir o valor de um item PERCENT acima de 100 → 400.
  await assert.rejects(() => service.updateItem(ctx, cem.id, { value: 101 }), isSheetError(400, "invalid_value"));
  const items = await service.listItems(ctx, sheet.id);
  assert.deepEqual(
    items.map((candidate) => [candidate.name, candidate.pricingMode, candidate.value]),
    [["Diária", "VALUE", 150], ["Taxa cheia", "PERCENT", 100]],
  );
});

// ------------------------------------------------------------------------------------------------
// Achado 2 — PATCH de item com campo inválido responde 400 (nunca 200 ignorando)
// ------------------------------------------------------------------------------------------------

test("achado 2 · PATCH de item com nome vazio, modo vazio, modo numérico ou valor null → 400 e nada muda", async () => {
  const { service, ctx, sheet, item } = await sheetWithItem("VALUE", 120);
  const bodies: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
    [{ name: "" }, "required_field"],
    [{ name: 42 }, "required_field"],
    [{ pricingMode: "" }, "invalid_pricing_mode"],
    [{ pricingMode: 123 }, "invalid_pricing_mode"],
    [{ value: null }, "required_field"],
    [{ value: true }, "invalid_value"],
  ];
  for (const [body, reason] of bodies) {
    await assert.rejects(() => service.updateItem(ctx, item.id, body), isSheetError(400, reason), `PATCH ${JSON.stringify(body)}`);
  }
  const [unchanged] = await service.listItems(ctx, sheet.id);
  assert.deepEqual([unchanged.name, unchanged.pricingMode, unchanged.value], ["Diária", "VALUE", 120]);
});

// ------------------------------------------------------------------------------------------------
// Achado 2 — tipo errado nunca apaga dado fiscal do pátio
// ------------------------------------------------------------------------------------------------

const FULL = {
  name: "Pátio Sintético",
  address: "Av. Exemplo, 100",
  document: "11222333000181",
  cityIbgeCode: "3550308",
  bankCode: "237",
  bankAgency: "1234",
  bankAccount: "123456",
  zipCode: "01310100",
  phone: "1140040000",
  latitude: -23.5,
  longitude: -46.6,
};

test("achado 2 · PATCH com número onde se espera texto → 400 invalid_type e os dados gravados ficam", async () => {
  reset();
  const service = createMemoryYardService();
  const ctx = yardActor();
  const yard = await criarPatioComFilial(service, ctx, FULL);

  const wrongTypes: ReadonlyArray<Record<string, unknown>> = [
    { document: 11222333000181, bankCode: 237, bankAccount: 123456 },
    { document: 11222333000181 },
    { bankCode: 237 },
    { bankAccount: 123456 },
    { zipCode: 1310100 },
    { phone: 1140040000 },
    { cityIbgeCode: 3550308 },
    { legalName: true },
    { managerDocument: 52998224725 },
    { bankAccountType: 1 },
    { latitude: true },
    { longitude: { value: 1 } },
  ];
  for (const body of wrongTypes) {
    await assert.rejects(
      () => service.update(ctx, yard.id, body),
      (error: unknown) => error instanceof YardError && error.statusCode === 400 && error.reason === "invalid_type",
      `PATCH ${JSON.stringify(body)} deveria responder 400 invalid_type`,
    );
  }
  const after = await service.get(ctx, yard.id);
  assert.equal(after.document, "11222333000181");
  assert.equal(after.bankCode, "237");
  assert.equal(after.bankAccount, "123456");
  assert.equal(after.zipCode, "01310100");
  assert.equal(after.phone, "1140040000");
  assert.equal(after.cityIbgeCode, "3550308");
  assert.equal(after.latitude, -23.5);
  assert.equal(after.longitude, -46.6);

  // Só null explícito (ou texto vazio) limpa — e limpa só o campo pedido.
  const cleared = await service.update(ctx, yard.id, { bankAccount: null });
  assert.equal(cleared.bankAccount, undefined);
  assert.equal(cleared.bankCode, "237");
});

test("achado 2 · POST com número onde se espera texto → 400 (não grava null em silêncio)", async () => {
  reset();
  const service = createMemoryYardService();
  const ctx = yardActor();
  await assert.rejects(
    () => criarPatioComFilial(service, ctx, { name: "Pátio Tipo", address: "Rua Tipo, 1", document: 11222333000181, bankCode: 237 }),
    (error: unknown) => error instanceof YardError && error.statusCode === 400 && error.reason === "invalid_type",
  );
  const list = await service.list(ctx, {});
  assert.equal(list.total, 0, "nada foi gravado");
});

test("achado 2 · HTTP real: PATCH /yards/:id com número responde 400 e o GET mostra o dado intacto", async () => {
  reset();
  const { createApp } = await import("../src/app.js");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const headers = { "content-type": "application/json", "x-tenant-id": `ten-${randomUUID().slice(0, 8)}`, "x-user-id": "usr-sintetico", "x-role": "tenant_admin" };
    const created = await fetch(`${base}/yards`, { method: "POST", headers, body: JSON.stringify({ ...exigenciasDoPatio(), ...FULL, branch_id: seedMemoryFilial(headers["x-tenant-id"]) }) });
    assert.equal(created.status, 201);
    const { data } = (await created.json()) as { data: { id: string } };

    const patched = await fetch(`${base}/yards/${data.id}`, { method: "PATCH", headers, body: JSON.stringify({ document: 11222333000181, bankCode: 237, bankAccount: 123456 }) });
    const patchBody = (await patched.json()) as { error?: { reason?: string } };
    assert.equal(patched.status, 400, JSON.stringify(patchBody));
    assert.equal(patchBody.error?.reason, "invalid_type");

    const got = await fetch(`${base}/yards/${data.id}`, { headers });
    const detail = ((await got.json()) as { data: Record<string, unknown> }).data;
    assert.equal(detail.document, "11222333000181");
    assert.equal(detail.bankCode, "237");
    assert.equal(detail.bankAccount, "123456");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

// ------------------------------------------------------------------------------------------------
// Achado 3 — isolamento e paridade memória × Postgres
// ------------------------------------------------------------------------------------------------

test("achado 3 · repositório em memória isola findItemById, updateItem, listSheets e listItemsBySheet por organização", async () => {
  const repo = new InMemoryYardPriceSheetRepository();
  const owner = randomUUID();
  const intruder = randomUUID();
  const sheet = await repo.createSheet({ tenantId: owner, yardId: randomUUID(), vehicleCategory: "CARRO" });
  const item = await repo.createItem({ tenantId: owner, yardPriceSheetId: sheet.id, name: "Diária", pricingMode: "VALUE", value: 120 });

  assert.equal(await repo.findItemById(intruder, item.id), undefined, "findItemById de outra organização");
  assert.equal(await repo.updateItem({ tenantId: intruder, itemId: item.id, value: 1 }), undefined, "updateItem de outra organização");
  assert.equal((await repo.findItemById(owner, item.id))?.value, 120, "o item do dono não mudou");
  assert.equal((await repo.listSheets({ tenantId: intruder, limit: 20, offset: 0 })).total, 0, "listSheets de outra organização");
  assert.equal((await repo.listSheets({ tenantId: intruder, yardId: sheet.yardId, limit: 20, offset: 0 })).total, 0);
  assert.deepEqual(await repo.listItemsBySheet(intruder, sheet.id), [], "listItemsBySheet de outra organização");
  assert.equal(await repo.findSheetById(intruder, sheet.id), undefined);
});

test("achado 3 · serviço: outra organização recebe 404 em ler, listar itens, criar item e alterar item", async () => {
  const { service, sheet, item } = await sheetWithItem("VALUE", 120);
  const intruder = sheetActor();
  await assert.rejects(() => service.getSheet(intruder, sheet.id), isSheetError(404, "not_found"));
  await assert.rejects(() => service.listItems(intruder, sheet.id), isSheetError(404, "not_found"));
  await assert.rejects(() => service.updateItem(intruder, item.id, { value: 1 }), isSheetError(404, "not_found"));
  assert.equal((await service.listSheets(intruder, {})).total, 0);
});

test("achado 3 · memória igual ao Postgres: planilha com pátio de OUTRA organização → 400 invalid_yard_reference", async () => {
  reset();
  const service = createMemoryYardPriceSheetService();
  const owner = sheetActor();
  const intruder = sheetActor();
  const ownerYard = await yardFor(owner.tenantId);
  await assert.rejects(() => service.createSheet(intruder, { yardId: ownerYard, vehicleCategory: "CARRO" }), isSheetError(400, "invalid_yard_reference"));
  await assert.rejects(() => service.createSheet(intruder, { yardId: randomUUID(), vehicleCategory: "CARRO" }), isSheetError(400, "invalid_yard_reference"));
  const ok = await service.createSheet(owner, { yardId: ownerYard, vehicleCategory: "CARRO" });
  assert.equal(ok.yardId, ownerYard);
  assert.equal((await service.listSheets(intruder, {})).total, 0);
});

test("achado 3 · FK de delegacia e de conta financeira têm razão própria (não 'invalid_yard_reference')", async () => {
  // Forma REAL do erro com o adaptador do driver (medida no Postgres 16): a restrição vem aninhada no meta.
  const fkError = (constraint: string) =>
    Object.assign(new Error("Foreign key constraint violated"), {
      code: "P2003",
      meta: { modelName: "Yard", driverAdapterError: { name: "DriverAdapterError", cause: { originalCode: "23503", kind: "ForeignKeyConstraintViolation", constraint: { index: constraint } } } },
    });
  const repoThrowing = (error: Error) =>
    new PrismaYardRepository({
      yard: {
        create: async () => {
          throw error;
        },
      },
    } as unknown as ConstructorParameters<typeof PrismaYardRepository>[0]);
  const input = { tenantId: randomUUID(), name: "Pátio FK", address: "Rua FK, 1", timezone: "America/Sao_Paulo", active: true } as Parameters<PrismaYardRepository["createYard"]>[0];

  const cases: ReadonlyArray<readonly [string, string]> = [
    ["yards_tenant_id_police_station_id_fkey", "invalid_police_station_reference"],
    ["yards_tenant_id_financial_account_id_fkey", "invalid_financial_account_reference"],
  ];
  for (const [constraint, reason] of cases) {
    await assert.rejects(
      () => repoThrowing(fkError(constraint)).createYard(input),
      (error: unknown) => error instanceof YardError && error.statusCode === 400 && error.reason === reason,
      `${constraint} → ${reason}`,
    );
  }
});

// ------------------------------------------------------------------------------------------------
// Achado 5 — CPF em `document` é dado sensível
// ------------------------------------------------------------------------------------------------

test("achado 5 · CPF em document só sai para quem gerencia pátios; CNPJ sai para yard:read", async () => {
  reset();
  const service = createMemoryYardService();
  const ctx = yardActor();
  const pessoaFisica = await criarPatioComFilial(service, ctx, { name: "Pátio PF", address: "Rua PF, 1", document: "529.982.247-25", bankAccount: "999888" });
  const empresa = await criarPatioComFilial(service, ctx, { name: "Pátio PJ", address: "Rua PJ, 1", document: "11.222.333/0001-81" });

  const controller = new YardController(async () => service);
  const read = (yardId: string, permissions: string[]) =>
    controller.get({ params: { yardId }, query: {}, body: {}, tenantContext: { tenantId: ctx.tenantId, userId: ctx.userId, roles: ["manager"], permissions } } as unknown as import("express").Request);

  const viewerPf = (await read(pessoaFisica.id, ["yard:read"])).data as Record<string, unknown>;
  assert.equal("document" in viewerPf, false, "CPF NÃO sai para quem só lê");
  assert.equal(JSON.stringify(viewerPf).includes("52998224725"), false);
  assert.equal(viewerPf.bankAccount, undefined);

  const managerPf = (await read(pessoaFisica.id, ["yard:read", "yard:update"])).data as Record<string, unknown>;
  assert.equal(managerPf.document, "52998224725", "quem gerencia vê o CPF");

  const viewerPj = (await read(empresa.id, ["yard:read"])).data as Record<string, unknown>;
  assert.equal(viewerPj.document, "11222333000181", "CNPJ continua público para yard:read");
});
