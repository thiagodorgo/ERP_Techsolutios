import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before, beforeEach } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-LEG-M12-12C — a data de entrada DECLARADA não alimenta os varredores antes da recepção, e a recepção a consome.
// PostgreSQL real, sob o papel efêmero NOSUPERUSER NOBYPASSRLS (RLS FORCE de verdade); varredores REAIS (motor de
// diárias e candidatos de notificação) sobre os repositórios Prisma do papel.
//
// T-D2: processo com `declared_entered_at` e `entered_at` NULL fica fora do motor de diárias e das notificações;
//       depois da recepção, entra nos dois.
// T-D3: recepção com data declarada no passado (com autorização diária) ⇒ o motor acumula as diárias retroativas a
//       partir da data declarada, e o `unit_amount` é o MESMO que a prévia devolveu.
// T-D9: RLS — sob a organização A, `declared_entered_at` do processo da organização B não se lê e o UPDATE cruzado
//       afeta 0 linhas.
// T-D10: a categoria derivada do tipo muda dinheiro: CAR e TRUCK do mesmo perfil acumulam diárias de valor diferente.
// T-D11 (Emenda VOLTA-J762): a filial que dá a tabela é SÓ a do pátio — pátio sem filial e pátio com filial, com o
//       setor da entrada com tabela própria na prévia e no corpo: a prévia da diária é a diária que o motor acumula.
//
// O serviço roda com o env em `memory` só para os leitores que o teste não injeta; os repositórios de interesse são os
// Prisma do papel. Por isso TODO import de `src/` é dinâmico (depois do env). Dados sintéticos; preços fictícios.

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const connectionString = process.env.DATABASE_URL;
const CASE_TIMEOUT_MS = 120_000;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

type Actor = { tenantId: string; userId: string; roles: string[]; permissions: string[] };
type Org = {
  readonly tenantId: string;
  readonly actor: Actor;
  readonly approverId: string;
  readonly profileId: string;
  readonly yardId: string;
  readonly dailyCatalogId: string;
  readonly carTypeId: string;
};
type Mods = {
  service: any;
  charges: any;
  chargeRepo: any;
  notifications: any;
  withTenantRls: <T>(client: PrismaClient, tenantId: string, work: (tx: any) => Promise<T>) => Promise<T>;
  deriveBusinessDate: (instant: Date) => string;
};

const PERMISSIONS = ["impound:read", "impound:create", "impound:update", "impound:transition", "charging:read", "charging:create"];

function currentMinute(): Date {
  return new Date(Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS);
}

