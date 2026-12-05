// B-LEG-M02-03a — vistoria de pátio feita no app: CONTRATO DO SERVIDOR e replay idempotente.
// T-01, T-02, T-03, T-04 e T-11 (Emenda 1 · E1) do plano B-LEG-M02-03, em memória + HTTP real.
//
// O que cada T prova (produto de verdade, sem `assert.fail` fixo):
//   T-01 · a lista estreita e a disponibilidade resolvem o modelo PUBLICADO pelo tipo cadastrado do processo
//          (CAR/MOTORCYCLE/TRUCK/TRAILER), sem escolha do cliente; tipo ou modelo ausente dá erro seguro.
//   T-02 · o guincheiro (`impound:yard_checklist_create`, SEM `checklist_runs:create`) cria a run de ENTRADA
//          de uma custódia SEM ordem de serviço pela fila de sync, e o dossiê a lê como `custody_yard`.
//   T-03 · replay do MESMO `client_action_id` devolve `already_applied` com o mesmo run id — inclusive depois
//          de o recibo em memória se perder (restart) —, payload divergente dá conflito sem mutar nada, e run
//          concluída NÃO é reaberta pelo replay.
//   T-04 · três organizações: id alheio responde como inexistente, body forjado (tenant/modelo/papel) não é
//          autoridade, e quem só lê (auditor) não escreve. Filial/UOP fora do recorte do ator também não.
//   T-11 · allowlist: nenhuma resposta dos três endpoints novos, nem o metadado de auditoria, carrega tenant
//          externo, token, path, bucket, storage key, base64, binário, placa, nome ou documento.
//
// FRONTES DE PROVA (declarado, §A6): a ação de sync é provada pela ROTA real. As duas rotas GET novas dependem
// de classificação de módulo em `src/modules/navigation/route-modules.ts` — arquivo FORA do PERMITIDO 03a; sem
// ela o portão de módulos (B-SAN3-18) responde 403 `route_module_unclassified` para QUALQUER ator. O contrato
// delas é provado aqui na fronteira do controller REAL (controller → serviço → repositório, todos produto), que
// é exatamente o que a rota chama. A pendência está registrada no diário do bloco e no corpo do PR.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

// Fixa a persistência em memória ANTES de qualquer import de módulo do app (o snapshot de `config/env.ts`
// congela no primeiro import). Mesmo padrão de `tests/mobile-backend-contracts.test.ts`.
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { ROLE_PERMISSIONS, resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";

type Json = Record<string, any>;

const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

// Os quatro formulários do pátio, com os componentes que o legado capturava: S/N/A, km, combustível,
// observação e as DUAS assinaturas nomeadas (vistoriador e responsável).
const COMPONENTES = [
  { componentKey: "estado_geral", type: "single_choice", label: "Estado geral", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} },
  { componentKey: "km", type: "observation", label: "Quilometragem", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "combustivel", type: "observation", label: "Nível de combustível", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "observacao", type: "observation", label: "Observação", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "assinatura_vistoriador", type: "signature", label: "Assinatura do vistoriador", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "assinatura_responsavel", type: "signature", label: "Assinatura do responsável", required: false, config: {}, validationRules: {}, visibilityRules: {} },
];

const TIPOS = ["CAR", "MOTORCYCLE", "TRUCK", "TRAILER"] as const;

// Valores que NUNCA podem aparecer em resposta pública nem em auditoria (T-11).
const PLACA_SECRETA = "QQQ9999";
const NOME_SECRETO = "Responsavel Secreto da Silva";
const DOCUMENTO_SECRETO = "123.456.789-09";

type Semente = {
  readonly tenantA: { readonly id: string };
  readonly tenantB: { readonly id: string };
  readonly tenantC: { readonly id: string };
  readonly guincheiroA: { readonly id: string };
  readonly guincheiroB: { readonly id: string };
  readonly gestorA: { readonly id: string };
  readonly auditorA: { readonly id: string };
  /** Uma custódia por tipo, todas SEM ordem de serviço (o caminhão de terceiro é o caso do dono). */
  readonly processos: Readonly<Record<(typeof TIPOS)[number], string>>;
  readonly modelos: Readonly<Record<(typeof TIPOS)[number], string>>;
  readonly processoSemTipo: string;
  readonly processoSemModelo: string;
  readonly processoB: string;
  readonly processoC: string;
  readonly filialA: string;
  readonly uopA: string;
  readonly patioA: string;
};

type Ctx = {
  readonly baseUrl: string;
  readonly seed: Semente;
  readonly repo: any;
  readonly controller: any;
  readonly createYardService: (accessScopes?: unknown) => Promise<any>;
  readonly reiniciarSync: () => void;
  readonly auditMetadata: (input: Json) => Record<string, string>;
};

let mods: any;

async function carregar(): Promise<any> {
  if (mods) return mods;
  const [app, coreSaas, memoryAdapter, store, linkService, sync, checklists, controller] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/impound/impound.checklist-link.service.js"),
    import("../src/modules/mobile/mobile-checklist-sync.js"),
    import("../src/modules/checklists/index.js"),
    import("../src/modules/impound/impound.checklist-link.controller.js"),
  ]);
  mods = { app, coreSaas, memoryAdapter, store, linkService, sync, checklists, controller };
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

