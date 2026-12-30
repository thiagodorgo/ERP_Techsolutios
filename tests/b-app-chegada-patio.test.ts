import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

// B-APP-PONTA-A-PONTA, FP-3 (CA-3-2): "Cheguei no pátio" chega pela fila do app (`work_order.yard_arrival`) e vira um
// evento na linha do tempo da OS. Só o técnico da OS registra, o reenvio não duplica, a coleta vem antes, e a situação da
// OS não muda. Pelo lote real, em memória (o `env` é congelado no 1º import de src).
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const CHEGADA = "work_order.yard_arrival";
const EVENTO = "work_order_yard_arrival";
const HORA_DO_APARELHO = "2026-12-27T17:32:00.000Z";

async function montar() {
  const [workOrders, checklists, { resolvePermissionsForRoles }, sync] = await Promise.all([
    import("../src/modules/work-orders/work-order.service.js"),
    import("../src/modules/checklists/checklist.service.js"),
    import("../src/modules/core-saas/permissions/catalog.js"),
    import("../src/modules/mobile/mobile-work-order-sync.js"),
  ]);
  workOrders.resetWorkOrderRuntimeForTests();
  checklists.resetChecklistRuntimeForTests();
  sync.resetMobileWorkOrderSyncRuntimeForTests();

  const tenantId = randomUUID();
  const ator = (papel: string, organizacao = tenantId) =>
    ({
      tenantId: organizacao,
      userId: randomUUID(),
      roles: [papel],
      permissions: resolvePermissionsForRoles([papel as never]),
    }) as never as { tenantId: string; userId: string; permissions: string[] };
  const gestor = ator("manager");
  const tecnico = ator("field_technician");

  const ordens = workOrders.createMemoryWorkOrderService();
  const vistorias = checklists.createMemoryChecklistService();
  const atorVistoria = { tenantId, userId: gestor.userId, permissions: ["checklist_runs:execute_collection_exception"] };
  const modelo = await vistorias.createTemplate(atorVistoria, {
    name: "Vistoria do veículo",
    type: "towing_collection",
    schema: {},
    components: [
      { type: "observation", label: "Observações", required: false, config: {}, validationRules: {}, visibilityRules: {} },
    ],
  });
  await vistorias.publishTemplate(atorVistoria, modelo.id, undefined, regraSemEfeito());

  const vistoria = (os: string, role: "collection" | "delivery") =>
    vistorias.createRun(atorVistoria, {
      checklistId: modelo.id,
      clientRunKey: `dispatch:${os}:${modelo.id}:${role}`,
      relatedEntityType: "work_order",
      relatedEntityId: os,
      role,
      answers: [],
      collectionJustification: "Não foi possível concluir no local.",
    });
  const concluirVistoria = (id: string) => vistorias.completeRun(atorVistoria, id, { hasDivergence: false });
  const novaOs = async () => {
    const os = await ordens.create(gestor as never, { title: "Reboque leve", serviceDetails: { is_vehicle: false } });
    await ordens.assign(gestor as never, os.id, { userId: tecnico.userId });
    return os.id;
  };
  /** A OS do técnico com a coleta concluída e a entrega ainda em aberto: a perna "a caminho do pátio". */
  const aCaminhoDoPatio = async () => {
    const os = await novaOs();
    await concluirVistoria((await vistoria(os, "collection")).id);
    await vistoria(os, "delivery");
    return os;
  };
  const enviar = async (quem: unknown, os: string, id: string = randomUUID(), extra: Record<string, unknown> = {}) => {
    const r = await sync.syncMobileWorkOrderActions(
      quem as never,
      {
        client_batch_id: randomUUID(),
        actions: [
          {
            client_action_id: id,
            type: CHEGADA,
            local_created_at: HORA_DO_APARELHO,
            payload: { work_order_id: os, metadata: { source: "mobile_offline", occurred_at: HORA_DO_APARELHO }, ...extra },
          },
        ],
      },
      async () => ordens,
    );
    const [acao] = [...r.accepted, ...r.rejected, ...r.conflicts, ...r.already_applied];
    return { status: acao!.status, motivo: acao!.error?.reason, conflito: acao!.conflict?.conflict_type, acao: acao! };
  };
  const eventos = async (os: string) =>
    (await workOrders.getMemoryWorkOrderRepositoryForTests().listTimeline(tenantId, os)).filter((e) => e.eventType === EVENTO);

  return {
    ordens, gestor, tecnico, ator, novaOs, vistoria, concluirVistoria, aCaminhoDoPatio, enviar, eventos,
    reiniciar: () => sync.resetMobileWorkOrderSyncRuntimeForTests(),
  };
}

