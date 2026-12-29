import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-10 (achado 3 da 2ª revisão do PR #666) — o repositório REAL da planilha de custos
// (RlsPrismaYardPriceSheetRepository) contra o Postgres: outra organização não lê, não lista, não
// altera; planilha com pátio de outra organização é recusada pela FK composta com 400; valor acima
// do teto da coluna responde 400 antes do banco (nunca P2020); e a FK de delegacia/conta do pátio
// responde com a razão certa. Dados sintéticos.
// -----------------------------------------------------------------------------------------------

const rawConnection = process.env.DATABASE_URL;

if (!rawConnection) {
  test("B-LEG-M01-10 · planilha de custos no Postgres", {
    skip: "Defina DATABASE_URL para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const tenantIdsToCleanup: string[] = [];

  after(async () => {
    const { prisma } = await import("../src/database/prisma.js");
    try {
      for (const tenantId of tenantIdsToCleanup) {
        await prisma.yardPriceSheetItem.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.yardPriceSheet.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.yard.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.branch.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  async function tenantWithYard(label: string) {
    const { prisma } = await import("../src/database/prisma.js");
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const tenant = await prisma.tenant.create({ data: { name: `${label} ${suffix}`, slug: `${label.toLowerCase()}-${suffix}`, status: "active", modules: [] } });
    tenantIdsToCleanup.push(tenant.id);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(prisma, tenant.id);
    const yard = await prisma.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: `Pátio ${label}`, address: "Rua Sintética, 1", timezone: "America/Sao_Paulo", active: true } });
    return { tenantId: tenant.id, yardId: yard.id, branchId };
  }

  const actor = (tenantId: string) => ({ tenantId, userId: randomUUID(), roles: ["manager"] as never[], permissions: ["price_tables:read", "price_tables:create", "price_tables:update"] as never[] });

  test("achado 3 · Postgres: outra organização não lê, não lista e não altera planilha nem item", async () => {
    const { prisma } = await import("../src/database/prisma.js");
    const { RlsPrismaYardPriceSheetRepository } = await import("../src/modules/price-tables/yard-price-sheet-prisma.repository.js");
    const { YardPriceSheetService } = await import("../src/modules/price-tables/yard-price-sheet.service.js");
    const { YardPriceSheetError } = await import("../src/modules/price-tables/yard-price-sheet.types.js");

    const owner = await tenantWithYard("Dono");
    const intruder = await tenantWithYard("Outro");
    const repo = new RlsPrismaYardPriceSheetRepository(prisma);
    const service = new YardPriceSheetService(repo);

    const sheet = await service.createSheet(actor(owner.tenantId), { yardId: owner.yardId, vehicleCategory: "CARRO" });
    const item = await service.createItem(actor(owner.tenantId), sheet.id, { name: "Diária", pricingMode: "VALUE", value: "120.50" });
    assert.equal(item.value, 120.5);

    assert.equal((await repo.listSheets({ tenantId: intruder.tenantId, limit: 20, offset: 0 })).total, 0, "listSheets");
    assert.equal((await repo.listSheets({ tenantId: intruder.tenantId, yardId: owner.yardId, limit: 20, offset: 0 })).total, 0, "listSheets por pátio alheio");
    assert.equal(await repo.findSheetById(intruder.tenantId, sheet.id), undefined, "findSheetById");
    assert.deepEqual(await repo.listItemsBySheet(intruder.tenantId, sheet.id), [], "listItemsBySheet");
    assert.equal(await repo.findItemById(intruder.tenantId, item.id), undefined, "findItemById");
    assert.equal(await repo.updateItem({ tenantId: intruder.tenantId, itemId: item.id, value: 1 }), undefined, "updateItem");

    const notFound = (error: unknown) => error instanceof YardPriceSheetError && error.statusCode === 404;
    await assert.rejects(() => service.getSheet(actor(intruder.tenantId), sheet.id), notFound);
    await assert.rejects(() => service.listItems(actor(intruder.tenantId), sheet.id), notFound);
    await assert.rejects(() => service.createItem(actor(intruder.tenantId), sheet.id, { name: "X", pricingMode: "VALUE", value: 1 }), notFound);
    await assert.rejects(() => service.updateItem(actor(intruder.tenantId), item.id, { value: 1 }), notFound);

    const persisted = await prisma.yardPriceSheetItem.findUniqueOrThrow({ where: { id: item.id } });
    assert.equal(Number(persisted.value), 120.5, "o item do dono não mudou no banco");
  });

  test("achado 3 · Postgres: planilha com pátio de outra organização → 400 invalid_yard_reference", async () => {
    const { prisma } = await import("../src/database/prisma.js");
    const { RlsPrismaYardPriceSheetRepository } = await import("../src/modules/price-tables/yard-price-sheet-prisma.repository.js");
    const { YardPriceSheetService } = await import("../src/modules/price-tables/yard-price-sheet.service.js");
    const { YardPriceSheetError } = await import("../src/modules/price-tables/yard-price-sheet.types.js");

    const owner = await tenantWithYard("DonoFk");
    const intruder = await tenantWithYard("OutroFk");
    const service = new YardPriceSheetService(new RlsPrismaYardPriceSheetRepository(prisma));
    await assert.rejects(
      () => service.createSheet(actor(intruder.tenantId), { yardId: owner.yardId, vehicleCategory: "CARRO" }),
      (error: unknown) => error instanceof YardPriceSheetError && error.statusCode === 400 && error.reason === "invalid_yard_reference",
    );
    assert.equal(await prisma.yardPriceSheet.count({ where: { tenant_id: intruder.tenantId } }), 0);
  });

  test("achado 1 · Postgres: valor acima do teto da coluna responde 400 invalid_value (nunca P2020)", async () => {
    const { prisma } = await import("../src/database/prisma.js");
    const { RlsPrismaYardPriceSheetRepository } = await import("../src/modules/price-tables/yard-price-sheet-prisma.repository.js");
    const { YardPriceSheetService } = await import("../src/modules/price-tables/yard-price-sheet.service.js");
    const { YardPriceSheetError } = await import("../src/modules/price-tables/yard-price-sheet.types.js");

    const owner = await tenantWithYard("Teto");
    const service = new YardPriceSheetService(new RlsPrismaYardPriceSheetRepository(prisma));
    const sheet = await service.createSheet(actor(owner.tenantId), { yardId: owner.yardId, vehicleCategory: "MOTO" });
    await assert.rejects(
      () => service.createItem(actor(owner.tenantId), sheet.id, { name: "Teto", pricingMode: "VALUE", value: 10_000_000_000 }),
      (error: unknown) => error instanceof YardPriceSheetError && error.statusCode === 400 && error.reason === "invalid_value",
    );
    const teto = await service.createItem(actor(owner.tenantId), sheet.id, { name: "Teto", pricingMode: "VALUE", value: 9_999_999_999.99 });
    assert.equal(teto.value, 9_999_999_999.99, "o teto exato cabe na coluna");
  });

  test("achado 3 · Postgres: FK de delegacia e de conta financeira com razão própria", async () => {
    const { prisma } = await import("../src/database/prisma.js");
    const { PrismaYardRepository } = await import("../src/modules/yard/yard-prisma.repository.js");
    const { YardError } = await import("../src/modules/yard/yard.types.js");

    const owner = await tenantWithYard("FkPatio");
    const repo = new PrismaYardRepository(prisma);
    const base = { tenantId: owner.tenantId, branchId: owner.branchId, name: "Pátio FK", address: "Rua FK, 1", timezone: "America/Sao_Paulo", active: true } as Parameters<typeof repo.createYard>[0];
    await assert.rejects(
      () => repo.createYard({ ...base, policeStationId: randomUUID() }),
      (error: unknown) => error instanceof YardError && error.statusCode === 400 && error.reason === "invalid_police_station_reference",
    );
    await assert.rejects(
      () => repo.createYard({ ...base, name: "Pátio FK 2", financialAccountId: randomUUID() }),
      (error: unknown) => error instanceof YardError && error.statusCode === 400 && error.reason === "invalid_financial_account_reference",
    );
  });
}