/** Ator como o middleware de contexto o monta a partir do papel do catálogo (sem atalho de permissão). */
function ator(tenantId: string, userId: string, papel: keyof typeof ROLE_PERMISSIONS): AuthenticatedActor {
  return {
    tenantId,
    userId,
    roles: [papel],
    permissions: resolvePermissionsForRoles([papel]),
    explicitPermissions: false,
  };
}

/** `Request` mínimo para a fronteira do controller: é só o que `requireTenantContext` e os handlers leem. */
function pedido(actor: AuthenticatedActor, extra: { readonly params?: Json; readonly query?: Json } = {}): any {
  return {
    tenantContext: actor,
    params: extra.params ?? {},
    query: extra.query ?? {},
    method: "GET",
    path: "",
    baseUrl: "",
    header: () => undefined,
  };
}

async function withYardApi(callback: (ctx: Ctx) => Promise<void>): Promise<void> {
  const m = await carregar();
  const registry = new m.coreSaas.CoreSaasRegistry(new m.store.InMemoryCoreSaasStore());

  const tenantA = registry.createTenant({ name: "Patio Organizacao A", modules: MODULOS });
  const tenantB = registry.createTenant({ name: "Patio Organizacao B", modules: MODULOS });
  const tenantC = registry.createTenant({ name: "Patio Organizacao C", modules: MODULOS });
  const guincheiroA = registry.createUser({ tenantId: tenantA.id, name: "Guincheiro A", email: "guincheiro-a@example.com", roles: ["field_technician"] });
  const guincheiroB = registry.createUser({ tenantId: tenantB.id, name: "Guincheiro B", email: "guincheiro-b@example.com", roles: ["field_technician"] });
  const gestorA = registry.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@example.com", roles: ["tenant_admin"] });
  const auditorA = registry.createUser({ tenantId: tenantA.id, name: "Auditor A", email: "auditor-a@example.com", roles: ["auditor"] });

  const app = m.app.createApp(new m.memoryAdapter.MemoryCoreSaasAdapter(registry));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  m.checklists.resetChecklistRuntimeForTests();
  m.sync.resetMobileChecklistSyncRuntimeForTests();
  m.linkService.resetImpoundChecklistLinkRuntimeForTests();

  const repo = m.linkService.getMemoryImpoundChecklistLinkRepositoryForTests();
  const gestorHeaders = cabecalhos(tenantA.id, gestorA.id, "tenant_admin");

  // Quatro modelos PUBLICADOS, um por tipo — pela rota real de cadastro de modelo.
  const modelos: Record<string, string> = {};
  for (const tipo of TIPOS) {
    const criado = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
      method: "POST",
      headers: gestorHeaders,
      body: { name: `Vistoria de patio ${tipo}`, type: "custom", schema: { vehicleInspectionType: tipo }, components: COMPONENTES },
    });
    assert.equal(criado.status, 201, `cadastro do modelo ${tipo}: ${JSON.stringify(criado.body)}`);
    const publicado = await requestJson(baseUrl, `/api/v1/tenant/checklists/${criado.body.data.id}/publish`, {
      method: "POST",
      headers: gestorHeaders,
      body: { expectedUpdatedAt: criado.body.data.updatedAt },
    });
    assert.equal(publicado.status, 200, `publicação do modelo ${tipo}: ${JSON.stringify(publicado.body)}`);
    modelos[tipo] = publicado.body.data.id as string;
    repo.registerYardTemplateForTests(tenantA.id, tipo, "custody_yard", modelos[tipo]);
  }

  const filialA = randomUUID();
  const uopA = randomUUID();
  const patioA = randomUUID();
  const processos: Record<string, string> = {};
  for (const tipo of TIPOS) {
    const processId = randomUUID();
    processos[tipo] = processId;
    repo.registerYardProcessForTests(tenantA.id, processId, tipo, {
      status: "ACTIVE_CUSTODY",
      hasServiceOrder: false,
      vehiclePlate: `${PLACA_SECRETA}`,
      branchId: filialA,
      uopId: uopA,
      yardId: patioA,
      enteredAt: new Date("2026-12-01T10:00:00.000Z"),
    });
  }

  // Processo SEM tipo cadastrado e processo cujo tipo NÃO tem modelo publicado: os dois erros seguros de T-01.
  const processoSemTipo = randomUUID();
  repo.registerProcessForTests(tenantA.id, processoSemTipo);
  const processoSemModelo = randomUUID();
  repo.registerYardProcessForTests(tenantA.id, processoSemModelo, "TRAILER", { hasServiceOrder: false });
  repo.registerYardTemplateForTests(tenantA.id, "TRAILER", "custody_exit", modelos.TRAILER);

  const processoB = randomUUID();
  repo.registerYardProcessForTests(tenantB.id, processoB, "TRUCK", { hasServiceOrder: false, vehiclePlate: PLACA_SECRETA });
  repo.registerYardTemplateForTests(tenantB.id, "TRUCK", "custody_yard", randomUUID());
  const processoC = randomUUID();
  repo.registerYardProcessForTests(tenantC.id, processoC, "CAR", { hasServiceOrder: false });

  try {
    await callback({
      baseUrl,
      repo,
      controller: new m.controller.ImpoundChecklistLinkController(async () => m.linkService.createMemoryImpoundChecklistLinkService()),
      createYardService: async (accessScopes?: unknown) =>
        new m.linkService.ImpoundChecklistLinkService(
          repo,
          async () => m.checklists.createMemoryChecklistService(),
          ...(accessScopes ? [accessScopes] : []),
        ),
      reiniciarSync: () => m.sync.resetMobileChecklistSyncRuntimeForTests(),
      auditMetadata: (input: Json) => m.controller.buildYardChecklistAuditMetadata(input),
      seed: {
        tenantA,
        tenantB,
        tenantC,
        guincheiroA,
        guincheiroB,
        gestorA,
        auditorA,
        processos: processos as Semente["processos"],
        modelos: modelos as Semente["modelos"],
        processoSemTipo,
        processoSemModelo,
        processoB,
        processoC,
        filialA,
        uopA,
        patioA,
      },
    });
  } finally {
    await closeServer(server);
  }
}

