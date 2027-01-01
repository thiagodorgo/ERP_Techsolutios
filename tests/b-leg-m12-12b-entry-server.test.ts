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

// B-LEG-M12-12b — modal de entrada manual com setor e UOP (Tela 4 do lote Cadastros, aprovada pelo dono em 03/12).
// O servidor entrega, aditivo: o campo do erro, lacre/motor/dados da remoção, nomes e filtro de setor/UOP e as listas
// do modal recortadas pelo alcance de leitura. Dados sintéticos (nenhum dado real do sistema velho).

function actor(tenantId = randomUUID()): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:update", "impound:transition"],
  };
}

function minimumEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    profile_id: randomUUID(),
    origin_authority: "Autoridade Municipal",
    vehicle_plate: "ABC1D23",
    vehicle_brand: "Fabricante",
    owner_name: "Proprietario de teste",
    vehicle_model: "Modelo",
    vehicle_color: "Cor",
    removal_document_number: "REM-0001",
    yard_id: randomUUID(),
    ...overrides,
  };
}

function scopeReader(rows: readonly Record<string, string | null>[]): UserAccessScopeReader {
  return { listByUserForTenant: async () => rows as never };
}

function scopedService(rows: readonly Record<string, string | null>[]): ImpoundService {
  return new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, scopeReader(rows));
}

function freshService(): ImpoundService {
  resetImpoundRuntimeForTests();
  resetBranchRuntimeForTests();
  return createMemoryImpoundService();
}

async function seedBranch(
  tenantId: string,
  kind: "FILIAL" | "SETOR" | "UOP",
  name: string,
  overrides: { readonly yardId?: string; readonly parentBranchId?: string; readonly status?: string } = {},
): Promise<string> {
  const branch = await getMemoryBranchRepositoryForTests().create({
    tenantId,
    name,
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

const isInvalid = (reason: string, field: string) => (error: unknown) =>
  error instanceof ImpoundError && error.statusCode === 400 && error.reason === reason && error.field === field;

test("B-LEG-M12-12b: a entrada grava lacre, motor e os dados da remoção, e o detalhe devolve os nomes de setor e UOP", async () => {
  freshService();
  const a = actor();
  const yardId = randomUUID();
  const setor = await seedBranch(a.tenantId, "SETOR", "Setor Norte");
  const uop = await seedBranch(a.tenantId, "UOP", "UOP 01", { yardId, parentBranchId: setor });
  getMemoryBranchRepositoryForTests().registerYardForTests(a.tenantId, yardId, setor);
  const service = scopedService([{ scope_type: "BRANCH", branch_id: setor }, { scope_type: "YARD", yard_id: yardId }]);

  const created = await service.create(a, withVehicleType(a, minimumEntry({
    yard_id: yardId,
    branch_id: setor,
    uop_id: uop,
    seal_number: "LAC-001",
    engine_number: "MOT-001",
    removal_called_time: "09:55",
    removal_arrival_time: "10:40",
    removal_distance_km: "18,75",
    removal_origin_city: "Cidade Origem/UF",
    removal_destination_city: "Cidade Destino/UF",
  })));
  assert.equal(created.sealNumber, "LAC-001");
  assert.equal(created.engineNumber, "MOT-001");
  assert.equal(created.removalCalledTime, "09:55");
  assert.equal(created.removalArrivalTime, "10:40");
  assert.equal(created.removalDistanceKm, "18.75", "vírgula decimal aceita e normalizada");
  assert.equal(created.removalOriginCity, "Cidade Origem/UF");
  assert.equal(created.removalDestinationCity, "Cidade Destino/UF");
  assert.equal(created.branchName, "Setor Norte");
  assert.equal(created.uopName, "UOP 01");

  const detalhe = await service.get(a, created.id);
  assert.equal(detalhe.branchName, "Setor Norte");
  assert.equal(detalhe.uopName, "UOP 01");
  assert.equal(detalhe.sealNumber, "LAC-001");
});

test("B-LEG-M12-12b: hora fora de HH:mm e km negativo ou não numérico são recusados no servidor com o campo", async () => {
  const service = freshService();
  const a = actor();
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ removal_called_time: "25:00" }))), isInvalid("invalid_time", "removalCalledTime"));
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ removal_arrival_time: "9h40" }))), isInvalid("invalid_time", "removalArrivalTime"));
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ removal_distance_km: "-3" }))), isInvalid("invalid_distance", "removalDistanceKm"));
  await assert.rejects(() => service.create(a, withVehicleType(a, minimumEntry({ removal_distance_km: "dez" }))), isInvalid("invalid_distance", "removalDistanceKm"));
  assert.equal((await service.list(a, {})).total, 0, "nada é gravado na entrada recusada");
});

