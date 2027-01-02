import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaDamageRepository, RlsPrismaDamageRepository } from "../src/modules/damages/damage-prisma.repository.js";
import { PrismaFineRepository, RlsPrismaFineRepository } from "../src/modules/fines/fine-prisma.repository.js";
import { PrismaFuelLogRepository, RlsPrismaFuelLogRepository } from "../src/modules/fuel-logs/fuel-log-prisma.repository.js";
import {
  PrismaInsurancePolicyRepository,
  RlsPrismaInsurancePolicyRepository,
} from "../src/modules/insurance-policies/insurance-policy-prisma.repository.js";
import {
  PrismaMaintenanceOrderRepository,
  RlsPrismaMaintenanceOrderRepository,
} from "../src/modules/maintenance-orders/maintenance-order-prisma.repository.js";
import {
  PrismaProfessionalStatementRepository,
  RlsPrismaProfessionalStatementRepository,
} from "../src/modules/professional-statements/professional-statement-prisma.repository.js";
import { PrismaVehicleRepository, RlsPrismaVehicleRepository } from "../src/modules/vehicles/vehicle-prisma.repository.js";
import { VehicleService } from "../src/modules/vehicles/vehicle.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-GRV-TESTES-921 · T-08 do plano B-FROTA-SEG — `[CA-08] RLS e pátio isolam efeitos` (teste integrado DB).
//
// CA-08: tenant/pátio vêm do ator/OS; IDs de outra organização/pátio retornam 404 e não produzem efeito/contagem.
//
// Duas camadas de escopo de organização, provadas SEPARADAMENTE para que a remoção de qualquer uma fique vermelha (M-08):
//   (a) RLS — papel NOSUPERUSER NOBYPASSRLS, GUC da organização A, SQL SEM filtro de tenant: as linhas de B somem nas 8
//       tabelas das telas de Frota, inclusive para UPDATE/DELETE (0 linhas afetadas, nada muda em B);
//   (b) filtro do repositório — o repositório Prisma de cada tela sobre um cliente que CONTORNA a RLS (superusuário do
//       banco descartável): `findById(A, idDeB)` devolve ausente; o serviço responde 404 e B fica intacto.
// E a camada (a)+(b) junta, pelo caminho de produção (`RlsPrisma*Repository` sobre o papel sem bypass).
//
// Pátio: as 8 tabelas de Frota e `work_orders` NÃO têm dimensão de pátio (o plano declara a viatura `N/A-PATIO`: o
// cadastro de Frota pertence à organização). O teste MEDE isso no catálogo: se alguém der `yard_id` a uma delas, este
// teste fica vermelho e obriga a provar o recorte de pátio daquela tabela.

const connectionString = process.env.DATABASE_URL;

const FLEET_TABLES = [
  "vehicles",
  "fuel_logs",
  "maintenance_orders",
  "fines",
  "insurance_policies",
  "damages",
  "operator_profiles",
  "professional_statement_entries",
] as const;
type FleetTable = (typeof FLEET_TABLES)[number];

type OrgRows = {
  readonly tenantId: string;
  readonly userId: string;
  readonly ids: Record<FleetTable, string>;
  readonly groupId: string;
};

