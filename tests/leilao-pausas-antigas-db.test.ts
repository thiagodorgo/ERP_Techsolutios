import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { runPauses } from "../scripts/leilao-pausas-antigas.js";

test("T-E05 · diária: pausa antiga só muda depois da lista", async () => {
  assert.ok(process.env.DATABASE_URL);
  const client = createPrismaClient(process.env.DATABASE_URL);
  const tenantIds: string[] = [];
  const start = new Date("2026-01-01T00:00:00Z");
  const end = new Date("2026-01-05T00:00:00Z");
  async function seed(reasons: string[]) {
    const slug = randomUUID();
    const tenant = await client.tenant.create({ data: { name: slug, slug } });
    tenantIds.push(tenant.id);
    await withTenantRls(client, tenant.id, async (tx) => {
      const profile = await tx.jurisdictionProfile.create({ data: {
        tenant_id: tenant.id, name: "Perfil", scope: "PUBLIC_AGREEMENT",
        daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", required_photo_sets: ["FRONT"],
      } });
      for (const reason of reasons) {
        const [process] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head)
          VALUES (${tenant.id}::uuid, ${profile.id}::uuid, 'Autoridade', true, 'Em identificação', 'ACTIVE_CUSTODY', ${start}, 0) RETURNING id`;
        await tx.impoundDailySuspension.create({ data: {
          tenant_id: tenant.id, process_id: process.id, started_at: start,
          reason,
        } });
        if (reason === "AUCTION") {
          await tx.impoundDailySuspension.create({ data: {
            tenant_id: tenant.id, process_id: process.id, started_at: start, ended_at: end, reason,
          } });
        }
      }
    });
    return tenant.id;
  }

  const read = (tenantId: string) => withTenantRls(client, tenantId, (tx) =>
    tx.impoundDailySuspension.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }));
  try {
    const tenant = await seed(["AUCTION", "LEGACY_FREEZE", "RELEASE_REVOCATION"]);
    const other = await seed(["AUCTION"]);
    const before = await read(tenant);
    const untouched = await read(other);
    const args = ["--tenant", tenant];
    const open = before.find((row) => row.reason === "AUCTION" && row.ended_at === null);
    assert.ok(open);
    assert.deepEqual(await runPauses(client, args), {
      mode: "listar", count: 1, pauses: [{ id: open.id, started_at: start }],
    });
    assert.deepEqual(await read(tenant), before);
    assert.deepEqual(await runPauses(client, [...args, "--aplicar"]), { mode: "aplicar", count: 1 });
    const expected = before.map((row) => row.reason === "AUCTION" && row.ended_at === null
      ? { ...row, ended_at: row.started_at } : row);
    assert.deepEqual(await read(tenant), expected);
    assert.deepEqual(await runPauses(client, [...args, "--aplicar"]), { mode: "aplicar", count: 0 });
    assert.deepEqual(await read(tenant), expected);
    assert.deepEqual(await read(other), untouched);
  } finally {
    for (const tenantId of tenantIds) {
      await withTenantRls(client, tenantId, async (tx) => {
        await tx.impoundDailySuspension.deleteMany({ where: { tenant_id: tenantId } });
        await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
      });
      await client.tenant.delete({ where: { id: tenantId } });
    }
    await client.$disconnect();
  }
});
