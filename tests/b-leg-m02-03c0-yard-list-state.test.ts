// B-LEG-M02-03c-0 — a LISTA estreita de custódias ganha os nomes da própria organização e a situação da
// vistoria de entrada (EMENDA 03c-M, fatia 03c-0 SÓ SERVIDOR). T-14, T-15 e T-16 do checklist da fatia,
// em memória + HTTP real, no molde de tests/b-leg-m02-03-yard-mobile.test.ts.
//
//   T-14 · nomes do pátio, do setor e da UOP vêm da organização do ator; sem cadastro ficam null; nome de
//          outra organização registrado para o MESMO id nunca aparece (sentinela).
//   T-15 · entry_inspection_run_id/entry_inspection_status de cada item são EXATAMENTE o currentRun que o
//          available devolve para o mesmo processo e ator: sem run, em andamento, concluída, reaberta
//          (vale a run corrente, não a raiz) e cancelada.
//   T-16 · o filtro entry_inspection_status une (cada processo uma vez), conta o total ANTES da página,
//          respeita o recorte do ator e responde 400 invalid_entry_inspection_status para valor inválido.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ROLE_PERMISSIONS, resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

type Json = Record<string, any>;

const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

const COMPONENTES = [
  { componentKey: "estado_geral", type: "single_choice", label: "Estado geral", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} },
  { componentKey: "km", type: "observation", label: "Quilometragem", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "observacao", type: "observation", label: "Observação", required: false, config: {}, validationRules: {}, visibilityRules: {} },
];

let mods: any;

// Servidores abertos por withListApi: se a SEMENTE falhar antes do callback, o finally abaixo ainda fecha —
// sem isto o processo não sai (o vermelho-controle de 11/12 deixou o servidor vivo e o runner pendurado).
const openServers = new Set<Server>();
after(async () => {
  for (const server of openServers) await closeServer(server);
  openServers.clear();
});

async function carregar(): Promise<any> {
  if (mods) return mods;
  const [app, coreSaas, memoryAdapter, store, linkService, sync, checklists] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/impound/impound.checklist-link.service.js"),
    import("../src/modules/mobile/mobile-checklist-sync.js"),
    import("../src/modules/checklists/index.js"),
  ]);
  mods = { app, coreSaas, memoryAdapter, store, linkService, sync, checklists };
  return mods;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function requestJson(
  baseUrl: string,
  caminho: string,
  opcoes: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
): Promise<{ readonly status: number; readonly body: Json }> {
  const resposta = await fetch(`${baseUrl}${caminho}`, {
    method: opcoes.method ?? "GET",
    headers: { "content-type": "application/json", ...opcoes.headers },
    body: opcoes.body === undefined ? undefined : JSON.stringify(opcoes.body),
  });
  return { status: resposta.status, body: (await resposta.json().catch(() => ({}))) as Json };
}

