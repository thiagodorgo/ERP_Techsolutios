import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PrismaAdditionalServiceRepository } from "../src/modules/subscription-billing/additional-services/additional-service-prisma.repository.js";
import { AdditionalServiceService } from "../src/modules/subscription-billing/additional-services/additional-service.service.js";

test("T-08E-02: catálogo persiste preço exato e isola leitura tenant", async () => {
  assert.ok(process.env.DATABASE_URL, "O teste exige o Postgres com as migrações aplicadas.");
  const { prisma } = await import("../src/database/prisma.js");
  const rollback = new Error("rollback da fixture 08e");
  const code = "catalog-fixture-" + randomUUID();
  const inactiveCode = code + "-inactive";
  const label = "Serviço de teste";
  const description = "Descrição de teste";
  const prices = { created: "9999999999.99", edited: "9876543210.19" };

  try {
    await assert.rejects(prisma.$transaction(async (tx) => {
      const repository = new PrismaAdditionalServiceRepository(tx);
      const service = new AdditionalServiceService(repository);

      const created = await service.create({ code, label, description, active: true, unitPrice: prices.created });
      assert.equal(created.unitPrice, prices.created);
      await service.create({ code: inactiveCode, label, description, active: false, unitPrice: "0.00" });

      assert.deepEqual(
        (await repository.listActive()).filter((item) => [code, inactiveCode].includes(item.code)),
        [created],
      );
      const changed = await service.update(code, { unitPrice: prices.edited });
      assert.equal(changed.unitPrice, prices.edited);
      const saved = await tx.additionalServiceCatalogItem.findUniqueOrThrow({ where: { code } });
      assert.equal(saved.unit_price.toFixed(2), prices.edited);
      assert.deepEqual(
        (await service.listForTenant()).filter((item) => [code, inactiveCode].includes(item.code)),
        [{ code, label, description, unitPrice: prices.edited }],
      );

      await service.update(code, { active: false });
      assert.deepEqual(
        (await service.listForTenant()).filter((item) => [code, inactiveCode].includes(item.code)),
        [],
      );
      assert.deepEqual(
        (await service.listForPlatform())
          .filter((item) => [code, inactiveCode].includes(item.code))
          .map((item) => ({ code: item.code, active: item.active, unitPrice: item.unitPrice })),
        [
          { code, active: false, unitPrice: prices.edited },
          { code: inactiveCode, active: false, unitPrice: "0.00" },
        ],
      );
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await prisma.$disconnect();
  }
});
