import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL?.trim();

// G1 (j1d13pat-2812) — a prova que só o banco REAL fecha: o GET pelo caminho Prisma (RlsPrismaImpoundRepository)
// recebendo includeInvalidated=true devolve a foto recusada com o motivo gravado; sem o flag, stored-only. O
// RLS FORCE em attachments decide sob NOSUPERUSER NOBYPASSRLS (role efêmera), com tenant_id da organização.
if (!connectionString) {
  test("authority-repair-photos Prisma: includeInvalidated chega ao attachment.findMany no banco real", {
    skip: "Defina DATABASE_URL, inicie o PostgreSQL e rode as migrações.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("authority-repair-photos Prisma: includeInvalidated chega ao attachment.findMany no banco real", async () => {
    const admin = createPrismaClient(connectionString);
    let roleUrl = "";
    const role = await createEphemeralRole(admin, connectionString, (url) => {
      roleUrl = url;
      return createPrismaClient(url);
    });
    process.env.DATABASE_URL = roleUrl;

    const tenantId = randomUUID();
    const inspectionId = randomUUID();
    const presentationId = randomUUID();

    const metadata = (extra: Record<string, unknown>): string => JSON.stringify({
      stage: "REPAIRS",
      position: "PHOTO_01",
      presentationId,
      ...extra,
    });

    try {
      const [{ su, bypass }] = await role.client.$queryRawUnsafe<Array<{ su: boolean; bypass: boolean }>>(
        "SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user",
      );
      assert.deepEqual({ su, bypass }, { su: false, bypass: false });

      await admin.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $3)", tenantId, "Org reparo prisma", `repair-prisma-${tenantId.slice(0, 8)}`);
      await admin.$executeRawUnsafe(
        "INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata) VALUES ($1::uuid, 'impound_intake_inspection', $2::uuid, $3, 'stored', $4::jsonb)",
        tenantId, inspectionId, "https://example.invalid/reparo-aceita", metadata({}),
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata) VALUES ($1::uuid, 'impound_intake_inspection', $2::uuid, $3, 'invalidated', $4::jsonb)",
        tenantId, inspectionId, "https://example.invalid/reparo-recusada", metadata({ invalidatedReason: "Foto desfocada" }),
      );

      const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
      const repository = new RlsPrismaImpoundRepository(role.client);

      const expanded = await repository.listRepairPhotos(tenantId, inspectionId, presentationId, true);
      assert.equal(expanded.length, 2, "a lista expandida traz a foto aceita E a recusada");
      const refused = expanded.find((photo) => photo.status === "invalidated");
      assert.ok(refused, "a foto recusada aparece no banco real com includeInvalidated");
      assert.equal(refused?.invalidatedReason, "Foto desfocada", "o motivo gravado acompanha a foto recusada");

      const storedOnly = await repository.listRepairPhotos(tenantId, inspectionId, presentationId);
      assert.deepEqual(storedOnly.map((photo) => photo.status), ["stored"], "sem o flag a consulta continua stored-only");
    } finally {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe("DELETE FROM attachments WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
      });
      await role.drop();
      await admin.$disconnect();
    }
  });
}