/** Envia um lote de sync e devolve o recibo de UMA ação, achado pelo `client_action_id`. */
async function syncUma(
  ctx: Ctx,
  headers: Record<string, string>,
  acao: { readonly client_action_id: string; readonly type: string; readonly payload: Json },
): Promise<{ readonly status: number; readonly body: Json; readonly recibo: Json; readonly onde: string }> {
  const resposta = await requestJson(ctx.baseUrl, "/api/v1/mobile/sync/checklist-actions", {
    method: "POST",
    headers,
    body: { client_batch_id: randomUUID(), actions: [{ ...acao, local_created_at: "2026-12-01T10:00:00.000Z" }] },
  });
  const data = resposta.body?.data ?? {};
  for (const onde of ["accepted", "already_applied", "conflicts", "rejected"] as const) {
    const achado = (data[onde] ?? []).find((item: Json) => item.client_action_id === acao.client_action_id);
    if (achado) return { status: resposta.status, body: resposta.body, recibo: achado, onde };
  }
  return { status: resposta.status, body: resposta.body, recibo: {}, onde: "ausente" };
}

function acaoYard(clientActionId: string, processId: string, phase = "entry", extra: Json = {}) {
  return { client_action_id: clientActionId, type: "checklist.yard_run_create", payload: { processId, phase, ...extra } };
}

// -----------------------------------------------------------------------------------------------------------
// T-01 — o tipo cadastrado escolhe o modelo publicado; tipo ou modelo ausente dá erro seguro.
// -----------------------------------------------------------------------------------------------------------

test("T-01 · lista estreita traz as custódias da organização com e sem OS, e a disponibilidade devolve o modelo publicado de cada um dos quatro tipos", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const guincheiro = ator(seed.tenantA.id, seed.guincheiroA.id, "field_technician");

    const lista = await ctx.controller.listYardProcesses(pedido(guincheiro));
    assert.equal(lista.body.data.contract.name, "mobile_yard_processes");
    // O double em memória lista os processos registrados como custódia de pátio; o processo SEM tipo cadastrado
    // existe (o 404/422 dele é provado abaixo) mas não entra nesta lista — no PostgreSQL ele entra com
    // `vehicle_inspection_type: null`, e é a suíte `-db` (T-05) que prova esse caso.
    assert.equal(lista.body.data.pagination.total, TIPOS.length + 1, "as custódias da organização, todas sem OS");
    const ids = lista.body.data.items.map((item: Json) => item.process_id).sort();
    assert.deepEqual(ids, [...Object.values(seed.processos), seed.processoSemModelo].sort());
    assert.equal(
      lista.body.data.items.every((item: Json) => item.has_service_order === false),
      true,
      "a ausência de OS não tira a custódia da lista do guincheiro",
    );

    for (const tipo of TIPOS) {
      const disponivel = await ctx.controller.yardChecklistAvailability(
        pedido(guincheiro, { params: { processId: seed.processos[tipo] }, query: { phase: "entry" } }),
      );
      const corpo = disponivel.body.data;
      assert.equal(corpo.contract.name, "mobile_yard_checklist_availability");
      assert.equal(corpo.process_id, seed.processos[tipo]);
      assert.equal(corpo.phase, "entry");
      assert.equal(corpo.vehicle_inspection_type, tipo, `${tipo}: o tipo cadastrado do processo decide o formulário`);
      assert.equal(corpo.template.id, seed.modelos[tipo], `${tipo}: o modelo publicado do tipo, não o de outro`);
      // O DTO mobile rotula o modelo publicado como `active` (rótulo de negócio, nunca o termo técnico).
      assert.equal(corpo.template.status, "active");
      assert.equal(corpo.state.status, "not_started");
      assert.equal(corpo.state.role, "custody_yard");
      assert.equal(corpo.template.items.length, COMPONENTES.length, `${tipo}: os itens publicados do formulário`);
    }
  });
});

