import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
  type ImpoundService,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { toImpoundProcessListDto } from "../src/modules/impound/impound.dto.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

const actor = (tenantId = randomUUID()): ImpoundActorContext => ({
  tenantId, userId: randomUUID(), roles: ["manager"],
  permissions: ["impound:read", "impound:create", "impound:update", "impound:transition"],
});

function body(seal?: string) {
  return {
    profile_id: randomUUID(), origin_authority: "Órgão", vehicle_plate: "ABC1D23",
    vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Azul", owner_name: "Proprietario Teste",
    removal_document_number: "REM-1", yard_id: randomUUID(),
    ...(seal ? { seal_number: seal } : {}),
  };
}

test("T-17: cadastro conserva lacre declarado; chegada confirma em STATUS_CHANGE seguido de SEAL", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const a = actor();
  const created = await service.create(a, withVehicleType(a, body("DECLARADO")));
  assert.equal(created.status, "IN_REMOVAL");
  assert.equal(created.sealNumber, "DECLARADO");
  assert.equal(created.enteredAt, undefined);
  assert.deepEqual((await service.listEvents(a, created.id)).map((event) => event.type), ["STATUS_CHANGE"]);

  const received = await service.transition(a, created.id, { to: "RECEPTION", sealNumber: "CONFIRMADO" });
  assert.equal(received.sealNumber, "CONFIRMADO");
  assert.ok(received.enteredAt);
  const events = await service.listEvents(a, created.id);
  assert.deepEqual(events.map((event) => event.type), ["STATUS_CHANGE", "STATUS_CHANGE", "SEAL"]);
  assert.deepEqual(events[2]?.payload, { sealNumber: "CONFIRMADO" });
  assert.equal((await service.verify(a, created.id)).valid, true);
});

test("T-17: chegada sem lacre conserva declaração e não cria SEAL", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const a = actor();
  const created = await service.create(a, withVehicleType(a, body("DECLARADO")));
  const received = await service.transition(a, created.id, { to: "RECEPTION" });
  assert.equal(received.sealNumber, "DECLARADO");
  assert.deepEqual((await service.listEvents(a, created.id)).map((event) => event.type), ["STATUS_CHANGE", "STATUS_CHANGE"]);
});

// O portão de permissão da chegada (impound:transition) mora na ROTA, como na main; o 403 de "só inspect" é
// provado por HTTP em impound-seal-db.test.ts (T-17 -db rota).
test("T-17: outra aresta recusa lacre na chegada", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const a = actor();
  const created = await service.create(a, withVehicleType(a, body()));
  await assert.rejects(() => service.transition(a, created.id, { to: "JUDICIAL_HOLD", sealNumber: "L-1" }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 400);
  assert.deepEqual((await service.listEvents(a, created.id)).map((event) => event.type), ["STATUS_CHANGE"]);
});

// ── T-09 · atomicidade da chegada com lacre em memória ───────────────────────────────────────────────────────
// A injeção é no append do SELO: o STATUS_CHANGE já foi anexado quando a falha acontece, então o rollback tem
// de desfazer processo (status/entered_at/coluna), eventos, cabeça da cadeia e âncoras. A prova REAL de
// transação única é a de PostgreSQL (`impound-seal-db.test.ts`); aqui vale a paridade da implementação.
type AppendSeam = (process: unknown, draft: { readonly type: string }) => unknown;

function failOnSealAppend(): () => void {
  const repo = getMemoryImpoundRepositoryForTests() as unknown as { appendInternal?: AppendSeam };
  const original = Object.getPrototypeOf(repo).appendInternal as AppendSeam;
  repo.appendInternal = function injected(this: unknown, process: unknown, draft: { readonly type: string }) {
    if (draft.type === "SEAL") throw new Error("falha-injetada-no-append-do-selo");
    return original.call(this, process, draft);
  } as AppendSeam;
  return () => {
    delete repo.appendInternal;
  };
}

async function chainSnapshot(service: ImpoundService, a: ImpoundActorContext, processId: string) {
  const process = await service.get(a, processId);
  const repository = getMemoryImpoundRepositoryForTests();
  return {
    status: process.status,
    enteredAt: process.enteredAt ?? null,
    sealNumber: process.sealNumber ?? null,
    custodySeqHead: process.custodySeqHead,
    custodyHashHead: process.custodyHashHead ?? null,
    events: (await repository.listEvents(a.tenantId, processId)).map((event) => ({
      seq: event.seq, type: event.type, hash: event.hash, prevHash: event.prevHash,
    })),
    anchors: await repository.listAuditAnchors(a.tenantId, processId),
  };
}