if (!connectionString) {
  test("[CA-08][T-08] isolamento de Frota exige DATABASE_URL", { skip: "Use a instância PostgreSQL própria ou o job backend-postgres." });
} else {
  type Harness = { admin: PrismaClient; role: EphemeralRole; a: OrgRows; b: OrgRows };
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    for (const tenantId of [h.a.tenantId, h.b.tenantId]) {
      await h.admin.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx as never, tenantId, []);
        },
        { timeout: 60_000 },
      );
    }
    await h.role.drop();
    await h.admin.$disconnect();
  });

  test("[CA-08][T-08] o papel de teste é NOSUPERUSER NOBYPASSRLS e as 8 tabelas de Frota têm RLS FORCE", async () => {
    const h = await harness();
    const attrs = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(attrs, [{ rolsuper: false, rolbypassrls: false }]);
    const rls = await h.admin.$queryRawUnsafe<Array<{ relname: string; enabled: boolean; forced: boolean }>>(
      `SELECT c.relname, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) ORDER BY c.relname`,
      [...FLEET_TABLES],
    );
    assert.deepEqual(
      rls,
      [...FLEET_TABLES].sort().map((relname) => ({ relname, enabled: true, forced: true })),
      "RLS ENABLE + FORCE nas 8 tabelas das telas de Frota",
    );
  });

  test("[CA-08][T-08] RLS: sob a organização A, as linhas de B somem nas 8 tabelas, sem efeito de UPDATE/DELETE", async () => {
    const h = await harness();
    const before = await snapshot(h.admin, h.b);

    for (const table of FLEET_TABLES) {
      const idB = h.b.ids[table];
      const seen = await underTenant(h.role.client, h.a.tenantId, async (tx) => {
        const select = await tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*)::bigint AS n FROM "${table}" WHERE id = $1::uuid`, idB);
        const all = await tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*)::bigint AS n FROM "${table}" WHERE tenant_id = $1::uuid`, h.b.tenantId);
        const updated = await tx.$executeRawUnsafe(`UPDATE "${table}" SET tenant_id = tenant_id WHERE id = $1::uuid`, idB);
        // A sonda de DELETE roda num SAVEPOINT desfeito sempre: mede se a linha de B é ALCANÇÁVEL sem apagá-la. Um erro
        // de FK (23503) também prova que o DELETE alcançou a linha de B, e vira "alcançou" na asserção.
        await tx.$executeRawUnsafe("SAVEPOINT t08_delete_probe");
        let deleted: number | string;
        try {
          deleted = await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE id = $1::uuid`, idB);
        } catch (error) {
          deleted = `alcançou a linha de B (${String((error as Error).message).match(/Code: `(\w+)`/)?.[1] ?? "erro"})`;
        }
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT t08_delete_probe");
        return { select: Number(select[0]!.n), all: Number(all[0]!.n), updated, deleted };
      });
      assert.deepEqual(seen, { select: 0, all: 0, updated: 0, deleted: 0 }, `${table}: linha de B visível/alterável sob A`);

      // Controle positivo: o MESMO papel, sob o GUC de B, vê a linha. Sem isto, um grant quebrado também daria zero.
      const own = await underTenant(h.role.client, h.b.tenantId, async (tx) =>
        Number((await tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*)::bigint AS n FROM "${table}" WHERE id = $1::uuid`, idB))[0]!.n),
      );
      assert.equal(own, 1, `${table}: controle positivo — B enxerga a própria linha`);
    }

    assert.deepEqual(await snapshot(h.admin, h.b), before, "nenhuma linha de B mudou");
  });

  test("[CA-08][T-08] filtro do repositório: tenant do ator A não alcança ID de B mesmo sem RLS (cliente que contorna RLS)", async () => {
    const h = await harness();
    const bypass = await h.admin.$queryRawUnsafe<Array<{ bypass: boolean }>>(
      "SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(bypass, [{ bypass: true }], "este braço só prova o filtro se o cliente contorna a RLS");

    const a = h.a.tenantId;
    const b = h.b;
    assert.equal(await new PrismaVehicleRepository(h.admin).findById(a, b.ids.vehicles), undefined, "vehicles");
    assert.equal(await new PrismaFuelLogRepository(h.admin).findById(a, b.ids.fuel_logs), undefined, "fuel_logs");
    assert.equal(await new PrismaMaintenanceOrderRepository(h.admin).findById(a, b.ids.maintenance_orders), undefined, "maintenance_orders");
    assert.equal(await new PrismaFineRepository(h.admin).findById(a, b.ids.fines), undefined, "fines");
    assert.equal(await new PrismaInsurancePolicyRepository(h.admin).findById(a, b.ids.insurance_policies), undefined, "insurance_policies");
    assert.equal(await new PrismaDamageRepository(h.admin).findById(a, b.ids.damages), undefined, "damages");
    assert.deepEqual(await new PrismaProfessionalStatementRepository(h.admin).findGroup(a, b.groupId), [], "professional_statement_entries");

    // Controle positivo: o mesmo repositório acha a linha pela organização dona.
    assert.equal((await new PrismaVehicleRepository(h.admin).findById(b.tenantId, b.ids.vehicles))?.id, b.ids.vehicles);

    // Listagem e contagem de A não incluem B.
    const listed = await new PrismaVehicleRepository(h.admin).list({ tenantId: a, limit: 200, offset: 0 } as never);
    assert.equal(listed.items.some((item) => item.id === b.ids.vehicles), false, "lista de A não traz viatura de B");
    assert.equal(listed.total, 1, "contagem de A = só a viatura de A");

    // Efeito: o serviço, com o ator de A, responde 404 ao ID de B e B fica intacto.
    const before = await snapshot(h.admin, b);
    const service = new VehicleService(new PrismaVehicleRepository(h.admin));
    const actorA = { tenantId: a, userId: h.a.userId, roles: ["tenant_admin"], permissions: ["vehicles:read", "vehicles:update"] } as never;
    await assert.rejects(service.get(actorA, b.ids.vehicles), (error: { statusCode?: number; status?: number }) => (error.statusCode ?? error.status) === 404);
    await assert.rejects(
      service.update(actorA, b.ids.vehicles, { model: "Alterado por A" }),
      (error: { statusCode?: number; status?: number }) => (error.statusCode ?? error.status) === 404,
    );
    assert.deepEqual(await snapshot(h.admin, b), before, "nenhuma linha de B mudou pelo serviço");
  });

  test("[CA-08][T-08] caminho de produção (RlsPrisma*) sob o papel sem bypass: 404 uniforme e nenhum efeito em B", async () => {
    const h = await harness();
    const client = h.role.client;
    const a = h.a.tenantId;
    const b = h.b;
    const before = await snapshot(h.admin, b);

    assert.equal(await new RlsPrismaVehicleRepository(client).findById(a, b.ids.vehicles), undefined, "vehicles");
    assert.equal(await new RlsPrismaFuelLogRepository(client).findById(a, b.ids.fuel_logs), undefined, "fuel_logs");
    assert.equal(await new RlsPrismaMaintenanceOrderRepository(client).findById(a, b.ids.maintenance_orders), undefined, "maintenance_orders");
    assert.equal(await new RlsPrismaFineRepository(client).findById(a, b.ids.fines), undefined, "fines");
    assert.equal(await new RlsPrismaInsurancePolicyRepository(client).findById(a, b.ids.insurance_policies), undefined, "insurance_policies");
    assert.equal(await new RlsPrismaDamageRepository(client).findById(a, b.ids.damages), undefined, "damages");
    assert.deepEqual(await new RlsPrismaProfessionalStatementRepository(client).findGroup(a, b.groupId), [], "professional_statement_entries");

    // Controle positivo pelo mesmo caminho.
    assert.equal((await new RlsPrismaVehicleRepository(client).findById(b.tenantId, b.ids.vehicles))?.id, b.ids.vehicles);
    assert.equal((await new RlsPrismaProfessionalStatementRepository(client).findGroup(b.tenantId, b.groupId)).length, 1);

    const service = new VehicleService(new RlsPrismaVehicleRepository(client));
    const actorA = { tenantId: a, userId: h.a.userId, roles: ["tenant_admin"], permissions: ["vehicles:read", "vehicles:update"] } as never;
    await assert.rejects(service.get(actorA, b.ids.vehicles), (error: { statusCode?: number; status?: number }) => (error.statusCode ?? error.status) === 404);
    await assert.rejects(
      service.update(actorA, b.ids.vehicles, { model: "Alterado por A" }),
      (error: { statusCode?: number; status?: number }) => (error.statusCode ?? error.status) === 404,
    );
    const listed = await new RlsPrismaVehicleRepository(client).list({ tenantId: a, limit: 200, offset: 0 } as never);
    assert.deepEqual(listed.items.map((item) => item.id), [h.a.ids.vehicles], "lista de A = só a viatura de A");
    assert.equal(listed.total, 1);
    assert.deepEqual(await snapshot(h.admin, b), before, "nenhuma linha de B mudou");
  });

  // Coluna de pátio que já tem o recorte provado, com a prova. A OS ganhou o pátio responsável (B-REQUISITOS-OS-PATIO): quem é
  // de outro pátio recebe o 404 da OS inexistente e não a vê na lista. Coluna nova entra aqui só com a prova dela.
  const PATIO_PROVADO: Readonly<Record<string, readonly string[]>> = {
    "vehicles.base_yard_id": ["tests/b-cad-vehicle-base-yard-db.test.ts"],
    "work_orders.yard_id": ["tests/b-seg-os-patio-db.test.ts", "tests/b-requisitos-os-patio-db.test.ts"],
  };

  test("[CA-08][T-08] pátio: na Frota e na OS, só tem dimensão de pátio a coluna com o recorte provado", async () => {
    const h = await harness();
    for (const provas of Object.values(PATIO_PROVADO)) for (const prova of provas) assert.ok(existsSync(prova), `prova ausente: ${prova}`);
    const yardColumns = await h.admin.$queryRawUnsafe<Array<{ table_name: string; column_name: string }>>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[]) AND column_name ~ 'yard'
        ORDER BY 1, 2`,
      [...FLEET_TABLES, "work_orders"],
    );
    assert.deepEqual(
      yardColumns.map((coluna) => `${coluna.table_name}.${coluna.column_name}`),
      Object.keys(PATIO_PROVADO),
      "tabela de Frota (ou OS) ganhou dimensão de pátio: prove o recorte de pátio dela antes de seguir (plano B-FROTA-SEG, Pátio e organização)",
    );
  });

  async function bootstrap(): Promise<Harness> {
    const admin = createPrismaClient(connectionString!);
    const role = await createEphemeralRole(admin, connectionString!);
    const a = await seedOrg(admin, "A");
    const b = await seedOrg(admin, "B");
    return { admin, role, a, b };
  }
}

async function seedOrg(admin: PrismaClient, label: string): Promise<OrgRows> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenant = await admin.tenant.create({ data: { name: `Frota isolamento ${label} ${suffix}`, slug: `frota-iso-${label.toLowerCase()}-${suffix}` } });
  const tenantId = tenant.id;
  const user = await admin.user.create({ data: { tenant_id: tenantId, name: `Profissional ${label}`, email: `frota-iso-${suffix}@example.invalid` } });
  const vehicle = await admin.vehicle.create({ data: { tenant_id: tenantId, plate: `ISO${suffix.slice(0, 4).toUpperCase()}`, model: "Guincho" } });
  const now = new Date("2026-12-01T12:00:00.000Z");
  const fuel = await admin.fuelLog.create({
    data: { tenant_id: tenantId, vehicle_id: vehicle.id, fueled_at: now, liters: "40", total_value: "250", odometer: 1000 },
  });
  const maintenance = await admin.maintenanceOrder.create({
    data: { tenant_id: tenantId, vehicle_id: vehicle.id, type: "preventive", description: "Troca de óleo" },
  });
  const fine = await admin.fine.create({
    data: { tenant_id: tenantId, vehicle_id: vehicle.id, numero_auto: `AUTO-${suffix}`, data_infracao: now, orgao: "DETRAN", valor: "195.23" },
  });
  const insurance = await admin.insurancePolicy.create({
    data: {
      tenant_id: tenantId,
      vehicle_id: vehicle.id,
      seguradora: "Seguradora Teste",
      numero_apolice: `AP-${suffix}`,
      vigencia_inicio: now,
      vigencia_fim: new Date("2027-12-01T12:00:00.000Z"),
      valor: "3000",
    },
  });
  const damage = await admin.damage.create({
    data: { tenant_id: tenantId, vehicle_id: vehicle.id, data: now, gravidade: "leve", descricao: "Risco na porta", discount_status: "legacy" },
  });
  const profile = await admin.operatorProfile.create({ data: { tenant_id: tenantId, user_id: user.id } });
  const groupId = randomUUID();
  const entry = await admin.professionalStatementEntry.create({
    data: {
      tenant_id: tenantId,
      operator_profile_id: profile.id,
      group_id: groupId,
      entry_type: "adjustment",
      direction: "debit",
      amount: "100.00",
      installment_number: 1,
      installment_total: 1,
      due_date: now,
      competencia: "2026-12",
    },
  });
  return {
    tenantId,
    userId: user.id,
    groupId,
    ids: {
      vehicles: vehicle.id,
      fuel_logs: fuel.id,
      maintenance_orders: maintenance.id,
      fines: fine.id,
      insurance_policies: insurance.id,
      damages: damage.id,
      operator_profiles: profile.id,
      professional_statement_entries: entry.id,
    },
  };
}

async function underTenant<T>(client: PrismaClient, tenantId: string, work: (tx: PrismaClient) => Promise<T>): Promise<T> {
  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
    return work(tx as unknown as PrismaClient);
  });
}

// Estado de B, linha a linha, lido pelo cliente privilegiado (contorna RLS): conta e conteúdo inteiro.
async function snapshot(admin: PrismaClient, org: OrgRows): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of FLEET_TABLES) {
    const rows = await admin.$queryRawUnsafe<Array<{ j: string }>>(
      `SELECT coalesce(json_agg(t ORDER BY t.id)::text, '[]') AS j FROM "${table}" t WHERE t.tenant_id = $1::uuid`,
      org.tenantId,
    );
    out[table] = rows[0]!.j;
  }
  return out;
}