test("T-01 · tipo cadastrado ausente e modelo não publicado dão erro seguro, nunca formulário vazio", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const guincheiro = ator(seed.tenantA.id, seed.guincheiroA.id, "field_technician");

    await assert.rejects(
      ctx.controller.yardChecklistAvailability(pedido(guincheiro, { params: { processId: seed.processoSemTipo }, query: { phase: "entry" } })),
      (erro: any) => erro.statusCode === 422 && erro.reason === "yard_checklist_vehicle_type_required",
    );

    // O tipo existe, mas o modelo apontado pela regra de aplicabilidade NÃO está publicado (rascunho): erro
    // explícito, nunca formulário vazio nem modelo arquivado virando vistoria.
    const rascunho = await requestJson(ctx.baseUrl, "/api/v1/tenant/checklists", {
      method: "POST",
      headers: cabecalhos(seed.tenantA.id, seed.gestorA.id, "tenant_admin"),
      body: { name: "Vistoria de patio rascunho", type: "custom", schema: { vehicleInspectionType: "TRAILER" }, components: COMPONENTES },
    });
    assert.equal(rascunho.status, 201, JSON.stringify(rascunho.body));
    ctx.repo.registerYardTemplateForTests(seed.tenantA.id, "TRAILER", "custody_yard", rascunho.body.data.id);
    await assert.rejects(
      ctx.controller.yardChecklistAvailability(pedido(guincheiro, { params: { processId: seed.processoSemModelo }, query: { phase: "entry" } })),
      (erro: any) => erro.statusCode === 422 && erro.reason === "yard_checklist_template_not_configured",
    );

    // Fase inválida é 422 explícito — nunca default silencioso para "entry".
    await assert.rejects(
      ctx.controller.yardChecklistAvailability(pedido(guincheiro, { params: { processId: seed.processos.TRUCK }, query: { phase: "saida" } })),
      (erro: any) => erro.statusCode === 422 && erro.reason === "yard_checklist_phase_invalid",
    );
  });
});

// -----------------------------------------------------------------------------------------------------------
// T-02 — o campo cria a vistoria de ENTRADA sem OS e o dossiê a lê.
// -----------------------------------------------------------------------------------------------------------

test("T-02 · guincheiro cria run custody_yard com vínculo AUTO por custódia sem OS, e o dossiê a encontra sob dupla permissão", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    assert.equal(
      (ROLE_PERMISSIONS.field_technician as readonly string[]).includes("checklist_runs:create"),
      false,
      "pré-condição: o campo NÃO tem a criação genérica (D-CHK-DISPATCH-CREATE)",
    );

    const guincheiroHeaders = cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician");
    const clientActionId = `yard-${randomUUID()}`;
    const primeira = await syncUma(ctx, guincheiroHeaders, acaoYard(clientActionId, seed.processos.TRUCK));

    assert.equal(primeira.status, 200);
    assert.equal(primeira.onde, "accepted", JSON.stringify(primeira.recibo));
    assert.equal(primeira.recibo.status, "accepted");
    assert.ok(primeira.recibo.server_run_id, "o recibo traz o id de servidor para o app remapear a fila");
    assert.equal(primeira.recibo.server_state.run.status, "in_progress");
    assert.equal(primeira.recibo.server_state.run.relatedEntityType, "impound_process");
    assert.equal(primeira.recibo.server_state.run.relatedEntityId, seed.processos.TRUCK, "a run nasceu ligada à custódia, não a uma OS");
    const runId = primeira.recibo.server_run_id as string;

    // Dossiê pela ROTA real, sob a guarda dupla `impound:read` + `checklist_runs:read`.
    const dossier = await requestJson(ctx.baseUrl, `/api/v1/impound-processes/${seed.processos.TRUCK}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA.id, seed.gestorA.id, "tenant_admin"),
    });
    assert.equal(dossier.status, 200, JSON.stringify(dossier.body));
    assert.deepEqual(
      dossier.body.items.map((item: Json) => [item.id, item.role, item.relatedEntityType, item.relatedEntityId]),
      [[runId, "custody_yard", "impound_process", seed.processos.TRUCK]],
      "o vínculo AUTO pôs a run no dossiê sem link manual, e a custódia não tem OS",
    );

    // Sem vínculo não há entrada no dossiê: a lista é montada A PARTIR dos vínculos.
    const dossierSemRun = await requestJson(ctx.baseUrl, `/api/v1/impound-processes/${seed.processos.CAR}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA.id, seed.gestorA.id, "tenant_admin"),
    });
    assert.deepEqual(dossierSemRun.body.items, []);
  });
});

// -----------------------------------------------------------------------------------------------------------
// T-03 — replay idempotente, conflito de payload e run concluída que NÃO reabre.
// -----------------------------------------------------------------------------------------------------------

