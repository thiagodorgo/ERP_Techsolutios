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
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { seedInspectionPhoto } from "./helpers/impound-photo-seed.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

// B-FECHA-RECEPCAO-TELA (F1a) — concluir a vistoria é UMA vez só, e a revisão do rascunho aparece na leitura e na
// gravação. Pelas rotas reais do app, com o repositório em memória. A corrida de verdade, a trava e o recorte sob RLS
// estão em tests/b-fecha-recepcao-conclusao-db.test.ts.

type Json = Record<string, any>;

const DADOS = {
  inspected_at: "2026-12-10T12:00:00.000Z",
  bodywork_state: "Sem avarias aparentes",
  paint_state: "Sem riscos aparentes",
  tires_state: "Em bom estado",
  internal_objects: "Nenhum",
  missing_equipment: "Nenhum",
};

test("T-REC-01 concluir a vistoria duas vezes mantém um evento, a primeira data e o primeiro autor", async () => {
  await comApi(async ({ url, seed }) => {
    const gravada = await chamar(url, "PUT", vistoria(seed.processId), seed.primeiro, DADOS);
    assert.equal(gravada.status, 200, JSON.stringify(gravada.body));
    await seedInspectionPhoto(seed.actor, seed.processId, "FRONT");

    const primeira = await chamar(url, "POST", concluir(seed.processId), seed.primeiro);
    assert.equal(primeira.status, 200, JSON.stringify(primeira.body));
    assert.equal(primeira.body.data.completedBy, seed.primeiro.user.id);

    // Outra pessoa conclui de novo, e a primeira repete o clique (resposta perdida no caminho).
    const segunda = await chamar(url, "POST", concluir(seed.processId), seed.segundo);
    const repetida = await chamar(url, "POST", concluir(seed.processId), seed.primeiro);
    for (const resposta of [segunda, repetida]) {
      assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
      assert.deepEqual(resposta.body.data, primeira.body.data, "a repetição devolve o MESMO registro: data e autor da primeira conclusão");
    }
    assert.equal(await eventosDeConclusao(seed), 1, "um só evento de vistoria na cadeia da custódia");
    assert.equal((await createMemoryImpoundService().verify(seed.actor, seed.processId)).valid, true);
  });
});

test("T-REC-01b duas pessoas concluem ao mesmo tempo: um evento e um autor", async () => {
  await comApi(async ({ url, seed }) => {
    await chamar(url, "PUT", vistoria(seed.processId), seed.primeiro, DADOS);
    await seedInspectionPhoto(seed.actor, seed.processId, "FRONT");
    const respostas = await Promise.all(
      [seed.primeiro, seed.segundo, seed.primeiro, seed.segundo].map((quem) => chamar(url, "POST", concluir(seed.processId), quem)),
    );
    for (const resposta of respostas) {
      assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
      assert.deepEqual(resposta.body.data, respostas[0]!.body.data);
    }
    assert.equal(await eventosDeConclusao(seed), 1);
  });
});

test("T-REC-02a dois campos seguidos da MESMA pessoa não conflitam; a revisão velha recebe 409 e não grava", async () => {
  await comApi(async ({ url, seed }) => {
    const criada = await chamar(url, "PUT", vistoria(seed.processId), seed.primeiro, { inspected_at: DADOS.inspected_at });
    assert.equal(criada.status, 200, JSON.stringify(criada.body));
    const revisao0 = criada.body.data.draftRevision as string;
    assert.match(revisao0, /^[0-9a-f]{64}$/, "a gravação devolve a revisão nova");
    assert.equal((await chamar(url, "GET", vistoria(seed.processId), seed.primeiro)).body.draftRevision, revisao0, "leitura e gravação devolvem a mesma revisão");

    const campo1 = await chamar(url, "PUT", vistoria(seed.processId), seed.primeiro, { bodywork_state: "Porta riscada", expected_draft_revision: revisao0 });
    assert.equal(campo1.status, 200, JSON.stringify(campo1.body));
    const revisao1 = campo1.body.data.draftRevision as string;
    assert.notEqual(revisao1, revisao0, "a revisão muda a cada gravação");
    const campo2 = await chamar(url, "PUT", vistoria(seed.processId), seed.primeiro, { tires_state: "Careca", expected_draft_revision: revisao1 });
    assert.equal(campo2.status, 200, "o segundo campo da mesma pessoa entra sem conflito");

    const velha = await chamar(url, "PUT", vistoria(seed.processId), seed.segundo, { tires_state: "Novo", expected_draft_revision: revisao0 });
    assert.equal(velha.status, 409, JSON.stringify(velha.body));
    assert.equal(velha.body.error.reason, "entry_draft_conflict");
    assert.equal((await chamar(url, "GET", vistoria(seed.processId), seed.primeiro)).body.inspection.tiresState, "Careca");
  });
});

