import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-12 exige DATABASE_URL apontando para o PostgreSQL proprio da tarefa.");

type Seed = { readonly tenantId: string; readonly processId: string };

test("T-12/M10: a migracao preserva USING e WITH CHECK completos pelo tenant da sessao", () => {
  const sql = readFileSync(
    new URL("../prisma/migrations/20261209000000_process_exits/migration.sql", import.meta.url),
    "utf8",
  ).replace(/\s+/g, " ");
  const tenantPredicate = `"tenant_id" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid`;
  assert.equal(
    sql.includes(`USING (${tenantPredicate}) WITH CHECK (${tenantPredicate})`),
    true,
    "a policy versionada precisa usar o predicado tenant-scoped integral nos dois lados",
  );
});

async function seedProcess(admin: ReturnType<typeof createPrismaClient>, tag: string): Promise<Seed> {
  const tenant = await admin.tenant.create({
    data: { name: `T12 ${tag}`, slug: `t12-${tag}-${randomUUID().slice(0, 8)}` },
  });
  const profile = await admin.jurisdictionProfile.create({
    data: { tenant_id: tenant.id, name: `Perfil ${tag}`, scope: "PUBLIC_AGREEMENT" },
  });
  const process = await admin.impoundProcess.create({
    data: {
      tenant_id: tenant.id,
      profile_id: profile.id,
      regime_scope: profile.scope,
      regime_owner_notif_days: profile.owner_notif_days,
      regime_notice_edict_day: profile.notice_edict_day,
      regime_auction_eligible_day: profile.auction_eligible_day,
      regime_auction_edict_business_days: profile.auction_edict_business_days,
      regime_daily_model: profile.daily_model,
      regime_daily_cap: profile.daily_cap,
      regime_release_requirements: profile.release_requirements,
      status: "ACTIVE_CUSTODY",
      origin_authority: "Autoridade T-12",
      vehicle_unidentified: true,
      unidentified_reason: "Sonda T-12",
    },
  });
  return { tenantId: tenant.id, processId: process.id };
}

test("T-12: process_exits aplica FORCE RLS para leitura e escrita sob NOSUPERUSER NOBYPASSRLS", async () => {
  const admin = createPrismaClient(connectionString);
  const a = await seedProcess(admin, "A");
  const b = await seedProcess(admin, "B");
  const a2 = await seedProcess(admin, "A2");
  const role = await createEphemeralRole(admin, connectionString);

  try {
    const [posture] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
      role.roleName,
    );
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

    const [tablePosture] = await admin.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.process_exits'::regclass",
    );
    assert.deepEqual(tablePosture, { relrowsecurity: true, relforcerowsecurity: true });

    const [policy] = await admin.$queryRawUnsafe<Array<{ qual: string; with_check: string }>>(
      `SELECT pg_get_expr(polqual, polrelid) AS qual,
              pg_get_expr(polwithcheck, polrelid) AS with_check
         FROM pg_policy
        WHERE polrelid = 'public.process_exits'::regclass
          AND polname = 'process_exits_tenant_isolation'`,
    );
    const expected = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.equal(policy?.qual, expected);
    assert.equal(policy?.with_check, expected);

    await admin.processExit.create({
      data: {
        tenant_id: b.tenantId,
        process_id: b.processId,
        kind: "OTHER_DESTINATION",
        destination_type: "OTHER",
        destination_label: "Outro destino",
        exit_at: new Date(),
        recorded_at: new Date(),
      },
    });

    await role.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, a.tenantId);
      const rows = await tx.processExit.findMany();
      assert.deepEqual(rows, [], "tenant A nao pode ler o ato do tenant B");
    });

    await assert.rejects(
      () => role.client.$transaction(async (tx) => {
        await setTenantRlsContext(tx, a.tenantId);
        await tx.processExit.create({
          data: {
            tenant_id: b.tenantId,
            process_id: b.processId,
            kind: "OTHER_DESTINATION",
            destination_type: "OTHER",
            destination_label: "Outro destino",
            exit_at: new Date(),
            recorded_at: new Date(),
          },
        });
      }),
      /row-level security policy|violates row-level security/i,
    );

    await role.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, a2.tenantId);
      const created = await tx.processExit.create({
        data: {
          tenant_id: a2.tenantId,
          process_id: a2.processId,
          kind: "OTHER_DESTINATION",
          destination_type: "OTHER",
          destination_label: "Outro destino",
          exit_at: new Date(),
          recorded_at: new Date(),
        },
      });
      assert.equal(created.tenant_id, a2.tenantId, "WITH CHECK aceita escrita do tenant corrente");
    });
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
