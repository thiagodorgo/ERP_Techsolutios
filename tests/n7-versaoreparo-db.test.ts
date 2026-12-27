import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("n7-versaoreparo-db exige DATABASE_URL descartável");

test("troca após leitura e antes da saída recusa versão antiga sem efeitos", async () => {
  const admin = createPrismaClient(url!);
  const role = await createEphemeralRole(admin, url!, createPrismaClient);
  try {
    const tenant = await admin.tenant.create({ data: { name: "Organização de teste", slug: `reparo-${randomUUID()}`, modules: ["patios"] } });
    const [profile] = await admin.$queryRawUnsafe<any[]>("INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil de teste', 'PRIVATE') RETURNING id", tenant.id);
    const [process] = await admin.$queryRawUnsafe<any[]>("INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head) VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem placa', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id", tenant.id, profile.id, "a".repeat(64));
    const old = await admin.impoundRelease.create({ data: { tenant_id: tenant.id, process_id: process.id, kind: "FOR_REPAIR", status: "IN_PROGRESS", recipient_name: "Pessoa", repair_deadline: new Date(Date.now() + 86400000) } });
    const repo = new RlsPrismaReleaseRepository(role.client);
    const read = await repo.getActiveReleaseView(tenant.id, process.id);
    assert.equal(read?.release.id, old.id);
    await admin.impoundRelease.update({ where: { id: old.id }, data: { status: "REVOKED" } });
    const next = await admin.impoundRelease.create({ data: { tenant_id: tenant.id, process_id: process.id, kind: "FOR_REPAIR", status: "IN_PROGRESS", recipient_name: "Pessoa", repair_deadline: new Date(Date.now() + 86400000) } });
    const before = await admin.impoundProcess.findUnique({ where: { id: process.id } });
    await assert.rejects(repo.exitForRepairAtomic({ tenantId: tenant.id, processId: process.id, releaseId: old.id, expectedFrom: "ACTIVE_CUSTODY", expectedVersion: `${old.id}:${read!.release.contentVersion}`, occurredAt: new Date() }), (error: any) => error.statusCode === 409 && error.reason === "release_replaced");
    assert.deepEqual(await admin.impoundProcess.findUnique({ where: { id: process.id } }), before);
    assert.equal((await admin.impoundRelease.findUnique({ where: { id: next.id } }))?.status, "IN_PROGRESS");
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
