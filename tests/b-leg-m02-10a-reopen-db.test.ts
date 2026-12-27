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
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

// B-LEG-M02-10a (T-03 e T-04) — a prova DURÁVEL da reabertura idempotente da vistoria, no PostgreSQL 16
// REAL, sob papel efêmero NOSUPERUSER NOBYPASSRLS e com o app inteiro (`createApp`) no modo prisma, tudo
// pela rota HTTP. O §2 do plano é explícito: "Não usar Map em memória como prova" — a paridade de caminho
// está em tests/b-leg-m02-10a-reopen.test.ts; durabilidade, concorrência e RLS só valem aqui.
//
//   T-03 · catálogo do recibo conferido PELO NOME e pelo TEXTO INTEIRO (indexdef/constraintdef normalizados,
//          nunca regex solta); reabertura pela rota grava recibo + sucessora; replay pós-"restart" (runtime do
//          módulo resetado: serviço e repositório novos, nenhum estado em memória) devolve a MESMA sucessora
//          sem re-auditar; o dossiê do processo aponta `currentRunId` = sucessora depois de reabrir pelo
//          caminho DIRETO (`/reopen`), sem nenhuma ação manual de vínculo; mesma chave com outro pedido é 409
//          SEM mutação; duas chamadas concorrentes com a mesma chave produzem UMA sucessora; e o conflito na
//          chave DESFAZ a sucessora já inserida — recibo e versão são UMA transação só.
//   T-04 · cross-tenant 404 uniforme (nunca 403, nunca 201), `tenant_id` forjado no corpo não tem autoridade,
//          e RLS FORÇADO no recibo: o papel de aplicação não lê sem GUC, não cruza organização e não escreve
//          linha alheia.
//
// Moldes: tests/b-leg-m02-03-yard-mobile-db.test.ts (app real no modo prisma + papel efêmero + semente de
// pátio), tests/checklist-run-lifecycle-db.test.ts (reabertura e auditoria no banco) e
// tests/leg-m04-02b-launches-migration-drill-db.test.ts (recibo de ato idempotente).
// Semente de domínio direto no banco; nenhum catálogo de cluster escrito à mão (o papel efêmero vem do helper
// compartilhado `createEphemeralRole`, allowlist do ratchet db-catalog-write-guard).

const connectionString = process.env.DATABASE_URL;
// Barreira ESCOPADA (B-O6R-02 · tests/helpers/pg-barrier.ts): o application_name único por suíte é
// carimbado na connection string ANTES de qualquer import da aplicação — buildConnectionStringForRole
// preserva os parâmetros da URL, então a tag chega ao cliente do papel efêmero que o app usa. É o que
// permite à barreira da concorrência contar SÓ os bloqueios desta suíte quando o runner paraleliza os
// outros arquivos -db em processos no mesmo cluster.
const suiteApplicationName = buildApplicationName("m0210a");
const baseConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;
const adminConnectionString = baseConnectionString ? withApplicationName(baseConnectionString, suiteApplicationName) : baseConnectionString;

const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

const COMPONENTES = [
  { componentKey: "combustivel", type: "observation", label: "Nivel de combustivel", required: false, config: {}, validationRules: {}, visibilityRules: {} },
  { componentKey: "observacao", type: "observation", label: "Observacao", required: false, config: {}, validationRules: {}, visibilityRules: {} },
];

const REOPEN_ACTION = "checklist_run.reopened";

type Json = Record<string, any>;

