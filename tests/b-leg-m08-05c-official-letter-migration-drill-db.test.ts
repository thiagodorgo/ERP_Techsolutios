import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const migration = new URL("../prisma/migrations/20261208010100_official_letter_cadastros/migration.sql", import.meta.url);

test("drill da migração official_letter_cadastros: CHECKs/índices tenant-first + RLS (catálogo e texto integral da política)", async () => {
  const sql = await readFile(migration, "utf8");
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /COMMIT;/);
  for (const table of ["official_auctioneers", "auction_edict_official_auctioneers", "official_signatories", "official_authority_seals"]) {
    assert.match(sql, new RegExp(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`));
    assert.match(sql, new RegExp(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`));
    assert.match(sql, new RegExp(`CREATE POLICY "${table}_tenant_isolation"`));
    assert.match(sql, /WITH CHECK \(tenant_id = NULLIF\(current_setting\('app\.current_tenant_id', true\), ''\)::uuid\)/);
  }
});

if (process.env.DATABASE_URL) {
  test("RLS das quatro tabelas confere catálogo, política integral e papel sem bypass", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!); const role = await createEphemeralRole(db, process.env.DATABASE_URL!);
    try {
      const tables = ["official_auctioneers", "auction_edict_official_auctioneers", "official_signatories", "official_authority_seals"];
      for (const table of tables) {
        const [catalog] = await db.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='${table}'::regclass`);
        assert.deepEqual(catalog, { relrowsecurity: true, relforcerowsecurity: true });
        const policies = await db.$queryRawUnsafe<Array<{ polname: string; using_expr: string; check_expr: string }>>(`SELECT polname, pg_get_expr(polqual,polrelid) AS using_expr, pg_get_expr(polwithcheck,polrelid) AS check_expr FROM pg_policy WHERE polrelid='${table}'::regclass`);
        assert.equal(policies.length, 1); assert.equal(policies[0]!.polname, `${table}_tenant_isolation`);
        const normalized = (value: string) => value.replace(/\s+/g, " ").trim();
        const expected = `(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)`;
        assert.equal(normalized(policies[0]!.using_expr), expected); assert.equal(normalized(policies[0]!.check_expr), expected);
      }
      const suffix = Date.now().toString();
      const a = await db.tenant.create({ data: { name: `RLS A ${suffix}`, slug: `rls-a-${suffix}` } });
      const b = await db.tenant.create({ data: { name: `RLS B ${suffix}`, slug: `rls-b-${suffix}` } });
      await db.$executeRawUnsafe(`INSERT INTO official_auctioneers (tenant_id,name,created_by,updated_by) VALUES ($1::uuid,'A',$3::uuid,$3::uuid),($2::uuid,'B',$3::uuid,$3::uuid)`, a.id, b.id, a.id);
      const [who] = await role.client.$queryRawUnsafe<Array<{ su: boolean; bypass: boolean }>>(`SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname=current_user`);
      assert.deepEqual(who, { su: false, bypass: false });
      const without = await role.client.officialAuctioneer.count({ where: { tenant_id: { in: [a.id, b.id] } } }); assert.equal(without, 0);
      const underA = <T>(work: (tx: any) => Promise<T>) => role.client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant_id',$1,true)`, a.id);
        return work(tx);
      });
      assert.equal(await underA((tx) => tx.officialAuctioneer.count()), 1);
      await assert.rejects(() => underA((tx) => tx.officialAuctioneer.create({ data: { tenant_id: b.id, name: "invasão", created_by: a.id, updated_by: a.id } })), /42501|row-level security/i);
      assert.equal(await underA((tx) => tx.officialAuctioneer.updateMany({ where: { tenant_id: b.id }, data: { name: "alterada" } }).then((x) => x.count)), 0);
      assert.equal(await underA((tx) => tx.officialAuctioneer.deleteMany({ where: { tenant_id: b.id } }).then((x) => x.count)), 0);
    } finally { await role.drop(); await db.$disconnect(); }
  });
}
