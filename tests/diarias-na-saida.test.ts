import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryChargeRepository } from "../src/modules/charging/charge.repository.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { at, checkDailies, entry, stays } from "./helpers/diarias-na-saida.js";

test("Diárias em memória respeitam o teto inclusive após 100 lançamentos e nova apuração", async () => {
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const serviceCatalogId = randomUUID();
  const impound = new InMemoryImpoundRepository();
  const repository = new InMemoryChargeRepository(impound);
  repository.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: serviceCatalogId,
  });
  const charges = new ChargeService(repository, async () => ({
    id: randomUUID(), tenantId, priceTableId: randomUUID(), serviceCatalogId, unitPrice: 45.17,
    currency: "BRL", origin: "test", status: "active", isActive: true, createdAt: at, updatedAt: at,
  }));
  for (const days of stays) {
    const processId = randomUUID();
    impound.seedProcessForTests({
      id: processId, tenantId, profileId, enteredAt: entry(days), status: "ACTIVE_CUSTODY",
      vehicleUnidentified: false, originAuthority: "Teste", custodySeqHead: 0, createdAt: at, updatedAt: at,
    });
    const previous = days === 2_500 ? 100 : 0;
    if (previous) {
      assert.equal((await charges.accrueProcess(tenantId, processId, entry(days - previous))).accrued, previous);
    }
    assert.equal((await charges.accrueProcess(tenantId, processId, at)).accrued, Math.min(days, 180) - previous);
    assert.equal((await charges.accrueProcess(tenantId, processId, at)).accrued, 0);
    checkDailies(await repository.listCharges({ tenantId, processId }), days);
    assert.equal((await impound.listEvents(tenantId, processId)).length, Math.min(days, 180));
  }
});