if (!connectionString) {
  test("B-LEG-M12-12C · varredores -db exigem DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole;
  let m: Mods;
  const tenants: string[] = [];

  // A declaração, a autorização e a recepção pertencem ao mesmo instante do cenário.
  beforeEach((t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date() });
  });

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const { RlsPrismaNotificationRepository } = await import("../src/modules/impound/impound.notifications-prisma.repository.js");
    const { RlsPrismaBranchRepository } = await import("../src/modules/branches/branch-prisma.repository.js");
    const { RlsPrismaVehicleTypeRepository } = await import("../src/modules/vehicle-types/vehicle-types-prisma.repository.js");
    const { RlsPrismaTariffRepository } = await import("../src/modules/tariffs/tariff-prisma.repository.js");
    const { RlsPrismaPriceTableRepository } = await import("../src/modules/price-tables/price-table-prisma.repository.js");
    const { RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const { ChargeService } = await import("../src/modules/charging/charge.service.js");
    const { resolveTariff } = await import("../src/modules/tariffs/tariff-resolution.js");
    const { resolvePublishedPriceTableIdsScoped } = await import("../src/modules/price-tables/price-table-resolution.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const { deriveBusinessDate } = await import("../src/config/business-time.js");

    const tariffRepo = new RlsPrismaTariffRepository(role.client);
    const priceRepo = new RlsPrismaPriceTableRepository(role.client);
    const chargeRepo = new RlsPrismaChargeRepository(role.client);
    const resolver = (input: any) => resolveTariff(tariffRepo, (i) => resolvePublishedPriceTableIdsScoped(priceRepo, i), input);
    m = {
      service: new ImpoundService(
        new RlsPrismaImpoundRepository(role.client),
        undefined,
        undefined,
        undefined,
        undefined,
        new RlsPrismaBranchRepository(role.client),
        new RlsPrismaVehicleTypeRepository(role.client),
        resolver,
        tariffRepo,
      ),
      charges: new ChargeService(chargeRepo, resolver),
      chargeRepo,
      notifications: new RlsPrismaNotificationRepository(role.client),
      withTenantRls: withTenantRls as Mods["withTenantRls"],
      deriveBusinessDate,
    };
  });

  after(async () => {
    for (const tenantId of tenants) {
      await admin.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          // A trilha de custódia é append-only (gatilho): a limpeza do teste roda em modo réplica, só nesta tx.
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx as never, tenantId, []);
        },
        { timeout: 60_000 },
      );
    }
    await role?.drop();
    await admin?.$disconnect();
  });

  async function seedOrg(): Promise<Org> {
    const suffix = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({ data: { name: `Pátio Varredor ${suffix}`, slug: `patio-varredor-${suffix}` } });
    tenants.push(tenant.id);
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Operador do Pátio", email: `op-${suffix}@varredor.invalid`, status: "active" } });
    const approver = await admin.user.create({ data: { tenant_id: tenant.id, name: "Gestor do Pátio", email: `gestor-${suffix}@varredor.invalid`, status: "active" } });
    const daily = await admin.serviceCatalog.create({ data: { tenant_id: tenant.id, name: "Diária" } });
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: tenant.id, name: `Perfil ${suffix}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: daily.id },
    });
    const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: await insertFilialSql(admin, tenant.id), name: "Pátio Central", address: "Rua Exemplo, 1" } });
    const car = await admin.vehicleType.create({ data: { tenant_id: tenant.id, name: `Automóvel ${suffix}`, category: "CAR" } });
    return {
      tenantId: tenant.id,
      actor: { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: PERMISSIONS },
      approverId: approver.id,
      profileId: profile.id,
      yardId: yard.id,
      dailyCatalogId: daily.id,
      carTypeId: car.id,
    };
  }

  async function seedDailyTariff(
    org: Org,
    price: string,
    window: { readonly validFrom?: Date; readonly validTo?: Date; readonly vehicleCategory?: string; readonly branchId?: string } = {},
  ): Promise<void> {
    const table = await admin.priceTable.create({
      data: {
        tenant_id: org.tenantId,
        name: `Tabela ${randomUUID().slice(0, 8)}`,
        currency: "BRL",
        status: "published",
        is_active: true,
        valid_from: window.validFrom ?? null,
        valid_to: window.validTo ?? null,
        vehicle_category: window.vehicleCategory ?? null,
        branch_id: window.branchId ?? null,
      },
    });
    await admin.tariff.create({
      data: { tenant_id: org.tenantId, price_table_id: table.id, service_catalog_id: org.dailyCatalogId, unit_price: price, currency: "BRL", origin: "test", status: "active", is_active: true, billing_mode: "DAILY" },
    });
  }

  function entry(org: Org, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      profile_id: org.profileId,
      yard_id: org.yardId,
      origin_authority: "Autoridade Municipal",
      vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`,
      vehicle_brand: "Fabricante",
      owner_name: "Proprietario de teste",
      vehicle_model: "Modelo",
      vehicle_color: "Cor",
      removal_document_number: "REM-0001",
      vehicle_type_id: org.carTypeId,
      ...overrides,
    };
  }

  async function dailies(org: Org, processId: string): Promise<string[]> {
    const rows = await admin.$queryRaw<Array<{ unit_amount: string }>>`
      SELECT unit_amount::text AS unit_amount FROM process_charges
      WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${processId}::uuid AND kind = 'DAILY' ORDER BY period_seq`;
    return rows.map((row) => row.unit_amount);
  }

  async function enteredAt(org: Org, processId: string): Promise<{ entered: Date | null; declared: Date | null }> {
    const [row] = await admin.$queryRaw<Array<{ entered_at: Date | null; declared_entered_at: Date | null }>>`
      SELECT entered_at, declared_entered_at FROM impound_processes WHERE tenant_id = ${org.tenantId}::uuid AND id = ${processId}::uuid`;
    return { entered: row?.entered_at ?? null, declared: row?.declared_entered_at ?? null };
  }

  test("T-D2: declarado sem recepção fica fora do motor de diárias e das notificações; a recepção o põe nos dois", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    await seedDailyTariff(org, "40.00");
    const declared = currentMinute();
    const created = await m.service.create(org.actor, entry(org, { entered_at: declared.toISOString() }));
    assert.deepEqual(await enteredAt(org, created.id), { entered: null, declared });

    assert.equal((await m.chargeRepo.listAccrualCandidates(org.tenantId, 50)).includes(created.id), false, "fora do motor de diárias");
    assert.deepEqual(await m.charges.accrueProcess(org.tenantId, created.id, new Date(Date.now() + 3 * DAY_MS)), { examined: false, accrued: 0, errors: 0 });
    assert.deepEqual(await dailies(org, created.id), [], "nenhuma diária");
    assert.equal((await m.notifications.listNotificationCandidates(org.tenantId, 50)).includes(created.id), false, "fora das notificações");

    const received = await m.service.transition(org.actor, created.id, { to: "RECEPTION" });
    assert.equal(received.enteredAt?.toISOString(), declared.toISOString(), "a recepção consome a data declarada");
    assert.deepEqual(await m.chargeRepo.listAccrualCandidates(org.tenantId, 50), [created.id], "no motor de diárias depois da recepção");
    assert.deepEqual(await m.notifications.listNotificationCandidates(org.tenantId, 50), [created.id], "nas notificações depois da recepção");
  });

  test("T-D3: recepção com data declarada no passado (com autorização) acumula diárias retroativas no valor da prévia", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    const now = new Date();
    const declared = new Date(currentMinute().getTime() - 3 * DAY_MS);
    // Tabela vigente na data declarada (40,00) e outra vigente de 1 dia depois até hoje (55,00): a prévia e o motor
    // têm de cobrar a da DATA DECLARADA, não a de hoje.
    await seedDailyTariff(org, "40.00", { validTo: new Date(declared.getTime() + DAY_MS) });
    await seedDailyTariff(org, "55.00", { validFrom: new Date(declared.getTime() + DAY_MS + MINUTE_MS) });
    await admin.impoundLateEntryGrant.create({
      data: {
        tenant_id: org.tenantId,
        requester_user_id: org.actor.userId,
        approver_user_id: org.approverId,
        scope: "impound_entry",
        reason: "Lançamento atrasado autorizado",
        valid_on: new Date(`${m.deriveBusinessDate(now)}T00:00:00.000Z`),
      },
    });

    const preview = await m.service.previewEntryCharges(org.actor, { profile_id: org.profileId, yard_id: org.yardId, entered_at: declared.toISOString() });
    assert.equal(preview.daily?.unitAmount, "40.00", "a prévia cobra a tabela vigente na data declarada");

    const created = await m.service.create(org.actor, entry(org, { entered_at: declared.toISOString(), entry_date_reason: "Remoção registrada com atraso" }));
    await m.service.transition(org.actor, created.id, { to: "RECEPTION" });
    assert.equal((await enteredAt(org, created.id)).entered?.toISOString(), declared.toISOString());

    const result = await m.charges.accrueProcess(org.tenantId, created.id, now);
    assert.equal(result.examined, true);
    const amounts = await dailies(org, created.id);
    assert.ok(amounts.length >= 3, `diárias retroativas desde a data declarada: ${amounts.length}`);
    assert.deepEqual(amounts, amounts.map(() => preview.daily.unitAmount), "cada diária acumulada tem o valor que a prévia mostrou");
  });

  for (const yardHasBranch of [false, true]) {
    test(`T-D11 (pátio ${yardHasBranch ? "COM" : "SEM"} filial): a prévia da diária é a diária que o motor acumula, com o setor da entrada com tabela própria`, { timeout: CASE_TIMEOUT_MS }, async () => {
      const org = await seedOrg();
      const now = new Date();
      const declared = new Date(currentMinute().getTime() - 3 * DAY_MS);
      const sector = await admin.branch.create({ data: { tenant_id: org.tenantId, name: "Setor da Entrada", code: `SET-${randomUUID().slice(0, 6)}`, kind: "SETOR", status: "active" } });
      if (yardHasBranch) await admin.yard.update({ where: { id: org.yardId }, data: { branch_id: sector.id } });
      await seedDailyTariff(org, "40.00");
      await seedDailyTariff(org, "60.00", { branchId: sector.id });
      await admin.impoundLateEntryGrant.create({
        data: {
          tenant_id: org.tenantId,
          requester_user_id: org.actor.userId,
          approver_user_id: org.approverId,
          scope: "impound_entry",
          reason: "Lançamento atrasado autorizado",
          valid_on: new Date(`${m.deriveBusinessDate(now)}T00:00:00.000Z`),
        },
      });

      const preview = await m.service.previewEntryCharges(org.actor, { profile_id: org.profileId, yard_id: org.yardId, branch_id: sector.id, entered_at: declared.toISOString() });
      assert.equal(preview.daily?.unitAmount, yardHasBranch ? "60.00" : "40.00", "a tabela da prévia é a da filial do PÁTIO (sem filial: a geral), nunca a do setor da entrada");

      const created = await m.service.create(org.actor, entry(org, { branch_id: sector.id, entered_at: declared.toISOString(), entry_date_reason: "Remoção registrada com atraso" }));
      await m.service.transition(org.actor, created.id, { to: "RECEPTION" });
      const result = await m.charges.accrueProcess(org.tenantId, created.id, now);
      assert.equal(result.errors, 0);
      const amounts = await dailies(org, created.id);
      assert.ok(amounts.length >= 3, `diárias retroativas desde a data declarada: ${amounts.length}`);
      assert.deepEqual(amounts, amounts.map(() => preview.daily.unitAmount), "cada diária acumulada tem o valor que a prévia mostrou");
    });
  }

  test("T-D9: RLS — sob a organização A, o declared_entered_at do processo de B não se lê e o UPDATE cruzado afeta 0 linhas", { timeout: CASE_TIMEOUT_MS }, async () => {
    const a = await seedOrg();
    const b = await seedOrg();
    // O alvo é a RLS da coluna; semeie-a depois da criação para o teste não depender do dia
    // de negócio ativo nem atravessar a meia-noite entre os dois inserts.
    const declared = new Date("2026-12-01T03:00:00.000Z");
    const processA = await m.service.create(a.actor, entry(a));
    const processB = await m.service.create(b.actor, entry(b));
    await admin.impoundProcess.updateMany({ where: { tenant_id: a.tenantId, id: processA.id }, data: { declared_entered_at: declared } });
    await admin.impoundProcess.updateMany({ where: { tenant_id: b.tenantId, id: processB.id }, data: { declared_entered_at: declared } });

    const read = await m.withTenantRls(role.client, a.tenantId, (tx) =>
      tx.$queryRaw`SELECT declared_entered_at FROM impound_processes WHERE id = ${processB.id}::uuid`) as unknown[];
    assert.equal(read.length, 0, "A não lê o processo de B");
    const updated = await m.withTenantRls(role.client, a.tenantId, (tx) =>
      tx.$executeRaw`UPDATE impound_processes SET declared_entered_at = now() - interval '9 days' WHERE id = ${processB.id}::uuid`);
    assert.equal(updated, 0, "A não altera o processo de B");

    const own = await m.withTenantRls(role.client, b.tenantId, (tx) =>
      tx.$queryRaw`SELECT declared_entered_at FROM impound_processes WHERE id = ${processB.id}::uuid`) as unknown[];
    assert.equal(own.length, 1, "controle: B lê o próprio processo");
    assert.equal((await enteredAt(b, processB.id)).declared?.toISOString(), declared.toISOString(), "a data de B segue intacta");
  });

  test("T-D10: categoria derivada do tipo muda dinheiro — CAR e TRUCK do mesmo perfil acumulam diárias diferentes", { timeout: CASE_TIMEOUT_MS }, async () => {
    const org = await seedOrg();
    await seedDailyTariff(org, "40.00", { vehicleCategory: "CAR" });
    await seedDailyTariff(org, "90.00", { vehicleCategory: "TRUCK" });
    const car = await admin.vehicleType.create({ data: { tenant_id: org.tenantId, name: `Automóvel ${randomUUID().slice(0, 6)}`, category: "CAR" } });
    const truck = await admin.vehicleType.create({ data: { tenant_id: org.tenantId, name: `Caminhão ${randomUUID().slice(0, 6)}`, category: "TRUCK" } });
    const declared = currentMinute();

    const amounts: Record<string, string[]> = {};
    for (const [label, typeId] of [["CAR", car.id], ["TRUCK", truck.id]] as const) {
      const created = await m.service.create(org.actor, entry(org, { vehicle_type_id: typeId, entered_at: declared.toISOString() }));
      assert.equal(created.vehicleCategory, label, `a categoria do processo vem do tipo (${label})`);
      await m.service.transition(org.actor, created.id, { to: "RECEPTION" });
      // Relógio do motor 2 dias à frente: a 1ª diária ROLLING_24H só vence com o período completo.
      await m.charges.accrueProcess(org.tenantId, created.id, new Date(Date.now() + 2 * DAY_MS));
      amounts[label] = await dailies(org, created.id);
    }
    assert.ok((amounts.CAR?.length ?? 0) >= 1 && (amounts.TRUCK?.length ?? 0) >= 1, JSON.stringify(amounts));
    assert.deepEqual(new Set(amounts.CAR), new Set(["40.00"]));
    assert.deepEqual(new Set(amounts.TRUCK), new Set(["90.00"]));
  });
}
