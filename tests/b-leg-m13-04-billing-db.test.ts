import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaBillingSource } from "../src/modules/reports/billing/billing.repository.js";
import { BillingReportService } from "../src/modules/reports/billing/billing.service.js";

test("T-04a-08/09: usa o valor guardado no pré-virada e conta separadamente o valor incompatível", async () => {
  const db = createPrismaClient(process.env.DATABASE_URL!);
  const tenantId = randomUUID();
  const service = new BillingReportService(new PrismaBillingSource(db, "2026-01-10"), {
    async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
  });
  try {
    await db.tenant.create({ data: { id: tenantId, name: "Teste de faturamento", slug: `billing-${tenantId}` } });
    await withTenantRls(db, tenantId, async (tx) => {
      const base = { tenant_id: tenantId, source_system: "legacy", record_class: "historical", period_state: "historical" };
      const vehicle = { ve_empresa: 5, ve_apagado: "N" };
      const item = { vei_empresa: 5, vei_apagado: "N", vei_selecionado: "N", vei_quant_cobrada: 3, vei_valunit: "2.00", vei_descricao: "Guarda", vei_tipo_cobranca: "Diária" };
      await tx.historicalRecord.createMany({ data: [
        { ...base, source_table: "veiculos", source_key: "7", payload_schema_version: "veiculos@2", payload: { ...vehicle, ve_id: 7, ve_data_pagto: "2026-01-04" } },
        { ...base, source_table: "veiculos", source_key: "8", payload_schema_version: "veiculos@2", payload: { ...vehicle, ve_id: 8, ve_data_pagto: "2026-01-10" } },
        { ...base, source_table: "veiculos_itens", source_key: "1", payload_schema_version: "veiculos_itens@1", payload: { ...item, vei_id_veic: 7, vei_valtotal: "6.00" } },
        { ...base, source_table: "veiculos_itens", source_key: "2", payload_schema_version: "veiculos_itens@1", payload: { ...item, vei_id_veic: 7, vei_valtotal: "6.01" } },
        { ...base, source_table: "veiculos_itens", source_key: "3", payload_schema_version: "veiculos_itens@1", payload: { ...item, vei_id_veic: 8, vei_valtotal: "6.00" } },
      ] });
    });
    const result = await service.list({ tenantId, userId: randomUUID(), roles: ["manager"] }, { view: "vehicles", from: "2026-01-01", to: "2026-01-31" });
    assert.equal(result.totals.total, "6.00");
    assert.equal(result.pendingReviewCount, 1);
    assert.equal(result.total, 1);
    assert.equal(result.items[0]?.source, "historical");
    assert.equal(result.items[0] && "lines" in result.items[0] && result.items[0].lines?.[0]?.selected, false);

    // T-H2: nem data de quitação e item consistente, nem o item do dia da
    // virada podem somar como caixa. A revisão só conta o recorte pré-virada.
    const actor = { tenantId, userId: randomUUID(), roles: ["manager"] };
    const query = { view: "services", from: "2026-01-01", to: "2026-01-31", serviceCatalogId: randomUUID() } as const;
    const services = await service.list(actor, query);
    assert.equal(services.totals.total, "0.00");
    assert.equal(services.totals.quantity, "0.00");
    assert.deepEqual(services.items, []);
    assert.equal(services.pendingReviewCount, 2);
    const afterCutover = await service.list(actor, { ...query, from: "2026-01-10" });
    assert.equal(afterCutover.pendingReviewCount, 0);
  } finally {
    try {
      await withTenantRls(db, tenantId, (tx) => tx.historicalRecord.deleteMany({ where: { tenant_id: tenantId } }));
      await db.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      await db.$disconnect();
    }
  }
});
