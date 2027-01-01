import { canReadNonDebtMoney } from "../src/modules/core-saas/permissions/money-visibility.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundController } from "../src/modules/impound/impound.controller.js";
import { toImpoundProcessListDto } from "../src/modules/impound/impound.dto.js";
import { ImpoundError, type ImpoundActorContext, type ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { maskName } from "../src/modules/parties/party.dto.js";

function actor(tenantId = randomUUID()): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read"],
  };
}

function setup() {
  resetImpoundRuntimeForTests();
  return createMemoryImpoundService();
}

function bareProcess(tenantId: string, overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal",
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

// ── B-LEG-M01-02 aceite (001): fila "em pátio" mostra o estoque inteiro, não a janela de 100 ─────────────
test("lista: fila em pátio total do servidor = 180, paginada (aceite 001)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  for (let i = 0; i < 180; i += 1) {
    repo.seedProcessForTests(bareProcess(a.tenantId, { status: "ACTIVE_CUSTODY", vehiclePlate: `PAD${String(i).padStart(4, "0")}` }));
  }
  // Conserto do achado 1: a fila de liberados tem janela padrão de 3 meses na DATA DE SAÍDA — cada liberado
  // semeado recebe uma saída recente para continuar contável no total do servidor.
  const recentRelease = new Date();
  for (let i = 0; i < 5000; i += 1) {
    const process = bareProcess(a.tenantId, { status: "RELEASED", vehiclePlate: `LIB${String(i).padStart(4, "0")}` });
    repo.seedProcessForTests(process);
    repo.seedReleaseForTests(process.id, recentRelease);
  }

  const page = await service.list(a, { queue: "in_yard" });
  assert.equal(page.total, 180);
  assert.equal(page.items.length, 20); // limit default
  assert.equal(page.items[0].status, "ACTIVE_CUSTODY");

  const last = await service.list(a, { queue: "in_yard", limit: 20, offset: 160 });
  assert.equal(last.total, 180);
  assert.equal(last.items.length, 20);

  const beyond = await service.list(a, { queue: "in_yard", limit: 20, offset: 180 });
  assert.equal(beyond.total, 180);
  assert.equal(beyond.items.length, 0);

  const released = await service.list(a, { queue: "released" });
  assert.equal(released.total, 5000);
});

// ── fila "em pátio" = custódia + recepção + bloqueio + leilão (conjunto de estados do velho) ──────────────
test("lista: conjunto em pátio inclui recepção, bloqueio e leilão; exclui liberados", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();
  for (const status of ["ACTIVE_CUSTODY", "RECEPTION", "JUDICIAL_HOLD", "AUCTION_ELIGIBLE", "LOTTED"] as const) {
    repo.seedProcessForTests(bareProcess(a.tenantId, { status }));
  }
  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "RELEASED" }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "RELEASED_FOR_REPAIR" }));

  const list = await service.list(a, { queue: "in_yard" });
  assert.equal(list.total, 5);
  assert.ok(list.items.every((p) => p.status !== "RELEASED" && p.status !== "RELEASED_FOR_REPAIR"));
});

// ── aceite (007): busca por modelo no servidor acha todos, não só os 100 recentes ─────────────────────────
test("lista: busca por modelo acha todos os veículos do modelo (servidor, não janela)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  const older = new Date("2020-01-01T00:00:00Z");
  for (let i = 0; i < 120; i += 1) {
    repo.seedProcessForTests(bareProcess(a.tenantId, { vehicleBrand: "Fiat", vehicleModel: "Celta", createdAt: new Date(Date.now() - i * 1000) }));
  }
  for (let i = 0; i < 3; i += 1) {
    repo.seedProcessForTests(bareProcess(a.tenantId, { vehicleModel: "Uno", createdAt: older }));
  }

  const result = await service.list(a, { search: "uno", limit: 2 });
  assert.equal(result.total, 3); // total do servidor, independente do limit
  assert.equal(result.items.length, 2);
  assert.ok(result.items.every((p) => p.vehicleModel === "Uno"));
});

