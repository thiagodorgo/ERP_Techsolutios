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
  test("T-05C-09b RLS das quatro tabelas confere catálogo, política integral e papel sem bypass", async () => {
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
      const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      const a = await db.tenant.create({ data: { name: `RLS A ${suffix}`, slug: `rls-a-${suffix}` } });
      const b = await db.tenant.create({ data: { name: `RLS B ${suffix}`, slug: `rls-b-${suffix}` } });
      const seedGraph = async (tenantId: string, label: string) => {
        const branch1 = await db.branch.create({ data: { tenant_id: tenantId, name: `Filial 1 ${label}`, code: `F1-${label}` } });
        const branch2 = await db.branch.create({ data: { tenant_id: tenantId, name: `Filial 2 ${label}`, code: `F2-${label}` } });
        const yard = await db.yard.create({ data: { tenant_id: tenantId, branch_id: branch1.id, name: `Pátio ${label}`, address: "Endereço RLS" } });
        const authority1 = await db.authorityUnit.create({ data: { tenant_id: tenantId, kind: "ORGAO", name: `Órgão 1 ${label}` } });
        const authority2 = await db.authorityUnit.create({ data: { tenant_id: tenantId, kind: "ORGAO", name: `Órgão 2 ${label}` } });
        const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: `Perfil ${label}`, scope: "PUBLIC_AGREEMENT" } });
        const workOrder = await db.workOrder.create({ data: { tenant_id: tenantId, code: `OS-${label}`, title: `OS ${label}`, authority_unit_id: authority1.id } });
        const process = await db.impoundProcess.create({ data: { tenant_id: tenantId, yard_id: yard.id, service_order_id: workOrder.id, profile_id: profile.id, origin_authority: "Autoridade RLS", vehicle_unidentified: true, unidentified_reason: "Teste", regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [] } });
        const edict1 = await db.auctionEdict.create({ data: { tenant_id: tenantId, process_id: process.id, round_number: 1 } });
        const edict2 = await db.auctionEdict.create({ data: { tenant_id: tenantId, process_id: process.id, round_number: 2 } });
        const auctioneer = await db.officialAuctioneer.create({ data: { tenant_id: tenantId, branch_id: branch1.id, name: `Leiloeiro ${label}`, created_by: tenantId, updated_by: tenantId } });
        const assignment = await db.auctionEdictOfficialAuctioneer.create({ data: { tenant_id: tenantId, auction_edict_id: edict1.id, official_auctioneer_id: auctioneer.id, created_by: tenantId } });
        const signatory = await db.officialSignatory.create({ data: { tenant_id: tenantId, branch_id: branch1.id, authority_unit_id: authority1.id, signatory_role: "AUTHORITY", document_type: "NOTIFICATION_LETTER", full_name: `Signatário ${label}`, position: "Cargo", status: "ACTIVE", valid_from: new Date("2026-01-01Z"), valid_until: new Date("2027-12-31Z"), created_by: tenantId, updated_by: tenantId } });
        const seal = await db.officialAuthoritySeal.create({ data: { tenant_id: tenantId, branch_id: branch1.id, authority_unit_id: authority1.id, status: "ACTIVE", authorized_from: new Date("2026-01-01Z"), created_by: tenantId, updated_by: tenantId } });
        return { branch2, authority2, edict2, auctioneer, assignment, signatory, seal };
      };
      const graphA = await seedGraph(a.id, `A-${suffix}`);
      const graphB = await seedGraph(b.id, `B-${suffix}`);
      const [who] = await role.client.$queryRawUnsafe<Array<{ su: boolean; bypass: boolean }>>(`SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname=current_user`);
      assert.deepEqual(who, { su: false, bypass: false });
      const underA = <T>(work: (tx: any) => Promise<T>) => role.client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant_id',$1,true)`, a.id);
        return work(tx);
      });
      const cases = [
        { table: "official_auctioneers", bId: graphB.auctioneer.id, insert: `INSERT INTO official_auctioneers (tenant_id,name,created_by,updated_by) VALUES ($1::uuid,'invasão',$2::uuid,$2::uuid)`, params: [b.id, a.id], update: `UPDATE official_auctioneers SET name='alterada' WHERE tenant_id=$1::uuid AND id=$2::uuid` },
        { table: "auction_edict_official_auctioneers", bId: graphB.assignment.id, insert: `INSERT INTO auction_edict_official_auctioneers (tenant_id,auction_edict_id,official_auctioneer_id,created_by) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid)`, params: [b.id, graphB.edict2.id, graphB.auctioneer.id, a.id], update: `UPDATE auction_edict_official_auctioneers SET official_auctioneer_id=official_auctioneer_id WHERE tenant_id=$1::uuid AND id=$2::uuid` },
        { table: "official_signatories", bId: graphB.signatory.id, insert: `INSERT INTO official_signatories (tenant_id,branch_id,signatory_role,document_type,full_name,position,status,valid_from,valid_until,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'REPRESENTATIVE','NOTIFICATION_LETTER','invasão','Cargo','ACTIVE','2026-01-01','2027-12-31',$3::uuid,$3::uuid)`, params: [b.id, graphB.branch2.id, a.id], update: `UPDATE official_signatories SET full_name='alterada' WHERE tenant_id=$1::uuid AND id=$2::uuid` },
        { table: "official_authority_seals", bId: graphB.seal.id, insert: `INSERT INTO official_authority_seals (tenant_id,branch_id,authority_unit_id,status,authorized_from,created_by,updated_by) VALUES ($1::uuid,$2::uuid,$3::uuid,'ACTIVE','2026-01-01',$4::uuid,$4::uuid)`, params: [b.id, graphB.branch2.id, graphB.authority2.id, a.id], update: `UPDATE official_authority_seals SET status='INACTIVE' WHERE tenant_id=$1::uuid AND id=$2::uuid` },
      ] as const;
      void graphA;
      for (const item of cases) {
        const [without] = await role.client.$queryRawUnsafe<Array<{ count: number }>>(`SELECT count(*)::int AS count FROM ${item.table} WHERE tenant_id IN ($1::uuid,$2::uuid)`, a.id, b.id);
        assert.equal(without!.count, 0, `${item.table}: sem contexto`);
        const visible = await underA(async (tx) => (await tx.$queryRawUnsafe<Array<{ count: number }>>(`SELECT count(*)::int AS count FROM ${item.table}`))[0]!.count);
        assert.equal(visible, 1, `${item.table}: contexto A`);
        await assert.rejects(() => underA((tx) => tx.$executeRawUnsafe(item.insert, ...item.params)), /42501|row-level security/i);
        assert.equal(await underA((tx) => tx.$executeRawUnsafe(item.update, b.id, item.bId)), 0, `${item.table}: UPDATE B sob A`);
        assert.equal(await underA((tx) => tx.$executeRawUnsafe(`DELETE FROM ${item.table} WHERE tenant_id=$1::uuid AND id=$2::uuid`, b.id, item.bId)), 0, `${item.table}: DELETE B sob A`);
      }
    } finally { await role.drop(); await db.$disconnect(); }
  });
}