test("T-09: falha no append do SEAL reverte status, entered_at, coluna, eventos, cabeça e âncoras", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const a = actor();
  const created = await service.create(a, withVehicleType(a, body("DECLARADO")));
  const antes = await chainSnapshot(service, a, created.id);
  assert.equal(antes.status, "IN_REMOVAL", "ponto de partida: processo ainda em remoção");

  const restore = failOnSealAppend();
  try {
    await assert.rejects(
      () => service.transition(a, created.id, { to: "RECEPTION", sealNumber: "CONFIRMADO" }),
      /falha-injetada-no-append-do-selo/,
      "a falha do append do SELO tem de subir para o chamador",
    );
  } finally {
    restore();
  }

  const depois = await chainSnapshot(service, a, created.id);
  assert.deepEqual(depois, antes, "nada mudou: recepção, coluna, eventos, cabeça e âncoras intactos");
  assert.equal((await service.verify(a, created.id)).valid, true, "a cadeia continua válida depois do rollback");
});

// ── T-10 · fonte única de leitura do lacre e recusa do PATCH livre ───────────────────────────────────────────
test("T-10: create/lista/ficha leem a coluna corrente do mesmo tenant; PATCH livre de lacre é recusado", async () => {
  resetImpoundRuntimeForTests();
  const service = createMemoryImpoundService();
  const a = actor();
  const outra = actor();
  const created = await service.create(a, withVehicleType(a, body("DECLARADO")));

  assert.equal(created.sealNumber, "DECLARADO", "o create devolve a coluna corrente");
  const lista = await service.list(a, { limit: 10 });
  assert.equal(lista.items[0]?.sealNumber, "DECLARADO", "a lista lê a coluna corrente");
  assert.equal(toImpoundProcessListDto(lista).items[0]?.sealNumber, "DECLARADO", "o DTO da lista lê a coluna corrente");
  assert.equal((await service.getDetail(a, created.id)).process.sealNumber, "DECLARADO", "a ficha lê a coluna corrente");

  await assert.rejects(() => service.getDetail(outra, created.id),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 404,
    "outra organização não lê a coluna do processo alheio");

  // Nenhuma superfície alternativa escreve lacre: processo, vistoria e perfil operacional recusam com 400.
  for (const tentativa of [
    () => service.update(a, created.id, { seal_number: "ADULTERADO" }),
    () => service.update(a, created.id, { sealNumber: "ADULTERADO" }),
    () => service.saveInspection(a, created.id, { seal_number: "ADULTERADO" }),
    () => service.updateOperationalProfile(a, created.id, { removal_km: "1.000", seal_number: "ADULTERADO" }),
    () => service.transition(a, created.id, { to: "JUDICIAL_HOLD", sealNumber: "ADULTERADO", reason: "Motivo" }),
  ]) {
    await assert.rejects(tentativa,
      (error: unknown) => error instanceof ImpoundError && error.statusCode === 400,
      "porta alternativa de lacre tem de ser recusada com 400");
  }
  assert.equal((await service.get(a, created.id)).sealNumber, "DECLARADO", "nenhuma tentativa adulterou a coluna");

  // A chegada confirmada com valor diferente atualiza evento E coluna, e a leitura passa a devolver o confirmado.
  const received = await service.transition(a, created.id, { to: "RECEPTION", sealNumber: "CONFIRMADO" });
  assert.equal(received.sealNumber, "CONFIRMADO");
  assert.equal((await service.list(a, { limit: 10 })).items[0]?.sealNumber, "CONFIRMADO", "a lista passa a ler o valor confirmado");
  assert.equal((await service.getDetail(a, created.id)).process.sealNumber, "CONFIRMADO", "a ficha passa a ler o valor confirmado");
  const events = await service.listEvents(a, created.id);
  assert.deepEqual(events.map((event) => event.type), ["STATUS_CHANGE", "STATUS_CHANGE", "SEAL"]);
  assert.deepEqual(events[2]?.payload, { sealNumber: "CONFIRMADO" }, "o evento SEAL guarda o valor confirmado");
});
