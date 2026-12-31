import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  getMemoryBranchRepositoryForTests,
  resetBranchRuntimeForTests,
} from "../src/modules/branches/branch.service.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import {
  ImpoundService,
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { memoryVehicleTypeId, withVehicleType } from "./helpers/tipo-de-veiculo.js";

// B-LEG-M12-12 — paridade da entrada manual (RN-PP-016): o conjunto mínimo do velho é exigido NO SERVIDOR.
// Dados sintéticos (nenhum dado real do sistema velho).

function actor(tenantId = randomUUID()): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:update", "impound:transition"],
  };
}

function setup(): ImpoundService {
  resetImpoundRuntimeForTests();
  resetBranchRuntimeForTests();
  return createMemoryImpoundService();
}

function minimumEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    profile_id: randomUUID(),
    origin_authority: "Autoridade Municipal",
    vehicle_plate: "ABC1D23",
    vehicle_brand: "Fiat",
    owner_name: "Proprietario de teste",
    vehicle_model: "Uno",
    vehicle_color: "Prata",
    removal_document_number: "REM-2026-0001",
    yard_id: randomUUID(),
    ...overrides,
  };
}

function scopeReader(rows: readonly Record<string, string | null>[]): UserAccessScopeReader {
  return { listByUserForTenant: async () => rows as never };
}

function scopedService(rows: readonly Record<string, string | null>[]): ImpoundService {
  resetImpoundRuntimeForTests();
  return new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, scopeReader(rows));
}

async function seedBranch(
  tenantId: string,
  kind: "FILIAL" | "SETOR" | "UOP",
  overrides: { readonly yardId?: string; readonly parentBranchId?: string; readonly status?: string } = {},
): Promise<string> {
  const branch = await getMemoryBranchRepositoryForTests().create({
    tenantId,
    name: `Filial ${kind}`,
    code: `${kind}-${randomUUID().slice(0, 8)}`,
    kind,
    status: overrides.status ?? "active",
    yardId: overrides.yardId,
    parentBranchId: overrides.parentBranchId,
  });
  return branch.id;
}

async function seedUnit(tenantId: string, name: string, yardId: string | null, active = true): Promise<string> {
  const units = getMemoryAuthorityUnitRepository();
  const unit = await units.create({ tenantId, kind: "UOP", name, parentUnitId: null, defaultYardId: yardId, createdBy: null });
  if (!active) await units.update(tenantId, unit.id, { isActive: false });
  return unit.id;
}

test("B-LEG-M12-12: entrada manual recusa NO SERVIDOR cada campo mínimo ausente, com a mensagem do campo", async () => {
  const service = setup();
  const a = actor();
  const campos: ReadonlyArray<readonly [string, string]> = [
    ["vehicle_brand", "vehicleBrand"],
    ["vehicle_model", "vehicleModel"],
    ["vehicle_color", "vehicleColor"],
    ["removal_document_number", "removalDocumentNumber"],
    ["yard_id", "yardId"],
  ];
  for (const [snake, camel] of campos) {
    const body = minimumEntry();
    delete body[snake];
    const creationRequirement = snake === "vehicle_model" || snake === "vehicle_color";
    await assert.rejects(
      () => service.create(a, withVehicleType(a, body)),
      (error: unknown) =>
        error instanceof ImpoundError &&
        error.statusCode === (creationRequirement ? 422 : 400) &&
        error.reason === (creationRequirement ? "creation_requirement_missing" : "required_field") &&
        error.field === (creationRequirement ? snake : camel) &&
        (creationRequirement || error.message.includes(camel)),
      `campo ausente: ${snake}`,
    );
  }
  assert.equal((await service.list(a, {})).total, 0, "nenhum processo nasce da entrada recusada");
});

test("B-LEG-M12-12: entrada completa grava e o veículo aparece na fila em pátio", async () => {
  const service = setup();
  const a = actor();
  const yardId = randomUUID();
  const created = await service.create(a, withVehicleType(a, minimumEntry({ yard_id: yardId })));
  assert.equal(created.status, "IN_REMOVAL");
  assert.equal(created.vehicleBrand, "Fiat");
  assert.equal(created.vehicleModel, "Uno");
  assert.equal(created.vehicleColor, "Prata");
  assert.equal(created.removalDocumentNumber, "REM-2026-0001");
  assert.equal(created.yardId, yardId);

  await service.transition(a, created.id, { to: "RECEPTION" });
  const fila = await service.list(a, { queue: "in_yard" });
  assert.equal(fila.total, 1);
  assert.equal(fila.items[0]?.id, created.id);
  assert.equal((await service.verify(a, created.id)).valid, true, "a cadeia de custódia segue íntegra");
});

test("B-LEG-M12-12: bem não identificado com justificativa continua aceito com o mínimo da entrada", async () => {
  const service = setup();
  const a = actor();
  const created = await service.create(a, withVehicleType(a, minimumEntry({
    vehicle_plate: "ABC1D23",
    vehicle_unidentified: true,
    unidentified_reason: "Placa adulterada",
  })));
  assert.equal(created.vehicleUnidentified, true);
  assert.equal(created.unidentifiedReason, "Placa adulterada");
  assert.equal(created.vehicleBrand, "Fiat");
});

