import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { toImpoundProcessListDto } from "../src/modules/impound/impound.dto.js";
import { ImpoundError, type ImpoundActorContext, type ImpoundProcess } from "../src/modules/impound/impound.types.js";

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
  repo.seedProcessForTests(bareProcess(a.tenantId, { enteredAt: new Date("2026-01-16T00:00:00Z"), vehiclePlate: "IN1600" }));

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
    () => service.list(a, { queue: "other_destinations" }),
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

// ── contrato do DTO da lista (colunas do velho presentes; preparadas = null) ──────────────────────────────
test("dto: lista expõe as colunas entregues; lacre e docto ficam null preparados (deferidos)", async () => {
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
  // Colunas preparadas: dado nasce aditivamente nos blocos 01/03/04 — null até lá.
  assert.equal(item.seal, null);
  assert.equal(item.removalDocumentNumber, null);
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
