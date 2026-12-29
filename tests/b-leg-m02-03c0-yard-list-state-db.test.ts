// B-LEG-M02-03c-0 — T-17-db do checklist da fatia (EMENDA 03c-M): a lista estreita com NOMES e SITUAÇÃO da
// vistoria no PostgreSQL 16 REAL, sob papel efêmero NOSUPERUSER NOBYPASSRLS, com o app inteiro no modo
// prisma e TUDO pela rota HTTP. Molde: tests/b-leg-m02-03-yard-mobile-db.test.ts (arnês da 03a).
//
//   · nomes do pátio/setor/UOP da organização do ator; nome-sentinela de outra organização nunca aparece;
//   · situação = currentRun do available para o mesmo processo/ator, inclusive REABERTA (a cadeia sai da
//     tabela compartilhada — sem nenhum wiring de espelho, diferente do teste em memória);
//   · filtro entry_inspection_status: união, total ANTES da página, total igual ao ORÁCULO SQL direto no
//     banco dentro da organização e do recorte do ator; 400 no valor inválido;
//   · nenhuma linha de outra organização na resposta.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { PrismaClient } from "@prisma/client";

import { createPgAdapter } from "../src/database/pg-connection.js";

import {
  closeServer,
  createEphemeralRole,
  getBaseUrl,
  requestJson,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

const COMPONENTES = [
  { componentKey: "estado_geral", type: "single_choice", label: "Estado geral", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} },
  { componentKey: "km", type: "observation", label: "Quilometragem", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "observacao", type: "observation", label: "Observação", required: false, config: {}, validationRules: {}, visibilityRules: {} },
];

const NOME_SETOR_A = "Setor Norte da Organizacao A";
const NOME_UOP_A = "UOP Leste da Organizacao A";
const NOME_PATIO_A = "Patio Central da Organizacao A";
const SENTINELA_BRANCH_B = "NOME-SENTINELA-DA-ORGANIZACAO-B";
const SENTINELA_YARD_B = "PATIO-SENTINELA-DA-ORGANIZACAO-B";

type Json = Record<string, any>;

