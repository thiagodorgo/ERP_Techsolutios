import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { seedInspectionPhoto } from "./helpers/impound-photo-seed.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

// B-LEG-M02-10b (T-05a..T-05d) — vistoria de recepção VERSIONADA, servidor sem UI. Paridade de CAMINHO no
// repositório em memória, pelas rotas reais do app (`createApp`) e pelo serviço:
//  · T-05a — o PUT legado não sobrescreve a vistoria CONCLUÍDA (409 inspection_already_completed, nada muda).
//  · T-05b — a correção (POST .../inspection/versions) grava a versão 2 com motivo e autor, mantém a versão 1
//    (o laudo como foi concluído) intacta e atualiza a projeção vigente.
//  · T-05c — o histórico (GET .../inspection/versions) devolve original e correção com motivo, autor e data,
//    e as recusas de forma (motivo, versão esperada, correção vazia, vistoria aberta).
//  · T-05d — permissão (campo e financeiro 403), outra organização 404 uniforme, e o serviço recusa chamada
//    direta sem `impound:inspect`.
// Durabilidade, atomicidade, concorrência e RLS NÃO se provam aqui (§2 do plano: Map não é prova): estão em
// tests/b-leg-m02-10b-intake-version-db.test.ts. Molde do harness: tests/impound-photo-routes.test.ts.

const ORIGINAL = {
  inspected_at: "2026-12-10T12:00:00.000Z",
  agent_name: "Agente de recepção",
  bodywork_state: "Lataria sem avarias",
  paint_state: "Pintura regular",
  tires_state: "Pneus bons",
  internal_objects: "Triângulo e macaco",
  missing_equipment: "Nenhum",
  observations: "Laudo original",
  signature_status: "SIGNED",
};

type Seed = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly managerB: User;
  readonly technicianA: User;
  readonly financeA: User;
  readonly actorA: ImpoundActorContext;
  readonly processId: string;
};

type Json = Record<string, any>;

const VERSIONS = (processId: string): string => `/api/v1/impound-processes/${processId}/inspection/versions`;
const INSPECTION = (processId: string): string => `/api/v1/impound-processes/${processId}/inspection`;

test("T-05a: PUT em vistoria CONCLUÍDA responde 409 inspection_already_completed e não altera a prova", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const before = await call(baseUrl, "GET", INSPECTION(seed.processId), headers(seed.tenantA, seed.managerA, "manager"));
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.ok(before.body.inspection.completedAt, "a vistoria do cenário está concluída");

    // Pela rota (o caminho do console) e pelo serviço (o caminho de qualquer outro chamador).
    const viaRota = await call(baseUrl, "PUT", INSPECTION(seed.processId), headers(seed.tenantA, seed.managerA, "manager"), {
      ...ORIGINAL,
      observations: "sobrescrita proibida",
    });
    assert.equal(viaRota.status, 409, JSON.stringify(viaRota.body));
    assert.equal(viaRota.body.error.reason, "inspection_already_completed");

    const service = createMemoryImpoundService();
    await assert.rejects(
      () => service.saveInspection(seed.actorA, seed.processId, { observations: "sobrescrita pelo serviço" }),
      isReason(409, "inspection_already_completed"),
    );

    const after = await call(baseUrl, "GET", INSPECTION(seed.processId), headers(seed.tenantA, seed.managerA, "manager"));
    assert.deepEqual(after.body.inspection, before.body.inspection, "a prova concluída não mudou um campo");
    assert.equal(after.body.inspection.observations, "Laudo original");
  });
});

