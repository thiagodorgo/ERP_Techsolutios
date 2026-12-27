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

// B-LEG-M02-15c (T-15c-R3, passo 8 do plano B-LEG-M02-15) — a vistoria HISTÓRICA importada do sistema
// antigo é prova, não rascunho. Pela rota real de reabertura do mobile, uma run concluída que o mapa do
// importador (`legacy_inspection_maps`) aponta é recusada com 409 `legacy_historical_run_read_only` ANTES
// de qualquer efeito: nenhuma versão nova, nenhum recibo de idempotência, nenhuma auditoria — e a run,
// as respostas e o vínculo ao processo permanecem intactos. Uma vistoria COMUM do mesmo ator, alcançável
// pelo mesmo escopo, segue o comportamento corrente (201 + sucessora).
//
// A guarda vive no SERVIÇO (checklist.service.ts, após o controle de alcance), não na rota: vale para
// todo caminho de reabertura. Vermelho-controle: sem a linha da M60 a run histórica reabre como hoje.
//
// Molde: tests/b-leg-m02-10a-reopen-db.test.ts (app real no modo prisma + papel efêmero NOSUPERUSER
// NOBYPASSRLS + semente de domínio direto no banco; nenhum catálogo de cluster escrito à mão).

const connectionString = process.env.DATABASE_URL;
const adminConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;

const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

const COMPONENTES = [
  { componentKey: "combustivel", type: "observation", label: "Nivel de combustivel", required: false, config: {}, validationRules: {}, visibilityRules: {} },
];

const REOPEN_ACTION = "checklist_run.reopened";

type Json = Record<string, any>;