if (!connectionString) {
  test("B-LEG-M02-03c-0 · T-17-db no PostgreSQL requer DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";
  const prismaQueries: string[] = [];

  const seed: {
    tenantA: string; tenantB: string; tenantC: string;
    gestorA: string; guincheiroA: string; guincheiroRestrito: string; guincheiroB: string;
    setorA: string; uopA: string; yardA: string; foraA: string; branchB: string; yardB: string;
    pNone: string; pProgress: string; pCompleted: string; pReopened: string; pCancelled: string; pSemNome: string; pFora: string;
    processoB: string; processoC: string;
    runProgress: string; runCompleted: string; runReopenedOriginal: string; runReopenedCurrent: string; runCancelled: string;
  } = {} as any;

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  function cabecalhos(tenantId: string, userId: string, papel: string): Record<string, string> {
    return { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": papel };
  }

  async function syncUma(
    headers: Record<string, string>,
    acao: { readonly client_action_id: string; readonly type: string; readonly payload: Json },
  ): Promise<{ readonly status: number; readonly body: Json; readonly recibo: Json; readonly onde: string }> {
    const resposta = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST",
      headers,
      body: { client_batch_id: randomUUID(), actions: [{ ...acao, local_created_at: "2026-12-01T10:00:00.000Z" }] },
    });
    const data = (resposta.body as Json)?.data ?? {};
    for (const onde of ["accepted", "already_applied", "conflicts", "rejected"] as const) {
      const achado = (data[onde] ?? []).find((item: Json) => item.client_action_id === acao.client_action_id);
      if (achado) return { status: resposta.status, body: resposta.body as Json, recibo: achado, onde };
    }
    return { status: resposta.status, body: resposta.body as Json, recibo: {}, onde: "ausente" };
  }

  function acaoYard(
    clientActionId: string,
    processId: string,
  ): { readonly client_action_id: string; readonly type: string; readonly payload: Json } {
    return { client_action_id: clientActionId, type: "checklist.yard_run_create", payload: { processId, phase: "entry" } };
  }

  /** SELECT sob RLS com o papel de aplicação (NOSUPERUSER NOBYPASSRLS) — o oráculo enxerga o que o ator enxerga. */
  async function sobRls<T>(tenantId: string, fn: (tx: any) => Promise<T>): Promise<T> {
    const { withTenantRls } = await import("../src/database/rls.js");
    return withTenantRls(runtime, tenantId, fn);
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, três organizações com nomes e custódias", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, (url) => {
      const client = new PrismaClient({
        adapter: createPgAdapter(url),
        log: [{ emit: "event", level: "query" }],
      });
      client.$on("query", (event) => prismaQueries.push(event.query));
      return client;
    });
    runtime = role.client;

    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");

    (globalThis as { prisma?: unknown }).prisma = runtime;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, sync, linkService, checklists] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/mobile/mobile-checklist-sync.js"),
        import("../src/modules/impound/impound.checklist-link.service.js"),
        import("../src/modules/checklists/index.js"),
      ]);
    checklists.resetChecklistRuntimeForTests();
    sync.resetMobileChecklistSyncRuntimeForTests();
    linkService.resetImpoundChecklistLinkRuntimeForTests();

    const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime);
    server = createApp(service).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    const tenantA = await admin.tenant.create({ data: { name: `Patio Lista A ${tag}`, slug: `lista-a-${tag}`, modules: MODULOS } });
    const tenantB = await admin.tenant.create({ data: { name: `Patio Lista B ${tag}`, slug: `lista-b-${tag}`, modules: MODULOS } });
    const tenantC = await admin.tenant.create({ data: { name: `Patio Lista C ${tag}`, slug: `lista-c-${tag}`, modules: MODULOS } });
    seed.tenantA = tenantA.id; seed.tenantB = tenantB.id; seed.tenantC = tenantC.id;

    const gestor = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Gestor do Patio", email: `gestor-${tag}@lista.test`, status: "active" } });
    const guincheiro = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Guincheiro do Patio", email: `guincheiro-${tag}@lista.test`, status: "active" } });
    const restrito = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Guincheiro com Recorte", email: `restrito-${tag}@lista.test`, status: "active" } });
    const guincheiroB = await admin.user.create({ data: { tenant_id: tenantB.id, name: "Guincheiro B", email: `guincheiro-b-${tag}@lista.test`, status: "active" } });
    seed.gestorA = gestor.id; seed.guincheiroA = guincheiro.id; seed.guincheiroRestrito = restrito.id; seed.guincheiroB = guincheiroB.id;

    for (const userId of [gestor.id, guincheiro.id, guincheiroB.id]) {
      const tenantId = userId === guincheiroB.id ? tenantB.id : tenantA.id;
      await admin.userAccessScope.create({
        data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId },
      });
    }

    const veiculoTruckA = await admin.vehicleType.create({ data: { tenant_id: tenantA.id, name: "Caminhao toco", category: "TRUCK" } });
    const veiculoCarA = await admin.vehicleType.create({ data: { tenant_id: tenantA.id, name: "Carro de passeio", category: "CAR" } });
    const veiculoB = await admin.vehicleType.create({ data: { tenant_id: tenantB.id, name: "Caminhao B", category: "TRUCK" } });
    const veiculoC = await admin.vehicleType.create({ data: { tenant_id: tenantC.id, name: "Carro C", category: "CAR" } });

    const gestorHeaders = cabecalhos(tenantA.id, gestor.id, "tenant_admin");
    for (const tipo of ["TRUCK", "CAR"] as const) {
      const criado = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
        method: "POST",
        headers: gestorHeaders,
        body: { name: `Vistoria de patio ${tipo} ${tag}`, type: "custom", schema: { vehicleInspectionType: tipo }, components: COMPONENTES },
      });
      assert.equal(criado.status, 201, `cadastro do modelo ${tipo}: ${JSON.stringify(criado.body)}`);
      const templateId = (criado.body as Json).data.id as string;
      const publicado = await requestJson(baseUrl, `/api/v1/tenant/checklists/${templateId}/publish`, {
        method: "POST",
        headers: gestorHeaders,
        body: { expectedUpdatedAt: (criado.body as Json).data.updatedAt, applicability: regraSemEfeito() },
      });
      assert.equal(publicado.status, 200, `publicação do modelo ${tipo}: ${JSON.stringify(publicado.body)}`);
      await admin.$executeRaw`
        INSERT INTO checklist_applicability_rules (tenant_id, template_id, vehicle_inspection_type, role, is_active, created_by, updated_by)
        VALUES (${tenantA.id}::uuid, ${templateId}::uuid, ${tipo}, 'custody_yard', true, ${gestor.id}::uuid, ${gestor.id}::uuid)
      `;
    }

    // Setor/UOP/pátio de A; o setor FORA do recorte estreito; e a sentinela de B (mesmo nome em outra org).
    const setorA = await admin.branch.create({ data: { tenant_id: tenantA.id, name: NOME_SETOR_A, code: `SET-${tag}`, kind: "SETOR" } });
    const uopA = await admin.branch.create({ data: { tenant_id: tenantA.id, name: NOME_UOP_A, code: `UOP-${tag}`, kind: "FILIAL" } });
    const foraA = await admin.branch.create({ data: { tenant_id: tenantA.id, name: "Setor Fora do Recorte", code: `FOR-${tag}`, kind: "SETOR" } });
    const yardA = await admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: uopA.id, name: NOME_PATIO_A, address: "Endereco do patio A" } });
    const branchB = await admin.branch.create({ data: { tenant_id: tenantB.id, name: SENTINELA_BRANCH_B, code: `SEN-${tag}`, kind: "SETOR" } });
    const filialB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantB.id);
    const yardB = await admin.yard.create({ data: { tenant_id: tenantB.id, branch_id: filialB, name: SENTINELA_YARD_B, address: "Endereco do patio B" } });
    seed.setorA = setorA.id; seed.uopA = uopA.id; seed.yardA = yardA.id; seed.foraA = foraA.id; seed.branchB = branchB.id; seed.yardB = yardB.id;

    // Recorte ESTREITO: só o setor de A (BRANCH). pSemNome (sem dimensão) e pFora (outro setor) ficam de fora.
    await admin.userAccessScope.create({
      data: { tenant_id: tenantA.id, user_id: restrito.id, scope_type: "BRANCH", branch_id: setorA.id, created_by: gestor.id, updated_by: gestor.id },
    });

    async function perfil(tenantId: string): Promise<string> {
      const [row] = (await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantId}::uuid, 'Perfil do orgao', 'PUBLIC_AGREEMENT') RETURNING id`) as Array<{ id: string }>;
      return row!.id;
    }
    async function processo(
      tenantId: string,
      profileId: string,
      vehicleTypeId: string,
      plate: string,
      local: { branchId?: string; uopId?: string; yardId?: string } = {},
    ): Promise<string> {
      const [row] = (await admin.$queryRaw`
        INSERT INTO impound_processes (tenant_id, profile_id, vehicle_type_id, vehicle_plate, origin_authority, status, entered_at, branch_id, uop_id, yard_id)
        VALUES (${tenantId}::uuid, ${profileId}::uuid, ${vehicleTypeId}::uuid, ${plate}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '2 days',
                ${local.branchId ?? null}::uuid, ${local.uopId ?? null}::uuid, ${local.yardId ?? null}::uuid)
        RETURNING id
      `) as Array<{ id: string }>;
      return row!.id;
    }

    const perfilA = await perfil(tenantA.id);
    const perfilB = await perfil(tenantB.id);
    const perfilC = await perfil(tenantC.id);
    const localA = { branchId: setorA.id, uopId: uopA.id, yardId: yardA.id };
    seed.pNone = await processo(tenantA.id, perfilA, veiculoTruckA.id, `NNE${tag.slice(0, 4)}`, localA);
    seed.pProgress = await processo(tenantA.id, perfilA, veiculoTruckA.id, `PRG${tag.slice(0, 4)}`, localA);
    seed.pCompleted = await processo(tenantA.id, perfilA, veiculoCarA.id, `CMP${tag.slice(0, 4)}`, localA);
    seed.pReopened = await processo(tenantA.id, perfilA, veiculoTruckA.id, `ROP${tag.slice(0, 4)}`, localA);
    seed.pCancelled = await processo(tenantA.id, perfilA, veiculoCarA.id, `CNC${tag.slice(0, 4)}`, localA);
    seed.pSemNome = await processo(tenantA.id, perfilA, veiculoTruckA.id, `SMN${tag.slice(0, 4)}`);
    seed.pFora = await processo(tenantA.id, perfilA, veiculoTruckA.id, `FOR${tag.slice(0, 4)}`, { branchId: foraA.id });
    seed.processoB = await processo(tenantB.id, perfilB, veiculoB.id, `BBB${tag.slice(0, 4)}`, { branchId: branchB.id, yardId: yardB.id });
    seed.processoC = await processo(tenantC.id, perfilC, veiculoC.id, `CCC${tag.slice(0, 4)}`);

    const guincheiroHeaders = cabecalhos(tenantA.id, guincheiro.id, "field_technician");
    async function criarRun(processId: string): Promise<string> {
      const recibo = await syncUma(guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, processId));
      assert.equal(recibo.onde, "accepted", JSON.stringify(recibo.recibo));
      return recibo.recibo.server_run_id as string;
    }
    async function concluirRun(runId: string): Promise<void> {
      const recibo = await syncUma(guincheiroHeaders, {
        client_action_id: `complete-${randomUUID()}`,
        type: "checklist.complete",
        payload: { run_id: runId, has_divergence: false },
      });
      assert.equal(recibo.onde, "accepted", JSON.stringify(recibo.recibo));
      assert.equal(recibo.recibo.server_state.run.status, "completed");
    }

    seed.runProgress = await criarRun(seed.pProgress);
    seed.runCompleted = await criarRun(seed.pCompleted);
    await concluirRun(seed.runCompleted);
    seed.runReopenedOriginal = await criarRun(seed.pReopened);
    await concluirRun(seed.runReopenedOriginal);
    const reabertura = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${seed.runReopenedOriginal}/reopen`, {
      method: "POST",
      headers: gestorHeaders,
      body: { reason: "Correcao da vistoria apos conferencia do patio" },
    });
    assert.equal(reabertura.status, 201, `reabertura: ${JSON.stringify(reabertura.body)}`);
    seed.runReopenedCurrent = (reabertura.body as Json).data.run.id as string;
    assert.notEqual(seed.runReopenedCurrent, seed.runReopenedOriginal);
    seed.runCancelled = await criarRun(seed.pCancelled);
    const cancelamento = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${seed.runCancelled}`, {
      method: "PATCH",
      headers: guincheiroHeaders,
      body: { status: "cancelled" },
    });
    assert.equal(cancelamento.status, 200, `cancelamento: ${JSON.stringify(cancelamento.body)}`);
  });

  test("T-17-db · lista com situação e nomes no PostgreSQL sob papel sem bypass", async () => {
    const guincheiroHeaders = cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician");
    const restritoHeaders = cabecalhos(seed.tenantA, seed.guincheiroRestrito, "field_technician");

    async function lista(headers: Record<string, string>, query = ""): Promise<Json> {
      const resposta = await requestJson(baseUrl, `/api/v1/mobile/yard-processes${query}`, { headers });
      assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
      return (resposta.body as Json).data;
    }
    function itemDe(data: Json, processId: string): Json {
      const item = data.items.find((entrada: Json) => entrada.process_id === processId);
      assert.ok(item, `processo ${processId} presente: ${JSON.stringify(data.items)}`);
      return item;
    }
    const ids = (data: Json): string[] => data.items.map((item: Json) => item.process_id).sort();

    // RLS ENABLE+FORCE nas tabelas que a lista lê (processos, runs, vínculos, regras, nomes).
    const tabelas = ["impound_processes", "checklist_runs", "impound_process_checklist_links", "checklist_applicability_rules", "branches", "yards"];
    const rls = (await runtime.$queryRaw`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             (SELECT count(*) FROM pg_policies p WHERE p.tablename = c.relname AND p.schemaname = 'public') AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(${tabelas})
    `) as Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>;
    const porTabela = new Map(rls.map((row) => [row.relname, row]));
    for (const tabela of tabelas) {
      const row = porTabela.get(tabela);
      assert.ok(row, `tabela ${tabela} existe`);
      assert.equal(row!.relrowsecurity, true, `RLS ENABLE em ${tabela}`);
      assert.equal(row!.relforcerowsecurity, true, `RLS FORCE em ${tabela}`);
      assert.ok(row!.policies >= 1, `policy de organização em ${tabela}`);
    }

    // Nomes da organização do ator; null sem cadastro; sentinela de B nunca aparece na lista de A.
    const data = await lista(guincheiroHeaders, "?limit=50");
    assert.equal(data.contract.name, "mobile_yard_processes");
    assert.equal(data.contract.version, "2026-12-11.leg-m02-03c0");
    const comNome = itemDe(data, seed.pProgress);
    assert.equal(comNome.branch_name, NOME_SETOR_A);
    assert.equal(comNome.uop_name, NOME_UOP_A);
    assert.equal(comNome.yard_name, NOME_PATIO_A);
    const semNome = itemDe(data, seed.pSemNome);
    assert.equal(semNome.branch_name, null);
    assert.equal(semNome.uop_name, null);
    assert.equal(semNome.yard_name, null);
    const serializado = JSON.stringify(data);
    assert.equal(serializado.includes(SENTINELA_BRANCH_B), false, "nome-sentinela de outra organização não aparece");
    assert.equal(serializado.includes(SENTINELA_YARD_B), false, "pátio-sentinela de outra organização não aparece");
    assert.equal(serializado.includes(seed.tenantB), false, "a resposta não carrega o tenant B");
    assert.equal(serializado.includes(seed.tenantC), false, "a resposta não carrega o tenant C");
    assert.equal(serializado.includes(seed.processoB), false, "a custódia de B não aparece");
    assert.equal(serializado.includes(seed.processoC), false, "a custódia de C não aparece");
    assert.equal(data.pagination.total, 7, "as sete custódias de A, sem OS obrigatória");

    // Situação = currentRun do available, processo a processo, pela ROTA real.
    const casos: ReadonlyArray<readonly [string, string | null, string | null]> = [
      [seed.pNone, null, null],
      [seed.pProgress, seed.runProgress, "in_progress"],
      [seed.pCompleted, seed.runCompleted, "completed"],
      [seed.pReopened, seed.runReopenedCurrent, "in_progress"],
      [seed.pCancelled, seed.runCancelled, "cancelled"],
      [seed.pSemNome, null, null],
      [seed.pFora, null, null],
    ];
    for (const [processId, runId, status] of casos) {
      const item = itemDe(data, processId);
      assert.equal(item.entry_inspection_run_id, runId, `run da situação para ${processId}`);
      assert.equal(item.entry_inspection_status, status, `status da situação para ${processId}`);
      const disponivel = await requestJson(baseUrl, `/api/v1/mobile/yard-checklists/${processId}/available?phase=entry`, { headers: guincheiroHeaders });
      assert.equal(disponivel.status, 200, JSON.stringify(disponivel.body));
      const estado = (disponivel.body as Json).data.state;
      assert.equal(item.entry_inspection_run_id, estado.run_id, `lista = available (run) para ${processId}`);
      assert.equal(item.entry_inspection_status, estado.status === "not_started" ? null : estado.status, `lista = available (status) para ${processId}`);
    }
    // Reaberta: a vigente é a SUCESSORA, não a raiz — a cadeia saiu do banco, sem wiring de espelho.
    const reaberta = itemDe(data, seed.pReopened);
    assert.equal(reaberta.entry_inspection_run_id, seed.runReopenedCurrent);
    assert.notEqual(reaberta.entry_inspection_run_id, seed.runReopenedOriginal);

    // Filtro: união, cada processo uma vez, total ANTES da página.
    const semRun = await lista(guincheiroHeaders, "?entry_inspection_status=none&limit=50");
    assert.deepEqual(ids(semRun), [seed.pNone, seed.pSemNome, seed.pFora].sort());
    const emAndamento = await lista(guincheiroHeaders, "?entry_inspection_status=in_progress&limit=50");
    assert.deepEqual(ids(emAndamento), [seed.pProgress, seed.pReopened].sort());
    const concluidas = await lista(guincheiroHeaders, "?entry_inspection_status=completed,completed_with_divergence,pending_acknowledgement&limit=50");
    assert.deepEqual(ids(concluidas), [seed.pCompleted]);
    const canceladas = await lista(guincheiroHeaders, "?entry_inspection_status=cancelled&limit=50");
    assert.deepEqual(ids(canceladas), [seed.pCancelled]);
    const uniao = await lista(guincheiroHeaders, "?entry_inspection_status=none,in_progress&limit=50");
    assert.equal(new Set(uniao.items.map((item: Json) => item.process_id)).size, uniao.items.length, "união sem duplicata");
    assert.equal(uniao.pagination.total, 5);
    const pagina = await lista(guincheiroHeaders, "?entry_inspection_status=none,in_progress&limit=2&offset=0");
    assert.equal(pagina.items.length, 2);
    assert.equal(pagina.pagination.total, 5, "o total não encolhe com a página");

    // ORÁCULO SQL: o total do filtro é a contagem direta no banco, dentro da organização e do recorte.
    const oraculoNone = await sobRls(seed.tenantA, async (tx) => {
      const [row] = (await tx.$queryRaw`
        SELECT count(*)::int AS n FROM impound_processes p
        WHERE p.tenant_id = ${seed.tenantA}::uuid
          AND NOT EXISTS (
            SELECT 1 FROM impound_process_checklist_links l
            JOIN checklist_runs r ON r.id = l.checklist_run_id AND r.tenant_id = l.tenant_id
            WHERE l.process_id = p.id AND l.tenant_id = p.tenant_id AND r.role = 'custody_yard'
          )
      `) as Array<{ n: number }>;
      return row!.n;
    });
    assert.equal(semRun.pagination.total, oraculoNone, "total(none) = oráculo SQL da organização");
    const oraculoCancelled = await sobRls(seed.tenantA, async (tx) => {
      const [row] = (await tx.$queryRaw`
        SELECT count(*)::int AS n FROM impound_processes p
        WHERE p.tenant_id = ${seed.tenantA}::uuid
          AND EXISTS (
            SELECT 1 FROM impound_process_checklist_links l
            JOIN checklist_runs r ON r.id = l.checklist_run_id AND r.tenant_id = l.tenant_id
            WHERE l.process_id = p.id AND l.tenant_id = p.tenant_id AND r.role = 'custody_yard' AND r.status = 'cancelled'
          )
      `) as Array<{ n: number }>;
      return row!.n;
    });
    assert.equal(canceladas.pagination.total, oraculoCancelled, "total(cancelled) = oráculo SQL");
    const oraculoTodas = await sobRls(seed.tenantA, async (tx) => {
      const [row] = (await tx.$queryRaw`SELECT count(*)::int AS n FROM impound_processes WHERE tenant_id = ${seed.tenantA}::uuid`) as Array<{ n: number }>;
      return row!.n;
    });
    const todas = await lista(guincheiroHeaders, "?entry_inspection_status=none,in_progress,completed,completed_with_divergence,pending_acknowledgement,cancelled&limit=50");
    assert.equal(todas.pagination.total, oraculoTodas, "os seis valores cobrem a organização inteira");

    // RECORTE do ator: o restrito só enxerga o setor dele — nem a lista nem o total vazam o resto.
    const recortada = await lista(restritoHeaders, "?entry_inspection_status=none&limit=50");
    assert.deepEqual(ids(recortada), [seed.pNone]);
    const oraculoRecorte = await sobRls(seed.tenantA, async (tx) => {
      const [row] = (await tx.$queryRaw`
        SELECT count(*)::int AS n FROM impound_processes p
        WHERE p.tenant_id = ${seed.tenantA}::uuid
          AND (p.branch_id = ${seed.setorA}::uuid OR p.uop_id = ${seed.setorA}::uuid)
          AND NOT EXISTS (
            SELECT 1 FROM impound_process_checklist_links l
            JOIN checklist_runs r ON r.id = l.checklist_run_id AND r.tenant_id = l.tenant_id
            WHERE l.process_id = p.id AND l.tenant_id = p.tenant_id AND r.role = 'custody_yard'
          )
      `) as Array<{ n: number }>;
      return row!.n;
    });
    assert.equal(recortada.pagination.total, oraculoRecorte, "total(none, recorte) = oráculo SQL com o recorte do ator");
    assert.equal(recortada.pagination.total, 1);

    // Valor inválido: 400 invalid_entry_inspection_status pela rota real.
    for (const valor of ["bogus", "none,", ""]) {
      const resposta = await requestJson(baseUrl, `/api/v1/mobile/yard-processes?entry_inspection_status=${encodeURIComponent(valor)}`, { headers: guincheiroHeaders });
      assert.equal(resposta.status, 400, `valor ${JSON.stringify(valor)}: ${JSON.stringify(resposta.body)}`);
      assert.equal((resposta.body as Json).error.reason, "invalid_entry_inspection_status");
    }

    // A lista de B lê os nomes de B (a sentinela é o cadastro DELA) e nada de A.
    const listaB = await lista(cabecalhos(seed.tenantB, seed.guincheiroB, "field_technician"), "?limit=50");
    const itemB = itemDe(listaB, seed.processoB);
    assert.equal(itemB.branch_name, SENTINELA_BRANCH_B);
    assert.equal(itemB.yard_name, SENTINELA_YARD_B);
    assert.equal(itemB.entry_inspection_run_id, null);
    assert.equal(itemB.entry_inspection_status, null);
    const serializadoB = JSON.stringify(listaB);
    assert.equal(serializadoB.includes(NOME_SETOR_A), false, "a lista de B não carrega nome de A");
    assert.equal(serializadoB.includes(seed.tenantA), false, "a lista de B não carrega o tenant A");
    assert.equal(serializadoB.includes(seed.pProgress), false, "a custódia de A não aparece em B");
  });

  test("T-18-db · filtro pagina no banco com take e preserva a página e o total do oráculo SQL", async () => {
    prismaQueries.length = 0;

    const resposta = await requestJson(
      baseUrl,
      "/api/v1/mobile/yard-processes?entry_inspection_status=none,in_progress&limit=2&offset=1",
      { headers: cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician") },
    );
    assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
    const data = (resposta.body as Json).data;

    const candidatos = [seed.pNone, seed.pSemNome, seed.pFora, seed.pProgress, seed.pReopened];
    const oraculo = await sobRls(seed.tenantA, async (tx) => {
      const rows = (await tx.$queryRaw`
        SELECT id
        FROM impound_processes
        WHERE tenant_id = ${seed.tenantA}::uuid
          AND id = ANY(${candidatos}::uuid[])
        ORDER BY created_at DESC, id ASC
        LIMIT 2 OFFSET 1
      `) as Array<{ id: string }>;
      const [total] = (await tx.$queryRaw`
        SELECT count(*)::int AS n
        FROM impound_processes
        WHERE tenant_id = ${seed.tenantA}::uuid
          AND id = ANY(${candidatos}::uuid[])
      `) as Array<{ n: number }>;
      return { ids: rows.map((row) => row.id), total: total!.n };
    });

    assert.deepEqual(
      data.items.map((item: Json) => item.process_id),
      oraculo.ids,
      "a página filtrada conserva ORDER BY created_at DESC, id ASC do banco",
    );
    assert.equal(data.pagination.total, oraculo.total, "o total filtrado é o total do oráculo antes da página");

    const consultaDaPagina = prismaQueries.find(
      (query) =>
        query.includes('FROM "public"."impound_processes"') &&
        query.includes('"vehicle_plate"') &&
        query.includes("ORDER BY"),
    );
    assert.ok(consultaDaPagina, "a rota executou a consulta Prisma da página de custódias");
    assert.match(consultaDaPagina, /LIMIT\s+\$\d+/i, "findMany filtrado usa take/limit no banco");
    assert.match(consultaDaPagina, /OFFSET\s+\$\d+/i, "findMany filtrado usa skip/offset no banco");
  });
}
