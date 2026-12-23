import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { assertNoStaleLegacyArchiveVersion } from "../src/modules/legacy-import/legacy-archive-version-gate.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-04 portão de versão antiga exige DATABASE_URL", {
    skip: "Defina DATABASE_URL para executar o teste -db.",
  });
} else {
  test("T-04 registro @1 recusa a primeira escrita @2 sem alterar o acervo", async () => {
    const admin = createPrismaClient(connectionString);
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const org = await createOrgWithUser(admin, {
      name: `Leitor versão ${suffix}`,
      slug: `leitor-versao-${suffix}`,
      email: `leitor-versao-${suffix}@example.invalid`,
      password: "Senha-Leitor-123!",
    });
    const role = await createEphemeralRole(admin, connectionString);

    try {
      await admin.historicalRecord.create({ data: {
        tenant_id: org.tenantId,
        source_system: "patio_legacy",
        source_table: "atendimento",
        source_key: "old-1",
        record_class: "historical",
        period_state: "closed",
        payload: { at_id: "old-1" },
        payload_schema_version: "atendimento@1",
      } });

      await assert.rejects(
        withTenantRls(role.client, org.tenantId, async (tx) => {
          await assertNoStaleLegacyArchiveVersion(tx, org.tenantId, "atendimento");
          await tx.historicalRecord.create({ data: {
            tenant_id: org.tenantId,
            source_system: "patio_legacy",
            source_table: "atendimento",
            source_key: "new-2",
            record_class: "historical",
            period_state: "closed",
            payload: { at_id: "new-2", at_motorista_nome: "Nome sintético" },
            payload_schema_version: "atendimento@2",
          } });
        }),
        /legacy_archive_payload_version_stale:atendimento/,
      );

      assert.equal(await admin.historicalRecord.count({ where: { tenant_id: org.tenantId } }), 1);
      assert.equal(await admin.historicalRecord.count({ where: {
        tenant_id: org.tenantId,
        payload_schema_version: "atendimento@2",
      } }), 0);
    } finally {
      await role.drop();
      await admin.historicalRecord.deleteMany({ where: { tenant_id: org.tenantId } });
      await cleanupIdentityFixture(admin, [org.tenantId]);
      await admin.$disconnect();
    }
  });
}
