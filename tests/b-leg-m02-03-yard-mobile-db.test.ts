// B-LEG-M02-03a — T-05 e T-06 do plano B-LEG-M02-03: o contrato do servidor da vistoria de pátio no
// PostgreSQL 16 REAL, sob papel efêmero NOSUPERUSER NOBYPASSRLS (drill do B-O6R-06), com o app inteiro
// (`createApp`) no modo prisma e TUDO pela rota HTTP.
//
//   T-05 · repete T-02/T-03/T-04 por rota no PG: RLS ENABLE+FORCE consultado no catálogo, criação com
//          vínculo AUTO gravada no banco, replay idempotente pela chave DURÁVEL (tenant+usuário+ação),
//          conflito de payload, run concluída que não reabre, 404 uniforme cross-tenant e nenhuma linha
//          visível entre organizações.
//   T-06 · falha injetada DEPOIS de inserir a run (vínculo quebra) responde erro e o SELECT mostra ZERO
//          run e ZERO vínculo — run+vínculo são UMA transação só; e dois replays concorrentes da mesma
//          chave produzem UMA run e UM vínculo AUTO (o unique (tenant_id, client_run_key) arbitra).
//
// Semente de domínio direto no banco (processos/perfis/tipos/regras) e modelos de vistoria pela ROTA real
// de cadastro+publicação. O corpo do teste não escreve catálogo de cluster: o papel efêmero vem do helper
// compartilhado `createEphemeralRole` (allowlist do ratchet db-catalog-write-guard).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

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
const TIPOS = ["CAR", "MOTORCYCLE", "TRUCK", "TRAILER"] as const;
type Tipo = (typeof TIPOS)[number];

const COMPONENTES = [
  { componentKey: "estado_geral", type: "single_choice", label: "Estado geral", required: false, config: { options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} },
  { componentKey: "km", type: "observation", label: "Quilometragem", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "combustivel", type: "observation", label: "Nível de combustível", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "observacao", type: "observation", label: "Observação", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "assinatura_vistoriador", type: "signature", label: "Assinatura do vistoriador", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "assinatura_responsavel", type: "signature", label: "Assinatura do responsável", required: false, config: {}, validationRules: {}, visibilityRules: {} },
];

// Tipos de veículo do cadastro: a distinção TRUCK/TRAILER é derivada do NOME (fonte única
// resolveYardVehicleInspectionType), nunca de seletor manual.
const VEICULOS: Readonly<Record<Tipo, { readonly name: string; readonly category: string }>> = {
  CAR: { name: "Carro de passeio", category: "CAR" },
  MOTORCYCLE: { name: "Motocicleta", category: "MOTORCYCLE" },
  TRUCK: { name: "Caminhao toco", category: "TRUCK" },
  TRAILER: { name: "Carreta LS", category: "TRUCK" },
};

type Json = Record<string, any>;

