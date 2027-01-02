import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import ts from "typescript";

import { DOMAIN_EVENT_NAMES, type DomainEventEnvelope } from "../src/infra/events/domain-event.types.js";
import {
  canReadUserTarget,
  resolveUserAccessScope,
  type EffectiveUserAccessScope,
} from "../src/modules/core-saas/access-scope/user-access-scope.js";
import * as broker from "../src/modules/field-ops-realtime/field-ops-realtime.broker.js";
import { createFieldOpsRealtimeRouter } from "../src/modules/field-ops-realtime/field-ops-realtime.routes.js";
import { readerSeesEveryPerson } from "../src/modules/field-ops-realtime/field-ops-realtime.subscriber-filter.js";
import { InMemoryNotificationRepository, NotificationRecipientResolver, NotificationService } from "../src/modules/notifications/index.js";
import { toNotificationDto } from "../src/modules/notifications/notification.dto.js";
import { NOTIFICATION_METADATA_ALLOWLIST, NOTIFICATION_TYPES } from "../src/modules/notifications/notification.types.js";

// B-SEG-USUARIO-ALVO B0 — o que a organização difunde (tempo real do campo e sino) só leva identidade de pessoa que o
// leitor alcança. Aqui, sem banco: a forma das listas, os produtores reais em memória, a fila por conexão e a regra do
// filtro. O isolamento com alcance gravado está em `b-seg-usuario-alvo-difusao-db.test.ts`.
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const PESSOA = /user|actor|operator|employee|payee|author|created_?by|profile/i;
const ENVELOPE = ["correlationId", "id", "name", "occurredAt", "payload", "tenantId"];

function evento(name: string, payload: Record<string, unknown>, extra: Partial<DomainEventEnvelope> = {}): DomainEventEnvelope {
  return {
    id: randomUUID(), name, tenantId: "org", actorId: "autor-oculto", correlationId: "corr",
    occurredAt: new Date().toISOString(), payload, ...extra,
  } as DomainEventEnvelope;
}

const patio = (...ids: string[]) => resolveUserAccessScope(ids.map((resourceId) => ({ type: "YARD", resourceId })));
const empresa = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
const ninguem = resolveUserAccessScope([]);

function alcances(leitor: EffectiveUserAccessScope) {
  const pessoas: Record<string, EffectiveUserAccessScope> = { "do-y1": patio("y1"), "do-y2": patio("y2"), "da-empresa": empresa };
  return async () => ({ actorScope: leitor, scopeOf: (id: string) => pessoas[id] ?? ninguem });
}

test("T-USR-80 o evento entregue leva só o envelope e as chaves permitidas", () => {
  for (const name of broker.FIELD_OPS_REALTIME_EVENT_NAMES) {
    const { publicas, identidades } = broker.FIELD_OPS_REALTIME_ALLOWLIST[name];
    const payload = Object.fromEntries([...publicas, ...identidades, "x_user_id", "latitude"].map((chave) => [chave, "valor"]));
    const entregue = broker.sanitizeFieldOpsRealtimeEvent(evento(name, payload))!;
    assert.deepEqual(Object.keys(entregue).sort(), ENVELOPE, name);
    assert.deepEqual(Object.keys(entregue.payload).sort(), [...publicas, ...identidades].sort(), name);
    assert.doesNotMatch(JSON.stringify(entregue), /autor-oculto/);
  }
});