function cabecalhos(tenantId: string, userId: string, papel: string): Record<string, string> {
  return { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": papel };
}

function ator(tenantId: string, userId: string, papel: keyof typeof ROLE_PERMISSIONS): AuthenticatedActor {
  return {
    tenantId,
    userId,
    roles: [papel],
    permissions: resolvePermissionsForRoles([papel]),
    explicitPermissions: false,
  };
}

type Semente = {
  readonly tenantA: { readonly id: string };
  readonly tenantB: { readonly id: string };
  readonly guincheiroA: { readonly id: string };
  readonly guincheiroB: { readonly id: string };
  readonly gestorA: { readonly id: string };
  readonly filialA: string;
  readonly uopA: string;
  readonly patioA: string;
  readonly pNone: string;
  readonly pProgress: string;
  readonly pCompleted: string;
  readonly pReopened: string;
  readonly pCancelled: string;
  readonly pSemNome: string;
  readonly pSemModelo: string;
  readonly processoB: string;
  readonly runProgress: string;
  readonly runCompleted: string;
  readonly runReopenedOriginal: string;
  readonly runReopenedCurrent: string;
  readonly runCancelled: string;
};

type Ctx = {
  readonly baseUrl: string;
  readonly seed: Semente;
  readonly repo: any;
  readonly createYardService: (accessScopes?: unknown) => Promise<any>;
};

const NOME_SETOR_A = "Setor Norte da Organizacao A";
const NOME_UOP_A = "UOP Leste da Organizacao A";
const NOME_PATIO_A = "Patio Central da Organizacao A";
const SENTINELA_BRANCH_B = "NOME-SENTINELA-DA-ORGANIZACAO-B";
const SENTINELA_YARD_B = "PATIO-SENTINELA-DA-ORGANIZACAO-B";

async function withListApi(callback: (ctx: Ctx) => Promise<void>): Promise<void> {
  const m = await carregar();
  const registry = new m.coreSaas.CoreSaasRegistry(new m.store.InMemoryCoreSaasStore());
  const tenantA = registry.createTenant({ name: "Patio Lista A", modules: MODULOS });
  const tenantB = registry.createTenant({ name: "Patio Lista B", modules: MODULOS });
  const guincheiroA = registry.createUser({ tenantId: tenantA.id, name: "Guincheiro A", email: "guincheiro-a@lista.test", roles: ["field_technician"] });
  const guincheiroB = registry.createUser({ tenantId: tenantB.id, name: "Guincheiro B", email: "guincheiro-b@lista.test", roles: ["field_technician"] });
  const gestorA = registry.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@lista.test", roles: ["tenant_admin"] });

  const app = m.app.createApp(new m.memoryAdapter.MemoryCoreSaasAdapter(registry));
  const server = app.listen(0, "127.0.0.1");
  openServers.add(server);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  m.checklists.resetChecklistRuntimeForTests();
  m.sync.resetMobileChecklistSyncRuntimeForTests();
  m.linkService.resetImpoundChecklistLinkRuntimeForTests();

  const repo = m.linkService.getMemoryImpoundChecklistLinkRepositoryForTests();
  const gestorHeaders = cabecalhos(tenantA.id, gestorA.id, "tenant_admin");
  const guincheiroHeaders = cabecalhos(tenantA.id, guincheiroA.id, "field_technician");

  const modelos: Record<string, string> = {};
  for (const tipo of ["TRUCK", "CAR"] as const) {
    const criado = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
      method: "POST",
      headers: gestorHeaders,
      body: { name: `Vistoria de patio ${tipo}`, type: "custom", schema: { vehicleInspectionType: tipo }, components: COMPONENTES },
    });
    assert.equal(criado.status, 201, `cadastro do modelo ${tipo}: ${JSON.stringify(criado.body)}`);
    const publicado = await requestJson(baseUrl, `/api/v1/tenant/checklists/${criado.body.data.id}/publish`, {
      method: "POST",
      headers: gestorHeaders,
      body: { expectedUpdatedAt: criado.body.data.updatedAt, applicability: regraSemEfeito() },
    });
    assert.equal(publicado.status, 200, `publicação do modelo ${tipo}: ${JSON.stringify(publicado.body)}`);
    modelos[tipo] = publicado.body.data.id as string;
    repo.registerYardTemplateForTests(tenantA.id, tipo, "custody_yard", modelos[tipo]);
  }

  const filialA = randomUUID();
  const uopA = randomUUID();
  const patioA = randomUUID();

  // A sentinela de B é registrada PRIMEIRO para o MESMO id: uma leitura cega de organização (M-19) encontraria
  // o nome de B antes do de A e vazaria. A leitura certa resolve por (organização, id).
  repo.registerBranchNameForTests(tenantB.id, filialA, SENTINELA_BRANCH_B);
  repo.registerYardNameForTests(tenantB.id, patioA, SENTINELA_YARD_B);
  repo.registerBranchNameForTests(tenantA.id, filialA, NOME_SETOR_A);
  repo.registerBranchNameForTests(tenantA.id, uopA, NOME_UOP_A);
  repo.registerYardNameForTests(tenantA.id, patioA, NOME_PATIO_A);

  const localizacao = { branchId: filialA, uopId: uopA, yardId: patioA };
  const pNone = randomUUID();
  const pProgress = randomUUID();
  const pCompleted = randomUUID();
  const pReopened = randomUUID();
  const pCancelled = randomUUID();
  const pSemNome = randomUUID();
  const pSemModelo = randomUUID();
  const placas: ReadonlyArray<readonly [string, string, "TRUCK" | "CAR" | "TRAILER", Json]> = [
    [pNone, "NNE0001", "TRUCK", localizacao],
    [pProgress, "PRG0002", "TRUCK", localizacao],
    [pCompleted, "CMP0003", "CAR", localizacao],
    [pReopened, "ROP0004", "TRUCK", localizacao],
    [pCancelled, "CNC0005", "CAR", localizacao],
    [pSemNome, "SMN0006", "TRUCK", {}],
    [pSemModelo, "SMD0007", "TRAILER", localizacao],
  ];
  for (const [processId, placa, tipo, detalhes] of placas) {
    repo.registerYardProcessForTests(tenantA.id, processId, tipo, {
      status: "ACTIVE_CUSTODY",
      hasServiceOrder: false,
      vehiclePlate: placa,
      enteredAt: new Date("2026-12-01T10:00:00.000Z"),
      ...detalhes,
    });
  }

  const processoB = randomUUID();
  repo.registerYardProcessForTests(tenantB.id, processoB, "TRUCK", {
    hasServiceOrder: false,
    vehiclePlate: "BBB0001",
    branchId: filialA,
    yardId: patioA,
  });
  repo.registerYardTemplateForTests(tenantB.id, "TRUCK", "custody_yard", randomUUID());

  async function criarRun(processId: string): Promise<string> {
    const resposta = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: guincheiroHeaders,
      body: {
        client_batch_id: randomUUID(),
        actions: [{
          client_action_id: `yard-${randomUUID()}`,
          type: "checklist.yard_run_create",
          payload: { processId, phase: "entry" },
          local_created_at: "2026-12-01T10:00:00.000Z",
        }],
      },
    });
    const aceitas = resposta.body?.data?.accepted ?? [];
    assert.equal(aceitas.length, 1, `criação da run: ${JSON.stringify(resposta.body)}`);
    return aceitas[0].server_run_id as string;
  }

  async function concluirRun(runId: string): Promise<void> {
    const resposta = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers: guincheiroHeaders,
      body: {
        client_batch_id: randomUUID(),
        actions: [{
          client_action_id: `complete-${randomUUID()}`,
          type: "checklist.complete",
          payload: { run_id: runId, has_divergence: false },
          local_created_at: "2026-12-01T11:00:00.000Z",
        }],
      },
    });
    const aceitas = resposta.body?.data?.accepted ?? [];
    assert.equal(aceitas.length, 1, `conclusão da run: ${JSON.stringify(resposta.body)}`);
    assert.equal(aceitas[0].server_state.run.status, "completed");
  }

  const runProgress = await criarRun(pProgress);
  const runCompleted = await criarRun(pCompleted);
  await concluirRun(runCompleted);
  const runReopenedOriginal = await criarRun(pReopened);
  await concluirRun(runReopenedOriginal);
  const reabertura = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${runReopenedOriginal}/reopen`, {
    method: "POST",
    headers: gestorHeaders,
    body: { reason: "Correcao da vistoria apos conferencia do patio" },
  });
  assert.equal(reabertura.status, 201, `reabertura: ${JSON.stringify(reabertura.body)}`);
  const runReopenedCurrent = reabertura.body.data.run.id as string;
  assert.notEqual(runReopenedCurrent, runReopenedOriginal);
  // A reabertura acima foi pela ROTA real. O espelho em memória do repositório de vínculo só é alimentado
  // pelo caminho de pátio (`rememberChecklistRun`); uma reabertura DIRETA não o sincroniza — limitação do
  // harness em memória, já declarada em tests/b-leg-m02-10a-reopen.test.ts:344, não do produto. No Postgres
  // a cadeia sai da tabela compartilhada e o T-17-db prova a vigente SEM este registro. Aqui a sucessora
  // que o produto acabou de criar é registrada no espelho para que a regra da corrente (currentRunId) seja
  // exercitada em memória; o papel é o herdado da raiz (B-SAN3-14 R-A3), conferido no -db.
  repo.registerChecklistRunForTests({
    id: runReopenedCurrent,
    tenantId: tenantA.id,
    templateId: reabertura.body.data.run.templateId,
    templateVersion: reabertura.body.data.run.templateVersion,
    role: "custody_yard",
    status: reabertura.body.data.run.status,
    relatedEntityType: "impound_process",
    relatedEntityId: pReopened,
    reopenedFromRunId: runReopenedOriginal,
    startedAt: new Date(reabertura.body.data.run.startedAt),
  });
  const runCancelled = await criarRun(pCancelled);
  const cancelamento = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${runCancelled}`, {
    method: "PATCH",
    headers: guincheiroHeaders,
    body: { status: "cancelled" },
  });
  assert.equal(cancelamento.status, 200, `cancelamento: ${JSON.stringify(cancelamento.body)}`);

  try {
    await callback({
      baseUrl,
      repo,
      createYardService: async (accessScopes?: unknown) =>
        new m.linkService.ImpoundChecklistLinkService(
          repo,
          async () => m.checklists.createMemoryChecklistService(),
          ...(accessScopes ? [accessScopes] : []),
        ),
      seed: {
        tenantA, tenantB, guincheiroA, guincheiroB, gestorA,
        filialA, uopA, patioA,
        pNone, pProgress, pCompleted, pReopened, pCancelled, pSemNome, pSemModelo, processoB,
        runProgress, runCompleted, runReopenedOriginal, runReopenedCurrent, runCancelled,
      },
    });
  } finally {
    openServers.delete(server);
    await closeServer(server);
  }
}