// ── aceite (008): busca por chassi/RENAVAM acha liberado antigo (servidor) ────────────────────────────────
test("lista: busca por chassi e renavam acha processo liberado (servidor)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  for (let i = 0; i < 50; i += 1) {
    repo.seedProcessForTests(bareProcess(a.tenantId, { status: "RELEASED", vehiclePlate: `OLD${String(i).padStart(3, "0")}` }));
  }
  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "RELEASED", vehicleChassis: "9BWZZZ377VT004251" }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "RELEASED", vehicleRenavam: "00112233445" }));

  const byChassis = await service.list(a, { search: "9bwzzz377" });
  assert.equal(byChassis.total, 1);
  assert.equal(byChassis.items[0].vehicleChassis, "9BWZZZ377VT004251");

  const byRenavam = await service.list(a, { search: "00112233445" });
  assert.equal(byRenavam.total, 1);
  assert.equal(byRenavam.items[0].vehicleRenavam, "00112233445");
});

// ── aceite (009, parte de entrada): período inclusivo (fim do dia incluso) ────────────────────────────────
test("lista: filtro de período por entrada inclui o fim do dia (periodEnd incluso)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  repo.seedProcessForTests(bareProcess(a.tenantId, { enteredAt: new Date("2026-01-10T12:00:00Z"), vehiclePlate: "IN1000" }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { enteredAt: new Date("2026-01-15T23:00:00Z"), vehiclePlate: "IN1500" }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { enteredAt: new Date("2026-01-16T03:00:00Z"), vehiclePlate: "IN1600" }));

  const result = await service.list(a, { period_start: "2026-01-01", period_end: "2026-01-15" });
  assert.equal(result.total, 2);
  const plates = result.items.map((p) => p.vehiclePlate).sort();
  assert.deepEqual(plates, ["IN1000", "IN1500"]);
});

// ── filtro por autoridade solicitante ─────────────────────────────────────────────────────────────────────
test("lista: filtro por autoridade (servidor, case-insensitive)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  repo.seedProcessForTests(bareProcess(a.tenantId, { originAuthority: "Autoridade de Trânsito A", vehiclePlate: "AUT0001" }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { originAuthority: "Autoridade de Trânsito B", vehiclePlate: "AUT0002" }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { originAuthority: "Autoridade de Trânsito A", vehiclePlate: "AUT0003" }));

  const result = await service.list(a, { authority: "trânsito a" });
  assert.equal(result.total, 2);
});

// ── isolamento por tenant na busca ─────────────────────────────────────────────────────────────────────────
test("lista: busca de servidor não vaza dado de outra organização", async () => {
  const service = setup();
  const a = actor();
  const b = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  repo.seedProcessForTests(bareProcess(a.tenantId, { vehicleChassis: "SECRETCHASSIS" }));
  const cross = await service.list(b, { search: "secretchassis" });
  assert.equal(cross.total, 0);
});

// ── busca por placa normalizada (Mercosul com/sem hífen) — achado 4 do verificador ────────────────────────
test("lista: busca por placa normaliza hífen (ZZZ-9Z99 acha ZZZ9Z99 gravada)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  repo.seedProcessForTests(bareProcess(a.tenantId, { vehiclePlate: "ZZZ9Z99" }));

  const withHyphen = await service.list(a, { search: "ZZZ-9Z99" });
  assert.equal(withHyphen.total, 1);
  assert.equal(withHyphen.items[0].vehiclePlate, "ZZZ9Z99");
});

// ── busca global também casa autoridade solicitante — achado 5 do verificador (regressão da tela) ─────────
test("lista: busca global casa autoridade solicitante (placa OU autoridade)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  repo.seedProcessForTests(bareProcess(a.tenantId, { originAuthority: "Autoridade de Trânsito Municipal", vehiclePlate: "XXX0001" }));

  const byAuthority = await service.list(a, { search: "municipal" });
  assert.equal(byAuthority.total, 1);
});

