import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryTowDriverRepository } from "../src/modules/tow-drivers/tow-driver.repository.js";
import { TowDriverService } from "../src/modules/tow-drivers/tow-driver.service.js";
import { TowDriverError } from "../src/modules/tow-drivers/tow-driver.types.js";

test("perda de alcance após leitura impede edição e preserva os dados", async () => {
  let alcanca = true;
  let escritaIniciada = false;
  class RepositorioIntercalado extends InMemoryTowDriverRepository {
    override async update(...args: Parameters<InMemoryTowDriverRepository["update"]>) {
      escritaIniciada = true;
      alcanca = false;
      return super.update(...args);
    }
  }
  const repo = new RepositorioIntercalado(async () => () => true);
  const service = new TowDriverService(repo, undefined, undefined, async () => alcanca);
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["tow_drivers:read", "tow_drivers:create", "tow_drivers:update"] };
  const driver = await service.create(actor, { full_name: "Original", supplier_id: randomUUID(), yard_id: randomUUID() });
  await assert.rejects(() => service.update(actor, driver.id, { full_name: "Alterado" }),
    (error: unknown) => error instanceof TowDriverError && error.statusCode === 404 && error.code === "TOW_DRIVER_YARD_NOT_FOUND");
  assert.equal(escritaIniciada, true);
  const saved = await repo.findById(actor.tenantId, driver.id);
  assert.equal(saved?.fullName, "Original");
  assert.equal(saved?.yardId, driver.yardId);
});

test("perda do pátio de destino antes da escrita impede mover o guincheiro", async () => {
  let destinosPermitidos = true;
  class RepositorioIntercalado extends InMemoryTowDriverRepository {
    override async update(...args: Parameters<InMemoryTowDriverRepository["update"]>) {
      destinosPermitidos = false;
      return super.update(...args);
    }
  }
  const repo = new RepositorioIntercalado(async () => () => true);
  const destino = randomUUID();
  const service = new TowDriverService(repo, undefined, undefined, async (_tenant, yard) => yard !== destino || destinosPermitidos);
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["tow_drivers:read", "tow_drivers:create", "tow_drivers:update"] };
  const driver = await service.create(actor, { full_name: "Original", supplier_id: randomUUID(), yard_id: randomUUID() });
  await assert.rejects(() => service.update(actor, driver.id, { yard_id: destino }),
    (error: unknown) => error instanceof TowDriverError && error.statusCode === 404 && error.code === "TOW_DRIVER_YARD_NOT_FOUND");
  assert.equal((await repo.findById(actor.tenantId, driver.id))?.yardId, driver.yardId);
});
