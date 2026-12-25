// B-SEG-LEITURA-ENTRE-PATIOS (DB) — prova no Postgres (job backend-postgres; pula sem DATABASE_URL) de que as duas
// contagens recortam pelo alcance:
//   · resumo de pessoas do acervo: `peopleSummary` com escopo conta só a filial alcançada + o geral (branch_id nulo);
//   · relatório de movimentações (Prisma): `entry_count` segue o alcance, como a versão em memória.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyArchivePeopleRepository } from "../src/modules/legacy-archive/legacy-archive-people-prisma.repository.js";
import { PrismaProcessReportRepository } from "../src/modules/reports/report.process.repository.js";

const connectionString = process.env.DATABASE_URL;

if (connectionString) {
  let admin: PrismaClient;
  const tenants: string[] = [];

  before(async () => {
    admin = createPrismaClient(connectionString);
  });

  after(async () => {
    if (admin) await admin.$disconnect();
  });

  const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);

  const mkTenant = async (): Promise<string> => {
    const tenant = (await admin.tenant.create({ data: { name: "leitura-entre-patios", slug: `lit-${suffix()}` } })).id;
    tenants.push(tenant);
    return tenant;
  };

  after(async () => {
    for (const tenantId of tenants) {
      try {
        await admin.$executeRawUnsafe(`DELETE FROM historical_records WHERE tenant_id = $1::uuid`, tenantId);
        await admin.$executeRawUnsafe(`DELETE FROM impound_releases WHERE tenant_id = $1::uuid`, tenantId);
        await admin.$executeRawUnsafe(`DELETE FROM process_charges WHERE tenant_id = $1::uuid`, tenantId);
        await admin.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = $1::uuid`, tenantId);
        await admin.$executeRawUnsafe(`DELETE FROM third_party_vehicle_identities WHERE tenant_id = $1::uuid`, tenantId);
        await admin.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = $1::uuid`, tenantId);
        await admin.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id = $1::uuid`, tenantId);
        await admin.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = $1::uuid`, tenantId);
        await admin.tenant.deleteMany({ where: { id: tenantId } });
      } catch {
        // teardown best-effort; o tenant não fica órfão no banco descartável do CI
      }
    }
  });

  test("peopleSummary recorta pelo alcance: filial alcançada + geral, nunca as outras", async () => {
    const tenantId = await mkTenant();
    const branchX = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial X", code: `bx-${suffix()}` } })).id;
    const branchY = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial Y", code: `by-${suffix()}` } })).id;
    const user = async (branchId: string | null, key: string) => admin.historicalRecord.create({ data: {
      tenant_id: tenantId, source_system: "patio_legacy", source_table: "usuarios", source_key: key,
      record_class: "historical", period_state: "closed", branch_id: branchId, payload: { us_nome: "Pessoa" } as never, payload_schema_version: "usuarios@1",
    } });
    const perfil = async (branchId: string | null, key: string) => admin.historicalRecord.create({ data: {
      tenant_id: tenantId, source_system: "patio_legacy", source_table: "perfil", source_key: key,
      record_class: "historical", period_state: "closed", branch_id: branchId, payload: { pe_id: "1", pe_empresa: "1", pe_descricao: "Perfil" } as never, payload_schema_version: "perfil@1",
    } });
    await user(branchX, "u-x1"); await user(branchX, "u-x2");
    await user(branchY, "u-y1"); await user(branchY, "u-y2");
    await user(null, "u-g1");
    await perfil(branchX, "p-x"); await perfil(branchY, "p-y");

    const repo = new PrismaLegacyArchivePeopleRepository(admin);
    const scoped = await repo.peopleSummary(tenantId, { includeDestination: false, includeAccessByMonth: false, scope: { organizationWide: false, branchIds: [branchX] } });
    assert.equal(scoped.users.total, 3, "2 de X + 1 geral");
    assert.equal(scoped.profiles.total, 1, "só o perfil de X");

    const full = await repo.peopleSummary(tenantId, { includeDestination: false, includeAccessByMonth: false, scope: { organizationWide: true, branchIds: [] } });
    assert.equal(full.users.total, 5, "empresa inteira vê 5");
    assert.equal(full.profiles.total, 2, "empresa inteira vê 2 perfis");
  });

  test("entry_count do relatório de movimentações segue o alcance do pátio", async () => {
    const tenantId = await mkTenant();
    const branchX = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial X", code: `bx-${suffix()}` } })).id;
    const branchY = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial Y", code: `by-${suffix()}` } })).id;
    const yardA = (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchX, name: "Pátio A", address: "Rua A" } })).id;
    const yardB = (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchY, name: "Pátio B", address: "Rua B" } })).id;
    const identity = (await admin.thirdPartyVehicleIdentity.create({ data: { tenant_id: tenantId, plate_key: `AAA${suffix()}` } })).id;
    const profile = (await admin.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Delegacia", scope: "PUBLIC_AGREEMENT", owner_notif_days: 5, notice_edict_day: 10,
      auction_eligible_day: 60, auction_edict_business_days: 15, daily_model: "CALENDAR", daily_cap: "SIX_MONTHS", release_requirements: [],
    } })).id;

    const process = async (id: string, yardId: string): Promise<void> => {
      await admin.impoundProcess.create({ data: {
        id, tenant_id: tenantId, identity_id: identity, profile_id: profile, yard_id: yardId, branch_id: null, uop_id: null,
        origin_authority: "PRF", vehicle_plate: "FIC-0001", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_type_id: null,
        removal_document_number: null, driver_name: null, owner_name: null, status: "ACTIVE_CUSTODY",
        entered_at: new Date("2026-12-01T00:00:00.000Z"), regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5,
        regime_notice_edict_day: 10, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "CALENDAR", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
    };
    await process(randomUUID(), yardA);
    await process(randomUUID(), yardB);

    const repo = new PrismaProcessReportRepository(admin);
    const base = { tenantId, dateType: "auto" as const, sortBy: "entered_at" as const, sortDir: "desc" as const, status: "ACTIVE_CUSTODY", limit: 50, offset: 0 };

    const scoped = await repo.listMovements({ ...base, allowedYardIds: [yardA] });
    assert.equal(scoped.items.length, 1, "só o processo do pátio A");
    assert.equal(scoped.items[0]?.entryCount, 1, "a contagem de entradas vê só o pátio alcançado");

    const unrestricted = await repo.listMovements(base);
    assert.equal(unrestricted.items.length, 2, "sem alcance, os dois processos");
    assert.equal(unrestricted.items[0]?.entryCount, 2, "sem alcance, a contagem vê os dois pátios");
  });
}