// ── validadores ────────────────────────────────────────────────────────────────────────────────────────────
test("validadores: fila e período inválidos rejeitam; período default é entry", async () => {
  const service = setup();
  const a = actor();

  await assert.rejects(
    () => service.list(a, { queue: "fila_inexistente" }),
    (e: unknown) => e instanceof ImpoundError && e.statusCode === 400 && e.reason === "invalid_queue",
  );
  await assert.rejects(
    () => service.list(a, { period_field: "someday", period_start: "2026-01-01" }),
    (e: unknown) => e instanceof ImpoundError && e.statusCode === 400 && e.reason === "invalid_period_field",
  );
  await assert.rejects(
    () => service.list(a, { period_start: "not-a-date" }),
    (e: unknown) => e instanceof ImpoundError && e.statusCode === 400 && e.reason === "invalid_date",
  );
});

// ── contrato do DTO da lista (colunas do velho presentes; Lacre/docto movidos a blocos posteriores) ─────────
test("dto: lista expõe documento de remoção no bloco de destino e mantém Lacre fora (E-M01-02)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  repo.seedProcessForTests(
    bareProcess(a.tenantId, {
      vehiclePlate: "ABC1D23",
      vehicleChassis: "9BWZZZ377VT004251",
      vehicleBrand: "Volkswagen",
      vehicleModel: "Gol",
      vehicleColor: "Prata",
      removalDocumentNumber: "REM-0042",
      enteredAt: new Date("2026-01-10T12:00:00Z"),
    }),
  );

  const result = await service.list(a, {});
  const dto = toImpoundProcessListDto(result);
  const item = dto.items[0];
  assert.equal(item.vehiclePlate, "ABC1D23");
  assert.equal(item.vehicleChassis, "9BWZZZ377VT004251");
  assert.equal(item.vehicleBrand, "Volkswagen");
  assert.equal(item.vehicleModel, "Gol");
  assert.equal(item.vehicleColor, "Prata");
  assert.equal(item.statusLabel, "Custódia ativa");
  assert.equal(item.enteredAt, "2026-01-10T12:00:00.000Z");
  assert.equal(item.removalDocumentNumber, "REM-0042");
  // Lacre continua no B-LEG-M01-04.
  assert.equal("seal" in item, false);
});

test("controller da lista mascara proprietário sem parties:read_personal e libera o nome somente com a permissão", async () => {
  const service = setup();
  const baseActor = actor();
  const ownerName = "Pessoa Proprietaria Sintetica";
  const repo = getMemoryImpoundRepositoryForTests();
  repo.seedProcessForTests(bareProcess(baseActor.tenantId, { ownerName }));
  const page = await service.list(baseActor, {});
  const controller = new ImpoundController(async () => ({ list: async () => page }) as never);

  async function listWith(permissions: readonly string[]) {
    const request = {
      query: {},
      tenantContext: { ...baseActor, permissions },
      method: "GET",
      path: "/api/v1/impound-processes",
    } as unknown as Request;
    const response = await controller.list(request);
    return response.body as { items: Array<{ ownerDisplayName?: string | null }> };
  }

  const masked = await listWith(["impound:read"]);
  assert.equal(masked.items[0]?.ownerDisplayName, maskName(ownerName));
  assert.doesNotMatch(JSON.stringify(masked), new RegExp(ownerName));

  const allowed = await listWith(["impound:read", "parties:read_personal"]);
  assert.equal(allowed.items[0]?.ownerDisplayName, ownerName);

  const failClosed = toImpoundProcessListDto(page) as { items: Array<{ ownerDisplayName?: string | null }> };
  assert.equal(failClosed.items[0]?.ownerDisplayName, maskName(ownerName), "opção ausente mascara por padrão");
});