if (!connectionString) {
  test("B-LEG-M02-10a · T-03/T-04 no PostgreSQL requer DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";
  let mods: { checklists: any; fingerprint: (input: { reason: string; sourceRunId: string }) => string };

  const seed: {
    tenantA: string; tenantB: string;
    gestorA: string; guincheiroA: string; gestorB: string;
    processoA: string; modeloA: string;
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
  const guincheiroA = (): Record<string, string> => cabecalhos(seed.tenantA, seed.guincheiroA, "field_technician");
  const gestorB = (): Record<string, string> => cabecalhos(seed.tenantB, seed.gestorB, "tenant_admin");

  const REOPEN = (runId: string): string => `/api/v1/mobile/checklist-runs/${runId}/reopen`;
  const DOSSIE = (processId: string): string => `/api/v1/impound-processes/${processId}/checklist-runs`;

  /** SELECT/INSERT sob RLS com o papel de aplicação (NOSUPERUSER NOBYPASSRLS) — enxerga o que o ator enxerga. */
  async function sobRls<T>(tenantId: string, fn: (tx: any) => Promise<T>): Promise<T> {
    const { withTenantRls } = await import("../src/database/rls.js");
    return withTenantRls(runtime, tenantId, fn);
  }

  async function reabrir(headers: Record<string, string>, runId: string, body: Json) {
    return requestJson(baseUrl, REOPEN(runId), { method: "POST", headers, body });
  }

  /** Vistoria nova + concluída, pela rota real de execução (o estado que o `/reopen` aceita). */
  async function criarRunConcluida(headers: Record<string, string>): Promise<string> {
    const criada = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
      method: "POST",
      headers,
      body: { checklistId: seed.modeloA },
    });
    assert.equal(criada.status, 201, `criar vistoria: ${JSON.stringify(criada.body)}`);
    const runId = (criada.body as Json).data.id as string;
    // Diagnóstico explícito: se o id não vier, o erro aponta a resposta da criação — não um 400 misterioso
    // na conclusão (foi o que a 1ª rodada desta suíte registrou no diário).
    assert.match(runId ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, `id da vistoria criada: ${JSON.stringify(criada.body)}`);
    const concluida = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${runId}/complete`, {
      method: "POST",
      headers,
      body: { hasDivergence: false },
    });
    assert.equal(concluida.status, 200, `concluir vistoria ${runId}: ${JSON.stringify(concluida.body)}`);
    return runId;
  }

  async function recibos(tenantId: string, clientActionId?: string): Promise<Array<Json>> {
    return sobRls(tenantId, (tx: any) =>
      clientActionId === undefined
        ? tx.$queryRaw`SELECT id::text, tenant_id::text, actor_id::text, client_action_id, source_run_id::text, successor_run_id::text, fingerprint
                         FROM checklist_reopen_actions ORDER BY created_at`
        : tx.$queryRaw`SELECT id::text, tenant_id::text, actor_id::text, client_action_id, source_run_id::text, successor_run_id::text, fingerprint
                         FROM checklist_reopen_actions WHERE client_action_id = ${clientActionId} ORDER BY created_at`,
    );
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

  async function auditorias(entityId: string): Promise<Array<Json>> {
    return sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT action, entity_id::text, actor_user_id::text, metadata
                     FROM audit_logs WHERE action = ${REOPEN_ACTION} AND entity_id = ${entityId}`,
    );
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, duas organizações semeadas", async () => {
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
    // Prova da tag (pg-barrier): sem ela, waitForOwnBlockedStatement esperaria por um bloqueio que nunca
    // casa pelo application_name — um determinístico que é só um timeout que não aconteceu.
    await assertApplicationNamePropagated(runtime, suiteApplicationName);

    // O singleton do Prisma aponta para o cliente do PAPEL — toda escrita do app passa por RLS.
    (globalThis as { prisma?: unknown }).prisma = runtime;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, checklists, linkService, sync, repository] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
        import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
        import("../src/modules/checklists/index.js"),
        import("../src/modules/impound/impound.checklist-link.service.js"),
        import("../src/modules/mobile/mobile-checklist-sync.js"),
        import("../src/modules/checklists/checklist.repository.js"),
      ]);
    mods = { checklists, fingerprint: repository.checklistReopenFingerprint };
    checklists.resetChecklistRuntimeForTests();
    linkService.resetImpoundChecklistLinkRuntimeForTests();
    sync.resetMobileChecklistSyncRuntimeForTests();

    const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime);
    server = createApp(service).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    const tenantA = await admin.tenant.create({ data: { name: `Reopen A ${tag}`, slug: `reopen-a-${tag}`, modules: MODULOS } });
    const tenantB = await admin.tenant.create({ data: { name: `Reopen B ${tag}`, slug: `reopen-b-${tag}`, modules: MODULOS } });
    seed.tenantA = tenantA.id;
    seed.tenantB = tenantB.id;

    const gestor = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Gestor do Patio", email: `gestor-${tag}@reopen.test`, status: "active" } });
    const guincheiro = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Guincheiro do Patio", email: `guincheiro-${tag}@reopen.test`, status: "active" } });
    const gestorDeB = await admin.user.create({ data: { tenant_id: tenantB.id, name: "Gestor B", email: `gestor-b-${tag}@reopen.test`, status: "active" } });
    seed.gestorA = gestor.id;
    seed.guincheiroA = guincheiro.id;
    seed.gestorB = gestorDeB.id;

    // Concessão ORGANIZATION para os atores: sem grant o escopo falha FECHADO (desenho do produto).
    const atores: Array<[string, string]> = [[tenantA.id, gestor.id], [tenantA.id, guincheiro.id], [tenantB.id, gestorDeB.id]];
    for (const [tenantId, userId] of atores) {
      await admin.userAccessScope.create({
        data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId },
      });
    }

    // Modelo PUBLICADO pela rota real de cadastro (o mesmo caminho do console) + regra de aplicabilidade da
    // fase de ENTRADA, que é o que o provisionamento de pátio consulta.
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
    await admin.$executeRaw`
      INSERT INTO checklist_applicability_rules (tenant_id, template_id, vehicle_inspection_type, role, is_active, created_by, updated_by)
      VALUES (${tenantA.id}::uuid, ${templateId}::uuid, 'TRUCK', 'custody_yard', true, ${gestor.id}::uuid, ${gestor.id}::uuid)
    `;

    // Uma custódia de pátio (sem OS) para o dossiê do T-03.
    const veiculo = await admin.vehicleType.create({ data: { tenant_id: tenantA.id, name: "Caminhao toco", category: "TRUCK" } });
    const [perfil] = (await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantA.id}::uuid, 'Perfil do orgao', 'PUBLIC_AGREEMENT') RETURNING id::text AS id`) as Array<{ id: string }>;
    const [processo] = (await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, vehicle_type_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantA.id}::uuid, ${perfil!.id}::uuid, ${veiculo.id}::uuid, ${`RPN${tag.slice(0, 5)}`}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '2 days')
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    seed.processoA = processo!.id;
  });

  test("T-03 · catálogo do recibo: RLS ENABLE+FORCE, policy, índices e constraints pelo NOME e pelo TEXTO INTEIRO", async () => {
    const [tabela] = (await runtime.$queryRaw`
      SELECT c.relrowsecurity, c.relforcerowsecurity,
             (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = 'checklist_reopen_actions'
    `) as Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>;
    assert.ok(tabela, "a tabela checklist_reopen_actions existe");
    assert.equal(tabela!.relrowsecurity, true, "RLS ENABLE");
    assert.equal(tabela!.relforcerowsecurity, true, "RLS FORCE (vale também para o dono da tabela)");
    assert.equal(tabela!.policies, 1, "uma policy de organização");

    const [policy] = (await runtime.$queryRaw`
      SELECT polname, pg_get_expr(polqual, polrelid) AS usando, pg_get_expr(polwithcheck, polrelid) AS com_checagem
      FROM pg_policy WHERE polrelid = 'checklist_reopen_actions'::regclass
    `) as Array<{ polname: string; usando: string; com_checagem: string }>;
    assert.equal(policy!.polname, "checklist_reopen_actions_tenant_isolation");
    const esperado = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.equal(policy!.usando.replace(/\s+/g, " ").trim(), esperado, "USING pela organização da sessão");
    assert.equal(policy!.com_checagem.replace(/\s+/g, " ").trim(), esperado, "WITH CHECK pela organização da sessão");

    // Índice único da chave: pelo NOME e pelo indexdef INTEIRO normalizado (nunca `some(regex)`).
    const indices = (await runtime.$queryRaw`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'checklist_reopen_actions'
    `) as Array<{ indexname: string; indexdef: string }>;
    const porIndice = new Map(indices.map((row) => [row.indexname, row.indexdef.replace(/\s+/g, " ").trim()]));
    assert.deepEqual(
      [...porIndice.keys()].sort(),
      [
        "checklist_reopen_actions_actor_action_key",
        "checklist_reopen_actions_pkey",
        "checklist_reopen_actions_tenant_id_id_key",
        "checklist_reopen_actions_tenant_id_source_run_id_idx",
      ],
      "o elenco de índices da tabela é exatamente este",
    );
    assert.equal(
      porIndice.get("checklist_reopen_actions_actor_action_key"),
      "CREATE UNIQUE INDEX checklist_reopen_actions_actor_action_key ON public.checklist_reopen_actions USING btree (tenant_id, actor_id, client_action_id)",
      "a chave de idempotência é organização + ator + client_action_id",
    );
    assert.equal(
      porIndice.get("checklist_reopen_actions_tenant_id_id_key"),
      "CREATE UNIQUE INDEX checklist_reopen_actions_tenant_id_id_key ON public.checklist_reopen_actions USING btree (tenant_id, id)",
      "alvo tenant-first das FKs compostas",
    );

    // Constraints: elenco pelo nome + definição inteira.
    const constraints = (await runtime.$queryRaw`
      SELECT conname, pg_get_constraintdef(oid) AS definicao
      FROM pg_constraint WHERE conrelid = 'checklist_reopen_actions'::regclass
    `) as Array<{ conname: string; definicao: string }>;
    const porConstraint = new Map(constraints.map((row) => [row.conname, row.definicao.replace(/\s+/g, " ").trim()]));
    assert.deepEqual(
      [...porConstraint.keys()].sort(),
      [
        "checklist_reopen_actions_action_chk",
        "checklist_reopen_actions_distinct_runs_chk",
        "checklist_reopen_actions_fingerprint_chk",
        "checklist_reopen_actions_pkey",
        "checklist_reopen_actions_tenant_id_fkey",
        "checklist_reopen_actions_tenant_id_source_run_id_fkey",
        "checklist_reopen_actions_tenant_id_successor_run_id_fkey",
      ],
      "o elenco de constraints da tabela é exatamente este",
    );
    assert.equal(porConstraint.get("checklist_reopen_actions_action_chk"), "CHECK (((char_length(client_action_id) >= 1) AND (char_length(client_action_id) <= 128)))");
    assert.equal(porConstraint.get("checklist_reopen_actions_fingerprint_chk"), "CHECK ((fingerprint ~ '^[0-9a-f]{64}$'::text))");
    assert.equal(porConstraint.get("checklist_reopen_actions_distinct_runs_chk"), "CHECK ((source_run_id <> successor_run_id))");
    assert.equal(porConstraint.get("checklist_reopen_actions_tenant_id_source_run_id_fkey"), "FOREIGN KEY (tenant_id, source_run_id) REFERENCES checklist_runs(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT");
    assert.equal(porConstraint.get("checklist_reopen_actions_tenant_id_successor_run_id_fkey"), "FOREIGN KEY (tenant_id, successor_run_id) REFERENCES checklist_runs(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT");
    assert.equal(porConstraint.get("checklist_reopen_actions_tenant_id_fkey"), "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT");

    // Gatilho só-inserção: tgtype 27 = ROW (1) + BEFORE (2) + DELETE (8) + UPDATE (16).
    const [gatilho] = (await runtime.$queryRaw`
      SELECT tgname, tgtype FROM pg_trigger WHERE tgrelid = 'checklist_reopen_actions'::regclass AND NOT tgisinternal
    `) as Array<{ tgname: string; tgtype: number }>;
    assert.equal(gatilho!.tgname, "checklist_reopen_actions_block_mutation");
    assert.equal(gatilho!.tgtype, 27, "BEFORE UPDATE OR DELETE, linha a linha");
  });

  test("T-03 · reabertura pela rota grava o recibo; replay pós-restart devolve a MESMA sucessora sem re-auditar (A-04)", async () => {
    const runId = await criarRunConcluida(gestorA());
    const clientActionId = `reopen-${randomUUID()}`;
    const reason = "Foto do para-choque saiu tremida; refazer o registro da vistoria.";

    const first = await reabrir(gestorA(), runId, { reason, client_action_id: clientActionId });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const successorId = (first.body as Json).data.run.id as string;
    assert.notEqual(successorId, runId, "reabrir cria uma versão nova, nunca edita a concluída");
    assert.equal((first.body as Json).data.previousRunId, runId);

    // O recibo no banco, com o fingerprint CANÔNICO calculado pelo próprio produto (o teste não o reimplementa).
    const gravados = await recibos(seed.tenantA, clientActionId);
    assert.equal(gravados.length, 1, "um recibo para a chave");
    assert.equal(gravados[0]!.tenant_id, seed.tenantA);
    assert.equal(gravados[0]!.actor_id, seed.gestorA, "a chave é do ator que reabriu");
    assert.equal(gravados[0]!.source_run_id, runId);
    assert.equal(gravados[0]!.successor_run_id, successorId);
    assert.equal(gravados[0]!.fingerprint, mods.fingerprint({ reason, sourceRunId: runId }));
    assert.equal(await sucessoras(runId), 1, "uma sucessora gravada");
    assert.equal((await auditorias(successorId)).length, 1, "o ato deixou exatamente uma trilha de auditoria");

    // "Restart": o runtime do módulo é resetado — serviço, repositório e qualquer estado em memória vão
    // embora. O que sobra do ato é o recibo no Postgres, e é dele que o replay tem de sair.
    mods.checklists.resetChecklistRuntimeForTests();
    const replay = await reabrir(gestorA(), runId, { reason, client_action_id: clientActionId });
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal((replay.body as Json).data.run.id, successorId, "o replay devolve a versão que aquele ato já gravou");
    assert.equal((replay.body as Json).data.previousRunId, runId, "a cadeia continua apontando a mesma original");
    assert.equal(await sucessoras(runId), 1, "o replay NÃO criou segunda versão");
    assert.equal((await recibos(seed.tenantA, clientActionId)).length, 1, "um recibo só");
    assert.equal((await auditorias(successorId)).length, 1, "o replay não re-audita: o ato foi registrado uma vez");

    // Sem chave nenhuma, a recusa continua sendo a de dupla reabertura — não a de conflito de chave.
    const semChave = await reabrir(gestorA(), runId, { reason: "Tentativa posterior, agora sem chave de idempotência." });
    assert.equal(semChave.status, 409, JSON.stringify(semChave.body));
    assert.equal((semChave.body as Json).error.reason, "checklist_run_already_reopened");
    assert.equal(await sucessoras(runId), 1, "a recusa não criou versão nenhuma");
  });

  test("T-03 · dossiê do processo: reabrir pelo caminho direto aponta currentRunId = sucessora, sem ação manual (A-03)", async () => {
    // Vistoria de pátio criada pelo provisionamento real (vínculo AUTO no dossiê) e concluída pelo campo.
    const criada = await requestJson(baseUrl, DOSSIE(seed.processoA), {
      method: "POST",
      headers: guincheiroA(),
      body: { phase: "entry" },
    });
    assert.equal(criada.status, 201, `vistoria de pátio: ${JSON.stringify(criada.body)}`);
    const yardRunId = (criada.body as Json).data.id as string;
    const concluida = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${yardRunId}/complete`, {
      method: "POST",
      headers: guincheiroA(),
      body: { hasDivergence: false },
    });
    assert.equal(concluida.status, 200, JSON.stringify(concluida.body));

    const antes = await requestJson(baseUrl, DOSSIE(seed.processoA), { headers: gestorA() });
    assert.equal(antes.status, 200, JSON.stringify(antes.body));
    assert.deepEqual((antes.body as Json).items.map((item: Json) => item.id), [yardRunId], "antes da correção o dossiê tem só a vistoria concluída");
    assert.equal((antes.body as Json).items[0].currentRunId ?? null, null, "nada substituiu a original ainda");

    // Reabertura pelo caminho DIRETO (`/reopen`), que é o caminho da gestão — nenhuma chamada de vínculo.
    const clientActionId = `reopen-${randomUUID()}`;
    const reason = "Conferencia do patio encontrou avaria que nao estava no registro.";
    const primeira = await reabrir(gestorA(), yardRunId, { reason, client_action_id: clientActionId });
    assert.equal(primeira.status, 201, JSON.stringify(primeira.body));
    const successorId = (primeira.body as Json).data.run.id as string;

    // O app perdeu a resposta (timeout) e reenviou a MESMA intenção.
    const replay = await reabrir(gestorA(), yardRunId, { reason, client_action_id: clientActionId });
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal((replay.body as Json).data.run.id, successorId, "o replay devolve a mesma sucessora");

    const depois = await requestJson(baseUrl, DOSSIE(seed.processoA), { headers: gestorA() });
    assert.equal(depois.status, 200, JSON.stringify(depois.body));
    const itens = (depois.body as Json).items as Array<Json>;
    assert.deepEqual(itens.map((item) => item.id), [yardRunId], "UMA entrada: o elo é da original e a reabertura não move o elo");
    assert.equal(itens[0]!.supersededByRunId, successorId, "o dossiê aponta a versão que substituiu a original");
    assert.equal(
      itens[0]!.currentRunId,
      successorId,
      "a versão vigente do processo é a sucessora do replay — resolvida pela cadeia no banco, sem nenhuma ação manual",
    );
    assert.equal(itens.filter((item) => item.currentRunId === successorId).length, 1, "a cadeia aparece UMA vez no dossiê");
    assert.equal(await sucessoras(yardRunId), 1, "o replay não criou segunda versão");

    // A original é prova: continua concluída, e a sucessora nasce em andamento apontando para ela.
    assert.equal(await statusDaRun(yardRunId), "completed", "a vistoria concluída nunca é reaberta no lugar");
    const [cadeia] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT status, reopened_from_run_id::text, reopen_reason FROM checklist_runs WHERE id = ${successorId}::uuid`,
    )) as Array<{ status: string; reopened_from_run_id: string; reopen_reason: string }>;
    assert.equal(cadeia!.status, "in_progress", "a versão nova nasce em andamento (A-01)");
    assert.equal(cadeia!.reopened_from_run_id, yardRunId, "a sucessora aponta a vistoria que corrigiu");
    assert.equal(cadeia!.reopen_reason, reason, "o motivo declarado fica legível na versão nova (A-03)");
  });

  test("T-03 · mesma chave com outro pedido é 409 e NÃO muta nada no banco (A-04)", async () => {
    const runUm = await criarRunConcluida(gestorA());
    const runDois = await criarRunConcluida(gestorA());
    const clientActionId = `reopen-${randomUUID()}`;
    const reason = "Motivo declarado na primeira tentativa de reabertura.";

    const first = await reabrir(gestorA(), runUm, { reason, client_action_id: clientActionId });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const successorId = (first.body as Json).data.run.id as string;

    // Mesma chave, OUTRA vistoria: o fingerprint inclui a origem, então não é replay — é outro ato tentando
    // reutilizar uma chave já consumida.
    const outraVistoria = await reabrir(gestorA(), runDois, { reason, client_action_id: clientActionId });
    assert.equal(outraVistoria.status, 409, JSON.stringify(outraVistoria.body));
    assert.equal((outraVistoria.body as Json).error.reason, "checklist_run_reopen_action_conflict");

    // Mesma chave, mesmo alvo, OUTRO motivo.
    const outroMotivo = await reabrir(gestorA(), runUm, { reason: "Motivo completamente diferente sob a mesma chave.", client_action_id: clientActionId });
    assert.equal(outroMotivo.status, 409, JSON.stringify(outroMotivo.body));
    assert.equal((outroMotivo.body as Json).error.reason, "checklist_run_reopen_action_conflict");
    assert.notEqual(
      (outroMotivo.body as Json).error.reason,
      "checklist_run_already_reopened",
      "o conflito de chave é uma recusa distinta da dupla reabertura",
    );

    // "Sem mutação", medido no banco: nenhuma sucessora nova, a segunda vistoria segue concluída e reabrível,
    // e o recibo continua exatamente como nasceu.
    assert.equal(await sucessoras(runDois), 0, "o conflito não criou versão para a outra vistoria");
    assert.equal(await sucessoras(runUm), 1, "nenhuma segunda versão para a mesma intenção");
    assert.equal(await statusDaRun(runDois), "completed");
    const gravados = await recibos(seed.tenantA, clientActionId);
    assert.equal(gravados.length, 1, "um recibo só");
    assert.equal(gravados[0]!.source_run_id, runUm);
    assert.equal(gravados[0]!.successor_run_id, successorId);
    assert.equal(gravados[0]!.fingerprint, mods.fingerprint({ reason, sourceRunId: runUm }), "o fingerprint não foi reescrito");

    // E a segunda vistoria continua utilizável com uma chave própria.
    const propria = await reabrir(gestorA(), runDois, { reason: "Agora com chave propria de cliente.", client_action_id: `reopen-${randomUUID()}` });
    assert.equal(propria.status, 201, JSON.stringify(propria.body));
    assert.equal(await sucessoras(runDois), 1);
  });

  test("T-03 · duas chamadas CONCORRENTES com a mesma chave: UMA sucessora e os dois lados convergem (A-04)", async () => {
    const runId = await criarRunConcluida(gestorA());
    const clientActionId = `reopen-${randomUUID()}`;
    const reason = "Reenvio simultaneo do mesmo ato de reabrir.";

    // Janela forçada SEM relógio (o mesmo padrão de patch de protótipo do teste de atomicidade abaixo,
    // restaurado no MESMO passo) + barreira escopada do repositório (tests/helpers/pg-barrier.ts): a
    // primeira chamada ESTACIONA dentro da transação logo depois da trava FOR UPDATE da run; a segunda
    // só é lançada depois disso e, no produto certo, ENFILEIRA na trava — a barreira a observa em
    // pg_stat_activity (wait_event_type Lock, application_name desta suíte) antes de liberar a primeira.
    // O desfecho não depende de entrelaçamento: a segunda espera o commit da primeira, lê o recibo e
    // converge no replay. Sem a trava (M-05) ninguém enfileira — a barreira dá timeout e denuncia a
    // ausência pela causa certa, e a corrida às cegas faz um dos lados cair em 409. Sem sleep, sem
    // retry, sem sorte: ou a trava enfileira o concorrente, ou o teste não passa.
    const { PrismaChecklistRepository } = await import("../src/modules/checklists/checklist-prisma.repository.js");
    const prototipo = PrismaChecklistRepository.prototype as any;
    const original = prototipo.findReopenReceipt;
    let liberarPrimeira!: () => void;
    let avisarPrimeira!: () => void;
    const primeiraEstacionada = new Promise<void>((resolve) => {
      liberarPrimeira = resolve;
    });
    const primeiraChegou = new Promise<void>((resolve) => {
      avisarPrimeira = resolve;
    });
    let primeiraNoPonto = false;
    prototipo.findReopenReceipt = async function (this: unknown, ...args: unknown[]) {
      if (!primeiraNoPonto) {
        primeiraNoPonto = true;
        avisarPrimeira();
        await primeiraEstacionada;
      }
      return original.apply(this, args);
    };

    const primeira = reabrir(gestorA(), runId, { reason, client_action_id: clientActionId });
    const segunda = primeiraChegou.then(() => reabrir(gestorA(), runId, { reason, client_action_id: clientActionId }));

    let um: Awaited<ReturnType<typeof reabrir>> | undefined;
    let dois: Awaited<ReturnType<typeof reabrir>> | undefined;
    try {
      await primeiraChegou;
      await waitForOwnBlockedStatement(admin, {
        applicationName: suiteApplicationName,
        fragment: "FROM checklist_runs",
        label: "segunda reabertura enfileirada na trava FOR UPDATE da run",
      });
      liberarPrimeira();
      [um, dois] = await Promise.all([primeira, segunda]);
    } finally {
      liberarPrimeira();
      prototipo.findReopenReceipt = original; // restaura no MESMO passo
      await Promise.allSettled([primeira, segunda]);
    }
    assert.equal(prototipo.findReopenReceipt, original, "protótipo restaurado");

    for (const resposta of [um!, dois!]) {
      assert.equal(resposta.status, 201, `cada lado resolve sem erro: ${JSON.stringify(resposta.body)}`);
    }
    const successorId = (um!.body as Json).data.run.id as string;
    assert.equal((dois!.body as Json).data.run.id, successorId, "os dois lados convergem para a MESMA sucessora");
    assert.equal(await sucessoras(runId), 1, "a trava FOR UPDATE + o unique do recibo arbitraram a corrida: UMA sucessora");
    assert.equal((await recibos(seed.tenantA, clientActionId)).length, 1, "UM recibo");
    assert.equal((await auditorias(successorId)).length, 1, "o ato foi auditado UMA vez, não uma por chamada");
  });

  test("T-03 · recibo e sucessora são UMA transação só: o conflito na chave DESFAZ a versão já inserida", async () => {
    const runId = await criarRunConcluida(gestorA());
    const outraRun = await criarRunConcluida(gestorA());
    const clientActionId = `reopen-${randomUUID()}`;
    const reason = "Conflito de chave com o recibo ja commitado por outro caminho.";
    const fingerprint = mods.fingerprint({ reason, sourceRunId: runId });

    // Recibo commitado por fora do fluxo (admin, superusuário — como a semente do molde faz), com a MESMA
    // chave e o MESMO fingerprint que a chamada vai usar.
    await admin.$executeRawUnsafe(
      `INSERT INTO checklist_reopen_actions (tenant_id, actor_id, client_action_id, source_run_id, successor_run_id, fingerprint)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6)`,
      seed.tenantA,
      seed.gestorA,
      clientActionId,
      runId,
      outraRun,
      fingerprint,
    );

    // Janela forçada SEM relógio: a leitura do topo da transação não vê o recibo — é exatamente o que
    // acontece com quem lê antes do commit do concorrente. O caminho exercitado é o real: o INSERT do recibo
    // com ON CONFLICT DO NOTHING devolve 0 linhas e o serviço recusa. O que se prova é que a sucessora, já
    // inserida na mesma transação, NÃO sobrevive.
    const { PrismaChecklistRepository } = await import("../src/modules/checklists/checklist-prisma.repository.js");
    const prototipo = PrismaChecklistRepository.prototype as any;
    const original = prototipo.findReopenReceipt;
    let resposta: Awaited<ReturnType<typeof reabrir>>;
    try {
      prototipo.findReopenReceipt = async () => null;
      resposta = await reabrir(gestorA(), runId, { reason, client_action_id: clientActionId });
    } finally {
      prototipo.findReopenReceipt = original; // restaura no MESMO passo
    }
    assert.equal(prototipo.findReopenReceipt, original, "protótipo restaurado");

    assert.equal(resposta!.status, 409, JSON.stringify(resposta!.body));
    assert.equal((resposta!.body as Json).error.reason, "checklist_run_reopen_action_conflict");
    assert.equal(await sucessoras(runId), 0, "a sucessora inserida na transação abortada NÃO ficou gravada");
    assert.equal(await statusDaRun(runId), "completed", "a vistoria continua concluída e reabrível");
    const gravados = await recibos(seed.tenantA, clientActionId);
    assert.equal(gravados.length, 1, "só o recibo pré-existente");
    assert.equal(gravados[0]!.successor_run_id, outraRun, "o recibo não foi reescrito");
  });

  test("T-04 · cross-tenant: 404 uniforme, nada gravado, e tenant_id forjado no corpo não tem autoridade (A-02, A-11)", async () => {
    const runA = await criarRunConcluida(gestorA());

    // Gestão de outra organização: 404 uniforme (nunca 403 — não vaza existência), nada mutado.
    const cruzado = await reabrir(gestorB(), runA, {
      reason: "Gestor de outra organização tenta corrigir a vistoria.",
      client_action_id: `reopen-${randomUUID()}`,
    });
    assert.equal(cruzado.status, 404, JSON.stringify(cruzado.body));
    assert.equal(await sucessoras(runA), 0, "a tentativa cruzada não criou versão");
    assert.equal(await statusDaRun(runA), "completed");
    const recibosDeB = (await sobRls(seed.tenantB, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_reopen_actions WHERE actor_id = ${seed.gestorB}::uuid`,
    )) as Array<{ n: number }>;
    assert.equal(recibosDeB[0]!.n, 0, "nenhum recibo em nome do ator de B");

    // Id inexistente: o MESMO 404 (a resposta não distingue "não existe" de "não é seu").
    const inexistente = await reabrir(gestorA(), randomUUID(), {
      reason: "Vistoria que nao existe nesta organizacao.",
      client_action_id: `reopen-${randomUUID()}`,
    });
    assert.equal(inexistente.status, 404, JSON.stringify(inexistente.body));

    // `tenant_id` declarado no corpo não tem autoridade: o ato continua na organização do ator autenticado.
    const chaveForjada = `reopen-${randomUUID()}`;
    const motivoForjado = "Reabertura com organizacao forjada no corpo da requisicao.";
    const forjado = await reabrir(gestorA(), runA, {
      reason: motivoForjado,
      client_action_id: chaveForjada,
      tenant_id: seed.tenantB,
    });
    assert.equal(forjado.status, 201, JSON.stringify(forjado.body));
    const gravados = await recibos(seed.tenantA, chaveForjada);
    assert.equal(gravados.length, 1);
    assert.equal(gravados[0]!.tenant_id, seed.tenantA, "o recibo é da organização do ator, nunca da que veio no corpo");
    assert.equal(gravados[0]!.fingerprint, mods.fingerprint({ reason: motivoForjado, sourceRunId: runA }));
    const sucessoraForjada = (forjado.body as Json).data.run.id as string;
    const [linha] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT tenant_id::text FROM checklist_runs WHERE id = ${sucessoraForjada}::uuid`,
    )) as Array<{ tenant_id: string }>;
    assert.equal(linha!.tenant_id, seed.tenantA, "a sucessora nasceu na organização do ator");
    const invisivel = (await sobRls(seed.tenantB, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_runs WHERE id = ${sucessoraForjada}::uuid`,
    )) as Array<{ n: number }>;
    assert.equal(invisivel[0]!.n, 0, "a organização B não vê a sucessora de A");
  });

  test("T-04 · RLS FORÇADO no recibo: papel NOBYPASSRLS não lê sem GUC, não cruza organização e não escreve linha alheia", async () => {
    const runUm = await criarRunConcluida(gestorA());
    const chaveA = `reopen-${randomUUID()}`;
    const motivoA = "Reabertura de referencia para a prova de RLS do recibo.";
    const reaberta = await reabrir(gestorA(), runUm, { reason: motivoA, client_action_id: chaveA });
    assert.equal(reaberta.status, 201, JSON.stringify(reaberta.body));
    const successorA = (reaberta.body as Json).data.run.id as string;

    // Recibo da organização B, semeado pelo admin (superusuário) sobre runs reais de B.
    const [modeloB] = (await admin.$queryRawUnsafe(
      `INSERT INTO checklist_templates (tenant_id, name, type, schema, status, version)
       VALUES ($1::uuid, 'Modelo do teste B', 'custom', '{}'::jsonb, 'published', 1) RETURNING id::text AS id`,
      seed.tenantB,
    )) as Array<{ id: string }>;
    const [runB1] = (await admin.$queryRawUnsafe(
      `INSERT INTO checklist_runs (tenant_id, template_id, template_version, status)
       VALUES ($1::uuid, $2::uuid, 1, 'completed') RETURNING id::text AS id`,
      seed.tenantB,
      modeloB!.id,
    )) as Array<{ id: string }>;
    const [runB2] = (await admin.$queryRawUnsafe(
      `INSERT INTO checklist_runs (tenant_id, template_id, template_version, status)
       VALUES ($1::uuid, $2::uuid, 1, 'in_progress') RETURNING id::text AS id`,
      seed.tenantB,
      modeloB!.id,
    )) as Array<{ id: string }>;
    await admin.$executeRawUnsafe(
      `INSERT INTO checklist_reopen_actions (tenant_id, actor_id, client_action_id, source_run_id, successor_run_id, fingerprint)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6)`,
      seed.tenantB,
      seed.gestorB,
      `rls-b-${randomUUID()}`,
      runB1!.id,
      runB2!.id,
      "0".repeat(64),
    );

    // SEM GUC: o papel de aplicação não vê linha nenhuma (FORCE RLS vale também para o dono da tabela).
    const semGuc = (await runtime.$queryRaw`SELECT count(*)::int AS n FROM checklist_reopen_actions`) as Array<{ n: number }>;
    assert.equal(semGuc[0]!.n, 0, "sem GUC, zero recibos visíveis");
    await assert.rejects(
      runtime.$executeRawUnsafe(
        `INSERT INTO checklist_reopen_actions (tenant_id, actor_id, client_action_id, source_run_id, successor_run_id, fingerprint)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6)`,
        seed.tenantA,
        seed.gestorA,
        `sem-guc-${randomUUID()}`,
        runUm,
        successorA,
        mods.fingerprint({ reason: motivoA, sourceRunId: runUm }),
      ),
      "sem GUC, a inserção é recusada pelo WITH CHECK",
    );

    // Com o GUC de A: só recibos de A — e, conhecendo a chave exata, B não lê o recibo de A.
    const viaA = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT tenant_id::text FROM checklist_reopen_actions`,
    )) as Array<{ tenant_id: string }>;
    assert.ok(viaA.length >= 1, "com o GUC de A há recibos visíveis");
    assert.deepEqual([...new Set(viaA.map((row) => row.tenant_id))], [seed.tenantA], "o GUC de A nunca vê recibo de B");
    assert.equal((await recibos(seed.tenantA, chaveA)).length, 1, "A lê o próprio recibo pela chave");

    const chaveAlheia = (await sobRls(seed.tenantB, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_reopen_actions WHERE client_action_id = ${chaveA}`,
    )) as Array<{ n: number }>;
    assert.equal(chaveAlheia[0]!.n, 0, "B não lê o recibo de A nem conhecendo a chave exata");

    const viaB = (await sobRls(seed.tenantB, (tx: any) =>
      tx.$queryRaw`SELECT tenant_id::text FROM checklist_reopen_actions`,
    )) as Array<{ tenant_id: string }>;
    assert.deepEqual([...new Set(viaB.map((row) => row.tenant_id))], [seed.tenantB], "com o GUC de B, só recibos de B");

    // Escrever linha de B sob o GUC de A é recusado pelo WITH CHECK.
    await assert.rejects(
      sobRls(seed.tenantA, (tx: any) =>
        tx.$executeRawUnsafe(
          `INSERT INTO checklist_reopen_actions (tenant_id, actor_id, client_action_id, source_run_id, successor_run_id, fingerprint)
           VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6)`,
          seed.tenantB,
          seed.gestorB,
          `cruzado-${randomUUID()}`,
          runB1!.id,
          runB2!.id,
          "1".repeat(64),
        ),
      ),
      "com o GUC de A, inserir recibo de B é recusado",
    );
    const integro = (await sobRls(seed.tenantB, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM checklist_reopen_actions`,
    )) as Array<{ n: number }>;
    assert.equal(integro[0]!.n, 1, "a tentativa cruzada não gravou nada em B");
  });
}
