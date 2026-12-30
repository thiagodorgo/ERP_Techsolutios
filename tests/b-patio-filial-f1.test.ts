import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { effectiveReachFromRows } from "../src/modules/core-saas/access-scope/effective-reach.js";
import type {
  PersistedUserAccessScope,
  UserAccessScopeReader,
} from "../src/modules/core-saas/access-scope/user-access-scope.js";
import {
  createMemoryYardService,
  getMemoryYardRepositoryForTests,
  resetYardRuntimeForTests,
  YardService,
} from "../src/modules/yard/yard.service.js";
import { YardError, type YardActorContext } from "../src/modules/yard/yard.types.js";
import { exigenciasDoPatio, seedMemoryFilial } from "./helpers/yard-branch-memory-seed.js";

// B-PATIO-FILIAL-OBRIGATORIA · F1 (API) — todo pátio tem filial (D-DONO-1812 PATIO-SEMPRE-COM-FILIAL).
// T-01, T-02, T-04 e T-05 do plano; o T-03 (organização alheia, sob papel sem bypass) é o -db.

function actor(tenantId = randomUUID()): YardActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["yard:read", "yard:create", "yard:update"],
  };
}

function setup() {
  resetYardRuntimeForTests();
  return createMemoryYardService();
}

async function countYards(service: YardService, a: YardActorContext): Promise<number> {
  const listed = await service.list(a, { limit: 100 });
  return listed.total;
}

function isYardError(statusCode: number, reason: string) {
  return (error: unknown) => {
    assert.ok(error instanceof YardError, `esperado YardError, veio ${String(error)}`);
    assert.equal(error.statusCode, statusCode);
    assert.equal(error.reason, reason);
    return true;
  };
}

function restrictedService(scopes: readonly PersistedUserAccessScope[], legacyAdministrator = false): YardService {
  const reader: UserAccessScopeReader = {
    listByUserForTenant: async () => scopes,
  };
  return new YardService(getMemoryYardRepositoryForTests(), reader, undefined, () =>
    Promise.resolve(effectiveReachFromRows(scopes.map((scope) => ({ ...scope, id: randomUUID() })), legacyAdministrator)),
  );
}

test("T-01 · CA-01 · F1: criar pátio sem filial responde 422 branch_required e não grava", async () => {
  const service = setup();
  const a = actor();
  seedMemoryFilial(a.tenantId);
  for (const body of [
    { name: "Pátio sem filial", address: "Rua X, 1" },
    { name: "Pátio filial nula", address: "Rua X, 2", branch_id: null },
    { name: "Pátio filial vazia", address: "Rua X, 3", branch_id: "" },
    { name: "Pátio filial vazia camel", address: "Rua X, 4", branchId: "" },
  ]) {
    const before = await countYards(service, a);
    await assert.rejects(() => service.create(a, body), isYardError(422, "branch_required"));
    assert.equal(await countYards(service, a), before, "nenhum pátio gravado");
  }
});

test("T-01b · CA-01 · F1: criar pátio com filial válida grava a filial", async () => {
  const service = setup();
  const a = actor();
  const filial = seedMemoryFilial(a.tenantId);
  const yard = await service.create(a, { ...exigenciasDoPatio(), name: "Pátio com filial", address: "Rua X, 5", branch_id: filial });
  assert.equal(yard.branchId, filial);
});

test("T-02 · CA-02 · F1: editar com filial nula responde 422 e mantém; sem o campo mantém; troca válida troca", async () => {
  const service = setup();
  const a = actor();
  const f1 = seedMemoryFilial(a.tenantId);
  const f2 = seedMemoryFilial(a.tenantId);
  const yard = await service.create(a, { ...exigenciasDoPatio(), name: "Pátio", address: "Rua X, 6", branch_id: f1 });

  await assert.rejects(() => service.update(a, yard.id, { branch_id: null }), isYardError(422, "branch_required"));
  assert.equal((await service.get(a, yard.id)).branchId, f1, "filial nula não tira a filial");
  await assert.rejects(() => service.update(a, yard.id, { branchId: "" }), isYardError(422, "branch_required"));
  assert.equal((await service.get(a, yard.id)).branchId, f1, "filial vazia não tira a filial");

  const renamed = await service.update(a, yard.id, { name: "Pátio renomeado" });
  assert.equal(renamed.branchId, f1, "sem o campo a filial continua");

  const moved = await service.update(a, yard.id, { branch_id: f2 });
  assert.equal(moved.branchId, f2, "troca válida troca");
});

