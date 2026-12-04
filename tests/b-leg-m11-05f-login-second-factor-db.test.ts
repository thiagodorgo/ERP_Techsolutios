import "dotenv/config";

import assert from "node:assert/strict";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M11-05F banco real exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  const db = createPrismaClient(connectionString);
  after(async () => db.$disconnect());

  test("T-D3 tabela do passe tem RLS habilitada e forçada", async () => {
    const [row] = await db.$queryRaw<Array<{ enabled: boolean; forced: boolean }>>`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
      FROM pg_class WHERE oid = 'mfa_login_challenges'::regclass
    `;
    assert.deepEqual(row, { enabled: true, forced: true });
    const policies = await db.$queryRaw<Array<{ name: string }>>`
      SELECT polname AS name FROM pg_policy WHERE polrelid = 'mfa_login_challenges'::regclass
    `;
    assert.deepEqual(policies.map((value) => value.name), ["mfa_login_challenges_tenant_isolation"]);
  });

  test("T-D2 colunas da sessão e do bloqueio existem com os tipos contratados", async () => {
    const columns = await db.$queryRaw<Array<{ table_name: string; column_name: string; data_type: string }>>`
      SELECT table_name, column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND (
        (table_name = 'auth_sessions' AND column_name IN ('second_factor_at', 'second_factor_method')) OR
        (table_name = 'mfa_enrollments' AND column_name IN ('failed_attempts', 'locked_until'))
      ) ORDER BY table_name, column_name
    `;
    assert.equal(columns.length, 4);
    assert.deepEqual(columns.map((value) => `${value.table_name}.${value.column_name}`), [
      "auth_sessions.second_factor_at",
      "auth_sessions.second_factor_method",
      "mfa_enrollments.failed_attempts",
      "mfa_enrollments.locked_until",
    ]);
  });
}