test("B-LEG-M12-12: pátio omitido herda do recorte do usuário; sem herança possível recusa o campo", async () => {
  const yardId = randomUUID();
  const a = actor();
  const service = scopedService([{ scope_type: "YARD", yard_id: yardId }]);
  const body = minimumEntry();
  delete body.yard_id;
  const created = await service.create(a, withVehicleType(a, body));
  assert.equal(created.yardId, yardId, "o pátio vem da concessão do usuário (0 no velho)");

  const semRecorte = scopedService([{ scope_type: "ORGANIZATION", resource_id: null }]);
  const outro = minimumEntry();
  delete outro.yard_id;
  await assert.rejects(
    () => { const other = actor(); return semRecorte.create(other, withVehicleType(other, outro)); },
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "required_field" && error.message.includes("yardId"),
  );
});

test("B-LEG-M12-12: setor/filial herda do recorte do usuário e do pátio; UOP herda do pátio", async () => {
  resetBranchRuntimeForTests();
  const a = actor();
  const yardId = randomUUID();
  const setor = await seedBranch(a.tenantId, "SETOR");
  const uop = await seedUnit(a.tenantId, "UOP do pátio", yardId);
  getMemoryBranchRepositoryForTests().registerYardForTests(a.tenantId, yardId, setor);

  const service = scopedService([
    { scope_type: "BRANCH", branch_id: setor },
    { scope_type: "YARD", yard_id: yardId },
  ]);
  const created = await service.create(a, withVehicleType(a, minimumEntry({ yard_id: yardId })));
  assert.equal(created.branchId, setor, "setor herdado da concessão do usuário");
  assert.equal(created.authorityUnitId, uop, "UOP única do pátio herdada na entrada");

  const doPatio = scopedService([{ scope_type: "YARD", yard_id: yardId }]);
  const herdadoDoPatio = await doPatio.create(a, withVehicleType(a, minimumEntry({ yard_id: yardId })));
  assert.equal(herdadoDoPatio.branchId, setor, "setor herdado da filial do pátio");
});

test("B-LEG-M12-12: vínculos de setor/UOP falham fechados por organização, tipo e pátio", async () => {
  const a = actor();
  const b = actor();
  const yardId = randomUUID();
  const outroPatio = randomUUID();
  const service = setup();
  const setor = await seedBranch(a.tenantId, "SETOR");
  const uop = await seedBranch(a.tenantId, "UOP", { yardId });
  const uopDeOutroPatio = await seedBranch(a.tenantId, "UOP", { yardId: outroPatio });
  const setorAlheio = await seedBranch(b.tenantId, "SETOR");
  const uopAlheia = await seedBranch(b.tenantId, "UOP", { yardId });

  await assert.rejects(
    () => service.create(a, withVehicleType(a, minimumEntry({ yard_id: yardId, branch_id: setorAlheio }))),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
    "filial de outra organização não entra no processo",
  );
  await assert.rejects(
    () => service.create(a, withVehicleType(a, minimumEntry({ yard_id: yardId, uop_id: uopAlheia }))),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
    "UOP de outra organização não entra no processo",
  );
  await assert.rejects(
    () => service.create(a, withVehicleType(a, minimumEntry({ yard_id: yardId, branch_id: uop }))),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "invalid_branch_kind",
    "setor não pode ser uma UOP",
  );
  await assert.rejects(
    () => service.create(a, withVehicleType(a, minimumEntry({ yard_id: yardId, uop_id: uopDeOutroPatio }))),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 400 && error.reason === "uop_yard_mismatch",
    "UOP de outro pátio não entra no processo",
  );
  assert.equal((await service.list(a, {})).total, 0);
  assert.equal((await service.list(b, {})).total, 0, "isolamento por organização preservado");
});

test("B-LEG-M12-12: HTTP POST /impound-processes recusa sem fabricante e avisa a tarifa ausente na entrada", async () => {
  resetImpoundRuntimeForTests();
  resetBranchRuntimeForTests();
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}/api/v1/impound-processes`;
    const headers = {
      "content-type": "application/json",
      "x-tenant-id": randomUUID(),
      "x-user-id": randomUUID(),
      "x-role": "manager",
    };

    const semFabricante = minimumEntry();
    delete semFabricante.vehicle_brand;
    const recusado = await fetch(base, { method: "POST", headers, body: JSON.stringify(semFabricante) });
    assert.equal(recusado.status, 400);
    const erro = (await recusado.json()) as { error: { reason: string; message: string; field: string } };
    assert.equal(erro.error.reason, "required_field");
    assert.equal(erro.error.field, "vehicleBrand");
    assert.match(erro.error.message, /vehicleBrand/);

    const profileId = randomUUID();
    getMemoryChargeRepositoryForTests().setProfileForTests(headers["x-tenant-id"], profileId, {
      scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
    });
    const completo = await fetch(base, { method: "POST", headers, body: JSON.stringify(minimumEntry({
      profile_id: profileId, vehicle_type_id: memoryVehicleTypeId(headers["x-tenant-id"]),
    })) });
    assert.equal(completo.status, 201);
    const criado = (await completo.json()) as { data: { warnings: { code: string }[]; branchId: string | null } };
    assert.deepEqual(criado.data.warnings, [{
      code: "NO_CURRENT_TARIFF",
      message: "Não há tarifa vigente para a filial e a categoria do veículo.",
    }]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