test("CP1 — o técnico da OS registra a chegada: 1 evento com a hora do aparelho e a do servidor; a situação não muda", async () => {
  const c = await montar();
  const os = await c.aCaminhoDoPatio();
  const antes = (await c.ordens.get(c.gestor as never, os)).status;
  const inicio = Date.now();
  const id = randomUUID();

  const r = await c.enviar(c.tecnico, os, id, { tenant_id: randomUUID(), reported_by_user_id: c.gestor.userId, reason: "intruso" });

  assert.equal(r.status, "accepted", JSON.stringify(r.acao));
  const gravados = await c.eventos(os);
  assert.equal(gravados.length, 1);
  assert.equal(gravados[0]!.message, "Chegada ao pátio registrada pelo técnico.");
  assert.equal(gravados[0]!.actorUserId, c.tecnico.userId, "o ator vem do token, nunca do corpo");
  assert.deepEqual(gravados[0]!.metadata, { source: "mobile_sync", client_action_id: id, occurred_at: HORA_DO_APARELHO });
  assert.ok(new Date(gravados[0]!.createdAt).getTime() >= inicio, "a hora do servidor é a da gravação");
  assert.equal((await c.ordens.get(c.gestor as never, os)).status, antes);
});

test("CP2 — o reenvio da mesma ação não duplica, com o recibo em memória e depois de reiniciar o servidor", async () => {
  const c = await montar();
  const os = await c.aCaminhoDoPatio();
  const id = randomUUID();
  assert.equal((await c.enviar(c.tecnico, os, id)).status, "accepted");
  assert.equal((await c.enviar(c.tecnico, os, id)).status, "already_applied");
  c.reiniciar();
  assert.equal((await c.enviar(c.tecnico, os, id)).status, "accepted");
  assert.equal((await c.eventos(os)).length, 1);
});

test("CP3 — dez envios simultâneos da mesma ação gravam um evento só", async () => {
  const c = await montar();
  const os = await c.aCaminhoDoPatio();
  const id = randomUUID();
  const todos = await Promise.all(Array.from({ length: 10 }, () => c.enviar(c.tecnico, os, id)));
  assert.ok(todos.every((r) => r.status === "accepted"), JSON.stringify(todos.map((r) => r.status)));
  assert.equal((await c.eventos(os)).length, 1);
});

test("CP4 — técnico de fora é recusado e nada é gravado; o ex-técnico vira conflito", async () => {
  const c = await montar();
  const os = await c.aCaminhoDoPatio();
  const deFora = c.ator("field_technician");
  const r = await c.enviar(deFora, os);
  assert.equal(r.status, "rejected", JSON.stringify(r.acao));
  assert.equal(r.motivo, "not_assigned_to_actor");
  assert.equal((await c.eventos(os)).length, 0);

  await c.ordens.assign(c.gestor as never, os, { userId: deFora.userId });
  const ex = await c.enviar(c.tecnico, os);
  assert.equal(ex.status, "conflict", JSON.stringify(ex.acao));
  assert.equal(ex.conflito, "assignment_changed_pending_review");
  assert.equal((await c.eventos(os)).length, 0);
});

test("CP5 — OS de outra organização responde igual à inexistente e nada é gravado", async () => {
  const c = await montar();
  const os = await c.aCaminhoDoPatio();
  for (const papel of ["field_technician", "manager"]) {
    const deOutra = c.ator(papel, randomUUID());
    const alheia = await c.enviar(deOutra, os);
    const inexistente = await c.enviar(deOutra, randomUUID());
    assert.equal(alheia.status, "rejected", papel);
    assert.equal(alheia.motivo, "not_found", papel);
    assert.deepEqual(alheia.acao.error, inexistente.acao.error);
  }
  assert.equal((await c.eventos(os)).length, 0);
});

test("CP6 — sem work_orders:status a ação é recusada, mesmo para o técnico da OS", async () => {
  const c = await montar();
  const os = await c.aCaminhoDoPatio();
  const semPermissao = { ...c.tecnico, permissions: ["work_orders:read", "field_dispatch:update"] };
  const r = await c.enviar(semPermissao, os);
  assert.equal(r.status, "rejected", JSON.stringify(r.acao));
  assert.equal(r.motivo, "permission_required");
  assert.equal((await c.eventos(os)).length, 0);
});

test("CP7 — a coleta vem antes: em aberto, ausente ou só com a entrega concluída, recusa reenviável; concluída a coleta, a MESMA ação entra", async () => {
  const c = await montar();
  const semVistoria = await c.novaOs();
  assert.equal((await c.enviar(c.tecnico, semVistoria)).motivo, "collection_checklist_pending");

  const os = await c.novaOs();
  const coleta = await c.vistoria(os, "collection");
  await c.concluirVistoria((await c.vistoria(os, "delivery")).id);
  const id = randomUUID();
  const r = await c.enviar(c.tecnico, os, id);
  assert.equal(r.status, "rejected", "conflito pararia a ação no aparelho; a recusa volta no passe seguinte");
  assert.equal(r.motivo, "collection_checklist_pending");
  assert.equal((await c.eventos(os)).length, 0);

  await c.concluirVistoria(coleta.id);
  assert.equal((await c.enviar(c.tecnico, os, id)).status, "accepted");
  assert.equal((await c.eventos(os)).length, 1);
});