test("T-03 · o mesmo client_action_id devolve already_applied com o mesmo run id, inclusive após perder o recibo em memória", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const guincheiroHeaders = cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician");
    const clientActionId = `yard-${randomUUID()}`;

    const primeira = await syncUma(ctx, guincheiroHeaders, acaoYard(clientActionId, seed.processos.TRUCK));
    assert.equal(primeira.onde, "accepted", JSON.stringify(primeira.recibo));
    const runId = primeira.recibo.server_run_id as string;

    // Recibo em memória ainda vivo (caminho rápido do sync).
    const segunda = await syncUma(ctx, guincheiroHeaders, acaoYard(clientActionId, seed.processos.TRUCK));
    assert.equal(segunda.onde, "already_applied", JSON.stringify(segunda.recibo));
    assert.equal(segunda.recibo.server_run_id, runId);

    // RESTART do servidor: o recibo em memória se perde e só a chave DURÁVEL (tenant+usuário+ação) pode provar.
    ctx.reiniciarSync();
    const terceira = await syncUma(ctx, guincheiroHeaders, acaoYard(clientActionId, seed.processos.TRUCK));
    assert.equal(terceira.onde, "already_applied", `replay pós-restart: ${JSON.stringify(terceira.recibo)}`);
    assert.equal(terceira.recibo.server_run_id, runId, "nenhuma versão nova: o MESMO run id");
    assert.equal(terceira.recibo.server_state.run.status, "in_progress");

    // O dossiê continua com UMA run só.
    const dossier = await requestJson(ctx.baseUrl, `/api/v1/impound-processes/${seed.processos.TRUCK}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA.id, seed.gestorA.id, "tenant_admin"),
    });
    assert.equal(dossier.body.items.length, 1, "replay não duplica vistoria");
  });
});

test("T-03 · mesmo client_action_id com payload divergente dá conflito e não muta nada", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const guincheiroHeaders = cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician");
    const clientActionId = `yard-${randomUUID()}`;

    const primeira = await syncUma(ctx, guincheiroHeaders, acaoYard(clientActionId, seed.processos.TRUCK));
    assert.equal(primeira.onde, "accepted", JSON.stringify(primeira.recibo));
    const runId = primeira.recibo.server_run_id as string;
    ctx.reiniciarSync();

    // O aparelho reenvia a MESMA ação apontando para OUTRA custódia (bug de remapeamento local).
    const divergente = await syncUma(ctx, guincheiroHeaders, acaoYard(clientActionId, seed.processos.CAR));
    assert.equal(divergente.onde, "conflicts", JSON.stringify(divergente.recibo));
    assert.equal(divergente.recibo.conflict.conflict_type, "idempotency_payload_mismatch");
    assert.equal(divergente.recibo.conflict.server_id, runId);
    assert.equal(divergente.recibo.conflict.retriable, false, "repetir só gastaria bateria: o recibo não muda");

    // Nada foi mutado: a custódia do payload divergente continua sem vistoria.
    const dossierCar = await requestJson(ctx.baseUrl, `/api/v1/impound-processes/${seed.processos.CAR}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA.id, seed.gestorA.id, "tenant_admin"),
    });
    assert.deepEqual(dossierCar.body.items, [], "o conflito NÃO ligou a ação a outro processo por aproximação");
  });
});