if (!connectionString) {
  test("B-LEG-M02-15c · T-15c-R3 no PostgreSQL requer DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";
  let mods: { checklists: any };

  const seed: {
    tenantA: string;
    gestorA: string;
    modeloA: string;
    processoA: string;
    batchId: string;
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
  const gestorA = (): Record<string, string> => cabecalhos(seed.tenantA, seed.gestorA, "tenant_admin");

  const REOPEN = (runId: string): string => `/api/v1/mobile/checklist-runs/${runId}/reopen`;

  async function reabrir(headers: Record<string, string>, runId: string, body: Json) {
    return requestJson(baseUrl, REOPEN(runId), { method: "POST", headers, body });
  }

  /** Vistoria nova em andamento pela rota real de execução. */
  async function criarRun(headers: Record<string, string>): Promise<string> {
    const criada = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
      method: "POST",
      headers,
      body: { checklistId: seed.modeloA },
    });
    assert.equal(criada.status, 201, `criar vistoria: ${JSON.stringify(criada.body)}`);
    const runId = (criada.body as Json).data.id as string;
    assert.match(runId ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, `id da vistoria criada: ${JSON.stringify(criada.body)}`);
    return runId;
  }

  async function concluirRun(headers: Record<string, string>, runId: string): Promise<void> {
    const concluida = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${runId}/complete`, {
      method: "POST",
      headers,
      body: { hasDivergence: false },
    });
    assert.equal(concluida.status, 200, `concluir vistoria ${runId}: ${JSON.stringify(concluida.body)}`);
  }

  /** Vistoria nova + concluída, pela rota real (o estado que o `/reopen` aceita). */
  async function criarRunConcluida(headers: Record<string, string>): Promise<string> {
    const runId = await criarRun(headers);
    await concluirRun(headers, runId);
    return runId;
  }

  /** SELECT sob RLS com o papel de aplicação (NOSUPERUSER NOBYPASSRLS) — enxerga o que o ator enxerga. */
  async function sobRls<T>(tenantId: string, fn: (tx: any) => Promise<T>): Promise<T> {
    const { withTenantRls } = await import("../src/database/rls.js");
    return withTenantRls(runtime, tenantId, fn);
  }

  async function sucessoras(runId: string): Promise<number> {
    const [row] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs WHERE reopened_from_run_id = ${runId}::uuid`,
    )) as Array<{ n: number }>;
    return row!.n;
  }

  async function statusDaRun(runId: string): Promise<string> {
    const [row] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT status FROM checklist_runs WHERE id = ${runId}::uuid`,
    )) as Array<{ status: string }>;
    assert.ok(row, `a vistoria ${runId} existe`);
    return row!.status;
  }

  async function totalDeRuns(): Promise<number> {
    const [row] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs`,
    )) as Array<{ n: number }>;
    return row!.n;
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, organização semeada", async () => {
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

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, checklists, linkService, sync] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/checklists/index.js"),
        import("../src/modules/impound/impound.checklist-link.service.js"),
        import("../src/modules/mobile/mobile-checklist-sync.js"),
      ]);
    mods = { checklists };
    checklists.resetChecklistRuntimeForTests();
    linkService.resetImpoundChecklistLinkRuntimeForTests();
    sync.resetMobileChecklistSyncRuntimeForTests();

    const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime);
    server = createApp(service).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    const tenantA = await admin.tenant.create({ data: { name: `Hist Reopen A ${tag}`, slug: `hist-reopen-a-${tag}`, modules: MODULOS } });
    seed.tenantA = tenantA.id;

    const gestor = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Gestor do Patio", email: `gestor-${tag}@histreopen.test`, status: "active" } });
    seed.gestorA = gestor.id;

    // Concessão ORGANIZATION para o ator: sem grant o escopo falha FECHADO (desenho do produto).
    await admin.userAccessScope.create({
      data: { tenant_id: tenantA.id, user_id: gestor.id, scope_type: "ORGANIZATION", created_by: gestor.id, updated_by: gestor.id },
    });

    // Modelo PUBLICADO pela rota real de cadastro (o mesmo caminho do console).
    const criado = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
      method: "POST",
      headers: gestorA(),
      body: { name: `Vistoria de patio ${tag}`, type: "custom", schema: { vehicleInspectionType: "TRUCK" }, components: COMPONENTES },
    });
    assert.equal(criado.status, 201, `cadastro do modelo: ${JSON.stringify(criado.body)}`);
    const templateId = (criado.body as Json).data.id as string;
    const publicado = await requestJson(baseUrl, `/api/v1/tenant/checklists/${templateId}/publish`, {
      method: "POST",
      headers: gestorA(),
      body: { expectedUpdatedAt: (criado.body as Json).data.updatedAt, applicability: regraSemEfeito() },
    });
    assert.equal(publicado.status, 200, `publicação do modelo: ${JSON.stringify(publicado.body)}`);
    seed.modeloA = templateId;

    // Uma custódia de pátio para o vínculo da vistoria histórica (o importador M02 grava o mesmo elo).
    const veiculo = await admin.vehicleType.create({ data: { tenant_id: tenantA.id, name: "Caminhao toco", category: "TRUCK" } });
    const [perfil] = (await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantA.id}::uuid, 'Perfil do orgao', 'PUBLIC_AGREEMENT') RETURNING id::text AS id`) as Array<{ id: string }>;
    const [processo] = (await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, vehicle_type_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantA.id}::uuid, ${perfil!.id}::uuid, ${veiculo.id}::uuid, ${`HRP${tag.slice(0, 5)}`}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '2 days')
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    seed.processoA = processo!.id;

    // Lote de importação do acervo — FK obrigatória do mapa de vistorias históricas.
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantA.id, source_snapshot: "vistorias-antigas", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } });
    seed.batchId = batch.id;
  });

  test("historical inspection run cannot be reopened", async () => {
    // ── 1) Vistoria COMUM concluída, alcançável pelo ator: o comportamento corrente de reabrir permanece. ──
    const runComum = await criarRunConcluida(gestorA());
    const comum = await reabrir(gestorA(), runComum, { reason: "Foto do para-choque saiu tremida; refazer o registro." });
    assert.equal(comum.status, 201, `a vistoria comum reabre como hoje: ${JSON.stringify(comum.body)}`);
    const sucessoraComum = (comum.body as Json).data.run.id as string;
    assert.notEqual(sucessoraComum, runComum, "reabrir cria uma versão nova, nunca edita a concluída");
    assert.equal((comum.body as Json).data.previousRunId, runComum);
    assert.equal(await sucessoras(runComum), 1, "uma sucessora gravada para a vistoria comum");

    // ── 2) Vistoria HISTÓRICA: mesma rota, mesmo ator, run concluída e alcançável — mas o mapa do
    //       importador (`legacy_inspection_maps`) aponta para ela: é prova do sistema antigo. ──
    const runHistorica = await criarRun(gestorA());
    const componente = await admin.checklistTemplateComponent.findFirstOrThrow({ where: { template_id: seed.modeloA } });
    await admin.checklistRunAnswer.create({
      data: { tenant_id: seed.tenantA, run_id: runHistorica, component_id: componente.id, value: "Tanque na reserva", metadata: {} },
    });
    await admin.impoundProcessChecklistLink.create({
      data: { tenant_id: seed.tenantA, process_id: seed.processoA, checklist_run_id: runHistorica, link_source: "AUTO" },
    });
    await concluirRun(gestorA(), runHistorica);
    const sourceKey = `hist-${randomUUID()}`;
    await admin.legacyInspectionMap.create({
      data: {
        tenant_id: seed.tenantA,
        source_system: "m02",
        source_table: "vistoria",
        source_key: sourceKey,
        epoch: "y2023",
        vehicle_kind: "TRUCK",
        direction: "E",
        run_id: runHistorica,
        import_batch_id: seed.batchId,
      },
    });

    const runsAntes = await totalDeRuns();
    const tentativa = await reabrir(gestorA(), runHistorica, {
      reason: "Gestor pede a reabertura da vistoria importada do sistema antigo.",
      client_action_id: `reopen-${randomUUID()}`,
    });
    assert.equal(tentativa.status, 409, `a vistoria histórica é recusada: ${JSON.stringify(tentativa.body)}`);
    assert.equal((tentativa.body as Json).error.reason, "legacy_historical_run_read_only");

    // ── 3) Preservação medida no banco, sob RLS: nada mudou, nenhum efeito nasceu. ──
    assert.equal(await totalDeRuns(), runsAntes, "nenhuma run nova nasceu da tentativa");
    assert.equal(await sucessoras(runHistorica), 0, "nenhuma sucessora para a vistoria histórica");
    assert.equal(await statusDaRun(runHistorica), "completed", "a prova histórica continua concluída");

    const respostas = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT value::text AS valor FROM checklist_run_answers WHERE run_id = ${runHistorica}::uuid`,
    )) as Array<{ valor: string }>;
    assert.equal(respostas.length, 1, "a resposta gravada permanece");
    assert.equal(respostas[0]!.valor, '"Tanque na reserva"', "o valor da resposta não foi tocado");

    const vinculos = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT checklist_run_id::text AS run FROM impound_process_checklist_links WHERE process_id = ${seed.processoA}::uuid`,
    )) as Array<{ run: string }>;
    assert.equal(vinculos.length, 1, "o vínculo do processo permanece único");
    assert.equal(vinculos[0]!.run, runHistorica, "o vínculo continua apontando a vistoria histórica");

    const [mapa] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT run_id::text AS run, source_key FROM legacy_inspection_maps WHERE tenant_id = ${seed.tenantA}::uuid AND source_key = ${sourceKey}`,
    )) as Array<{ run: string; source_key: string }>;
    assert.equal(mapa!.run, runHistorica, "o mapa do importador permanece apontando a mesma run");

    const [recibos] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_reopen_actions WHERE source_run_id = ${runHistorica}::uuid`,
    )) as Array<{ n: number }>;
    assert.equal(recibos!.n, 0, "nenhum recibo de idempotência gravado para a recusa");

    const [auditorias] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM audit_logs WHERE action = ${REOPEN_ACTION} AND metadata->>'previousRunId' = ${runHistorica}`,
    )) as Array<{ n: number }>;
    assert.equal(auditorias!.n, 0, "a recusa não auditou reabertura nenhuma");
  });
}