test("T-05b: correção cria versão 2 com motivo e autor e mantém a versão 1 intacta", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const gestor = headers(seed.tenantA, seed.managerA, "manager");
    const eventosAntes = (await createMemoryImpoundService().listEvents(seed.actorA, seed.processId)).length;

    const corrigida = await call(baseUrl, "POST", VERSIONS(seed.processId), gestor, {
      reason: "Conferência da gestão: pintura com risco na porta",
      expected_version: 1,
      paint_state: "Risco na porta traseira esquerda",
    });
    assert.equal(corrigida.status, 201, JSON.stringify(corrigida.body));
    const { version, previous, inspection } = corrigida.body.data as Json;

    assert.equal(version.version, 2);
    assert.equal(version.state, "CORRECTION");
    assert.equal(version.reason, "Conferência da gestão: pintura com risco na porta");
    assert.equal(version.authorId, seed.managerA.id, "o autor é o ator autenticado");
    assert.equal(version.previousVersionId, previous.id, "a correção aponta a versão que corrigiu");
    assert.equal(version.inspection.paintState, "Risco na porta traseira esquerda");
    assert.equal(version.inspection.bodyworkState, ORIGINAL.bodywork_state, "campo não corrigido é mantido");

    // A versão 1 é o laudo COMO FOI CONCLUÍDO, materializado na primeira correção.
    assert.equal(previous.version, 1);
    assert.equal(previous.state, "ORIGINAL");
    assert.equal(previous.reason, null);
    assert.equal(previous.previousVersionId, null);
    assert.equal(previous.inspection.paintState, ORIGINAL.paint_state);
    assert.equal(previous.inspection.observations, "Laudo original");
    assert.ok(previous.inspection.completedAt, "a versão 1 carrega a conclusão original");
    assert.deepEqual(
      previous.inspection.photos.map((photo: Json) => photo.position),
      ["FRONT"],
      "as fotos entram por anexo + posição",
    );

    // A projeção vigente passa a ser a corrigida; a conclusão é preservada.
    assert.equal(inspection.paintState, "Risco na porta traseira esquerda");
    assert.ok(inspection.completedAt);

    // Segunda correção: a versão 1 continua byte a byte igual, e a cadeia é linear 1 → 2 → 3.
    const segunda = await call(baseUrl, "POST", VERSIONS(seed.processId), gestor, {
      reason: "Segunda conferência: hodômetro lido errado",
      expected_version: 2,
      odometer_km: "45210.5",
    });
    assert.equal(segunda.status, 201, JSON.stringify(segunda.body));
    assert.equal(segunda.body.data.version.version, 3);
    assert.equal(segunda.body.data.previous.id, version.id);
    assert.equal(segunda.body.data.version.inspection.paintState, "Risco na porta traseira esquerda");

    const historico = await call(baseUrl, "GET", VERSIONS(seed.processId), gestor);
    assert.equal(historico.status, 200, JSON.stringify(historico.body));
    assert.deepEqual(historico.body.data.items[0], previous, "a versão 1 é imutável depois de duas correções");
    assert.deepEqual(historico.body.data.items[1], version, "a versão 2 é imutável depois da terceira");

    // Uma correção = um evento INSPECTION na cadeia hash, e a cadeia segue válida.
    const service = createMemoryImpoundService();
    const eventos = await service.listEvents(seed.actorA, seed.processId);
    assert.equal(eventos.length, eventosAntes + 2, "duas correções, dois eventos");
    assert.deepEqual(
      eventos.slice(-2).map((evento) => [evento.type, (evento.payload as Json).version]),
      [["INSPECTION", 2], ["INSPECTION", 3]],
    );
    assert.equal((await service.verify(seed.actorA, seed.processId)).valid, true);
  });
});

test("T-05e: o DTO da versão devolve os 6 campos da Ficha de Avaliação (B-LEG-M02-13a)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const gestor = headers(seed.tenantA, seed.managerA, "manager");
    const corrigida = await call(baseUrl, "POST", VERSIONS(seed.processId), gestor, {
      reason: "Conferência: completar a ficha de avaliação",
      expected_version: 1,
      door_count: 4,
      manufacture_year: 2020,
      plate_condition: "Placa preservada",
      fuel_type: "gasolina",
      fuel_quantity: "35.5",
      has_key: true,
    });
    assert.equal(corrigida.status, 201, JSON.stringify(corrigida.body));
    const { version } = corrigida.body.data as Json;
    assert.equal(version.inspection.doorCount, 4);
    assert.equal(version.inspection.manufactureYear, 2020);
    assert.equal(version.inspection.plateCondition, "Placa preservada");
    assert.equal(version.inspection.fuelType, "gasolina");
    assert.equal(version.inspection.fuelQuantity, "35.5");
    assert.equal(version.inspection.hasKey, true);
  });
});

