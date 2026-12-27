import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsYardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { ProviderVehicleService } from "../src/modules/provider-vehicles/provider-vehicle.service.js";
import { RlsPrismaProviderVehicleRepository } from "../src/modules/provider-vehicles/provider-vehicle-prisma.repository.js";
import { ProviderVehicleError, type ProviderVehicleActorContext } from "../src/modules/provider-vehicles/provider-vehicle.types.js";

// Cadastros 2412 — reboque na rota e no banco (linha 14 da tabela do dono):
// - prestador + pátio + validade são OBRIGATÓRIOS em todo cadastro;
// - pátio precisa existir na MESMA organização (filial derivada do pátio);
// - placa única por organização, à prova de corrida (índice único parcial);
// - legado com placa repetida NÃO é apagado (fica listado, marcado como isento).

const connectionString = process.env.DATABASE_URL;

function plate(tag: string): string {
  // 7 caracteres alfanuméricos (padrão Mercosul), únicos por tag.
  const digits = tag.replaceAll("-", "").slice(0, 6).toUpperCase();
  return (digits + "Z").padStart(7, "A").slice(-7).replace(/[^A-Z0-9]/g, "A");
}

async function uniquePlate(tag: string): Promise<string> {
  const candidate = plate(tag);
  // Colisões de 7 caracteres na mesma org não importam entre mundos; um sufixo aleatório garante exclusividade.
  return `${candidate.slice(0, 4)}${randomUUID().replaceAll("-", "").slice(0, 3)}`.toUpperCase().replace(/[^A-Z0-9]/g, "A").padStart(7, "A").slice(-7);
}