test("G-2: dossiê só serializa o valor declarado para quem tem charging:read", async () => {
  const service = setup();
  const baseActor = actor();
  const process = bareProcess(baseActor.tenantId);
  getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  const detail = await service.getDetail(baseActor, process.id);
  const declaredVehicleValue = "54321.00";
  const detailWithDeclaredValue = {
    ...detail,
    operationalProfile: {
      id: randomUUID(),
      tenantId: baseActor.tenantId,
      processId: process.id,
      removalKm: "18.400",
      removalPlatformType: "Plataforma leve",
      declaredVehicleValue,
      createdAt: new Date("2026-12-22T12:00:00.000Z"),
      updatedAt: new Date("2026-12-22T12:00:00.000Z"),
    },
  };
  const controller = new ImpoundController(async () => ({ getDetail: async () => detailWithDeclaredValue }) as never);

  async function getWith(permissions: readonly string[]) {
    const request = {
      params: { processId: process.id },
      tenantContext: { ...baseActor, permissions },
      method: "GET",
      path: `/api/v1/impound-processes/${process.id}`,
    } as unknown as Request;
    return (await controller.get(request)).data.operationalProfile;
  }

  const operatorProfile = await getWith(["impound:read"]);
  assert.equal("declaredVehicleValue" in (operatorProfile ?? {}), false, "sem charging:read o campo nem sai no JSON");

  assert.equal(canReadNonDebtMoney(["impound:read"]), false, "decisão única: sem charging:read não lê");
  assert.equal(canReadNonDebtMoney(["impound:read", "charging:read"]), false, "só ver débito não abre o valor declarado");
  for (const key of ["charging:create", "audit:read"]) {
    assert.equal(canReadNonDebtMoney(["charging:read", key]), true, key);
    assert.equal(canReadNonDebtMoney([key]), false, `${key} sozinha não basta`);
  }
  // D-DONO-0101: receber no balcão não abre o valor declarado; quem também conduz o processo continua vendo.
  assert.equal(canReadNonDebtMoney(["charging:read", "charging:settle"]), false, "só receber no balcão não basta");
  assert.equal(canReadNonDebtMoney(["charging:read", "charging:settle", "impound:transition"]), true, "recebe e conduz o processo");
  const cashierProfile = await getWith(["impound:read", "charging:read", "charging:settle"]);
  assert.equal("declaredVehicleValue" in (cashierProfile ?? {}), false, "quem só recebe no balcão não recebe o campo");
  const debtOnlyProfile = await getWith(["impound:read", "charging:read"]);
  assert.equal("declaredVehicleValue" in (debtOnlyProfile ?? {}), false, "quem só vê débito não recebe o campo");
  const financeProfile = await getWith(["impound:read", "charging:read", "charging:settle", "impound:transition"]);
  assert.equal(financeProfile?.declaredVehicleValue, declaredVehicleValue, "a permissão preserva o valor verdadeiro");
});

// ── achado 2 (conferência): combinar fila + situação aplica os DOIS filtros (E lógico) ─────────────────────
test("lista: combinar fila e situação aplica os dois filtros (E, não precedência da fila)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "ACTIVE_CUSTODY", vehiclePlate: "ABC1A01" }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "JUDICIAL_HOLD", vehiclePlate: "ABC1B02" }));

  const list = await service.list(a, { queue: "in_yard", status: "JUDICIAL_HOLD" });
  assert.equal(list.total, 1, "fila + situação combinam por E: só o JUDICIAL_HOLD");
  assert.equal(list.items[0].status, "JUDICIAL_HOLD");
});

// ── achado 1 (conferência): filtro de período usa SAÍDA nas filas de saída ────────────────────────────────
test("lista: período de saída filtra pela data de saída, não pela entrada (aceite 009)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  const oldExit = bareProcess(a.tenantId, { status: "RELEASED", enteredAt: new Date("2020-01-01T00:00:00Z"), vehiclePlate: "OLD0001" });
  repo.seedProcessForTests(oldExit);
  repo.seedReleaseForTests(oldExit.id, new Date("2020-02-01T00:00:00Z"));

  const inRange = bareProcess(a.tenantId, { status: "RELEASED", enteredAt: new Date("2020-01-01T00:00:00Z"), vehiclePlate: "NEW0001" });
  repo.seedProcessForTests(inRange);
  repo.seedReleaseForTests(inRange.id, new Date("2026-01-15T12:00:00Z"));

  const result = await service.list(a, { queue: "released", period_start: "2026-01-01", period_end: "2026-01-31" });
  assert.equal(result.total, 1, "só o liberado cuja SAÍDA cai em janeiro/2026");
  assert.equal(result.items[0].vehiclePlate, "NEW0001");
});

