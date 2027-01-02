import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

// O `checklistId` da LISTA de OS só sai quando o técnico tem vistoria que termina no app: com o id, o app instalado
// trava o "Concluir OS" até haver coleta concluída naquele aparelho. Tudo pelo app real (`createApp`), em memória, com a
// lista que o app pede. VERMELHO-CONTROLE: com o DTO devolvendo `workOrder.checklistId` cru, os casos sem caminho falham.

type Fase = "collection" | "delivery";
type Resposta = { status: number; body: any };

async function withApi(
  callback: (ctx: {
    req(caminho: string, opcoes?: { method?: string; headers?: Record<string, string>; body?: unknown }): Promise<Resposta>;
    tecnico: Record<string, string>;
    gestor: Record<string, string>;
    modelo(): Promise<{ id: string; arquivar(): Promise<void> }>;
    os(opcoes: { servico?: string; fases?: readonly Fase[]; modelo: string; despachar?: boolean }): Promise<string>;
    vistoria(os: string, fase: Fase): Promise<string>;
    concluirVistoria(os: string, fase: Fase, quem: Record<string, string>): Promise<void>;
    naLista(os: string, headers?: Record<string, string>): Promise<any>;
    consultas(): { chamadas: number; ids: readonly string[]; tenant?: string };
  }) => Promise<void>,
): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, workOrders, fieldDispatch, checklists, serviceCatalog, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] =
    await Promise.all([
      import("../src/app.js"),
      import("../src/modules/work-orders/index.js"),
      import("../src/modules/field-dispatch/index.js"),
      import("../src/modules/checklists/checklist.service.js"),
      import("../src/modules/service-catalog/service-catalog.service.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
  workOrders.resetWorkOrderRuntimeForTests();
  fieldDispatch.resetFieldDispatchRuntimeForTests();
  checklists.resetChecklistRuntimeForTests();
  serviceCatalog.resetServiceCatalogRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "App vistoria", modules: ["work_orders", "field_operations", "tenant_checklist", "checklists", "service_catalog", "registry"] });
  const usuario = (nome: string, role: string) =>
    core.createUser({ tenantId: tenant.id, name: nome, email: `${nome}-${randomUUID().slice(0, 8)}@example.test`, roles: [role] as never });
  const uTecnico = usuario("tecnico", "field_technician");
  const uGestor = usuario("gestor", "manager");
  const h = (userId: string, role: string) => ({ "x-tenant-id": tenant.id, "x-user-id": userId, "x-role": role });
  const tecnico = h(uTecnico.id, "field_technician");
  const gestor = h(uGestor.id, "manager");

  const repositorio = checklists.getMemoryChecklistRepositoryForTests();
  const registro: { chamadas: number; ids: readonly string[]; tenant?: string } = { chamadas: 0, ids: [] };
  const original = repositorio.listRunPhasesForWorkOrders;
  repositorio.listRunPhasesForWorkOrders = async (tenantId, ids) => {
    registro.chamadas += 1;
    registro.ids = ids;
    registro.tenant = tenantId;
    return original.call(repositorio, tenantId, ids);
  };

  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const req = async (caminho: string, opcoes: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Resposta> => {
    const response = await fetch(`${base}${caminho}`, {
      method: opcoes.method ?? "GET",
      headers: { "content-type": "application/json", ...opcoes.headers },
      body: opcoes.body === undefined ? undefined : JSON.stringify(opcoes.body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const servico = checklists.createMemoryChecklistService();
  const ator = { tenantId: tenant.id, userId: uGestor.id, permissions: ["checklist_runs:execute_collection_exception"] };
  const catalogos = new Map<string, string>();
  const vistorias = async (os: string) => servico.listRunsForWorkOrder(ator, os, undefined, { roleAware: true });
  const vistoria = async (os: string, fase: Fase) => {
    const run = (await vistorias(os)).find((r) => r.role === fase);
    assert.ok(run, `a OS não tem vistoria de ${fase}`);
    return run.id;
  };

  try {
    await callback({
      req,
      tecnico,
      gestor,
      vistoria,
      consultas: () => registro,
      async modelo() {
        const criado = await servico.createTemplate(ator, {
          name: "Vistoria do Veículo",
          type: "towing_collection",
          schema: {},
          components: [{ type: "observation", label: "Observações", required: false, config: {}, validationRules: {}, visibilityRules: {} }],
        } as never);
        await servico.publishTemplate(ator, criado.id, undefined, regraSemEfeito());
        return { id: criado.id, arquivar: () => servico.archiveTemplate(ator, criado.id) };
      },
      async os({ servico: tipo = "reboque", fases = ["collection", "delivery"], modelo, despachar = true }) {
        if (!catalogos.has(tipo)) {
          const criado = await req("/service-catalog", {
            method: "POST",
            headers: gestor,
            body: { code: `S-${randomUUID().slice(0, 8)}`, name: `Serviço ${tipo}`, service_type: tipo, requires_destination: false, category: "assistance", pricing_mode: "on_estimate", is_vehicle_service: false },
          });
          assert.equal(criado.status, 201, JSON.stringify(criado.body));
          catalogos.set(tipo, criado.body.data.id);
        }
        const criada = await req("/work-orders", {
          method: "POST",
          headers: gestor,
          body: { title: "OS", serviceCatalogId: catalogos.get(tipo), service_details: { is_vehicle: false }, checklists: fases.map((role) => ({ checklistId: modelo, role })) },
        });
        assert.equal(criada.status, 201, JSON.stringify(criada.body));
        const id = criada.body.data.id as string;
        if (despachar) {
          const despacho = await req("/operations/dispatches", { method: "POST", headers: gestor, body: { workOrderId: id, operatorUserId: uTecnico.id } });
          assert.equal(despacho.status, 201, JSON.stringify(despacho.body));
        } else {
          // Atribuição direta, sem passar pelo despacho: a OS é do técnico e nenhuma vistoria nasce.
          const atribuida = await workOrders.getMemoryWorkOrderRepositoryForTests().assign({
            tenantId: tenant.id,
            workOrderId: id,
            operatorId: uTecnico.id,
            userId: uTecnico.id,
            message: "Atribuída",
            assignedBy: uGestor.id,
            event: { fromStatus: criada.body.data.status, actorUserId: uGestor.id, message: "Atribuída", metadata: {} },
          });
          assert.ok(atribuida);
        }
        return id;
      },
      async concluirVistoria(os, fase, quem) {
        const id = await vistoria(os, fase);
        if (quem === gestor) {
          const justificada = await req(`/mobile/checklist-runs/${id}/collection-justification`, { method: "POST", headers: quem, body: { reason: "Feita pelo escritório." } });
          assert.ok(justificada.status < 300, JSON.stringify(justificada.body));
        }
        const feita = await req(`/mobile/checklist-runs/${id}/complete`, { method: "POST", headers: quem, body: {} });
        assert.ok(feita.status < 300, JSON.stringify(feita.body));
      },
      async naLista(os, headers = tecnico) {
        const lista = await req("/work-orders?limit=100", { headers });
        assert.equal(lista.status, 200, JSON.stringify(lista.body));
        const item = lista.body.items.find((i: { id: string }) => i.id === os);
        assert.ok(item, "a OS não veio na lista");
        assert.equal("checklistId" in item, true, "a chave checklistId precisa sair sempre");
        return item;
      },
    });
  } finally {
    repositorio.listRunPhasesForWorkOrders = original;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("caminho normal do reboque: o id fica na coleta e na entrega, e sai quando não há mais vistoria a fazer", async () => {
  await withApi(async (c) => {
    const { id: modelo } = await c.modelo();
    const os = await c.os({ modelo });
    const item = await c.naLista(os);
    assert.equal(item.serviceKind, "tow");
    assert.equal(item.checklistId, modelo, "coleta aberta");

    await c.concluirVistoria(os, "collection", c.tecnico);
    assert.equal((await c.naLista(os)).checklistId, modelo, "coleta do técnico concluída: a entrega continua aparecendo");

    await c.concluirVistoria(os, "delivery", c.tecnico);
    assert.equal((await c.naLista(os)).checklistId, null, "tudo concluído");
  });
});

test("APPV-01: quem executa a OS mas não pode vistoriar não recebe o id; cada permissão da vistoria conta", async () => {
  await withApi(async (c) => {
    const { resolvePermissionsForRoles } = await import("../src/modules/core-saas/permissions/catalog.js");
    const todas = resolvePermissionsForRoles(["field_technician"]) as readonly string[];
    const { id: modelo } = await c.modelo();
    const os = await c.os({ modelo });
    const com = (permissoes: readonly string[]) => ({ ...c.tecnico, "x-permissions": permissoes.join(",") });
    assert.equal((await c.naLista(os, com(todas))).checklistId, modelo);
    for (const falta of ["mobile:tow:access", "screen:mobile.towInspection", "checklist_runs:read", "checklist_runs:update", "checklist_runs:complete"]) {
      assert.ok(todas.includes(falta), `o técnico de campo tem ${falta}`);
      assert.equal((await c.naLista(os, com(todas.filter((p) => p !== falta)))).checklistId, null, `sem ${falta}`);
    }
  });
});

test("APPV-02: modelo arquivado sem vistoria viva não manda o id; com a vistoria viva o formulário abre e o id vai", async () => {
  await withApi(async (c) => {
    const vivo = await c.modelo();
    const comRun = await c.os({ modelo: vivo.id });
    await vivo.arquivar();
    assert.equal((await c.naLista(comRun)).checklistId, vivo.id);
    assert.equal((await c.req(`/mobile/checklists/${vivo.id}/render`, { headers: c.tecnico })).status, 200);

    const morto = await c.modelo();
    const semRun = await c.os({ modelo: morto.id, despachar: false });
    await morto.arquivar();
    assert.equal((await c.req(`/mobile/checklists/${morto.id}/render`, { headers: c.tecnico })).status, 404);
    assert.equal((await c.naLista(semRun)).checklistId, null);
  });
});

test("APPV-03: coleta concluída pelo escritório na web não trava a OS; com entrega aberta, a entrega aparece e depois libera", async () => {
  await withApi(async (c) => {
    const { id: modelo } = await c.modelo();
    const soColeta = await c.os({ modelo, fases: ["collection"] });
    await c.concluirVistoria(soColeta, "collection", c.gestor);
    assert.equal((await c.naLista(soColeta)).checklistId, null);

    const comEntrega = await c.os({ modelo });
    await c.concluirVistoria(comEntrega, "collection", c.gestor);
    assert.equal((await c.naLista(comEntrega)).checklistId, modelo, "a entrega aberta precisa aparecer no app");
    await c.concluirVistoria(comEntrega, "delivery", c.tecnico);
    assert.equal((await c.naLista(comEntrega)).checklistId, null);
  });
});

test("sem despacho não há vistoria a baixar: sem id; prestador: id só com a coleta aberta", async () => {
  await withApi(async (c) => {
    const { id: modelo } = await c.modelo();
    assert.equal((await c.naLista(await c.os({ modelo, despachar: false }))).checklistId, null);

    const prestador = await c.os({ modelo, servico: "socorro" });
    const item = await c.naLista(prestador);
    assert.equal(item.serviceKind, "provider");
    assert.equal(item.checklistId, modelo);
    await c.concluirVistoria(prestador, "collection", c.tecnico);
    // A tela do prestador não mostra entrega: manter o id só travaria.
    assert.equal((await c.naLista(prestador)).checklistId, null);
  });
});

test("uma consulta por página, com a organização; quem não vistoria no app não gera consulta e recebe null", async () => {
  await withApi(async (c) => {
    const { id: modelo } = await c.modelo();
    const ids = [await c.os({ modelo }), await c.os({ modelo }), await c.os({ modelo })];
    const antes = c.consultas().chamadas;
    await c.naLista(ids[0]!);
    assert.equal(c.consultas().chamadas - antes, 1);
    assert.deepEqual([...c.consultas().ids].sort(), [...ids].sort());
    assert.equal(c.consultas().tenant, c.tecnico["x-tenant-id"]);

    assert.equal((await c.naLista(ids[0]!, c.gestor)).checklistId, null);
    assert.equal(c.consultas().chamadas - antes, 1);
    const detalhe = await c.req(`/work-orders/${ids[0]}`, { headers: c.gestor });
    assert.equal(detalhe.body.data.checklistId, modelo, "o vínculo continua no detalhe");
  });
});

test("a regra, caso a caso", async () => {
  const { appInspectionChecklistId } = await import("../src/modules/work-orders/work-order-app-inspection.js");
  const run = (role: string | null, status: string, templateId = "m") => ({ workOrderId: "o", templateId, role, status });
  const id = (runs: ReturnType<typeof run>[], tipo: "tow" | "provider" | "unknown" = "tow") => appInspectionChecklistId({ checklistId: "m" }, runs, tipo);
  assert.equal(id([run(null, "in_progress")]), "m", "vistoria anterior à fase");
  assert.equal(id([run("generic", "in_progress")], "unknown"), "m");
  for (const status of ["completed", "completed_with_divergence", "pending_acknowledgement", "cancelled"]) {
    assert.equal(id([run("collection", status)]), null, status);
    assert.equal(id([run("collection", "completed"), run("delivery", status)]), null, `entrega ${status}`);
  }
  assert.equal(id([run("collection", "completed"), run("collection", "in_progress")]), "m", "vistoria reaberta");
  assert.equal(id([run("collection", "in_progress", "outro")]), null, "coleta de modelo que não é o da OS");
  assert.equal(id([run("collection", "completed"), run("delivery", "in_progress", "outro")]), "m", "a entrega pode ter outro modelo");
  assert.equal(id([run("custody_yard", "in_progress")]), null);
  assert.equal(id([run("delivery", "in_progress")], "provider"), null);
  assert.equal(appInspectionChecklistId({}, [run("collection", "in_progress")], "tow"), null);
});