test("T-05c: GET histórico devolve original e correção com motivo, autor e data", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const gestor = headers(seed.tenantA, seed.managerA, "manager");

    // Antes de corrigir: lista vazia e a vigente é a 1 (o laudo da projeção).
    const vazio = await call(baseUrl, "GET", VERSIONS(seed.processId), gestor);
    assert.equal(vazio.status, 200, JSON.stringify(vazio.body));
    assert.deepEqual(vazio.body.data, { currentVersion: 1, items: [] });

    const corrigida = await call(baseUrl, "POST", VERSIONS(seed.processId), gestor, {
      reason: "Faltou registrar o estepe ausente",
      expected_version: 1,
      missing_equipment: "Estepe",
    });
    assert.equal(corrigida.status, 201, JSON.stringify(corrigida.body));

    // O técnico de campo LÊ o histórico (impound:read), mas não corrige (T-05d).
    const lido = await call(baseUrl, "GET", VERSIONS(seed.processId), headers(seed.tenantA, seed.technicianA, "field_technician"));
    assert.equal(lido.status, 200, JSON.stringify(lido.body));
    const { currentVersion, items } = lido.body.data as Json;
    assert.equal(currentVersion, 2);
    assert.deepEqual(items.map((item: Json) => item.version), [1, 2]);
    assert.deepEqual(items.map((item: Json) => item.stateLabel), ["Original", "Correção"]);
    assert.equal(items[0].reason, null);
    assert.equal(items[0].inspection.missingEquipment, "Nenhum");
    assert.equal(items[1].reason, "Faltou registrar o estepe ausente");
    assert.equal(items[1].authorId, seed.managerA.id);
    assert.ok(!Number.isNaN(Date.parse(items[1].createdAt)), "data da correção legível");
    assert.equal(items[1].inspection.missingEquipment, "Estepe");

    // Allowlist: nada de organização, storage key, caminho ou bytes no histórico.
    const texto = JSON.stringify(lido.body);
    for (const proibido of ["tenantId", "tenant_id", "storageKey", "storage_key", "fileUrl", "file_url", seed.tenantA.id]) {
      assert.equal(texto.includes(proibido), false, `o histórico não expõe ${proibido}`);
    }

    // Recusas de forma, todas SEM mutação.
    const recusas: Array<[Json, number, string]> = [
      [{ expected_version: 2, observations: "x" }, 400, "inspection_correction_reason_required"],
      [{ reason: "   ", expected_version: 2, observations: "x" }, 400, "inspection_correction_reason_required"],
      [{ reason: "curt", expected_version: 2, observations: "x" }, 400, "inspection_correction_reason_too_short"],
      [{ reason: "x".repeat(501), expected_version: 2, observations: "x" }, 400, "inspection_correction_reason_too_long"],
      // O limite conta caracteres, como o `char_length` do CHECK: 4 emojis são 8 unidades UTF-16, mas 4 caracteres.
      [{ reason: "\u{1F600}".repeat(4), expected_version: 2, observations: "x" }, 400, "inspection_correction_reason_too_short"],
      [{ reason: "\u{1F600}".repeat(501), expected_version: 2, observations: "x" }, 400, "inspection_correction_reason_too_long"],
      [{ reason: "Motivo valido", observations: "x" }, 400, "inspection_expected_version_required"],
      [{ reason: "Motivo valido", expected_version: 0, observations: "x" }, 400, "inspection_expected_version_required"],
      [{ reason: "Motivo valido", expected_version: 2 }, 400, "inspection_correction_empty"],
      [{ reason: "Motivo valido", expected_version: 2, confirmed_plate: "ABC1D23", observations: "x" }, 400, "inspection_correction_field_not_allowed"],
      [{ reason: "Motivo valido", expected_version: 2, seal_number: "L-1", observations: "x" }, 400, "seal_not_writable_here"],
      // Versão esperada desatualizada: alguém corrigiu antes (trava otimista).
      [{ reason: "Motivo valido", expected_version: 1, observations: "x" }, 409, "inspection_version_stale"],
      // A correção não esvazia os dados mínimos de uma vistoria que segue concluída.
      [{ reason: "Motivo valido", expected_version: 2, tires_state: null }, 409, "reception_inspection_incomplete"],
    ];
    for (const [body, status, reason] of recusas) {
      const resposta = await call(baseUrl, "POST", VERSIONS(seed.processId), gestor, body);
      assert.equal(resposta.status, status, `${reason}: ${JSON.stringify(resposta.body)}`);
      assert.equal(resposta.body.error.reason, reason);
    }
    const depois = await call(baseUrl, "GET", VERSIONS(seed.processId), gestor);
    assert.equal(depois.body.data.currentVersion, 2, "nenhuma recusa gravou versão");
    assert.equal(depois.body.data.items.length, 2);
  });
});