// ── achado 1 (conferência): fila de liberados aplica janela padrão de 3 meses na saída ────────────────────
test("lista: fila de liberados aplica janela padrão de 3 meses na data de saída", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  const recent = bareProcess(a.tenantId, { status: "RELEASED", vehiclePlate: "REC0001" });
  repo.seedProcessForTests(recent);
  repo.seedReleaseForTests(recent.id, new Date());

  const old = bareProcess(a.tenantId, { status: "RELEASED", vehiclePlate: "OLD0001" });
  repo.seedProcessForTests(old);
  repo.seedReleaseForTests(old.id, new Date("2020-01-01T00:00:00Z"));

  const result = await service.list(a, { queue: "released" });
  assert.equal(result.total, 1, "sem período, liberados = saída nos últimos 3 meses");
  assert.equal(result.items[0].vehiclePlate, "REC0001");
});

// ── achado N1 (conferência): período pelo DIA DE NEGÓCIO de São Paulo, nunca UTC ──────────────────────────
test("lista: saída 15/01 22:30 SP cai DENTRO do período 01 a 15 (fim do dia incluso)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  const exit = bareProcess(a.tenantId, { status: "RELEASED", vehiclePlate: "TZ1501" });
  repo.seedProcessForTests(exit);
  repo.seedReleaseForTests(exit.id, new Date("2026-01-16T01:30:00Z")); // 15/01 22:30 em São Paulo

  const result = await service.list(a, { queue: "released", period_start: "2026-01-01", period_end: "2026-01-15" });
  assert.equal(result.total, 1, "saída às 22:30 de 15/01 SP é dia 15 de negócio (não 16 UTC)");
});

test("lista: saída 31/12 22:00 SP cai FORA do período 01 a 15 de janeiro", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  const exit = bareProcess(a.tenantId, { status: "RELEASED", vehiclePlate: "TZ3112" });
  repo.seedProcessForTests(exit);
  repo.seedReleaseForTests(exit.id, new Date("2026-01-01T01:00:00Z")); // 31/12 22:00 em São Paulo

  const result = await service.list(a, { queue: "released", period_start: "2026-01-01", period_end: "2026-01-15" });
  assert.equal(result.total, 0, "saída às 22:00 de 31/12 SP é 31/12 de negócio (não 01/01 UTC)");
});

// ── achado N2 (conferência): ordenação por coluna no servidor, não só na página carregada ─────────────────
test("lista: ordenação por coluna no servidor (fabricante asc, página 2)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  // 25 processos: 20 "Zeta" (alfabeticamente depois) + 5 "Alfa" (antes). Sem sort no servidor, a página
  // depende da ordem de criação (desc); com sort_by=vehicle_brand asc, as primeiras 20 são Alfa e Zeta fica fora.
  for (let i = 0; i < 20; i += 1) {
    repo.seedProcessForTests(bareProcess(a.tenantId, { vehicleBrand: "Zeta", vehiclePlate: `ZZ${String(i).padStart(3, "0")}` }));
  }
  for (let i = 0; i < 5; i += 1) {
    repo.seedProcessForTests(bareProcess(a.tenantId, { vehicleBrand: "Alfa", vehiclePlate: `AA${String(i).padStart(3, "0")}` }));
  }

  const page = await service.list(a, { sort_by: "vehicle_brand", sort_dir: "asc", limit: 20, offset: 0 });
  assert.equal(page.total, 25);
  assert.equal(page.items.length, 20);
  assert.deepEqual(page.items.slice(0, 5).map((p) => p.vehicleBrand), ["Alfa", "Alfa", "Alfa", "Alfa", "Alfa"], "as 5 Alfa vêm antes");

  const page2 = await service.list(a, { sort_by: "vehicle_brand", sort_dir: "asc", limit: 20, offset: 20 });
  assert.equal(page2.items.length, 5);
  assert.ok(page2.items.every((p) => p.vehicleBrand === "Zeta"));
});