test("T-03 · outra ação na mesma custódia e fase é conflito com o id da run existente, e run concluída não reabre", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const guincheiroHeaders = cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician");

    const primeira = await syncUma(ctx, guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK));
    assert.equal(primeira.onde, "accepted", JSON.stringify(primeira.recibo));
    const runId = primeira.recibo.server_run_id as string;

    // SEGUNDA ação (outro client_action_id, outro aparelho) para a mesma custódia e fase: o app deve ADOTAR a
    // run que existe, não criar uma segunda.
    const concorrente = await syncUma(ctx, guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK));
    assert.equal(concorrente.onde, "conflicts", JSON.stringify(concorrente.recibo));
    assert.equal(concorrente.recibo.conflict.conflict_type, "yard_checklist_already_active");
    assert.equal(concorrente.recibo.conflict.server_id, runId, "o id para o qual o app remapeia a fila local");
    assert.equal(concorrente.recibo.conflict.next_action, "adopt_existing_run_and_continue");
    assert.equal(concorrente.recibo.conflict.retriable, false);

    // Conclui a vistoria pela fila (o campo tem `checklist_runs:complete`).
    ctx.reiniciarSync();
    const conclusao = await syncUma(ctx, guincheiroHeaders, {
      client_action_id: `complete-${randomUUID()}`,
      type: "checklist.complete",
      payload: { run_id: runId, has_divergence: false },
    });
    assert.equal(conclusao.onde, "accepted", JSON.stringify(conclusao.recibo));
    assert.equal(conclusao.recibo.server_state.run.status, "completed");

    // Replay de criação contra run CONCLUÍDA: conflito terminal, sem reabertura e sem versão nova.
    ctx.reiniciarSync();
    const reabertura = await syncUma(ctx, guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK));
    assert.equal(reabertura.onde, "conflicts", JSON.stringify(reabertura.recibo));
    assert.equal(reabertura.recibo.conflict.conflict_type, "checklist_run_locked");
    assert.equal(reabertura.recibo.conflict.next_action, "stop_retrying_and_request_run_reopen");
    assert.equal(reabertura.recibo.conflict.retriable, false);

    // O estado da run vem do serviço de vistoria (autoridade); o dossiê prova que NÃO nasceu uma segunda
    // versão nem um segundo vínculo.
    const estado = await syncUma(ctx, guincheiroHeaders, {
      client_action_id: `complete-${randomUUID()}`,
      type: "checklist.complete",
      payload: { run_id: runId, has_divergence: false },
    });
    assert.equal(estado.recibo.server_state.run.status, "completed", "conclusão já selada: o replay devolve o mesmo estado");

    const dossier = await requestJson(ctx.baseUrl, `/api/v1/impound-processes/${seed.processos.TRUCK}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA.id, seed.gestorA.id, "tenant_admin"),
    });
    assert.equal(dossier.body.items.length, 1, "o replay NÃO criou versão: reabertura é ato da gestão com motivo");
    assert.equal(dossier.body.items[0].id, runId);
    assert.equal(dossier.body.items[0].role, "custody_yard");
    assert.equal(dossier.body.items[0].reopenedFromRunId, null);
  });
});

// -----------------------------------------------------------------------------------------------------------
// T-04 — isolamento por organização, body forjado sem autoridade, e quem só lê não escreve.
// -----------------------------------------------------------------------------------------------------------

test("T-04 · custódia de outra organização responde como inexistente, nas três pontas", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const guincheiroA = ator(seed.tenantA.id, seed.guincheiroA.id, "field_technician");
    const guincheiroHeaders = cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician");

    // 1) lista: só as custódias da organização do ator.
    const lista = await ctx.controller.listYardProcesses(pedido(guincheiroA));
    const ids = lista.body.data.items.map((item: Json) => item.process_id);
    assert.equal(ids.includes(seed.processoB), false, "a lista não traz custódia de outra organização");
    assert.equal(ids.includes(seed.processoC), false);
    assert.equal(JSON.stringify(lista.body).includes(seed.tenantB.id), false);
    assert.equal(JSON.stringify(lista.body).includes(seed.tenantC.id), false);

    // 2) disponibilidade: 404 uniforme (não revela existência).
    for (const alheio of [seed.processoB, seed.processoC, randomUUID()]) {
      await assert.rejects(
        ctx.controller.yardChecklistAvailability(pedido(guincheiroA, { params: { processId: alheio }, query: { phase: "entry" } })),
        (erro: any) => erro.statusCode === 404 && erro.reason === "process_not_found",
        `processo ${alheio}`,
      );
    }

    // 3) criação pela fila: a mesma recusa, e nada é gravado.
    const alheia = await syncUma(ctx, guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processoB));
    assert.equal(alheia.onde, "rejected", JSON.stringify(alheia.recibo));
    assert.equal(alheia.recibo.error.reason, "process_not_found");
    assert.equal(JSON.stringify(alheia.body).includes(seed.tenantB.id), false, "a resposta não devolve o tenant alheio");

    const dossierB = await requestJson(ctx.baseUrl, `/api/v1/impound-processes/${seed.processoB}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA.id, seed.gestorA.id, "tenant_admin"),
    });
    assert.equal(dossierB.status, 404, "o dossiê de outra organização também não existe para este ator");
  });
});