test("T-05c (vistoria aberta): sem conclusão não há versão — a correção é recusada e o PUT segue editando", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const gestor = headers(seed.tenantA, seed.managerA, "manager");
    const service = createMemoryImpoundService();
    const aberto = await service.create(seed.actorA, withVehicleType(seed.actorA, processoNovo("REM-10B-ABERTA")));
    await service.saveInspection(seed.actorA, aberto.id, ORIGINAL);

    const recusa = await call(baseUrl, "POST", VERSIONS(aberto.id), gestor, {
      reason: "Tentativa de versão em vistoria aberta",
      expected_version: 1,
      observations: "nao deveria",
    });
    assert.equal(recusa.status, 409, JSON.stringify(recusa.body));
    assert.equal(recusa.body.error.reason, "inspection_not_completed");

    const editada = await call(baseUrl, "PUT", INSPECTION(aberto.id), gestor, { observations: "Edição da vistoria aberta" });
    assert.equal(editada.status, 200, JSON.stringify(editada.body));
    assert.equal(editada.body.data.observations, "Edição da vistoria aberta");

    // Sem vistoria nenhuma: 404 no histórico.
    const semVistoria = await service.create(seed.actorA, withVehicleType(seed.actorA, processoNovo("REM-10B-SEM")));
    const nada = await call(baseUrl, "GET", VERSIONS(semVistoria.id), gestor);
    assert.equal(nada.status, 404, JSON.stringify(nada.body));
    assert.equal(nada.body.error.reason, "inspection_not_found");
  });
});

test("T-05d: papel sem impound:inspect 403; outra organização/filial 404 uniforme; chamada direta ao serviço sem permissão bloqueia", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const corpo = { reason: "Correção sem autorização", expected_version: 1, observations: "invasão" };

    // Campo e Financeiro só leem: a rota recusa a correção com 403.
    const campo = await call(baseUrl, "POST", VERSIONS(seed.processId), headers(seed.tenantA, seed.technicianA, "field_technician"), corpo);
    assert.equal(campo.status, 403, JSON.stringify(campo.body));
    const financeiro = await call(baseUrl, "POST", VERSIONS(seed.processId), headers(seed.tenantA, seed.financeA, "finance"), corpo);
    assert.equal(financeiro.status, 403, JSON.stringify(financeiro.body));
    const financeiroLe = await call(baseUrl, "GET", VERSIONS(seed.processId), headers(seed.tenantA, seed.financeA, "finance"));
    assert.equal(financeiroLe.status, 200, "D-DONO-0101: Financeiro consulta sem corrigir");
    assert.deepEqual(financeiroLe.body.data, { currentVersion: 1, items: [] }, "a primeira versão só é materializada ao corrigir; consultar não cria histórico");

    // Gestão de OUTRA organização: 404 uniforme (nunca 403, nunca 201), na correção e no histórico.
    const cruzado = await call(baseUrl, "POST", VERSIONS(seed.processId), headers(seed.tenantB, seed.managerB, "manager"), corpo);
    assert.equal(cruzado.status, 404, JSON.stringify(cruzado.body));
    const cruzadoLe = await call(baseUrl, "GET", VERSIONS(seed.processId), headers(seed.tenantB, seed.managerB, "manager"));
    assert.equal(cruzadoLe.status, 404, JSON.stringify(cruzadoLe.body));
    const inexistente = await call(baseUrl, "POST", VERSIONS(randomUUID()), headers(seed.tenantA, seed.managerA, "manager"), corpo);
    assert.equal(inexistente.status, 404, "o mesmo 404 para o que não existe");

    // Chamada DIRETA ao serviço: sem impound:inspect o serviço recusa, mesmo sem passar pela rota.
    const service = createMemoryImpoundService();
    const semChave: ImpoundActorContext = { ...seed.actorA, roles: ["field_technician"], permissions: ["impound:read"] };
    await assert.rejects(() => service.correctInspection(semChave, seed.processId, corpo), isReason(403, "inspection_correction_forbidden"));
    const outraOrg: ImpoundActorContext = { ...seed.actorA, tenantId: seed.tenantB.id, userId: seed.managerB.id };
    await assert.rejects(() => service.correctInspection(outraOrg, seed.processId, corpo), isReason(404, "not_found"));
    // `tenant_id` no corpo não tem autoridade: a correção é da organização do ator.
    await assert.rejects(
      () => service.correctInspection(outraOrg, seed.processId, { ...corpo, tenant_id: seed.tenantA.id }),
      isReason(404, "not_found"),
    );

    // Nada foi gravado por nenhuma das tentativas.
    assert.deepEqual(await getMemoryImpoundRepositoryForTests().listInspectionVersions(seed.tenantA.id, seed.processId), []);
    const vigente = await call(baseUrl, "GET", INSPECTION(seed.processId), headers(seed.tenantA, seed.managerA, "manager"));
    assert.equal(vigente.body.inspection.observations, "Laudo original");
  });
});