async function listar(ctx: Ctx, query = ""): Promise<Json> {
  const resposta = await requestJson(ctx.baseUrl, `/api/v1/mobile/yard-processes${query}`, {
    headers: cabecalhos(ctx.seed.tenantA.id, ctx.seed.guincheiroA.id, "field_technician"),
  });
  assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
  return resposta.body.data;
}

function itemDe(data: Json, processId: string): Json {
  const item = data.items.find((entrada: Json) => entrada.process_id === processId);
  assert.ok(item, `processo ${processId} presente na lista: ${JSON.stringify(data.items)}`);
  return item;
}

// -----------------------------------------------------------------------------------------------------------
// T-14 — nomes da própria organização; null sem cadastro; sentinela de outra organização nunca aparece.
// -----------------------------------------------------------------------------------------------------------

test("T-14 · a lista traz os nomes do pátio, do setor e da UOP da organização", async () => {
  await withListApi(async (ctx) => {
    const data = await listar(ctx, "?limit=50");
    assert.equal(data.contract.name, "mobile_yard_processes");
    assert.equal(data.contract.version, "2026-12-11.leg-m02-03c0");

    const item = itemDe(data, ctx.seed.pProgress);
    assert.equal(item.branch_name, NOME_SETOR_A, "nome do setor da organização do ator");
    assert.equal(item.uop_name, NOME_UOP_A, "nome da UOP da organização do ator");
    assert.equal(item.yard_name, NOME_PATIO_A, "nome do pátio da organização do ator");

    const semNome = itemDe(data, ctx.seed.pSemNome);
    assert.equal(semNome.branch_name, null, "sem cadastro de setor o nome é null, nunca inventado");
    assert.equal(semNome.uop_name, null, "sem cadastro de UOP o nome é null");
    assert.equal(semNome.yard_name, null, "sem cadastro de pátio o nome é null");

    const serializado = JSON.stringify(data);
    assert.equal(serializado.includes(SENTINELA_BRANCH_B), false, "nome de outra organização para o MESMO id não aparece");
    assert.equal(serializado.includes(SENTINELA_YARD_B), false, "nome de pátio de outra organização não aparece");
    assert.equal(serializado.includes(ctx.seed.tenantB.id), false, "a resposta não carrega o tenant B");

    // O MESMO id resolve por organização: a lista de B mostra o cadastro de B (a sentinela), não o de A.
    const listaB = await requestJson(ctx.baseUrl, "/api/v1/mobile/yard-processes", {
      headers: cabecalhos(ctx.seed.tenantB.id, ctx.seed.guincheiroB.id, "field_technician"),
    });
    assert.equal(listaB.status, 200, JSON.stringify(listaB.body));
    const itemB = itemDe(listaB.body.data, ctx.seed.processoB);
    assert.equal(itemB.branch_name, SENTINELA_BRANCH_B, "B lê o cadastro de B para o mesmo id");
    assert.equal(itemB.yard_name, SENTINELA_YARD_B);
    assert.equal(JSON.stringify(listaB.body).includes(NOME_SETOR_A), false, "a lista de B não carrega nome de A");
  });
});