test("B-LEG-M12-12b: a lista nomeia setor e UOP e filtra por setor e por UOP, dentro da organização", async () => {
  freshService();
  const a = actor();
  const b = actor();
  const yardId = randomUUID();
  const setorA = await seedBranch(a.tenantId, "SETOR", "Setor A");
  const setorB = await seedBranch(a.tenantId, "FILIAL", "Filial B");
  const uopA = await seedBranch(a.tenantId, "UOP", "UOP A", { yardId });
  const service = scopedService([{ scope_type: "ORGANIZATION", resource_id: null }]);

  const noA = await service.create(a, withVehicleType(a, minimumEntry({ yard_id: yardId, branch_id: setorA, uop_id: uopA })));
  // Outro pátio, sem UOP: o pátio de `noA` tem uma UOP só e o servidor a herdaria.
  const noB = await service.create(a, withVehicleType(a, minimumEntry({ yard_id: randomUUID(), branch_id: setorB, vehicle_plate: "XYZ9K87" })));

  const porSetor = await service.list(a, { branch_id: setorA });
  assert.deepEqual(porSetor.items.map((item) => item.id), [noA.id]);
  assert.equal(porSetor.items[0]?.branchName, "Setor A");
  assert.equal(porSetor.items[0]?.uopName, "UOP A");
  assert.deepEqual((await service.list(a, { branchId: setorB })).items.map((item) => item.id), [noB.id]);
  assert.deepEqual((await service.list(a, { uop_id: uopA })).items.map((item) => item.id), [noA.id]);
  assert.equal((await service.list(a, { branch_id: randomUUID() })).total, 0);
  assert.equal((await service.list(b, { branch_id: setorA })).total, 0, "o filtro não atravessa organização");
  await assert.rejects(() => service.list(a, { branch_id: "nao-e-uuid" }), isInvalid("invalid_uuid", "branchId"));
});

test("B-LEG-M12-12b: as listas do modal trazem só os setores do recorte e só as UOPs ativas do pátio, com os padrões do servidor", async () => {
  freshService();
  const a = actor();
  const b = actor();
  const yardId = randomUUID();
  const outroPatio = randomUUID();
  const setorMeu = await seedBranch(a.tenantId, "SETOR", "Setor Meu");
  const filialMinha = await seedBranch(a.tenantId, "FILIAL", "Filial Minha");
  const setorAlheio = await seedBranch(a.tenantId, "SETOR", "Setor Fora do Recorte");
  await seedBranch(a.tenantId, "SETOR", "Setor Inativo", { status: "inactive" });
  await seedBranch(b.tenantId, "SETOR", "Setor de Outra Organização");
  const uop1 = await seedUnit(a.tenantId, "UOP 01", yardId);
  await seedUnit(a.tenantId, "UOP Inativa", yardId, false);
  await seedUnit(a.tenantId, "UOP de Outro Pátio", outroPatio);
  await seedUnit(b.tenantId, "UOP de Outra Organização", yardId);
  getMemoryBranchRepositoryForTests().registerYardForTests(a.tenantId, yardId, setorMeu);

  // As duas filiais concedidas ficam visíveis e a filial do pátio é o padrão.
  const recortado = scopedService([
    { scope_type: "BRANCH", branch_id: setorMeu },
    { scope_type: "BRANCH", branch_id: filialMinha },
    { scope_type: "YARD", yard_id: yardId },
  ]);
  const opcoes = await recortado.listBranchOptions(a, { yard_id: yardId });
  assert.deepEqual(opcoes.sectors.map((sector) => sector.name), ["Filial Minha", "Setor Meu"]);
  assert.deepEqual(opcoes.uops.map((uop) => uop.id), [uop1], "só UOP ativa do pátio escolhido, da organização");
  assert.equal(opcoes.defaultUopId, uop1, "pátio com uma UOP só: ela vem preenchida");
  assert.equal(opcoes.defaultBranchId, setorMeu, "o padrão é o setor que o servidor herdaria (filial do pátio)");
  await assert.rejects(
    () => recortado.create(a, withVehicleType(a, minimumEntry({ yard_id: yardId, branch_id: setorAlheio }))),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
    "o que a lista não oferece, o servidor também não aceita",
  );

  // Organização inteira: todas as filiais e setores ativos da organização, nunca UOP, inativo ou alheio.
  const amplo = scopedService([{ scope_type: "ORGANIZATION", resource_id: null }]);
  const todas = await amplo.listBranchOptions(a, {});
  assert.deepEqual(todas.sectors.map((sector) => sector.name), ["Filial Minha", "Setor Fora do Recorte", "Setor Meu"]);
  assert.deepEqual(todas.sectors.map((sector) => sector.id), [filialMinha, setorAlheio, setorMeu]);
  assert.deepEqual(todas.uops, [], "sem pátio, nenhuma UOP");
  assert.equal(todas.defaultBranchId, undefined, "mais de um setor e nenhum pátio: nada vem escolhido");
  assert.equal(todas.defaultUopId, undefined);
  const todasNoPatio = await amplo.listBranchOptions(a, { yard_id: yardId });
  assert.deepEqual(todasNoPatio.sectors, todas.sectors);
  assert.equal(todasNoPatio.defaultBranchId, setorMeu);
  assert.deepEqual(todasNoPatio.uops.map((uop) => uop.id), [uop1]);
  assert.equal(todasNoPatio.defaultUopId, uop1);

  // Um setor só no recorte: ele vem escolhido.
  const umSo = scopedService([{ scope_type: "BRANCH", branch_id: filialMinha }]);
  const opcoesPorFilial = await umSo.listBranchOptions(a, {});
  assert.deepEqual(opcoesPorFilial.sectors.map((sector) => sector.id), [filialMinha]);
  assert.equal(opcoesPorFilial.defaultBranchId, filialMinha);
  assert.deepEqual(opcoesPorFilial.uops, []);
  assert.equal(opcoesPorFilial.defaultUopId, undefined);
});