// ── harness ────────────────────────────────────────────────────────────────────────────────────────────────

function processoNovo(documento: string): Json {
  return {
    profile_id: randomUUID(),
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST1B23",
    vehicle_brand: "Fiat",
    owner_name: "Proprietario de teste",
    vehicle_model: "Uno",
    vehicle_color: "Prata",
    removal_document_number: documento,
    yard_id: randomUUID(),
  };
}

const isReason = (statusCode: number, reason: string) => (error: unknown): boolean =>
  error instanceof ImpoundError && error.statusCode === statusCode && error.reason === reason;

function headers(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function call(baseUrl: string, method: string, path: string, requestHeaders: Record<string, string>, body?: Json) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...requestHeaders, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Json };
}

async function withApi(callback: (context: { baseUrl: string; seed: Seed }) => Promise<void>): Promise<void> {
  resetImpoundRuntimeForTests();
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = registry.createTenant({ name: "Organização A", modules: [] });
  const tenantB = registry.createTenant({ name: "Organização B", modules: [] });
  const managerA = registry.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@example.invalid", roles: ["manager"] });
  const managerB = registry.createUser({ tenantId: tenantB.id, name: "Gestor B", email: "gestor-b@example.invalid", roles: ["manager"] });
  const technicianA = registry.createUser({ tenantId: tenantA.id, name: "Campo A", email: "campo-a@example.invalid", roles: ["field_technician"] });
  const financeA = registry.createUser({ tenantId: tenantA.id, name: "Financeiro A", email: "financeiro-a@example.invalid", roles: ["finance"] });

  const actorA: ImpoundActorContext = {
    tenantId: tenantA.id,
    userId: managerA.id,
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:inspect"],
  };
  const service = createMemoryImpoundService();
  const process = await service.create(actorA, withVehicleType(actorA, processoNovo("REM-10B-0001")));
  getMemoryImpoundRepositoryForTests().setProfileRequiredSetsForTests(tenantA.id, process.profileId, ["FRONT"]);
  await service.saveInspection(actorA, process.id, ORIGINAL);
  await seedInspectionPhoto(actorA, process.id, "FRONT");
  await service.completeInspection(actorA, process.id);

  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0);
  const baseUrl = await baseUrlOf(server);
  try {
    await callback({ baseUrl, seed: { tenantA, tenantB, managerA, managerB, technicianA, financeA, actorA, processId: process.id } });
  } finally {
    await close(server);
    resetImpoundRuntimeForTests();
  }
}

async function baseUrlOf(server: Server): Promise<string> {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