// -----------------------------------------------------------------------------------------------------------
// T-15 — a situação da lista é EXATAMENTE a do available para o mesmo processo e ator.
// -----------------------------------------------------------------------------------------------------------

test("T-15 · a situação da vistoria na lista é a mesma do available", async () => {
  await withListApi(async (ctx) => {
    const { seed } = ctx;
    const data = await listar(ctx, "?limit=50");
    const headers = cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician");

    const casos: ReadonlyArray<readonly [string, string | null, string | null]> = [
      [seed.pNone, null, null],
      [seed.pProgress, seed.runProgress, "in_progress"],
      [seed.pCompleted, seed.runCompleted, "completed"],
      [seed.pReopened, seed.runReopenedCurrent, "in_progress"],
      [seed.pCancelled, seed.runCancelled, "cancelled"],
      [seed.pSemModelo, null, null],
    ];

    for (const [processId, runId, status] of casos) {
      const item = itemDe(data, processId);
      assert.equal(item.entry_inspection_run_id, runId, `run da situação para ${processId}`);
      assert.equal(item.entry_inspection_status, status, `status da situação para ${processId}`);

      const disponivel = await requestJson(ctx.baseUrl, `/api/v1/mobile/yard-checklists/${processId}/available?phase=entry`, { headers });
      if (processId === seed.pSemModelo) {
        // Sem modelo publicado o available falha (422); a lista não inventa situação: os dois campos null.
        assert.equal(disponivel.status, 422, JSON.stringify(disponivel.body));
        continue;
      }
      assert.equal(disponivel.status, 200, JSON.stringify(disponivel.body));
      const estado = disponivel.body.data.state;
      assert.equal(item.entry_inspection_run_id, estado.run_id, `lista = available (run) para ${processId}`);
      assert.equal(
        item.entry_inspection_status,
        estado.status === "not_started" ? null : estado.status,
        `lista = available (status) para ${processId}`,
      );
    }

    // Reaberta: vale a run CORRENTE, nunca a raiz substituída (M-20 morre aqui).
    const reaberta = itemDe(data, seed.pReopened);
    assert.notEqual(reaberta.entry_inspection_run_id, seed.runReopenedOriginal);
    assert.equal(reaberta.entry_inspection_run_id, seed.runReopenedCurrent);
  });
});

