import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import {
  LEGACY_USER_COLUMNS,
  reconcileLegacyUser,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
const businessTimeZone = "America/Sao_Paulo";

test("B-LEG-M11-09 T-12: persiste a revisão de autoridade sem criar usuário", {
  skip: databaseUrl ? false : "Executado no backend-postgres do CI.",
}, async (t) => {
  const admin = createPrismaClient(databaseUrl!);
  t.after(async () => {
    await admin.$disconnect();
  });
  const role = await createEphemeralRole(admin, databaseUrl!);
  const slug = `legacy-authority-${randomUUID()}`;
  try {
    const tenant = await admin.tenant.create({ data: { name: "Revisão de autoridade", slug } });
    const where = { tenant_id: tenant.id };
    try {
      const imports = new PrismaLegacyImportRepository(role.client);
      const reconciliations = new PrismaLegacyUserReconciliationRepository(role.client);
      const batch = await imports.createBatch(tenant.id, {
        sourceSnapshot: "snapshot-sintetico",
        extractorVersion: "1",
        transformerVersion: "m11-09@1",
        dictionaryVersion: "m14-04@1",
        scope: "people",
      });
      const empty = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
      const row: LegacyUserRow = {
        ...empty,
        us_id: "LEG-001",
        us_nome: "Pessoa Sintética",
        us_email: "autoridade@example.invalid",
        us_status: "S",
        us_autoridade: "42",
      };
      const decision = reconcileLegacyUser(row, {
        cutoverAt: new Date("2026-12-01T15:00:00Z"),
        businessTimeZone,
        organizationMapping: { version: "mapa-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
        permissionMapping: resolveLegacyPermissionMapping(row, undefined),
        operationalScopeResolved: true,
      });

      const saved = await reconciliations.persist(tenant.id, { importBatchId: batch.id, businessTimeZone, decision });
      const readBack = await reconciliations.listByTenant(tenant.id);
      assert.equal(readBack.length, 1);
      const { id, status, reason, next_action, user_id } = readBack[0]!;
      assert.deepEqual({ id, status, reason, next_action, user_id }, {
        id: saved.id,
        status: "authority_review",
        reason: "authority_without_recent_proof",
        next_action: "review_authority_individually",
        user_id: null,
      });
      const users = await withTenantRls(role.client, tenant.id, (tx) => tx.user.count({ where }));
      assert.equal(users, 0);
    } finally {
      await admin.legacyUserReconciliation.deleteMany({ where });
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.user.deleteMany({ where });
      await admin.tenant.delete({ where: { id: tenant.id } });
    }
  } finally {
    await role.drop();
  }
});