if (!connectionString) {
  test("B-LEG-M02-03a · T-05/T-06 no PostgreSQL requer DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";
  let mods: any;

  const seed: {
    tenantA: string; tenantB: string; tenantC: string;
    gestorA: string; guincheiroA: string; auditorA: string; guincheiroB: string;
    processos: Record<Tipo, string>; processoB: string; processoC: string;
    modelos: Record<Tipo, string>;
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

  function acaoYard(clientActionId: string, processId: string, phase = "entry", extra: Json = {}) {
    return { client_action_id: clientActionId, type: "checklist.yard_run_create", payload: { processId, phase, ...extra } };
  }

  /** SELECT sob RLS com o papel de aplicação (NOSUPERUSER NOBYPASSRLS) — enxerga o que o ator enxerga. */
  async function sobRls<T>(tenantId: string, fn: (tx: any) => Promise<T>): Promise<T> {
    const { withTenantRls } = await import("../src/database/rls.js");
    return withTenantRls(runtime, tenantId, fn);
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, três organizações semeadas", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;

    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");

    // O singleton do Prisma aponta para o cliente do PAPEL — toda escrita do app passa por RLS.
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
    mods = { sync, linkService };
    checklists.resetChecklistRuntimeForTests();
    sync.resetMobileChecklistSyncRuntimeForTests();
    linkService.resetImpoundChecklistLinkRuntimeForTests();

    const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime);
    server = createApp(service).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    // ── Semente: três organizações, atores, tipos de veículo, perfis e custódias SEM ordem de serviço.
    const tag = randomUUID().slice(0, 8);
    const tenantA = await admin.tenant.create({ data: { name: `Patio Yard A ${tag}`, slug: `yard-a-${tag}`, modules: MODULOS } });
    const tenantB = await admin.tenant.create({ data: { name: `Patio Yard B ${tag}`, slug: `yard-b-${tag}`, modules: MODULOS } });
    const tenantC = await admin.tenant.create({ data: { name: `Patio Yard C ${tag}`, slug: `yard-c-${tag}`, modules: MODULOS } });
    seed.tenantA = tenantA.id; seed.tenantB = tenantB.id; seed.tenantC = tenantC.id;

    const gestor = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Gestor do Patio", email: `gestor-${tag}@yard.test`, status: "active" } });
    const guincheiro = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Guincheiro do Patio", email: `guincheiro-${tag}@yard.test`, status: "active" } });
    const auditor = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Auditor do Patio", email: `auditor-${tag}@yard.test`, status: "active" } });
    const guincheiroB = await admin.user.create({ data: { tenant_id: tenantB.id, name: "Guincheiro B", email: `guincheiro-b-${tag}@yard.test`, status: "active" } });
    seed.gestorA = gestor.id; seed.guincheiroA = guincheiro.id; seed.auditorA = auditor.id; seed.guincheiroB = guincheiroB.id;

    // Concessão ORGANIZATION para os atores de A: sem grant o escopo falha FECHADO (desenho do produto).
    for (const userId of [gestor.id, guincheiro.id, auditor.id]) {
      await admin.userAccessScope.create({
        data: { tenant_id: tenantA.id, user_id: userId, scope_type: "ORGANIZATION", created_by: gestor.id, updated_by: gestor.id },
      });
    }

    const veiculos: Record<string, string> = {};
    for (const tipo of TIPOS) {
      const criado = await admin.vehicleType.create({ data: { tenant_id: tenantA.id, name: VEICULOS[tipo].name, category: VEICULOS[tipo].category } });
      veiculos[tipo] = criado.id;
    }
    const veiculoB = await admin.vehicleType.create({ data: { tenant_id: tenantB.id, name: "Caminhao B", category: "TRUCK" } });
    const veiculoC = await admin.vehicleType.create({ data: { tenant_id: tenantC.id, name: "Carro C", category: "CAR" } });

    // Modelos PUBLICADOS pela rota real de cadastro (o mesmo caminho do console), um por tipo.
    const gestorHeaders = cabecalhos(tenantA.id, gestor.id, "tenant_admin");
    const modelos: Record<string, string> = {};
    for (const tipo of TIPOS) {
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
      modelos[tipo] = templateId;
      // Regra de aplicabilidade da fase de ENTRADA (custody_yard) — a fonte que o servidor consulta.
      await admin.$executeRaw`
        INSERT INTO checklist_applicability_rules (tenant_id, template_id, vehicle_inspection_type, role, is_active, created_by, updated_by)
        VALUES (${tenantA.id}::uuid, ${templateId}::uuid, ${tipo}, 'custody_yard', true, ${gestor.id}::uuid, ${gestor.id}::uuid)
      `;
    }
    seed.modelos = modelos as Record<Tipo, string>;

    async function perfil(tenantId: string): Promise<string> {
      const [row] = (await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantId}::uuid, 'Perfil do orgao', 'PUBLIC_AGREEMENT') RETURNING id`) as Array<{ id: string }>;
      return row!.id;
    }
    async function processo(tenantId: string, profileId: string, vehicleTypeId: string | null, plate: string): Promise<string> {
      const [row] = (await admin.$queryRaw`
        INSERT INTO impound_processes (tenant_id, profile_id, vehicle_type_id, vehicle_plate, origin_authority, status, entered_at)
        VALUES (${tenantId}::uuid, ${profileId}::uuid, ${vehicleTypeId}::uuid, ${plate}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '2 days')
        RETURNING id
      `) as Array<{ id: string }>;
      return row!.id;
    }

    const perfilA = await perfil(tenantA.id);
    const perfilB = await perfil(tenantB.id);
    const perfilC = await perfil(tenantC.id);
    const processos = {} as Record<Tipo, string>;
    for (const tipo of TIPOS) {
      processos[tipo] = await processo(tenantA.id, perfilA, veiculos[tipo], `YRD${tag.slice(0, 4)}${TIPOS.indexOf(tipo)}`);
    }
    seed.processos = processos;
    seed.processoB = await processo(tenantB.id, perfilB, veiculoB.id, `BRB${tag.slice(0, 5)}`);
    seed.processoC = await processo(tenantC.id, perfilC, veiculoC.id, `BRC${tag.slice(0, 5)}`);
  });

  test("T-05 · RLS ENABLE+FORCE nas tabelas do fluxo, com policy por organização", async () => {
    const tabelas = [
      "impound_processes",
      "checklist_runs",
      "impound_process_checklist_links",
      "checklist_applicability_rules",
      "checklist_templates",
      "user_access_scopes",
    ];
    const rows = (await runtime.$queryRaw`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             (SELECT count(*) FROM pg_policies p WHERE p.tablename = c.relname AND p.schemaname = 'public') AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(${tabelas})
    `) as Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>;
    const porTabela = new Map(rows.map((row) => [row.relname, row]));
    for (const tabela of tabelas) {
      const row = porTabela.get(tabela);
      assert.ok(row, `tabela ${tabela} existe`);
      assert.equal(row!.relrowsecurity, true, `RLS ENABLE em ${tabela}`);
      assert.equal(row!.relforcerowsecurity, true, `RLS FORCE em ${tabela}`);
      assert.ok(row!.policies >= 1, `policy de organização em ${tabela}`);
    }
  });

  test("T-05 · lista estreita PELA ROTA: só as custódias da organização do ator, sem vazar tenant alheio", async () => {
    const lista = await requestJson(baseUrl, "/api/v1/mobile/yard-processes", {
      headers: cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician"),
    });
    assert.equal(lista.status, 200, JSON.stringify(lista.body));
    const data = (lista.body as Json).data;
    assert.equal(data.contract.name, "mobile_yard_processes");
    const ids = data.items.map((item: Json) => item.process_id).sort();
    assert.deepEqual(ids, Object.values(seed.processos).sort(), "as quatro custódias de A, todas sem OS");
    assert.equal(data.items.every((item: Json) => item.has_service_order === false), true);
    const serializado = JSON.stringify(lista.body);
    assert.equal(serializado.includes(seed.tenantB), false, "a resposta não carrega o tenant B");
    assert.equal(serializado.includes(seed.tenantC), false, "a resposta não carrega o tenant C");
    assert.equal(serializado.includes(seed.processoB), false, "a custódia de B não aparece");
    assert.equal(serializado.includes(seed.processoC), false, "a custódia de C não aparece");

    // Disponibilidade PELA ROTA real: o modelo publicado do tipo cadastrado, sem escolha do cliente.
    const disponivel = await requestJson(baseUrl, `/api/v1/mobile/yard-checklists/${seed.processos.TRUCK}/available?phase=entry`, {
      headers: cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician"),
    });
    assert.equal(disponivel.status, 200, JSON.stringify(disponivel.body));
    const corpo = (disponivel.body as Json).data;
    assert.equal(corpo.contract.name, "mobile_yard_checklist_availability");
    assert.equal(corpo.vehicle_inspection_type, "TRUCK");
    assert.equal(corpo.template.id, seed.modelos.TRUCK);
    assert.equal(corpo.state.status, "not_started");
  });

  test("F6 disponibilidade publicada de moto e reboque coincide com os requisitos da ficha", async () => {
    const [{ RlsPrismaImpoundRepository }, { resolveRequiredPhotoSets }] = await Promise.all([
      import("../src/modules/impound/impound-prisma.repository.js"),
      import("../src/modules/impound/impound.intake.js"),
    ]);
    const repo = new RlsPrismaImpoundRepository(runtime);
    for (const [kind, impossible] of [["MOTORCYCLE", ["ROOF", "INNER_OBJECTS"]], ["TRAILER", ["DASH_PANEL", "ENGINE", "ODOMETER", "INNER_OBJECTS"]]] as const) {
      const processId = seed.processos[kind];
      const available = await requestJson(baseUrl, `/api/v1/mobile/yard-checklists/${processId}/available?phase=entry`, {
        headers: cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician"),
      });
      assert.equal(available.status, 200, JSON.stringify(available.body));
      const data = (available.body as Json).data;
      const required = data.photo_requirements.filter((item: Json) => item.required).map((item: Json) => item.position);
      const state = (await repo.getIntakeState(seed.tenantA, processId))!;
      assert.deepEqual(required, resolveRequiredPhotoSets(state.profileRequiredSets, state.vehicleInspectionType));
      for (const code of impossible) assert.equal(required.includes(code), false, code);
      assert.equal(required.includes("FRONT"), true);
    }
  });

  test("T-05 · T-02 pela rota no PG: sync cria run custody_yard + vínculo AUTO numa transação, e o banco confirma", async () => {
    const guincheiroHeaders = cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician");
    const clientActionId = `yard-${randomUUID()}`;
    const criada = await syncUma(guincheiroHeaders, acaoYard(clientActionId, seed.processos.TRUCK));
    assert.equal(criada.status, 200);
    assert.equal(criada.onde, "accepted", JSON.stringify(criada.recibo));
    const runId = criada.recibo.server_run_id as string;
    assert.ok(runId, "recibo traz o id de servidor");

    // O banco, lido sob RLS com o papel de aplicação: a run nasceu com a chave durável e o vínculo AUTO.
    const [run] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT id, status, role, related_entity_type, related_entity_id, client_run_key, started_by
                   FROM checklist_runs WHERE tenant_id = ${seed.tenantA}::uuid AND id = ${runId}::uuid`,
    )) as Array<Json>;
    assert.ok(run, "a run está gravada");
    assert.equal(run.status, "in_progress");
    assert.equal(run.role, "custody_yard");
    assert.equal(run.related_entity_type, "impound_process");
    assert.equal(run.related_entity_id, seed.processos.TRUCK);
    assert.equal(run.client_run_key, `yard-sync:${seed.guincheiroA}:${clientActionId}`, "chave durável = tenant+usuário+ação");
    assert.equal(run.started_by, seed.guincheiroA);

    const links = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT link_source, created_by FROM impound_process_checklist_links
                   WHERE tenant_id = ${seed.tenantA}::uuid AND checklist_run_id = ${runId}::uuid`,
    )) as Array<Json>;
    assert.equal(links.length, 1, "UM vínculo, gravado na mesma transação da run");
    assert.equal(links[0].link_source, "AUTO");
    assert.equal(links[0].created_by, seed.guincheiroA);

    // O dossiê, pela rota real sob a guarda dupla, encontra a vistoria sem link manual.
    const dossier = await requestJson(baseUrl, `/api/v1/impound-processes/${seed.processos.TRUCK}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA, seed.gestorA, "tenant_admin"),
    });
    assert.equal(dossier.status, 200, JSON.stringify(dossier.body));
    assert.deepEqual(
      (dossier.body as Json).items.map((item: Json) => [item.id, item.role, item.relatedEntityType, item.relatedEntityId]),
      [[runId, "custody_yard", "impound_process", seed.processos.TRUCK]],
    );
  });

  test("T-05 · T-03 pela rota no PG: replay pós-restart pela chave DURÁVEL, payload divergente e run concluída não reabre", async () => {
    const guincheiroHeaders = cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician");

    // Outra ação na mesma custódia/fase do teste anterior → conflito terminal com o id existente.
    const duplica = await syncUma(guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK));
    assert.equal(duplica.onde, "conflicts", JSON.stringify(duplica.recibo));
    assert.equal(duplica.recibo.conflict.conflict_type, "yard_checklist_already_active");
    assert.equal(duplica.recibo.conflict.next_action, "adopt_existing_run_and_continue");
    const runIdTruck = duplica.recibo.conflict.server_id as string;

    // Cria no MOTORCYCLE e, sem o recibo em memória ("restart"), o replay só pode provar pela chave no PG.
    const acaoMotor = `yard-${randomUUID()}`;
    const moto1 = await syncUma(guincheiroHeaders, acaoYard(acaoMotor, seed.processos.MOTORCYCLE));
    assert.equal(moto1.onde, "accepted", JSON.stringify(moto1.recibo));
    const motoRunId = moto1.recibo.server_run_id as string;

    mods.sync.resetMobileChecklistSyncRuntimeForTests(); // "restart": o recibo em memória se perde
    const moto2 = await syncUma(guincheiroHeaders, acaoYard(acaoMotor, seed.processos.MOTORCYCLE));
    assert.equal(moto2.onde, "already_applied", `replay pós-restart: ${JSON.stringify(moto2.recibo)}`);
    assert.equal(moto2.recibo.server_run_id, motoRunId, "o MESMO run id, sem versão nova");

    // related_entity_id é TEXTO no schema (id opaco do alvo), por isso sem cast ::uuid nas contagens.
    const [contagem] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs WHERE tenant_id = ${seed.tenantA}::uuid AND related_entity_id = ${seed.processos.MOTORCYCLE}`,
    )) as Array<{ n: number }>;
    assert.equal(contagem.n, 1, "o replay não duplicou a run no banco");

    // Payload divergente: mesma ação apontando para OUTRA custódia → conflito, nada mutado.
    mods.sync.resetMobileChecklistSyncRuntimeForTests();
    const divergente = await syncUma(guincheiroHeaders, acaoYard(acaoMotor, seed.processos.CAR));
    assert.equal(divergente.onde, "conflicts", JSON.stringify(divergente.recibo));
    assert.equal(divergente.recibo.conflict.conflict_type, "idempotency_payload_mismatch");
    assert.equal(divergente.recibo.conflict.server_id, motoRunId);
    const dossierCar = await requestJson(baseUrl, `/api/v1/impound-processes/${seed.processos.CAR}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA, seed.gestorA, "tenant_admin"),
    });
    assert.deepEqual((dossierCar.body as Json).items, [], "o conflito não ligou a ação a outro processo");

    // Conclui a vistoria do TRUCK pela fila e prova que replay de criação NÃO reabre run concluída.
    const conclusao = await syncUma(guincheiroHeaders, {
      client_action_id: `complete-${randomUUID()}`,
      type: "checklist.complete",
      payload: { run_id: runIdTruck, has_divergence: false },
    });
    assert.equal(conclusao.onde, "accepted", JSON.stringify(conclusao.recibo));
    assert.equal(conclusao.recibo.server_state.run.status, "completed");

    mods.sync.resetMobileChecklistSyncRuntimeForTests();
    const reabertura = await syncUma(guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.TRUCK));
    assert.equal(reabertura.onde, "conflicts", JSON.stringify(reabertura.recibo));
    assert.equal(reabertura.recibo.conflict.conflict_type, "checklist_run_locked");
    assert.equal(reabertura.recibo.conflict.next_action, "stop_retrying_and_request_run_reopen");

    const dossier = await requestJson(baseUrl, `/api/v1/impound-processes/${seed.processos.TRUCK}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA, seed.gestorA, "tenant_admin"),
    });
    assert.equal((dossier.body as Json).items.length, 1, "nenhuma versão nova: reabertura é ato da gestão");
  });

  test("T-05 · T-04 pela rota no PG: 404 uniforme cross-tenant, payload forjado sem autoridade, auditor não escreve, RLS esconde tudo", async () => {
    const guincheiroHeaders = cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician");

    // Disponibilidade: 404 uniforme para processo de outra organização e para id inexistente.
    for (const alheio of [seed.processoB, seed.processoC, randomUUID()]) {
      const resposta = await requestJson(baseUrl, `/api/v1/mobile/yard-checklists/${alheio}/available?phase=entry`, { headers: guincheiroHeaders });
      assert.equal(resposta.status, 404, `processo ${alheio}: ${JSON.stringify(resposta.body)}`);
      assert.equal((resposta.body as Json).error.reason, "process_not_found");
    }

    // Criação pela fila contra custódia de B: recusada, e NADA é gravado — nem em A, nem em B.
    const alheia = await syncUma(guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processoB));
    assert.equal(alheia.onde, "rejected", JSON.stringify(alheia.recibo));
    assert.equal(alheia.recibo.error.reason, "process_not_found");
    assert.equal(JSON.stringify(alheia.body).includes(seed.tenantB), false, "a resposta não devolve o tenant alheio");
    const [runsEmB] = (await sobRls(seed.tenantB, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs WHERE tenant_id = ${seed.tenantB}::uuid AND related_entity_id = ${seed.processoB}`,
    )) as Array<{ n: number }>;
    assert.equal(runsEmB.n, 0, "nenhuma run na organização B");

    // RLS: as runs de A são INVISÍVEIS para leitura sob o contexto da organização B.
    const invisiveis = (await sobRls(seed.tenantB, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs`,
    )) as Array<{ n: number }>;
    assert.equal(invisiveis[0].n, 0, "sob o contexto de B, nenhuma linha de A aparece (RLS FORCE)");

    // Dossiê de outra organização: 404.
    const dossierB = await requestJson(baseUrl, `/api/v1/impound-processes/${seed.processoB}/checklist-runs`, {
      headers: cabecalhos(seed.tenantA, seed.gestorA, "tenant_admin"),
    });
    assert.equal(dossierB.status, 404);

    // Payload forjado: tenant, modelo, papel e entidade não são autoridade.
    const forjada = await syncUma(guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.CAR, "entry", {
      tenant_id: seed.tenantB,
      checklist_id: randomUUID(),
      role: "custody_exit",
      related_entity_type: "work_order",
      related_entity_id: randomUUID(),
    }));
    assert.equal(forjada.onde, "rejected", JSON.stringify(forjada.recibo));
    assert.equal(forjada.recibo.error.reason, "yard_run_create_payload_not_allowed");

    // Auditor: o portão do lote recusa TUDO (403), nenhum recibo, nada gravado.
    const doAuditor = await syncUma(cabecalhos(seed.tenantA, seed.auditorA, "auditor"), acaoYard(`yard-${randomUUID()}`, seed.processos.CAR));
    assert.equal(doAuditor.status, 403, JSON.stringify(doAuditor.body));
    assert.equal(doAuditor.body.error.code, "FORBIDDEN");
    assert.equal(doAuditor.onde, "ausente", "nenhum recibo: o lote inteiro foi recusado");

    const [runsEmCar] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs WHERE tenant_id = ${seed.tenantA}::uuid AND related_entity_id = ${seed.processos.CAR}`,
    )) as Array<{ n: number }>;
    assert.equal(runsEmCar.n, 0, "as recusas não gravaram nada no CAR");
  });

  test("T-06 · falha injetada DEPOIS da run responde erro e o SELECT mostra ZERO run e ZERO vínculo (uma transação só)", async () => {
    const { RlsPrismaImpoundChecklistLinkRepository } = await import("../src/modules/impound/impound.checklist-link-prisma.repository.js");
    const prototipo = RlsPrismaImpoundChecklistLinkRepository.prototype as any;
    const original = prototipo.createLinkInTransaction;

    const guincheiroHeaders = cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician");
    const clientActionId = `yard-${randomUUID()}`;
    let resposta: Awaited<ReturnType<typeof syncUma>>;
    try {
      // Injeção: o vínculo quebra DEPOIS de a run ser inserida, DENTRO da mesma transação.
      prototipo.createLinkInTransaction = () => {
        throw new Error("falha-injetada-T06-apos-inserir-run");
      };
      resposta = await syncUma(guincheiroHeaders, acaoYard(clientActionId, seed.processos.CAR));
    } finally {
      prototipo.createLinkInTransaction = original; // restaura no MESMO passo
    }
    assert.equal(prototipo.createLinkInTransaction, original, "protótipo restaurado");

    assert.equal(resposta!.onde, "rejected", JSON.stringify(resposta!.recibo));

    const [runs] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs WHERE tenant_id = ${seed.tenantA}::uuid AND related_entity_id = ${seed.processos.CAR}`,
    )) as Array<{ n: number }>;
    assert.equal(runs.n, 0, "a run NÃO sobreviveu ao erro do vínculo: rollback da transação inteira");
    const [links] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM impound_process_checklist_links WHERE tenant_id = ${seed.tenantA}::uuid AND process_id = ${seed.processos.CAR}::uuid`,
    )) as Array<{ n: number }>;
    assert.equal(links.n, 0, "nenhum vínculo órfão");

    // E o processo continua utilizável: a criação seguinte, sem a falha, funciona.
    const recuperada = await syncUma(guincheiroHeaders, acaoYard(`yard-${randomUUID()}`, seed.processos.CAR));
    assert.equal(recuperada.onde, "accepted", JSON.stringify(recuperada.recibo));
  });

  test("T-06 · dois replays CONCORRENTES da mesma chave: UMA run, UM vínculo AUTO, mesmo id nos dois recibos", async () => {
    const guincheiroHeaders = cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician");
    const clientActionId = `yard-${randomUUID()}`;
    const [um, dois] = await Promise.all([
      syncUma(guincheiroHeaders, acaoYard(clientActionId, seed.processos.TRAILER)),
      syncUma(guincheiroHeaders, acaoYard(clientActionId, seed.processos.TRAILER)),
    ]);

    for (const recibo of [um, dois]) {
      assert.ok(["accepted", "already_applied"].includes(recibo.onde), `cada lado resolve sem erro: ${JSON.stringify(recibo.recibo)}`);
    }
    assert.equal(um.recibo.server_run_id, dois.recibo.server_run_id, "os dois lados convergem para o MESMO run id");
    const runId = um.recibo.server_run_id as string;

    const chave = `yard-sync:${seed.guincheiroA}:${clientActionId}`;
    const [runs] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs WHERE tenant_id = ${seed.tenantA}::uuid AND client_run_key = ${chave}`,
    )) as Array<{ n: number }>;
    assert.equal(runs.n, 1, "o unique (tenant_id, client_run_key) arbitrou a corrida: UMA run");
    const [links] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM impound_process_checklist_links WHERE tenant_id = ${seed.tenantA}::uuid AND checklist_run_id = ${runId}::uuid`,
    )) as Array<{ n: number }>;
    assert.equal(links.n, 1, "UM vínculo AUTO (o upsert não duplica sob corrida)");
  });

  // Emenda 03a-escopo-3 §4 (T-06-DET), com os ajustes 4 e 5 da crítica crit-em755-fb-576. O teste
  // concorrente acima depende da carga para abrir a janela; este a FORÇA, sem sleep, retry nem skip:
  //   (i)   os DOIS passo-1 (`findRunByClientKey`) consultam o banco REAL antes de qualquer commit;
  //   (ii)  o continuador do perdedor só devolve a leitura DEPOIS de o vencedor commitar — o sinal é a
  //         RESPOSTA HTTP do vencedor (a transação da run + vínculo já commitou quando ela chega);
  //   (iii) nada é fabricado: o `null` do perdedor é a resposta real, lida antes do commit.
  // A custódia é PRÓPRIA do subteste (INSERT pelo cliente admin, como a semente faz): as quatro da
  // semente já têm run quando este caso roda, e uma custódia usada daria conflito de OUTRA chave.
  test("T-06 · replay CONCORRENTE com JANELA FORÇADA (passo 1 pré-commit, passo 2 pós-commit)", async () => {
    const checklists = await import("../src/modules/checklists/index.js");
    const servico = await checklists.createDefaultChecklistService();
    const prototipo = Object.getPrototypeOf(servico) as any;
    const original = prototipo.findRunByClientKey;

    const [modelo] = (await admin.$queryRaw`
      SELECT profile_id::text AS profile_id, vehicle_type_id::text AS vehicle_type_id
      FROM impound_processes WHERE tenant_id = ${seed.tenantA}::uuid AND id = ${seed.processos.TRUCK}::uuid
    `) as Array<{ profile_id: string; vehicle_type_id: string }>;
    const [propria] = (await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, vehicle_type_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${seed.tenantA}::uuid, ${modelo!.profile_id}::uuid, ${modelo!.vehicle_type_id}::uuid, ${`DET${randomUUID().slice(0, 4)}`}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '2 days')
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    const processId = propria!.id;

    const guincheiroHeaders = cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician");
    const clientActionId = `yard-${randomUUID()}`;

    let chegadas = 0;
    let avisaVencedorChegou!: () => void;
    const vencedorChegou = new Promise<void>((resolve) => { avisaVencedorChegou = resolve; });
    let avisaPerdedorLeu!: () => void;
    const perdedorLeu = new Promise<void>((resolve) => { avisaPerdedorLeu = resolve; });
    let avisaVencedorRespondeu!: () => void;
    const vencedorRespondeu = new Promise<void>((resolve) => { avisaVencedorRespondeu = resolve; });

    let um: Awaited<ReturnType<typeof syncUma>>;
    let dois: Awaited<ReturnType<typeof syncUma>>;
    try {
      prototipo.findRunByClientKey = async function (this: unknown, ...args: unknown[]) {
        const ordem = chegadas++;
        if (ordem === 0) avisaVencedorChegou();
        const lido = await original.apply(this, args); // leitura REAL no banco
        if (ordem === 0) await perdedorLeu; // o vencedor só segue depois de o perdedor ler pré-commit
        if (ordem === 1) {
          avisaPerdedorLeu();
          await vencedorRespondeu; // o perdedor só segue depois da resposta (commit) do vencedor
        }
        return lido;
      };
      const vencedor = syncUma(guincheiroHeaders, acaoYard(clientActionId, processId));
      vencedor.then(avisaVencedorRespondeu, avisaVencedorRespondeu);
      await vencedorChegou;
      const perdedor = syncUma(guincheiroHeaders, acaoYard(clientActionId, processId));
      [um, dois] = await Promise.all([vencedor, perdedor]);
    } finally {
      prototipo.findRunByClientKey = original; // restaura no MESMO passo
    }
    assert.equal(prototipo.findRunByClientKey, original, "protótipo restaurado");
    assert.ok(chegadas >= 2, `os dois passo-1 passaram pela barreira (chegadas=${chegadas})`);

    for (const recibo of [um!, dois!]) {
      assert.ok(["accepted", "already_applied"].includes(recibo.onde), `cada lado resolve sem erro: ${recibo.onde} ${JSON.stringify(recibo.recibo)}`);
    }
    assert.equal(um!.recibo.server_run_id, dois!.recibo.server_run_id, "os dois lados convergem para o MESMO run id");
    const runId = um!.recibo.server_run_id as string;

    const chave = `yard-sync:${seed.guincheiroA}:${clientActionId}`;
    const [runs] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs WHERE tenant_id = ${seed.tenantA}::uuid AND client_run_key = ${chave}`,
    )) as Array<{ n: number }>;
    assert.equal(runs.n, 1, "UMA run para a chave");
    const [links] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM impound_process_checklist_links WHERE tenant_id = ${seed.tenantA}::uuid AND process_id = ${processId}::uuid AND checklist_run_id = ${runId}::uuid`,
    )) as Array<{ n: number }>;
    assert.equal(links.n, 1, "UM vínculo AUTO");
  });
}