test("T-04 · CA-04 · F1: setor, UOP e filial inativa são recusados; repetir a filial atual inativa é aceito", async () => {
  const service = setup();
  const a = actor();
  const filial = seedMemoryFilial(a.tenantId);
  const setor = seedMemoryFilial(a.tenantId, { kind: "SETOR" });
  const uop = seedMemoryFilial(a.tenantId, { kind: "UOP" });
  const inativa = seedMemoryFilial(a.tenantId, { status: "inactive" });

  const before = await countYards(service, a);
  await assert.rejects(
    () => service.create(a, { ...exigenciasDoPatio(), name: "P setor", address: "Rua", branch_id: setor }),
    isYardError(422, "branch_not_filial"),
  );
  await assert.rejects(
    () => service.create(a, { ...exigenciasDoPatio(), name: "P uop", address: "Rua", branch_id: uop }),
    isYardError(422, "branch_not_filial"),
  );
  await assert.rejects(
    () => service.create(a, { ...exigenciasDoPatio(), name: "P inativa", address: "Rua", branch_id: inativa }),
    isYardError(422, "branch_inactive"),
  );
  assert.equal(await countYards(service, a), before, "nenhum pátio gravado");

  const yard = await service.create(a, { ...exigenciasDoPatio(), name: "P ok", address: "Rua", branch_id: filial });
  await assert.rejects(() => service.update(a, yard.id, { branch_id: setor }), isYardError(422, "branch_not_filial"));
  await assert.rejects(() => service.update(a, yard.id, { branch_id: inativa }), isYardError(422, "branch_inactive"));
  assert.equal((await service.get(a, yard.id)).branchId, filial);

  // A filial atual ficou inativa depois: repetir a filial atual não trava a edição (P-1).
  getMemoryYardRepositoryForTests().registerBranchForTests(a.tenantId, { id: filial, kind: "FILIAL", status: "inactive" });
  const edited = await service.update(a, yard.id, { branch_id: filial, name: "P ok editado" });
  assert.equal(edited.branchId, filial);
  assert.equal(edited.name, "P ok editado");
});

test("T-05 · CA-05 · F1: ator restrito recebe 404 uniforme ao criar ou mover pátio para filial fora do escopo", async () => {
  setup();
  const a = actor();
  const f1 = seedMemoryFilial(a.tenantId);
  const f2 = seedMemoryFilial(a.tenantId);
  const wide = createMemoryYardService();
  const yard = await wide.create(a, { ...exigenciasDoPatio(), name: "Pátio da F1", address: "Rua", branch_id: f1 });

  const restricted = restrictedService([{ scope_type: "BRANCH", branch_id: f1 }]);

  // Referência: o corpo do 404 de pátio inexistente.
  let missing: YardError | undefined;
  try {
    await restricted.get(a, randomUUID());
  } catch (error) {
    missing = error as YardError;
  }
  assert.ok(missing instanceof YardError);

  const sameAsMissing = (error: unknown) => {
    assert.ok(error instanceof YardError);
    assert.deepEqual(
      { status: error.statusCode, code: error.code, reason: error.reason, message: error.message },
      { status: missing!.statusCode, code: missing!.code, reason: missing!.reason, message: missing!.message },
    );
    return true;
  };

  const before = await countYards(wide, a);
  await assert.rejects(() => restricted.create(a, { ...exigenciasDoPatio(), name: "P na F2", address: "Rua", branch_id: f2 }), sameAsMissing);
  assert.equal(await countYards(wide, a), before, "nada criado");

  await assert.rejects(() => restricted.update(a, yard.id, { branch_id: f2 }), sameAsMissing);
  assert.equal((await wide.get(a, yard.id)).branchId, f1, "pátio não foi movido");

  // A filial inexistente também é 404 para o restrito (escopo antes da existência: não vaza filial alheia).
  await assert.rejects(() => restricted.update(a, yard.id, { branch_id: randomUUID() }), sameAsMissing);

  // Dentro do escopo, segue funcionando.
  const ok = await restricted.create(a, { ...exigenciasDoPatio(), name: "P na F1", address: "Rua", branch_id: f1 });
  assert.equal(ok.branchId, f1);
});

test("A mudança de filial exige autorização na origem e no destino", async () => {
  const wide = setup();
  const a = actor();
  const source = seedMemoryFilial(a.tenantId);
  const target = seedMemoryFilial(a.tenantId);
  const yard = await wide.create(a, { ...exigenciasDoPatio(), name: "Pátio", address: "Rua", branch_id: source });
  const scopes: PersistedUserAccessScope[] = [{ scope_type: "YARD", yard_id: yard.id }, { scope_type: "BRANCH", branch_id: target }];
  const writer = restrictedService(scopes);

  await assert.rejects(() => writer.update(a, yard.id, { branch_id: target }), isYardError(404, "not_found"));
  assert.equal((await wide.get(a, yard.id)).branchId, source);

  scopes.push({ scope_type: "BRANCH", branch_id: source });
  assert.equal((await writer.update(a, yard.id, { branch_id: target })).branchId, target);
});

test("Administrador legado sem concessão gravada pode editar a filial do pátio", async () => {
  const wide = setup();
  const a: YardActorContext = { ...actor(), roles: ["tenant_admin"] };
  const source = seedMemoryFilial(a.tenantId);
  const target = seedMemoryFilial(a.tenantId);
  const yard = await wide.create(a, { ...exigenciasDoPatio(), name: "Pátio", address: "Rua", branch_id: source });

  const admin = restrictedService([], true);
  assert.equal((await admin.update(a, yard.id, { branch_id: target })).branchId, target);

  const restrictedAdmin = restrictedService([{ scope_type: "BRANCH", branch_id: target }], true);
  await assert.rejects(() => restrictedAdmin.update(a, yard.id, { branch_id: source }), isYardError(404, "not_found"));
});

test("A escrita preserva a filial atual se a origem mudou desde a leitura", async () => {
  const wide = setup();
  const a = actor();
  const original = seedMemoryFilial(a.tenantId);
  const current = seedMemoryFilial(a.tenantId);
  const target = seedMemoryFilial(a.tenantId);
  const yard = await wide.create(a, { ...exigenciasDoPatio(), name: "Pátio", address: "Rua", branch_id: current });
  const repository = getMemoryYardRepositoryForTests();

  assert.equal(await repository.updateYard({
    tenantId: a.tenantId, yardId: yard.id, branchId: target, expectedBranchId: original,
  }), undefined);
  assert.equal((await wide.get(a, yard.id)).branchId, current);
});