test("B-LEG-M12-12b: o pátio concedido dá leitura da sua filial com ou sem pátio selecionado", async () => {
  freshService();
  const a = actor();
  const yardId = randomUUID();
  const filialDoPatio = await seedBranch(a.tenantId, "FILIAL", "Filial do Pátio");
  const outroSetor = await seedBranch(a.tenantId, "SETOR", "Outro Setor");
  await seedBranch(a.tenantId, "FILIAL", "Filial Fora do Recorte");
  const uopId = await seedUnit(a.tenantId, "UOP do Pátio", yardId);
  getMemoryBranchRepositoryForTests().registerYardForTests(a.tenantId, yardId, filialDoPatio);
  const porPatio = scopedService([{ scope_type: "YARD", yard_id: yardId }]);

  const semPatio = await porPatio.listBranchOptions(a, {});
  assert.deepEqual(semPatio.sectors.map(({ id }) => id), [filialDoPatio]);
  assert.equal(semPatio.defaultBranchId, filialDoPatio);
  assert.deepEqual(semPatio.uops, []);
  assert.equal(semPatio.defaultUopId, undefined);

  const comPatio = await porPatio.listBranchOptions(a, { yardId });
  assert.equal(comPatio.yardId, yardId);
  assert.deepEqual(comPatio.sectors.map(({ id }) => id), [filialDoPatio]);
  assert.equal(comPatio.defaultBranchId, filialDoPatio);
  assert.deepEqual(comPatio.uops.map(({ id }) => id), [uopId]);
  assert.equal(comPatio.defaultUopId, uopId);

  const misto = scopedService([
    { scope_type: "BRANCH", branch_id: outroSetor },
    { scope_type: "YARD", yard_id: yardId },
  ]);
  const opcoesMistas = await misto.listBranchOptions(a, { yard_id: yardId });
  assert.deepEqual(opcoesMistas.sectors.map(({ id }) => id), [filialDoPatio, outroSetor]);
  assert.equal(opcoesMistas.defaultBranchId, outroSetor);
  assert.deepEqual(opcoesMistas.uops.map(({ id }) => id), [uopId]);

  const maisUmSetor = await seedBranch(a.tenantId, "SETOR", "Terceiro Setor");
  const mistoComDuasFiliais = scopedService([
    { scope_type: "BRANCH", branch_id: outroSetor },
    { scope_type: "BRANCH", branch_id: maisUmSetor },
    { scope_type: "YARD", yard_id: yardId },
  ]);
  const semPreenchimento = await mistoComDuasFiliais.listBranchOptions(a, { yard_id: yardId });
  assert.deepEqual(semPreenchimento.sectors.map(({ id }) => id), [filialDoPatio, outroSetor, maisUmSetor]);
  assert.equal(semPreenchimento.defaultBranchId, undefined, "o modal envia o setor preenchido como valor explícito");
});

test("B-LEG-M12-12b: alcance de filial vazio não lista setores ou sugere um setor", async () => {
  freshService();
  const a = actor();
  const yardId = randomUUID();
  await seedBranch(a.tenantId, "SETOR", "Setor da Organização");
  const uopId = await seedUnit(a.tenantId, "UOP do Pátio", yardId);
  getMemoryBranchRepositoryForTests().registerYardForTests(a.tenantId, yardId);

  const semConcessao = await scopedService([]).listBranchOptions(a, {});
  assert.deepEqual(semConcessao.sectors, []);
  assert.equal(semConcessao.defaultBranchId, undefined);
  assert.deepEqual(semConcessao.uops, []);
  assert.equal(semConcessao.defaultUopId, undefined);

  const porPatio = scopedService([{ scope_type: "YARD", yard_id: yardId }]);
  const comPatio = await porPatio.listBranchOptions(a, { yard_id: yardId });
  assert.deepEqual(comPatio.sectors, []);
  assert.equal(comPatio.defaultBranchId, undefined);
  assert.deepEqual(comPatio.uops.map(({ id }) => id), [uopId]);
  assert.equal(comPatio.defaultUopId, uopId);
});