test("T-04 · tenant, modelo, papel e entidade forjados no payload não são autoridade", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const guincheiroHeaders = cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician");

    const forjada = await syncUma(
      ctx,
      guincheiroHeaders,
      acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK, "entry", {
        tenant_id: seed.tenantB.id,
        checklist_id: randomUUID(),
        role: "custody_exit",
        related_entity_type: "work_order",
        related_entity_id: randomUUID(),
      }),
    );
    assert.equal(forjada.onde, "rejected", JSON.stringify(forjada.recibo));
    assert.equal(forjada.recibo.error.reason, "yard_run_create_payload_not_allowed");
    assert.equal(forjada.recibo.error.code, "BAD_REQUEST");

    // Nada foi criado — nem na custódia do payload, nem em lugar nenhum.
    const dossier = await requestJson(ctx.baseUrl, `/api/v1/impound-processes/${seed.processos.TRUCK}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA.id, seed.gestorA.id, "tenant_admin"),
    });
    assert.deepEqual(dossier.body.items, []);

    // Fase fora do contrato desta fatia (a SAÍDA é do B-LEG-M02-04) também não passa pelo app.
    const saida = await syncUma(ctx, guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK, "exit"));
    assert.equal(saida.onde, "rejected", JSON.stringify(saida.recibo));
    assert.equal(saida.recibo.error.reason, "yard_checklist_phase_not_available");

    // Sem processId a ação é recusada, nunca resolvida por aproximação.
    const semAlvo = await syncUma(ctx, guincheiroHeaders, {
      client_action_id: `yard-${randomUUID()}`,
      type: "checklist.yard_run_create",
      payload: { phase: "entry" },
    });
    assert.equal(semAlvo.onde, "rejected", JSON.stringify(semAlvo.recibo));
    assert.equal(semAlvo.recibo.error.reason, "required_field");
  });
});

test("T-04 · quem só lê (auditor) não cria vistoria, e o portão da criação é a chave estreita do campo", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const auditorHeaders = cabecalhos(seed.tenantA.id, seed.auditorA.id, "auditor");

    // O auditor não passa nem do PORTÃO do lote: sem nenhuma permissão de escrita de vistoria, o batch inteiro
    // é recusado (403) e nada é gravado.
    const doAuditor = await syncUma(ctx, auditorHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK));
    assert.equal(doAuditor.status, 403, JSON.stringify(doAuditor.body));
    assert.equal(doAuditor.body.error.code, "FORBIDDEN");
    assert.equal(doAuditor.body.error.reason, "permission_required");
    assert.equal(doAuditor.onde, "ausente", "nenhum recibo: o lote inteiro foi recusado");

    // Quem PASSA o portão do lote (tem `checklist_runs:update`) mas não tem a chave estreita de pátio é recusado
    // POR AÇÃO, com o lote em 200. É exatamente esta guarda que a M-03 remove.
    const semChave = await syncUma(
      ctx,
      {
        ...cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician"),
        "x-permissions": "checklist_runs:read,checklist_runs:update",
      },
      acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK),
    );
    assert.equal(semChave.status, 200, JSON.stringify(semChave.body));
    assert.equal(semChave.onde, "rejected", JSON.stringify(semChave.recibo));
    assert.equal(semChave.recibo.error.code, "FORBIDDEN");
    assert.equal(semChave.recibo.error.reason, "permission_required");

    const dossier = await requestJson(ctx.baseUrl, `/api/v1/impound-processes/${seed.processos.TRUCK}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA.id, seed.gestorA.id, "tenant_admin"),
    });
    assert.deepEqual(dossier.body.items, [], "a recusa não gravou nada");

    // A criação genérica continua fechada para o campo: só a porta estreita de pátio existe.
    const generica = await syncUma(ctx, cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician"), {
      client_action_id: `run-${randomUUID()}`,
      type: "checklist.run_create",
      payload: { local_run_id: randomUUID(), checklist_id: seed.modelos.TRUCK },
    });
    assert.equal(generica.onde, "rejected", JSON.stringify(generica.recibo));
    assert.equal(generica.recibo.error.reason, "permission_required");
  });
});

test("T-04 · filial, UOP e pátio fora do recorte do ator ficam de fora da lista e respondem 404 no alvo", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const guincheiro = ator(seed.tenantA.id, seed.guincheiroA.id, "field_technician");
    const filialAlheia = randomUUID();

    // Leitor de escopo real (`UserAccessScopeReader`) com recorte estreito: o produto usa exatamente este
    // caminho quando a organização tem escopo por usuário configurado.
    const estreito = await ctx.createYardService({
      listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: filialAlheia }],
    });

    const lista = await estreito.listYardProcesses(guincheiro, {});
    assert.deepEqual(lista.items.map((item: Json) => item.id), [], "nenhuma custódia da filial do ator: lista vazia");

    await assert.rejects(
      estreito.getYardChecklistAvailability(guincheiro, seed.processos.TRUCK, "entry"),
      (erro: any) => erro.statusCode === 404 && erro.reason === "process_not_found",
      "404 uniforme: fora do recorte não revela existência",
    );
    await assert.rejects(
      estreito.createYardChecklistRunFromSync(guincheiro, {
        processId: seed.processos.TRUCK,
        phase: "entry",
        clientActionId: `yard-${randomUUID()}`,
      }),
      (erro: any) => erro.statusCode === 404 && erro.reason === "process_not_found",
    );

    // Com a filial, a UOP ou o pátio do ator no recorte, as três dimensões valem em OU.
    for (const grant of [
      { scope_type: "BRANCH", branch_id: seed.filialA },
      { scope_type: "BRANCH", branch_id: seed.uopA },
      { scope_type: "YARD", yard_id: seed.patioA },
    ]) {
      const comRecorte = await ctx.createYardService({ listByUserForTenant: async () => [grant] });
      const disponivel = await comRecorte.getYardChecklistAvailability(guincheiro, seed.processos.TRUCK, "entry");
      assert.equal(disponivel.vehicleInspectionType, "TRUCK", `recorte por ${JSON.stringify(grant)}`);
    }
  });
});

// -----------------------------------------------------------------------------------------------------------
// T-11 (Emenda 1 · E1) — allowlist de privacidade nos três endpoints novos e no metadado de auditoria.
// -----------------------------------------------------------------------------------------------------------