// ── VOLTA cl-14 (triagem): ordenação no servidor também na direção desc e com vazios no fim ────────────────
test("lista: ordenação de servidor desc deixa os vazios no fim e desempata por id", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();
  repo.seedProcessForTests(bareProcess(a.tenantId, { vehicleModel: "Bravo", vehiclePlate: "SRT0001" }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { vehiclePlate: "SRT0002" }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { vehicleModel: "Uno", vehiclePlate: "SRT0003" }));

  const desc = await service.list(a, { sort_by: "vehicle_model", sort_dir: "desc" });
  assert.deepEqual(desc.items.map((p) => p.vehicleModel ?? null), ["Uno", "Bravo", null]);
  const asc = await service.list(a, { sort_by: "vehicle_model", sort_dir: "asc" });
  assert.deepEqual(asc.items.map((p) => p.vehicleModel ?? null), ["Bravo", "Uno", null]);
});

test("validadores: ordenação fora da allowlist e direção inválida rejeitam (400)", async () => {
  const service = setup();
  const a = actor();
  await assert.rejects(
    () => service.list(a, { sort_by: "tenant_id" }),
    (e: unknown) => e instanceof ImpoundError && e.statusCode === 400 && e.reason === "invalid_sort_by",
  );
  await assert.rejects(
    () => service.list(a, { sort_by: "vehicle_model", sort_dir: "sideways" }),
    (e: unknown) => e instanceof ImpoundError && e.statusCode === 400 && e.reason === "invalid_sort_dir",
  );
});

// ── aceite 009 (tipo): B-LEG-M01-03 liga o cadastro editável ao processo e filtra no servidor ───────────────
test("lista: filtro de tipo de veículo aceita aliases e nunca devolve processo de outro tipo (aceite 009)", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();
  const motorcycleTypeId = randomUUID();
  const carTypeId = randomUUID();
  const motorcycle = bareProcess(a.tenantId, { vehiclePlate: "MTO0001", vehicleTypeId: motorcycleTypeId });
  repo.seedProcessForTests(motorcycle);
  repo.seedProcessForTests(bareProcess(a.tenantId, { vehiclePlate: "CAR0001", vehicleTypeId: carTypeId }));

  for (const query of [{ type: motorcycleTypeId }, { vehicle_type: motorcycleTypeId }, { vehicleType: motorcycleTypeId }]) {
    const result = await service.list(a, query);
    assert.deepEqual(result.items.map((item) => item.id), [motorcycle.id]);
  }
});

// ── aceite 045 ("Ent."): passagens da mesma identidade de veículo na organização ────────────────────────────
test("lista: veículo com 3 passagens anteriores mostra 4 entradas na linha (aceite 045)", async () => {
  const service = setup();
  const a = actor();
  const other = actor();
  const repo = getMemoryImpoundRepositoryForTests();
  const identityId = randomUUID();
  for (let i = 0; i < 3; i += 1) {
    repo.seedProcessForTests(bareProcess(a.tenantId, { status: "RELEASED", vehiclePlate: "ENT1A23", identityId }));
  }
  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "ACTIVE_CUSTODY", vehiclePlate: "ENT1A23", identityId }));
  // A mesma identidade noutra organização não conta; outra identidade e processo sem identidade também não.
  repo.seedProcessForTests(bareProcess(other.tenantId, { status: "RELEASED", vehiclePlate: "ENT1A23", identityId }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "ACTIVE_CUSTODY", vehiclePlate: "OUT9Z99", identityId: randomUUID() }));
  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "ACTIVE_CUSTODY", vehiclePlate: "SID0001" }));

  const page = await service.list(a, { queue: "in_yard" });
  const dto = toImpoundProcessListDto(page);
  const byPlate = new Map(dto.items.map((item) => [item.vehiclePlate, item.entryCount]));
  assert.equal(byPlate.get("ENT1A23"), 4, "3 passagens anteriores + a atual");
  assert.equal(byPlate.get("OUT9Z99"), 1);
  assert.equal(byPlate.get("SID0001"), 1, "sem identidade resolvida a passagem é só a própria");
  assert.ok(dto.items.every((item) => !("identityId" in item)), "§allowlist: a identidade nunca sai no DTO");
});