test("B-LEG-M12-12b: as listas do modal não abrem pátio fora do recorte", async () => {
  freshService();
  const a = actor();
  const meuPatio = randomUUID();
  const patioAlheio = randomUUID();
  const setor = await seedBranch(a.tenantId, "SETOR", "Setor");
  const outroSetor = await seedBranch(a.tenantId, "SETOR", "Outro Setor");
  await seedUnit(a.tenantId, "UOP Alheia", patioAlheio);
  getMemoryBranchRepositoryForTests().registerYardForTests(a.tenantId, meuPatio, setor);
  getMemoryBranchRepositoryForTests().registerYardForTests(a.tenantId, patioAlheio, outroSetor);

  const porPatio = scopedService([{ scope_type: "YARD", yard_id: meuPatio }]);
  await assert.rejects(
    () => porPatio.listBranchOptions(a, { yard_id: patioAlheio }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
  );
  const porFilial = scopedService([{ scope_type: "BRANCH", branch_id: setor }]);
  assert.equal((await porFilial.listBranchOptions(a, { yard_id: meuPatio })).yardId, meuPatio, "pátio da filial concedida abre");
  await assert.rejects(
    () => porFilial.listBranchOptions(a, { yard_id: patioAlheio }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
  );
});

test("B-LEG-M12-12b: HTTP — o modal e a lista leem as opções com impound:read, quem não lê processos recebe 403, e o processo volta com os campos novos", async () => {
  resetImpoundRuntimeForTests();
  resetBranchRuntimeForTests();
  const { app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}/api/v1`;
    const tenantId = randomUUID();
    const headers = (role: string) => ({
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": randomUUID(),
      "x-role": role,
    });
    const yardId = randomUUID();
    const setor = await seedBranch(tenantId, "SETOR", "Setor Sul");
    const uop = await seedUnit(tenantId, "UOP 02", yardId);

    const listas = await fetch(`${base}/impound-processes/branch-options?yard_id=${yardId}`, { headers: headers("manager") });
    assert.equal(listas.status, 200);
    const corpo = (await listas.json()) as { data: { sectors: { id: string; name: string }[]; uops: { id: string; name: string }[]; defaultUopId: string | null } };
    assert.deepEqual(corpo.data.sectors.map((sector) => sector.id), [setor]);
    assert.deepEqual(corpo.data.uops, [{ id: uop, name: "UOP 02" }], "a opção não carrega endereço, documento nem contato");
    assert.equal(corpo.data.defaultUopId, uop);

    const consulta = await fetch(`${base}/impound-processes/branch-options`, { headers: headers("inventory") });
    assert.equal(consulta.status, 403, "quem não lê processos não lê as listas");

    const criado = await fetch(`${base}/impound-processes`, {
      method: "POST",
      headers: headers("manager"),
      body: JSON.stringify(minimumEntry({ vehicle_type_id: memoryVehicleTypeId(tenantId), yard_id: yardId, branch_id: setor, seal_number: "LAC-9", removal_distance_km: 12 })),
    });
    assert.equal(criado.status, 201);
    const dto = (await criado.json()) as { data: { id: string; sealNumber: string; removalDistanceKm: string; branchName: string; uopName: string } };
    assert.equal(dto.data.sealNumber, "LAC-9");
    assert.equal(dto.data.removalDistanceKm, "12");
    assert.equal(dto.data.branchName, "Setor Sul");
    assert.equal(dto.data.uopName, "UOP 02", "UOP única do pátio herdada e nomeada");

    const lista = await fetch(`${base}/impound-processes?branch_id=${setor}`, { headers: headers("manager") });
    const itens = (await lista.json()) as { items: { id: string; branchName: string; uopName: string }[] };
    assert.deepEqual(itens.items.map((item) => [item.id, item.branchName, item.uopName]), [[dto.data.id, "Setor Sul", "UOP 02"]]);

    const semHora = await fetch(`${base}/impound-processes`, {
      method: "POST",
      headers: headers("manager"),
      body: JSON.stringify(minimumEntry({ vehicle_type_id: memoryVehicleTypeId(tenantId), yard_id: yardId, removal_called_time: "99:99" })),
    });
    assert.equal(semHora.status, 400);
    const erro = (await semHora.json()) as { error: { reason: string; field: string } };
    assert.deepEqual([erro.error.reason, erro.error.field], ["invalid_time", "removalCalledTime"]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