test("T-11 · respostas dos três endpoints novos e metadado de auditoria não vazam tenant, token, path, bucket, key, base64, binário, placa, nome ou documento", async () => {
  await withYardApi(async (ctx) => {
    const { seed } = ctx;
    const guincheiro = ator(seed.tenantA.id, seed.guincheiroA.id, "field_technician");
    const guincheiroHeaders = cabecalhos(seed.tenantA.id, seed.guincheiroA.id, "field_technician");

    const criada = await syncUma(ctx, guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK));
    assert.equal(criada.onde, "accepted", JSON.stringify(criada.recibo));
    const runId = criada.recibo.server_run_id as string;

    const lista = await ctx.controller.listYardProcesses(pedido(guincheiro));
    const disponivel = await ctx.controller.yardChecklistAvailability(
      pedido(guincheiro, { params: { processId: seed.processos.TRUCK }, query: { phase: "entry" } }),
    );

    // Metadado de auditoria Hostil: o chamador oferece tudo o que não pode entrar. A allowlist SOME com o que
    // não reconhece (M-13 injeta exatamente isto para provar que o teste pega).
    const auditoria = ctx.auditMetadata({
      processId: seed.processos.TRUCK,
      runId,
      phase: "entry",
      linkSource: "AUTO",
      replay: "created",
      vehicleInspectionType: "TRUCK",
      token: "TOKEN-SECRETO",
      authorization: "Bearer TOKEN-SECRETO",
      path: "private://segredo/vistoria.png",
      bucket: "bucket-secreto",
      storageKey: "segredo/path/vistoria.png",
      storage_key: "segredo/path/vistoria.png",
      base64: "data:image/png;base64,QUJDRAVGQUtFU0lHTkFUVVJF",
      signature: "data:image/png;base64,QUJDRAVGQUtFU0lHTkFUVVJF",
      vehiclePlate: PLACA_SECRETA,
      ownerName: NOME_SECRETO,
      document: DOCUMENTO_SECRETO,
      tenantId: seed.tenantB.id,
      tenant_id: seed.tenantB.id,
      phase2: "entry', DROP",
    });

    const serializados: Array<[string, string]> = [
      ["GET /mobile/yard-processes", JSON.stringify(lista.body)],
      ["GET /mobile/yard-checklists/:processId/available", JSON.stringify(disponivel.body)],
      ["POST /mobile/sync/checklist-actions · yard_run_create", JSON.stringify(criada.body)],
      ["metadado de auditoria", JSON.stringify(auditoria)],
    ];

    // O que NUNCA sai em NENHUMA das quatro superfícies.
    const proibidosEmTudo = [
      seed.tenantB.id,
      seed.tenantC.id,
      "TOKEN-SECRETO",
      "Bearer",
      "private://",
      "bucket-secreto",
      "segredo/path",
      "storage_key",
      "storageKey",
      "base64",
      "QUJDRAVGQUtFU0lHTkFUVVJF",
      NOME_SECRETO,
      DOCUMENTO_SECRETO,
      "checksum",
      "password",
    ];

    for (const [origem, serializado] of serializados) {
      for (const proibido of proibidosEmTudo) {
        assert.equal(serializado.includes(proibido), false, `${origem} vazou "${proibido}"`);
      }
    }

    // As duas leituras novas e a auditoria não carregam nem a CHAVE `tenant_id` (o tenant é resolvido pelo ator
    // autenticado e nunca devolvido) nem a placa — que é dado de reconhecimento do veículo e pertence SÓ à
    // lista estreita. O recibo do sync mantém o `tenant_id` DO PRÓPRIO ATOR: envelope anterior a este bloco
    // (`mobile_checklist_actions_sync`), não superfície nova.
    for (const [origem, serializado] of [
      ["GET /mobile/yard-processes", JSON.stringify(lista.body)],
      ["GET /mobile/yard-checklists/:processId/available", JSON.stringify(disponivel.body)],
      ["metadado de auditoria", JSON.stringify(auditoria)],
    ]) {
      for (const proibido of ["tenant_id", "tenantId"]) {
        assert.equal(serializado.includes(proibido), false, `${origem} vazou "${proibido}"`);
      }
    }

    // Placa é dado de reconhecimento do veículo e pertence SÓ à lista estreita: nem a disponibilidade nem a
    // auditoria a carregam (regra do bloco: placa, nome e documento nunca em log/auditoria).
    for (const [origem, serializado] of [
      ["GET /mobile/yard-checklists/:processId/available", JSON.stringify(disponivel.body)],
      ["metadado de auditoria", JSON.stringify(auditoria)],
      ["POST /mobile/sync/checklist-actions · yard_run_create", JSON.stringify(criada.body)],
    ]) {
      assert.equal(serializado.includes(PLACA_SECRETA), false, `${origem} vazou a placa`);
    }
    assert.equal(criada.body.data.tenant_id, seed.tenantA.id, "o envelope do sync devolve só o tenant do ator");

    // A allowlist entrega SÓ o que é opaco e de conjunto fechado.
    assert.deepEqual(auditoria, {
      process_id: seed.processos.TRUCK,
      checklist_run_id: runId,
      phase: "entry",
      link_source: "AUTO",
      replay: "created",
      vehicle_inspection_type: "TRUCK",
    });

    // A placa é o dado de negócio que permite ao guincheiro RECONHECER o veículo na lista estreita (o mesmo
    // campo que o dossiê já expõe a quem tem `impound:read`). Proprietário, motorista e documento não viajam.
    const caminhao = lista.body.data.items.find((item: Json) => item.process_id === seed.processos.TRUCK);
    assert.equal(caminhao.vehicle_plate, PLACA_SECRETA);
    assert.equal(caminhao.vehicle_inspection_type, "TRUCK");
  });
});