if (!connectionString) {
  test("b-cad-reboque-criterio (-db): exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  const admin = createPrismaClient(connectionString);
  const tenantIds: string[] = [];

  // Fiação F10a: o repositório Prisma recebe o alcance já resolvido pelo serviço. Chamadas DIRETAS ao repositório
  // (sem o serviço) declaram o alcance da organização inteira, que é o alcance da pessoa usada nestas provas.
  const orgReach = {
    organizationWide: true,
    branchIds: new Set<string>(),
    yardIds: new Set<string>(),
    teamIds: new Set<string>(),
    authorityIds: new Set<string>(),
  };
  const orgReadable = { organizationWide: true, branchIds: new Set<string>(), includesGlobal: true };

  after(async () => {
    await admin.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
      for (const table of ["provider_vehicles", "suppliers", "user_access_scopes", "users", "yards", "branches"]) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
      }
      await tx.$executeRawUnsafe(`DELETE FROM "tenants" WHERE id = ANY($1::uuid[])`, tenantIds);
    });
    await admin.$disconnect();
  });

  async function world() {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const tenant = await admin.tenant.create({ data: { name: `Reboque sintético ${suffix}`, slug: `reb-${suffix}` } });
    tenantIds.push(tenant.id);
    const branch = await admin.branch.create({ data: { tenant_id: tenant.id, name: "Filial", code: `F-${suffix}` } });
    const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: "Pátio", address: "Endereço sintético" } });
    const supplier = await admin.supplier.create({ data: { tenant_id: tenant.id, name: `Fornecedor ${suffix}`, document: "12345678000190", email: `f-${suffix}@example.invalid` } });
    // Quem cadastra é uma pessoa de verdade, com alcance na organização inteira (o alcance é conferido na gravação).
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Gestor", email: `g-${suffix}@example.invalid`, status: "active" } });
    await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, created_by: user.id, updated_by: user.id, scope_type: "ORGANIZATION" } });
    const actor: ProviderVehicleActorContext = { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: ["provider_vehicles:create"] };
    const service = new ProviderVehicleService(new RlsPrismaProviderVehicleRepository(admin), undefined, new RlsUserAccessScopeRepository(admin), new RlsYardBranchReader(admin));
    return { tenantId: tenant.id, branch, yard, supplier, actor, service, suffix };
  }

  const isErr = (status: number, reason?: string) => (e: unknown) =>
    e instanceof ProviderVehicleError && e.statusCode === status && (reason === undefined || e.reason === reason);

  test("T-01 reboque-incompleto (-db): prestador, pátio e validade são obrigatórios", async () => {
    const w = await world();
    const base = { kind: "RAMPA" };
    const plateA = await uniquePlate("A");
    const plateB = await uniquePlate("B");
    const plateC = await uniquePlate("C");
    await assert.rejects(() => w.service.create(w.actor, { plate: plateA, ...base }), isErr(422, "provider_vehicle_incomplete"));
    await assert.rejects(
      () => w.service.create(w.actor, { plate: plateB, supplier_id: w.supplier.id, kind: "RAMPA" }),
      isErr(422, "provider_vehicle_incomplete"),
    );
    await assert.rejects(
      () => w.service.create(w.actor, { plate: plateC, supplier_id: w.supplier.id, yard_id: w.yard.id, kind: "RAMPA" }),
      isErr(422, "provider_vehicle_incomplete"),
    );
    // Nada foi gravado no cadastro incompleto.
    assert.equal(await admin.providerVehicle.count({ where: { tenant_id: w.tenantId } }), 0);
  });

  test("T-02 pátio-de-outra-organização (-db): 404 yard_not_found, nada gravado", async () => {
    const w = await world();
    const other = await world();
    const plateD = await uniquePlate("D");
    const plateE = await uniquePlate("E");
    await assert.rejects(
      () =>
        w.service.create(w.actor, {
          plate: plateD,
          kind: "RAMPA",
          supplier_id: w.supplier.id,
          yard_id: other.yard.id,
          authorized_until: "2030-01-15",
        }),
      isErr(404, "yard_not_found"),
    );
    await assert.rejects(
      () =>
        w.service.create(w.actor, {
          plate: plateE,
          kind: "RAMPA",
          supplier_id: w.supplier.id,
          yard_id: randomUUID(),
          authorized_until: "2030-01-15",
        }),
      isErr(404, "yard_not_found"),
    );
    assert.equal(await admin.providerVehicle.count({ where: { tenant_id: w.tenantId } }), 0);
  });

  test("T-03 filial-derivada-do-patio (-db): cadastro completo grava yard_id e a filial vem do pátio", async () => {
    const w = await world();
    const created = await w.service.create(w.actor, {
      plate: await uniquePlate("F"),
      kind: "RAMPA",
      supplier_id: w.supplier.id,
      yard_id: w.yard.id,
      authorized_until: "2030-01-15",
    });
    assert.equal(created.yardId, w.yard.id);
    assert.equal(created.branchId, w.branch.id);
    const row = await admin.providerVehicle.findUnique({ where: { id: created.id } });
    assert.equal(row?.yard_id, w.yard.id);
    assert.equal(row?.branch_id, w.branch.id);
    assert.equal(row?.plate_duplicate_exempt, false);
  });

  test("T-04 placa-única-por-organização (-db): corrida de duas criações grava uma e recusa a outra", async () => {
    const w = await world();
    const same = await uniquePlate("G");
    const results = await Promise.allSettled([
      w.service.create(w.actor, { plate: same, kind: "RAMPA", supplier_id: w.supplier.id, yard_id: w.yard.id, authorized_until: "2030-01-15" }),
      w.service.create(w.actor, { plate: same, kind: "LANCA", supplier_id: w.supplier.id, yard_id: w.yard.id, authorized_until: "2030-01-15" }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1, `exatamente uma criação vence: ${JSON.stringify(results)}`);
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].status === "rejected" && isErr(409, "duplicate_plate")((rejected[0] as PromiseRejectedResult).reason));
    assert.equal(await admin.providerVehicle.count({ where: { tenant_id: w.tenantId, plate: same } }), 1);

    // A mesma placa em OUTRA organização é permitida (unicidade é por organização).
    const other = await world();
    const cross = await other.service.create(other.actor, {
      plate: same,
      kind: "RAMPA",
      supplier_id: other.supplier.id,
      yard_id: other.yard.id,
      authorized_until: "2030-01-15",
    });
    assert.equal(cross.plate, same);
  });

  test("T-05 índice-único-parcial (-db): o banco recusa duas linhas novas de mesma placa; o legado isento fica listado", async () => {
    const w = await world();
    // Legado: duas linhas de mesma placa marcadas como isentas (gravadas antes da trava) — NÃO são apagadas.
    const legacyPlate = await uniquePlate("H");
    const base = {
      tenant_id: w.tenantId,
      plate: legacyPlate,
      kind: "RAMPA",
      supplier_id: w.supplier.id,
      yard_id: w.yard.id,
      branch_id: w.branch.id,
      authorized_until: new Date("2030-01-15T23:59:59Z"),
      plate_duplicate_exempt: true,
    };
    await admin.providerVehicle.create({ data: base });
    await admin.providerVehicle.create({ data: base });
    assert.equal(await admin.providerVehicle.count({ where: { tenant_id: w.tenantId, plate: legacyPlate } }), 2, "legado repetido fica listado, nunca apagado");

    // Linhas NOVAS (isenta = false) colidindo direto no banco: o índice único parcial trava a 2ª.
    const newPlate = await uniquePlate("I");
    const fresh = { ...base, plate: newPlate, plate_duplicate_exempt: false };
    await admin.providerVehicle.create({ data: fresh });
    await assert.rejects(admin.providerVehicle.create({ data: fresh }), /P2002|unique|23505/i);
  });

  test("T-06 filial-diferente-do-patio (-db): criação e edição recusam branch_id inconsistente", async () => {
    const w = await world();
    const repo = new RlsPrismaProviderVehicleRepository(admin);
    const otherBranch = await admin.branch.create({ data: { tenant_id: w.tenantId, name: "Outra filial", code: `OF-${w.suffix.slice(0, 6)}` } });
    const plateJ = await uniquePlate("J");
    const plateK = await uniquePlate("K");
    // Criação: pátio + filial ENVIADA diferente da do pátio → 422, nada gravado.
    await assert.rejects(
      () => w.service.create(w.actor, { plate: plateJ, kind: "RAMPA", supplier_id: w.supplier.id, yard_id: w.yard.id, branch_id: otherBranch.id, authorized_until: "2030-01-15" }),
      isErr(422, "branch_yard_mismatch"),
    );
    assert.equal(await admin.providerVehicle.count({ where: { tenant_id: w.tenantId, plate: plateJ } }), 0);
    // Criação com a filial DO pátio → grava a filial derivada do pátio.
    const created = await w.service.create(w.actor, { plate: plateK, kind: "RAMPA", supplier_id: w.supplier.id, yard_id: w.yard.id, branch_id: w.branch.id, authorized_until: "2030-01-15" });
    assert.equal(created.branchId, w.branch.id);
    // Edição (direto no repositório, sem a resolução de visibilidade do serviço): filial diferente → 422.
    await assert.rejects(
      () => repo.update({ tenantId: w.tenantId, actorUserId: w.actor.userId, actorReach: orgReach, readable: orgReadable, vehicleId: created.id, branchId: otherBranch.id, yardId: w.yard.id }),
      isErr(422, "branch_yard_mismatch"),
    );
  });

  test("T-07 placa-inativa (-db): criar com placa de reboque INATIVO → 409 inactive_plate_duplicate; reativar segue permitido", async () => {
    const w = await world();
    const repo = new RlsPrismaProviderVehicleRepository(admin);
    const plateL = await uniquePlate("L");
    const v1 = await w.service.create(w.actor, { plate: plateL, kind: "RAMPA", supplier_id: w.supplier.id, yard_id: w.yard.id, authorized_until: "2030-01-15" });
    await repo.update({ tenantId: w.tenantId, actorUserId: w.actor.userId, actorReach: orgReach, readable: orgReadable, vehicleId: v1.id, isActive: false });
    await assert.rejects(
      () => w.service.create(w.actor, { plate: plateL, kind: "LANCA", supplier_id: w.supplier.id, yard_id: w.yard.id, authorized_until: "2030-01-15" }),
      isErr(409, "inactive_plate_duplicate"),
    );
    // A saída é REATIVAR o reboque existente (não cadastrar outro).
    const reativado = await repo.update({ tenantId: w.tenantId, actorUserId: w.actor.userId, actorReach: orgReach, readable: orgReadable, vehicleId: v1.id, isActive: true });
    assert.ok(reativado);
    assert.equal(reativado.isActive, true);
  });
}