test("T-USR-75 (regra) uma pessoa fora do alcance do leitor segura o evento inteiro", async () => {
  const doY1 = { tenantId: "org", userId: "leitor" };
  const ve = (payload: Record<string, unknown>, leitor = patio("y1"), quem: typeof doY1 | null = doY1, name = "field_dispatch.reassigned") =>
    readerSeesEveryPerson(quem ?? undefined, broker.sanitizeFieldOpsRealtimeEvent(evento(name, payload))!, alcances(leitor));

  assert.equal(await ve({ operator_user_id: "do-y1", previous_operator_user_id: "do-y1" }), true);
  assert.equal(await ve({ operator_user_id: "do-y1", previous_operator_user_id: "da-empresa" }), true);
  assert.equal(await ve({ operator_user_id: "do-y1", previous_operator_user_id: "do-y2" }), false, "o anterior também conta");
  assert.equal(await ve({ operator_user_id: "do-y2", previous_operator_user_id: "do-y1" }), false);
  assert.equal(await ve({ operator_user_id: "do-y2", previous_operator_user_id: "do-y2" }, empresa), true, "a empresa inteira recebe");
  assert.equal(await ve({ operator_user_id: "leitor", previous_operator_user_id: "leitor" }, ninguem), true, "a própria pessoa se vê");
  assert.equal(await ve({ operator_user_id: "do-y1", previous_operator_user_id: "do-y1" }, ninguem), false, "sem alcance, não entrega");
  assert.equal(await ve({ operator_user_id: "do-y1" }), false, "evento que não diz de quem fala não vai ao restrito");
  assert.equal(await ve({ operator_user_id: "do-y1", previous_operator_user_id: { id: "do-y1" } }), false, "forma inesperada não vai ao restrito");
  for (const quem of [{ tenantId: "org", userId: "" }, { tenantId: "", userId: "leitor" }, { tenantId: "outra", userId: "leitor" }, null]) {
    assert.equal(await ve({ operator_user_id: "do-y1", previous_operator_user_id: "do-y1" }, empresa, quem), false, "sem contexto, não entrega");
  }
  assert.equal(await ve({ entity_id: "os" }, ninguem, doY1, "work_order.status_changed"), true, "evento sem pessoa não passa por este filtro");
  assert.equal(canReadUserTarget(patio("y1"), patio("y2"), false), false);
});

