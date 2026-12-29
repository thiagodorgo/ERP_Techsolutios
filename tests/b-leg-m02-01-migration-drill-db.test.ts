import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

const migration = "20261201200000_add_yard_checklist_base";

if (!process.env.DATABASE_URL) {
  test(`${migration}: drill exige DATABASE_URL`, { skip: "Defina DATABASE_URL para executar o drill." });
} else {
  test(`${migration}: eixo, fases e concessão C03 estão materializados`, async () => {
    const { prisma } = await import("../src/database/prisma.js");
    const rows = (await (prisma as PrismaClient).$queryRawUnsafe(`
      SELECT
        (SELECT count(*)::int FROM information_schema.columns
          WHERE table_schema='public' AND table_name='checklist_applicability_rules'
            AND column_name='vehicle_inspection_type') AS axis_column,
        (SELECT count(*)::int FROM pg_indexes
          WHERE tablename='checklist_applicability_rules'
            AND indexname='checklist_applicability_rules_vehicle_inspection_role_idx') AS axis_index,
        (SELECT pg_get_constraintdef(oid) FROM pg_constraint
          WHERE conname='checklist_runs_role_chk') AS run_role_check,
        (SELECT pg_get_constraintdef(oid) FROM pg_constraint
          WHERE conname='checklist_applicability_rules_vehicle_inspection_type_chk') AS vehicle_type_check,
        (SELECT count(*)::int
           FROM role_permissions rp
           JOIN roles r ON r.id=rp.role_id
           JOIN permissions p ON p.id=rp.permission_id
          WHERE r.key='field_technician'
            AND r.tenant_id IS NULL
            AND p.key='impound:yard_checklist_create') AS field_grants,
        (SELECT count(*)::int
           FROM role_permissions rp
           JOIN roles r ON r.id=rp.role_id
           JOIN permissions p ON p.id=rp.permission_id
          WHERE r.key='field_technician'
            AND r.tenant_id IS NULL
            AND p.key IN ('impound:inspect','checklist_runs:create')) AS broad_field_grants
    `)) as Array<{
      axis_column: number;
      axis_index: number;
      run_role_check: string;
      vehicle_type_check: string;
      field_grants: number;
      broad_field_grants: number;
    }>;
    const row = rows[0]!;
    assert.equal(row.axis_column, 1);
    assert.equal(row.axis_index, 1);
    assert.match(row.run_role_check, /custody_yard/);
    assert.match(row.run_role_check, /custody_exit/);
    assert.match(row.vehicle_type_check, /TRAILER/);
    if (process.env.RBAC_DB_PARITY === "1") {
      assert.equal(row.field_grants, 1);
      assert.equal(row.broad_field_grants, 0);
    }
  });

  if (process.env.RBAC_DB_PARITY === "1") {
    test("seed publica quatro modelos e oito regras de entrada/saída", async () => {
      const { prisma } = await import("../src/database/prisma.js");
      const rows = (await (prisma as PrismaClient).$queryRawUnsafe(`
        SELECT
          count(DISTINCT t.id)::int AS templates,
          count(r.id)::int AS rules
        FROM checklist_templates t
        -- Só a organização do seed: outras suítes provisionam modelos nas organizações delas.
        JOIN tenants o ON o.id=t.tenant_id AND o.slug='demo'
        JOIN checklist_applicability_rules r
          ON r.tenant_id=t.tenant_id AND r.template_id=t.id
        WHERE t.status='published'
          AND t.schema->>'kind'='yard_inspection'
          AND r.vehicle_inspection_type IN ('CAR','MOTORCYCLE','TRUCK','TRAILER')
          AND r.role IN ('custody_yard','custody_exit')
          AND r.is_active AND r.deleted_at IS NULL
      `)) as Array<{ templates: number; rules: number }>;
      assert.deepEqual(rows[0], { templates: 4, rules: 8 });
    });
  }
}
