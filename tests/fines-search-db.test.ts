import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaFineRepository } from "../src/modules/fines/fine-prisma.repository.js";

const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL obrigatória para o teste de busca de multas no PostgreSQL.");
const client = createPrismaClient(databaseUrl);
after(() => client.$disconnect());

test("T-MULTA-BUSCA-DB placa e condutores são filtrados antes de página e contagem", async () => {
  const slug = `fine-search-${randomUUID()}`;
  const tenant = await client.tenant.create({ data: { name: "Organização de teste", slug } });
  const tenantId = tenant.id;
  const driver = await client.user.create({ data: { tenant_id: tenantId, name: "Condutor Distante", email: `${randomUUID()}@example.invalid` } });
  const profile = await client.operatorProfile.create({ data: { tenant_id: tenantId, user_id: driver.id, full_name: "Profissional Distante" } });
  const normal = await client.vehicle.create({ data: { tenant_id: tenantId, plate: "AAA0001", model: "Veículo comum" } });
  const target = await client.vehicle.create({ data: { tenant_id: tenantId, plate: "ZZZ9Z99", model: "Veículo alvo" } });
  const common = { tenant_id: tenantId, orgao: "Órgão", valor: "100.00", data_infracao: new Date("2026-12-01T12:00:00Z") };
  await client.fine.createMany({ data: Array.from({ length: 105 }, (_, index) => ({ ...common, vehicle_id: normal.id, numero_auto: `AUTO-${index}`, created_at: new Date("2026-12-20T12:00:00Z") })) });
  const chosen = await client.fine.create({ data: { ...common, vehicle_id: target.id, driver_id: driver.id, responsible_operator_profile_id: profile.id, numero_auto: "ALVO-ANTIGO", created_at: new Date("2026-01-01T12:00:00Z") } });
  const repo = new RlsPrismaFineRepository(client);
  const first = await repo.list({ tenantId, limit: 100, offset: 0 });
  assert.equal(first.total, 106);
  assert.equal(first.summary!.count, 106);
  assert.equal(first.summary!.totalValor, "10600.00");
  assert.ok(!first.items.some((fine) => fine.id === chosen.id));
  for (const search of ["zzz9", "zzz-9", "Condutor Distante", "Profissional Distante"]) {
    const page = await repo.list({ tenantId, search, limit: 1, offset: 0 });
    assert.equal(page.total, 1, search);
    assert.deepEqual(page.items.map((fine) => fine.id), [chosen.id], search);
    const next = await repo.list({ tenantId, search, limit: 1, offset: 1 });
    assert.equal(next.total, 1, search);
    assert.deepEqual(next.items, [], search);
  }
});