test("T-REC-02b falta de dado mínimo no ponto da escrita recusa com 409 e não grava nada", async () => {
  await comApi(async ({ url, seed }) => {
    await chamar(url, "PUT", vistoria(seed.processId), seed.primeiro, DADOS);
    await seedInspectionPhoto(seed.actor, seed.processId, "FRONT");
    // Entre a conferência do serviço e a escrita, outra pessoa apaga um campo.
    const repositorio = getMemoryImpoundRepositoryForTests() as any;
    const original = repositorio.completeInspection;
    repositorio.completeInspection = async function (this: any, entrada: unknown) {
      await this.upsertInspection({ tenantId: seed.actor.tenantId, processId: seed.processId, paintState: null, actorId: seed.segundo.user.id });
      return original.call(this, entrada);
    };
    let resposta: Awaited<ReturnType<typeof chamar>>;
    try {
      resposta = await chamar(url, "POST", concluir(seed.processId), seed.primeiro);
    } finally {
      delete repositorio.completeInspection;
    }
    assert.equal(resposta!.status, 409, JSON.stringify(resposta!.body));
    assert.equal(resposta!.body.error.reason, "reception_inspection_incomplete");
    const lida = await chamar(url, "GET", vistoria(seed.processId), seed.primeiro);
    assert.equal(lida.body.inspection.completedAt, null);
    assert.equal(await eventosDeConclusao(seed), 0);
  });
});

// ── arnês ──────────────────────────────────────────────────────────────────────────────────────────────────────
type Pessoa = { readonly tenant: Tenant; readonly user: User };
type Seed = { readonly primeiro: Pessoa; readonly segundo: Pessoa; readonly actor: ImpoundActorContext; readonly processId: string };

const vistoria = (processId: string): string => `/api/v1/impound-processes/${processId}/inspection`;
const concluir = (processId: string): string => `${vistoria(processId)}/complete`;

async function eventosDeConclusao(seed: Seed): Promise<number> {
  return (await createMemoryImpoundService().listEvents(seed.actor, seed.processId)).filter((evento) => evento.type === "INSPECTION").length;
}

async function chamar(url: string, method: string, path: string, quem: Pessoa, body?: Json) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: {
      "x-tenant-id": quem.tenant.id,
      "x-user-id": quem.user.id,
      "x-role": "manager",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Json };
}

async function comApi(callback: (contexto: { url: string; seed: Seed }) => Promise<void>): Promise<void> {
  resetImpoundRuntimeForTests();
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização de teste", modules: [] });
  const um = registry.createUser({ tenantId: tenant.id, name: "Pessoa Um", email: "um@example.invalid", roles: ["manager"] });
  const dois = registry.createUser({ tenantId: tenant.id, name: "Pessoa Dois", email: "dois@example.invalid", roles: ["manager"] });
  const actor: ImpoundActorContext = { tenantId: tenant.id, userId: um.id, roles: ["manager"], permissions: ["impound:read", "impound:create", "impound:inspect"] };
  const process = await createMemoryImpoundService().create(actor, withVehicleType(actor, {
    profile_id: randomUUID(),
    origin_authority: "Autoridade de teste",
    vehicle_plate: "TST1B23",
    vehicle_brand: "Fiat",
    owner_name: "Proprietario de teste",
    vehicle_model: "Uno",
    vehicle_color: "Prata",
    removal_document_number: "REM-RECEPCAO-1",
    yard_id: randomUUID(),
  }));
  getMemoryImpoundRepositoryForTests().setProfileRequiredSetsForTests(tenant.id, process.profileId, ["FRONT"]);
  const server: Server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0);
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await callback({ url, seed: { primeiro: { tenant, user: um }, segundo: { tenant, user: dois }, actor, processId: process.id } });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    resetImpoundRuntimeForTests();
  }
}