// ── coluna "Saída": data da última liberação consumada ───────────────────────────────────────────────────
test("dto: coluna Saída traz a data de saída do liberado e null para quem está em pátio", async () => {
  const service = setup();
  const a = actor();
  const repo = getMemoryImpoundRepositoryForTests();
  const released = bareProcess(a.tenantId, { status: "RELEASED", vehiclePlate: "SAI0001" });
  repo.seedProcessForTests(released);
  repo.seedReleaseForTests(released.id, new Date("2026-02-10T15:00:00Z"));
  repo.seedProcessForTests(bareProcess(a.tenantId, { status: "ACTIVE_CUSTODY", vehiclePlate: "SAI0002" }));

  const dto = toImpoundProcessListDto(await service.list(a, { period_field: "entry" }));
  const byPlate = new Map(dto.items.map((item) => [item.vehiclePlate, item.releasedAt]));
  assert.equal(byPlate.get("SAI0001"), "2026-02-10T15:00:00.000Z");
  assert.equal(byPlate.get("SAI0002"), null);
});

// ── janela de 3 meses ancorada no dia de negócio de São Paulo ─────────────────────────────────────────────
test("janela de liberados: começa à meia-noite de SP do mesmo dia 3 meses atrás", async () => {
  const { releasedWindowStart } = await import("../src/modules/impound/impound.service.js");
  // 15/04 22:30 em SP (16/04 01:30Z) → o dia de negócio é 15/04 → janela desde 15/01 00:00 SP (03:00Z).
  assert.equal(releasedWindowStart(new Date("2026-04-16T01:30:00Z")).toISOString(), "2026-01-15T03:00:00.000Z");
  // 31/05 → 31/02 não existe → último dia de fevereiro.
  assert.equal(releasedWindowStart(new Date("2026-05-31T15:00:00Z")).toISOString(), "2026-02-28T03:00:00.000Z");
});

// ── B-LEG-M08-03b (A-14/T-12 memória): lacuna de pessoa filtra ANTES do total e da página ─────────────────────
test("lista: person_gap (sem proprietário / proprietário sem endereço) filtra antes do total e é tenant-scoped", async () => {
  const service = setup();
  const a = actor();
  const other = actor();
  const repo = getMemoryImpoundRepositoryForTests();

  const missingOwner = bareProcess(a.tenantId, { vehiclePlate: "GAP0001" });
  repo.seedProcessForTests(missingOwner);
  const ownerWithAddress = bareProcess(a.tenantId, { vehiclePlate: "GAP0002" });
  repo.seedProcessForTests(ownerWithAddress);
  repo.seedProcessPartyRoleForTests(ownerWithAddress.id, "party-with-address", "OWNER");
  repo.seedPartyContactForTests("party-with-address", { street: "Rua Sintética", isCurrent: true });
  const ownerMissingAddress = bareProcess(a.tenantId, { vehiclePlate: "GAP0003" });
  repo.seedProcessForTests(ownerMissingAddress);
  repo.seedProcessPartyRoleForTests(ownerMissingAddress.id, "party-without-address", "OWNER");
  const otherMissing = bareProcess(other.tenantId, { vehiclePlate: "GAP0004" });
  repo.seedProcessForTests(otherMissing);

  const missing = await service.list(a, { person_gap: "missing_owner" });
  assert.equal(missing.total, 1, "só o processo sem OWNER ativo; total de servidor");
  assert.deepEqual(missing.items.map((p) => p.id), [missingOwner.id]);

  const addressGap = await service.list(a, { person_gap: "owner_missing_address" });
  assert.equal(addressGap.total, 1, "só o OWNER sem endereço atual");
  assert.deepEqual(addressGap.items.map((p) => p.id), [ownerMissingAddress.id]);

  await assert.rejects(
    () => service.list(a, { person_gap: "invalid" as never }),
    (e: unknown) => e instanceof ImpoundError && e.statusCode === 422 && e.reason === "person_gap",
  );
});