test("T-USR-82 falha da conferência descarta só aquele evento, e a ordem de chegada é mantida", async () => {
  const rejeicoes: unknown[] = [];
  const anotar = (motivo: unknown) => rejeicoes.push(motivo);
  process.on("unhandledRejection", anotar);
  const esperas = [60, 0, 0, 0];
  let chamadas = 0;
  const app = express();
  app.use(createFieldOpsRealtimeRouter(async () => {
    const vez = chamadas++;
    await new Promise((resolve) => setTimeout(resolve, esperas[vez]));
    if (vez === 1) throw new Error("falha simulada");
    return vez !== 2;
  }));
  const server = app.listen(0, "127.0.0.1");
  const controle = new AbortController();
  // Fila parada não entrega o 4º evento: sem prazo, a leitura esperaria para sempre em vez de reprovar.
  const prazo = setTimeout(() => controle.abort(new Error("o 4º evento não chegou: a fila parou")), 15_000);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const resposta = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/operations/field-events/stream`, {
      headers: { "x-tenant-id": "org", "x-user-id": "leitor", "x-role": "manager" }, signal: controle.signal,
    });
    assert.equal(resposta.status, 200);
    const ids = Array.from({ length: 4 }, () => {
      const e = evento("field_location.updated", { operator_user_id: "alguem" });
      assert.equal(broker.fieldOpsRealtimeBroker.publish(e), true);
      return e.id;
    });
    const leitor = resposta.body!.getReader();
    let texto = "";
    while (!texto.includes(ids[3]!)) {
      const { done, value } = await leitor.read();
      assert.ok(!done);
      texto += new TextDecoder().decode(value);
    }
    const entregues = [...texto.matchAll(/"id":"([^"]+)"/g)].map((achado) => achado[1]);
    assert.deepEqual(entregues, [ids[0], ids[3]], "o 2º falhou, o 3º foi recusado, os outros chegaram na ordem");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(rejeicoes, []);
  } finally {
    clearTimeout(prazo);
    controle.abort();
    process.off("unhandledRejection", anotar);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    broker.fieldOpsRealtimeBroker.resetForTests();
  }
});

test("T-USR-81 os produtores reais não publicam chave fora da lista", async () => {
  const [despachos, ordens, posicoes, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/modules/field-dispatch/index.js"),
    import("../src/modules/work-orders/index.js"),
    import("../src/modules/field-location/field-location.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  despachos.resetFieldDispatchRuntimeForTests();
  ordens.resetWorkOrderRuntimeForTests();
  broker.fieldOpsRealtimeBroker.resetForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const org = core.createTenant({ name: "Difusão", modules: ["work_orders", "field_operations"] });
  const criar = (nome: string, papel: string) =>
    core.createUser({ tenantId: org.id, name: nome, email: `${nome}-${randomUUID()}@example.com`, roles: [papel] }).id;
  const [gestor, tecnicoA, tecnicoB] = [criar("gestor", "manager"), criar("a", "field_technician"), criar("b", "field_technician")];
  const ator = {
    tenantId: org.id, userId: gestor, roles: ["manager"],
    permissions: ["field_dispatch:read", "field_dispatch:create", "field_dispatch:update", "field_dispatch:cancel", "field_dispatch:reassign"],
  } as never;
  const vazio = { load: async () => [], freeze: async () => {}, recordDeferred: async () => {}, recordMissingAtDispatch: async () => {} };
  const servico: any = despachos.createMemoryFieldDispatchService(new MemoryCoreSaasAdapter(core), vazio as never);
  const os: any = ordens.createMemoryWorkOrderService();
  const descartes: string[] = [];
  const recebidos: broker.FieldOpsRealtimeEvent[] = [];
  broker.setFieldOpsRealtimeDropReporterForTests((nome, chave) => descartes.push(`${nome}:${chave}`));
  const sair = broker.fieldOpsRealtimeBroker.subscribe(org.id, (e) => recebidos.push(e));
  try {
    const primeira = await os.create(ator, { title: "OS difusão", serviceDetails: { is_vehicle: false } });
    const despacho = await servico.create(ator, { workOrderId: primeira.id, operatorUserId: tecnicoA });
    const { getMemoryVehicleRepositoryForTests } = await import("../src/modules/vehicles/vehicle.service.js");
    const carro = await getMemoryVehicleRepositoryForTests().create({ tenantId: org.id, plate: "DIF1A11", model: "Guincho", baseYardId: randomUUID(), isActive: true });
    assert.equal((await servico.changeVehicle(ator, despacho.id, { towVehicleId: carro.id })).changed, true);
    await servico.reassign(ator, despacho.id, { operatorUserId: tecnicoB, towVehicleId: carro.id });
    await servico.changeStatus({ tenantId: org.id, userId: tecnicoB, roles: ["field_technician"], permissions: ["field_dispatch:update"] }, despacho.id, { status: "accepted" });
    await servico.changeStatus(ator, despacho.id, { status: "cancelled", reason: "Teste." });
    const segunda = await os.create(ator, { title: "OS cancelada", serviceDetails: { is_vehicle: false } });
    await os.cancel(ator, segunda.id, { reason: "Teste.", financial_decision: "keep" });
    await posicoes.publishFieldLocationUpdated({ id: randomUUID(), tenantId: org.id, operatorUserId: tecnicoA, source: "mobile" }, { actorId: gestor });

    assert.deepEqual([...new Set(recebidos.map((e) => e.name))].sort(), [...broker.FIELD_OPS_REALTIME_EVENT_NAMES].sort(), "os sete eventos saíram");
    assert.deepEqual(descartes, []);
    for (const e of recebidos) {
      for (const chave of broker.FIELD_OPS_REALTIME_ALLOWLIST[e.name].identidades) assert.equal(typeof e.payload[chave], "string", `${e.name}.${chave}`);
      assert.equal("actorId" in e, false);
    }
  } finally {
    sair();
    broker.setFieldOpsRealtimeDropReporterForTests(undefined);
    broker.fieldOpsRealtimeBroker.resetForTests();
    despachos.resetFieldDispatchRuntimeForTests();
    ordens.resetWorkOrderRuntimeForTests();
  }
});

// Todo ponto do código que publica um evento do tempo real ou grava aviso com dados, lido do próprio fonte: chave nova
// num produtor fica vermelha até alguém dizer se ela é de pessoa.
function percorrer(visita: (no: ts.Node, arquivo: string, fonte: ts.SourceFile) => void): void {
  for (const nome of readdirSync("src", { recursive: true }) as string[]) {
    if (!nome.endsWith(".ts")) continue;
    const arquivo = `src/${nome.replaceAll("\\", "/")}`;
    const fonte = ts.createSourceFile(arquivo, readFileSync(arquivo, "utf8"), ts.ScriptTarget.Latest, true);
    const descer = (no: ts.Node): void => { visita(no, arquivo, fonte); ts.forEachChild(no, descer); };
    descer(fonte);
  }
}

function chavesDe(objeto: ts.ObjectLiteralExpression, onde: string): string[] {
  return objeto.properties.map((p) => {
    assert.ok((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && !ts.isComputedPropertyName(p.name), `${onde}: chave não literal`);
    return (p.name as ts.Identifier).text;
  });
}

test("T-USR-81b todo ponto que publica no tempo real usa só chaves da lista", () => {
  const nomes = new Set<string>(broker.FIELD_OPS_REALTIME_EVENT_NAMES);
  const vistos: string[] = [];
  let publicacoesDoAceite = 0;
  percorrer((no, arquivo) => {
    if (!ts.isCallExpression(no) || !/^(publishDomainEvent|publish)$/.test(no.expression.getText()) || no.arguments.length < 2) return;
    const usados: string[] = [];
    const juntar = (n: ts.Node): void => { if (ts.isStringLiteral(n) && nomes.has(n.text)) usados.push(n.text); ts.forEachChild(n, juntar); };
    juntar(no.arguments[0]!);
    if (usados.length === 0) return;
    const corpo = no.arguments[1]!;
    assert.ok(ts.isObjectLiteralExpression(corpo), `${arquivo}: corpo não literal`);
    for (const nome of usados) {
      const { publicas, identidades } = broker.FIELD_OPS_REALTIME_ALLOWLIST[nome as broker.FieldOpsRealtimeEventName];
      assert.deepEqual(chavesDe(corpo, arquivo).sort(), [...publicas, ...identidades].sort(), `${arquivo}: ${nome}`);
      vistos.push(nome);
      let metodo: ts.Node | undefined = no.parent;
      while (metodo && !ts.isMethodDeclaration(metodo)) metodo = metodo.parent;
      if (arquivo === "src/modules/field-dispatch/field-dispatch.service.ts"
        && metodo && ts.isMethodDeclaration(metodo) && metodo.name.getText() === "acceptAsTechnician") {
        assert.equal(nome, "field_dispatch.status_changed");
        publicacoesDoAceite += 1;
      }
    }
  });
  // Um ponto publica cancelamento ou mudança de situação; o 12º é o aceite do técnico, inclusive tardio.
  assert.equal(vistos.length, 12);
  assert.equal(publicacoesDoAceite, 1);
  assert.deepEqual([...new Set(vistos)].sort(), [...nomes].sort());
});

test("T-USR-84 nenhuma lista deixa passar pessoa sem conferência", async () => {
  for (const name of DOMAIN_EVENT_NAMES) {
    const entregue = broker.sanitizeFieldOpsRealtimeEvent(evento(name, { x_user_id: "x", entity_id: "e" }));
    if (entregue) assert.doesNotMatch(JSON.stringify(entregue), /autor-oculto|x_user_id/, name);

    const repositorio = new InMemoryNotificationRepository();
    repositorio.setRecipientCandidatesForTests("org", [{ userId: "gestor", status: "active", roles: ["manager"], permissions: ["checklist_runs:read"] }]);
    const avisos = await new NotificationService(repositorio, new NotificationRecipientResolver(repositorio))
      .createFromDomainEvent(evento(name, { runId: "r", templateId: "t", status: "completed", x_user_id: "x" }));
    for (const aviso of avisos) {
      const lista: readonly string[] = NOTIFICATION_METADATA_ALLOWLIST[aviso.type as keyof typeof NOTIFICATION_METADATA_ALLOWLIST];
      assert.deepEqual(Object.keys(aviso.metadata).filter((chave) => !lista.includes(chave)), [], name);
      assert.doesNotMatch(JSON.stringify(aviso.metadata), /autor-oculto/, name);
    }
    assert.equal(avisos.length, /^checklist_run\.(completed|divergence_reported|acknowledgement_created)$/.test(name) ? 1 : 0, name);
  }

  for (const [name, { publicas, identidades }] of Object.entries(broker.FIELD_OPS_REALTIME_ALLOWLIST)) {
    assert.deepEqual(publicas.filter((chave) => PESSOA.test(chave)), [], `${name}: pessoa na lista de públicas`);
    assert.deepEqual(identidades.filter((chave) => !PESSOA.test(chave)), [], name);
  }
  assert.deepEqual(ENVELOPE.filter((chave) => PESSOA.test(chave)), []);
  assert.deepEqual(Object.keys(NOTIFICATION_METADATA_ALLOWLIST).sort(), [...NOTIFICATION_TYPES].sort());
  assert.deepEqual(Object.values(NOTIFICATION_METADATA_ALLOWLIST).flat().filter((chave) => PESSOA.test(chave)), []);
});

test("T-USR-84b todo ponto que grava aviso usa só chaves da lista do tipo", () => {
  const listas = NOTIFICATION_METADATA_ALLOWLIST as Readonly<Record<string, readonly string[]>>;
  const literais: string[] = [];
  const dinamicos: string[] = [];
  percorrer((no, arquivo, fonte) => {
    if (!ts.isObjectLiteralExpression(no)) return;
    const campo = (nome: string) => no.properties.find((p) => p.name?.getText(fonte) === nome);
    const [tipo, dados] = [campo("type"), campo("metadata")];
    if (!campo("recipientUserId") || !campo("title") || !tipo) return;
    const valor = ts.isPropertyAssignment(tipo) ? tipo.initializer : undefined;
    if (!valor || !ts.isStringLiteral(valor)) { dinamicos.push(arquivo); if (!dados) return; }
    if (!dados || !ts.isPropertyAssignment(dados) || !ts.isObjectLiteralExpression(dados.initializer)) return;
    const usadas = chavesDe(dados.initializer, arquivo);
    const permitidas = valor && ts.isStringLiteral(valor) ? listas[valor.text] : Object.entries(listas).filter(([t]) => /^(approval|scheduled)\./.test(t)).flatMap(([, l]) => l);
    assert.ok(permitidas, `${arquivo}: tipo fora da lista`);
    // Chave INTERNA: fica no banco para decidir, na leitura, quem vê o conteúdo do aviso. Nunca entra na lista de saída.
    const internas = arquivo === "src/modules/authority/authority-removal-triage.notice.ts" ? ["removalContentYardId"] : [];
    assert.deepEqual(Object.values(listas).flat().filter((chave) => internas.includes(chave)), [], `${arquivo}: chave interna na lista de saída`);
    assert.deepEqual(usadas.filter((chave) => !permitidas.includes(chave) && !internas.includes(chave)), [], arquivo);
    if (valor && ts.isStringLiteral(valor)) literais.push(valor.text);
  });
  assert.equal(literais.length, 14, literais.join(" "));
  // Tipo montado em execução: cada um destes lugares foi lido, e os tipos deles estão na lista.
  assert.deepEqual([...new Set(dinamicos)].sort(), [
    "src/modules/authority/authority-removal-triage.notice.ts",
    "src/modules/notifications/notification-prisma.repository.ts",
    "src/modules/notifications/notification.repository.ts",
    "src/modules/notifications/notification.service.ts",
    "src/modules/notifications/scheduled-notification.service.ts",
    "src/modules/provider-connections/provider-change-notices.ts", // F3b: três tipos de mudança de conta, com seletor próprio.
    "src/modules/work-orders/approval.service.ts",
  ]);
});

test("T-USR-83 (forma) o aviso antigo sai sem a identidade gravada nele", () => {
  const aviso = (type: string, metadata: Record<string, unknown>) =>
    toNotificationDto({
      id: "a", tenantId: "org", recipientUserId: "gestor", type, title: "t", message: "m", severity: "info", status: "unread",
      metadata, createdAt: new Date(), updatedAt: new Date(),
    }).metadata;
  assert.deepEqual(aviso("checklist_run.completed", { runId: "r", actorId: "autor-oculto", status: { por: "autor-oculto" } }), { runId: "r" });
  assert.deepEqual(aviso("tipo.antigo", { runId: "r", actorId: "autor-oculto" }), {});
  assert.deepEqual(aviso("toString", { length: 1 }), {});
});