test("CP8 — OS encerrada não recebe chegada nova, mas o reenvio da chegada já gravada é aceito", async () => {
  const c = await montar();
  const os = await c.aCaminhoDoPatio();
  const id = randomUUID();
  assert.equal((await c.enviar(c.tecnico, os, id)).status, "accepted");
  await c.ordens.cancel(c.gestor as never, os, { reason: "Cliente desistiu", financial_decision: "keep" } as never);
  c.reiniciar();
  assert.equal((await c.enviar(c.tecnico, os, id)).status, "accepted");
  assert.equal((await c.enviar(c.tecnico, os)).motivo, "work_order_closed");
  assert.equal((await c.eventos(os)).length, 1);
});

test("CP9 — gestão que lê e altera a OS, mas não é o técnico dela, é recusada como o nunca-técnico; atribuída a ela, a chegada entra; trocado o técnico, vira conflito", async () => {
  const c = await montar();
  for (const papel of ["manager", "tenant_admin", "operator", "field_dispatcher"]) {
    const os = await c.aCaminhoDoPatio();
    const gestao = c.ator(papel);
    assert.equal((await c.ordens.getForMutation(gestao as never, os)).id, os, `${papel}: alcança a OS`);

    const r = await c.enviar(gestao, os);
    assert.equal(r.status, "rejected", `${papel}: ${JSON.stringify(r.acao)}`);
    assert.equal((await c.eventos(os)).length, 0, papel);
    const esperado = await c.enviar(c.ator("field_technician"), os);
    if (gestao.permissions.includes("work_orders:status")) assert.deepEqual(r.acao.error, esperado.acao.error, papel);
    else assert.equal(r.motivo, "permission_required", papel);
  }

  const os = await c.aCaminhoDoPatio();
  assert.equal((await c.enviar(c.gestor, os)).motivo, "not_assigned_to_actor");
  await c.ordens.assign(c.gestor as never, os, { userId: c.gestor.userId });
  assert.equal((await c.enviar(c.gestor, os)).status, "accepted");
  assert.equal((await c.eventos(os)).length, 1);
  await c.ordens.assign(c.gestor as never, os, { userId: c.tecnico.userId });
  const ex = await c.enviar(c.gestor, os);
  assert.equal(ex.status, "conflict", JSON.stringify(ex.acao));
  assert.equal(ex.conflito, "assignment_changed_pending_review");
  assert.equal((await c.eventos(os)).length, 1);
});

test("CP10 — a OS muda de técnico entre a conferência e a trava: a chegada vira conflito e nada é gravado; a já gravada segue aceita", async () => {
  const c = await montar();
  const { getMemoryWorkOrderRepositoryForTests } = await import("../src/modules/work-orders/work-order.service.js");
  const repositorio = getMemoryWorkOrderRepositoryForTests();
  const unidade = repositorio.runFieldRequestUnit.bind(repositorio);
  const novoTecnico = c.ator("field_technician");
  /** Barreira: a atribuição ao outro técnico termina depois da 1ª conferência e antes de a unidade abrir. */
  const enviarComTrocaNoMeio = async (quem: unknown, os: string, id?: string) => {
    let trocas = 0;
    repositorio.runFieldRequestUnit = (async (...args: Parameters<typeof unidade>) => {
      trocas += 1;
      await c.ordens.assign(c.gestor as never, os, { userId: novoTecnico.userId });
      return unidade(...args);
    }) as typeof repositorio.runFieldRequestUnit;
    try {
      const r = await c.enviar(quem, os, id);
      assert.equal(trocas, 1, "a primeira conferência passou e a unidade abriu");
      return r;
    } finally {
      delete (repositorio as { runFieldRequestUnit?: unknown }).runFieldRequestUnit;
    }
  };

  for (const quem of [c.tecnico, c.gestor]) {
    const os = await c.aCaminhoDoPatio();
    await c.ordens.assign(c.gestor as never, os, { userId: quem.userId });
    const r = await enviarComTrocaNoMeio(quem, os);
    assert.equal((await c.eventos(os)).length, 0, "a chegada foi gravada por quem não é mais o técnico");
    assert.equal(r.status, "conflict", JSON.stringify(r.acao));
    assert.equal(r.conflito, "assignment_changed_pending_review");
    assert.equal(r.motivo, "not_assigned_to_actor");
    assert.equal((await c.enviar(novoTecnico, os)).status, "accepted", "o técnico atual registra");
  }

  const os = await c.aCaminhoDoPatio();
  const id = randomUUID();
  assert.equal((await c.enviar(c.tecnico, os, id)).status, "accepted");
  c.reiniciar();
  assert.equal((await enviarComTrocaNoMeio(c.tecnico, os, id)).status, "accepted", "o reenvio só confirma o que já está gravado");
  assert.equal((await c.eventos(os)).length, 1);
});