// -----------------------------------------------------------------------------------------------------------
// T-16 — o filtro une, conta antes da página, respeita o recorte e recusa valor inválido com 400.
// -----------------------------------------------------------------------------------------------------------

test("T-16 · o filtro de situação une, conta e respeita o recorte", async () => {
  await withListApi(async (ctx) => {
    const { seed } = ctx;
    const ids = (data: Json): string[] => data.items.map((item: Json) => item.process_id).sort();

    const semRun = await listar(ctx, "?entry_inspection_status=none&limit=50");
    assert.deepEqual(ids(semRun), [seed.pNone, seed.pSemNome, seed.pSemModelo].sort(), "none = sem run de pátio");
    assert.equal(semRun.pagination.total, 3);

    const emAndamento = await listar(ctx, "?entry_inspection_status=in_progress&limit=50");
    assert.deepEqual(ids(emAndamento), [seed.pProgress, seed.pReopened].sort(), "reaberta conta como em andamento");
    assert.equal(emAndamento.pagination.total, 2);

    const concluidas = await listar(ctx, "?entry_inspection_status=completed,completed_with_divergence,pending_acknowledgement&limit=50");
    assert.deepEqual(ids(concluidas), [seed.pCompleted], "os três status de concluída juntos");
    assert.equal(concluidas.pagination.total, 1);

    const canceladas = await listar(ctx, "?entry_inspection_status=cancelled&limit=50");
    assert.deepEqual(ids(canceladas), [seed.pCancelled]);
    assert.equal(canceladas.pagination.total, 1);

    const uniao = await listar(ctx, "?entry_inspection_status=none,in_progress&limit=50");
    assert.deepEqual(ids(uniao), [seed.pNone, seed.pSemNome, seed.pSemModelo, seed.pProgress, seed.pReopened].sort());
    assert.equal(uniao.pagination.total, 5, "união: cada processo aparece uma vez");
    assert.equal(new Set(uniao.items.map((item: Json) => item.process_id)).size, uniao.items.length);

    const todas = await listar(ctx, "?entry_inspection_status=none,in_progress,completed,completed_with_divergence,pending_acknowledgement,cancelled&limit=50");
    assert.equal(todas.pagination.total, 7, "os seis valores cobrem a organização inteira");

    // Total ANTES da página: a página corta, o total não.
    const pagina1 = await listar(ctx, "?entry_inspection_status=none,in_progress&limit=2&offset=0");
    assert.equal(pagina1.items.length, 2);
    assert.equal(pagina1.pagination.total, 5);
    const pagina3 = await listar(ctx, "?entry_inspection_status=none,in_progress&limit=2&offset=4");
    assert.equal(pagina3.items.length, 1);
    assert.equal(pagina3.pagination.total, 5);

    // O filtro entra por E com os demais filtros da lista.
    const comBusca = await listar(ctx, "?entry_inspection_status=none&search=NNE");
    assert.deepEqual(ids(comBusca), [seed.pNone]);
    assert.equal(comBusca.pagination.total, 1);

    // Recorte do ator: sem concessão para a filial das custódias, nada aparece — nem no total.
    const guincheiro = ator(seed.tenantA.id, seed.guincheiroA.id, "field_technician");
    const estreito = await ctx.createYardService({
      listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: randomUUID() }],
    });
    const foraDoRecorte = await estreito.listYardProcesses(guincheiro, { entry_inspection_status: "none" });
    assert.deepEqual(foraDoRecorte.items, [], "recorte estreito: lista vazia");
    assert.equal(foraDoRecorte.total, 0, "o total respeita o recorte");

    const comRecorte = await ctx.createYardService({
      listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: seed.filialA }],
    });
    const dentroDoRecorte = await comRecorte.listYardProcesses(guincheiro, { entry_inspection_status: "none" });
    // pSemNome não declara dimensão nenhuma: fora do recorte (falha fechada), dentro da organização inteira.
    assert.deepEqual(dentroDoRecorte.items.map((item: Json) => item.id).sort(), [seed.pNone, seed.pSemModelo].sort());
    assert.equal(dentroDoRecorte.total, 2);

    // Valores inválidos: 400 invalid_entry_inspection_status, pela ROTA e pelo serviço.
    for (const valor of ["bogus", "none,", "", "none,,in_progress", "NONE", " none", "in_progress;completed"]) {
      const resposta = await requestJson(ctx.baseUrl, `/api/v1/mobile/yard-processes?entry_inspection_status=${encodeURIComponent(valor)}`, {
        headers: cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician"),
      });
      assert.equal(resposta.status, 400, `valor ${JSON.stringify(valor)}: ${JSON.stringify(resposta.body)}`);
      assert.equal(resposta.body.error.reason, "invalid_entry_inspection_status");
    }
    const servico = await ctx.createYardService();
    await assert.rejects(
      servico.listYardProcesses(guincheiro, { entry_inspection_status: ["none"] }),
      (erro: any) => erro.statusCode === 400 && erro.reason === "invalid_entry_inspection_status",
      "valor não-textual também é 400",
    );
  });
});
