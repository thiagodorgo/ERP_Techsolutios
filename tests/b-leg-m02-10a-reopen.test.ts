import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

// B-LEG-M02-10a (T-01 e T-02) — reabertura IDEMPOTENTE da vistoria pelo servidor. Nenhuma UI.
//
// O que este arquivo prova:
//  · T-01 — a rota POST /api/v1/mobile/checklist-runs/:runId/reopen continua governada pelo gate próprio
//    `checklist_runs:reopen` (campo e despacho 403, outra organização 404 uniforme), o motivo continua
//    obrigatório (5–500) e o `client_action_id` novo é opcional — mas, quando vem, tem de ser uma chave de
//    verdade (1–128). Repetir a MESMA chave com o MESMO pedido devolve a MESMA versão (201, mesmo corpo): é o
//    replay durável de A-04, o que um timeout do app ou um restart do servidor produz. A mesma chave com
//    outro pedido é 409 SEM mutação. A chave é do ATOR: outro gestor repetindo-a não herda o replay.
//  · T-02 — o dossiê da custódia expõe as duas versões e o motivo sem nenhuma ação manual, e o conteúdo da
//    versão original não muda. O elo do dossiê continua apontando a ORIGINAL (invariante testado em
//    tests/impound-checklist-link.test.ts:138, "a reabertura não move o elo"); a sucessora é alcançada pela
//    cadeia `supersededByRunId`/`currentRunId`, que os dois repositórios já resolvem.
//
// Moldes: tests/checklist-routes.test.ts (harness HTTP em memória: `withChecklistApi`, `authHeaders`,
// `requestJson`, `createFieldChecklist`) e tests/b-leg-m02-01-yard-checklists.test.ts (`setupYard`).
// A prova DURÁVEL do replay — pós-restart de verdade, sob concorrência real e com RLS — está em
// tests/b-leg-m02-10a-reopen-db.test.ts; aqui o repositório em memória dá paridade de CAMINHO para as rotas
// não-db, e não serve de prova de durabilidade (§2 do plano: "Não usar Map em memória como prova").

const REOPEN_PATH = (runId: string): string => `/api/v1/mobile/checklist-runs/${runId}/reopen`;

test("T-01 (a): a MESMA client_action_id devolve a MESMA versão — replay durável do ato de reabrir (A-04)", async () => {
  await withChecklistApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA);
    const checklist = await createFieldChecklist(baseUrl, seed.tenantA, seed.adminA);
    const run = await createCompletedRun(baseUrl, headers, checklist.id);
    const clientActionId = `reopen-${randomUUID()}`;
    const reason = "Foto do para-choque saiu tremida; refazer o registro.";

    const first = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason, client_action_id: clientActionId },
    });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const successorId = first.body.data.run.id as string;
    assert.notEqual(successorId, run.id, "reabrir cria uma versão nova, nunca edita a concluída");
    assert.equal(first.body.data.previousRunId, run.id);

    // Timeout do cliente, ou restart do servidor depois do commit: a MESMA intenção chega de novo. Sem o
    // recibo durável isto caía no 409 de dupla reabertura, que significa "outra pessoa já reabriu".
    const replay = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason, client_action_id: clientActionId },
    });
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal(replay.body.data.run.id, successorId, "o replay devolve a versão que aquele ato já gravou");
    assert.equal(replay.body.data.previousRunId, run.id, "a cadeia continua apontando a mesma original");

    // Prova de que NÃO nasceu uma segunda versão: sem chave nenhuma, a recusa é a de dupla reabertura.
    const withoutKey = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason: "Tentativa posterior, agora sem chave de idempotência." },
    });
    assert.equal(withoutKey.status, 409, JSON.stringify(withoutKey.body));
    assert.equal(withoutKey.body.error.reason, "checklist_run_already_reopened");
  });
});

test("T-01 (b): a MESMA chave com outro pedido é 409 e NÃO muta nada (A-04)", async () => {
  await withChecklistApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA);
    const checklist = await createFieldChecklist(baseUrl, seed.tenantA, seed.adminA);
    const run = await createCompletedRun(baseUrl, headers, checklist.id);
    const clientActionId = `reopen-${randomUUID()}`;
    const reason = "Motivo declarado na primeira tentativa de reabertura.";

    const first = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason, client_action_id: clientActionId },
    });
    assert.equal(first.status, 201, JSON.stringify(first.body));

    // Mesmo client_action_id, outro motivo: não é replay (o pedido mudou) nem reabertura nova (a chave já
    // foi consumida). Reenviar em silêncio criaria uma segunda versão para uma intenção só, ou devolveria
    // ao gestor uma versão que não é a que ele pediu.
    const conflict = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason: "Motivo completamente diferente sob a mesma chave.", client_action_id: clientActionId },
    });
    assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
    assert.equal(conflict.body.error.reason, "checklist_run_reopen_action_conflict");
    assert.notEqual(
      conflict.body.error.reason,
      "checklist_run_already_reopened",
      "o conflito de chave é uma recusa distinta da dupla reabertura",
    );

    // "Sem mutação" é observável: o pedido ORIGINAL continua em replay, devolvendo a mesma versão. Se o
    // 409 acima tivesse gravado algo, isto aqui mudaria.
    const replay = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason, client_action_id: clientActionId },
    });
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal(replay.body.data.run.id, first.body.data.run.id);
  });
});

test("T-01 (c): a chave é do ATOR — outro gestor repetindo-a não herda o replay do primeiro", async () => {
  await withChecklistApi(async ({ baseUrl, seed }) => {
    const adminHeaders = authHeaders(seed.tenantA, seed.adminA);
    const checklist = await createFieldChecklist(baseUrl, seed.tenantA, seed.adminA);
    const run = await createCompletedRun(baseUrl, adminHeaders, checklist.id);
    // O mesmo texto de chave, gerado por dois clientes diferentes: só é a MESMA intenção se o ator for o
    // mesmo. O unique do recibo é (tenant_id, actor_id, client_action_id), não (tenant_id, client_action_id).
    const sharedKey = "chave-compartilhada-entre-dois-gestores";

    const byAdmin = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers: adminHeaders,
      body: { reason: "Administrador reabre a vistoria conferida.", client_action_id: sharedKey },
    });
    assert.equal(byAdmin.status, 201, JSON.stringify(byAdmin.body));

    const byManager = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.supervisorA, "manager"),
      body: { reason: "Administrador reabre a vistoria conferida.", client_action_id: sharedKey },
    });
    assert.equal(byManager.status, 409, JSON.stringify(byManager.body));
    assert.equal(
      byManager.body.error.reason,
      "checklist_run_already_reopened",
      "o gestor não é o dono daquele recibo: para ele é uma reabertura dupla comum, não replay nem conflito de chave",
    );
  });
});

test("T-01 (d): permissão por papel — campo e despacho 403, outra organização 404, gestão 201 (A-02)", async () => {
  await withChecklistApi(async ({ baseUrl, seed }) => {
    const adminHeaders = authHeaders(seed.tenantA, seed.adminA);
    const checklist = await createFieldChecklist(baseUrl, seed.tenantA, seed.adminA);
    const run = await createCompletedRun(baseUrl, adminHeaders, checklist.id);
    const body = { reason: "Correção da vistoria após conferência do pátio.", client_action_id: `k-${randomUUID()}` };

    // P-2 respondida pelo dono (Q6 = A): gestão reabre, guincheiro recebe a tarefa corrigida e NUNCA reabre.
    // Este PR não toca RBAC — o gate continua sendo o `checklist_runs:reopen` que já existia.
    const field = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.operatorA, "field_technician"),
      body,
    });
    assert.equal(field.status, 403, JSON.stringify(field.body));
    assert.equal(field.body.error.reason, "permission_required");

    const operator = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.operatorA, "operator"),
      body,
    });
    assert.equal(operator.status, 403, JSON.stringify(operator.body));
    assert.equal(operator.body.error.reason, "permission_required");

    // 404 uniforme: outra organização não descobre que a vistoria existe (nunca 403 aqui).
    const crossTenant = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers: authHeaders(seed.tenantB, seed.adminB),
      body,
    });
    assert.equal(crossTenant.status, 404, JSON.stringify(crossTenant.body));
    assert.equal(crossTenant.body.error.reason, "checklist_run_not_found");

    // As recusas acima não consumiram nada: a gestão reabre com a MESMA chave.
    const manager = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.supervisorA, "manager"),
      body,
    });
    assert.equal(manager.status, 201, JSON.stringify(manager.body));
    assert.equal(manager.body.data.run.reopenedFromRunId, run.id);
  });
});

test("T-01 (e): motivo continua obrigatório (5–500) e client_action_id, se vier, tem de ser chave de verdade", async () => {
  await withChecklistApi(async ({ baseUrl, seed }) => {
    const headers = authHeaders(seed.tenantA, seed.adminA);
    const checklist = await createFieldChecklist(baseUrl, seed.tenantA, seed.adminA);
    const run = await createCompletedRun(baseUrl, headers, checklist.id);

    const semMotivo = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { client_action_id: `k-${randomUUID()}` },
    });
    assert.equal(semMotivo.status, 400, JSON.stringify(semMotivo.body));

    const motivoCurto = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason: "ops", client_action_id: `k-${randomUUID()}` },
    });
    assert.equal(motivoCurto.status, 400, JSON.stringify(motivoCurto.body));

    // Chave vazia ou só espaço NÃO é "ausente": quem não tem chave omite o campo. Aceitar vazio criaria um
    // recibo único para todos os clientes que mandam "", e o segundo receberia replay do primeiro.
    const chaveVazia = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason: "Motivo válido com chave vazia no corpo.", client_action_id: "   " },
    });
    assert.equal(chaveVazia.status, 400, JSON.stringify(chaveVazia.body));

    // Teto de 128 = o mesmo do client_action_id da vistoria de pátio e do CHECK da migração.
    const chaveLonga = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason: "Motivo válido com chave acima do teto.", client_action_id: "x".repeat(129) },
    });
    assert.equal(chaveLonga.status, 400, JSON.stringify(chaveLonga.body));

    const noTeto = await requestJson(baseUrl, REOPEN_PATH(run.id), {
      method: "POST",
      headers,
      body: { reason: "Motivo válido com chave exatamente no teto.", client_action_id: "x".repeat(128) },
    });
    assert.equal(noTeto.status, 201, JSON.stringify(noTeto.body));

    // Sem chave nenhuma o comportamento anterior permanece intacto (a chave é aditiva).
    const checklist2 = await createFieldChecklist(baseUrl, seed.tenantA, seed.adminA);
    const run2 = await createCompletedRun(baseUrl, headers, checklist2.id);
    const semChave = await requestJson(baseUrl, REOPEN_PATH(run2.id), {
      method: "POST",
      headers,
      body: { reason: "Reabertura sem chave de idempotência, como antes deste bloco." },
    });
    assert.equal(semChave.status, 201, JSON.stringify(semChave.body));
    const semChaveDeNovo = await requestJson(baseUrl, REOPEN_PATH(run2.id), {
      method: "POST",
      headers,
      body: { reason: "Segunda reabertura da mesma vistoria, também sem chave." },
    });
    assert.equal(semChaveDeNovo.status, 409);
    assert.equal(semChaveDeNovo.body.error.reason, "checklist_run_already_reopened");
  });
});

test("T-02: o dossiê expõe as duas versões e o motivo sem ação manual, e o conteúdo da original não muda (A-03, A-05)", async () => {
  const context = await setupYard();
  const combustivel = context.template.components.find((component) => component.componentKey === "combustivel")!;

  const original = await context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "entry" });
  await context.checklists.updateRun(context.tenantActor, original.id, {
    answers: [{ componentId: combustivel.id, value: "Meio tanque", metadata: {} }],
  });
  await context.checklists.completeRun(context.tenantActor, original.id, { hasDivergence: false });

  const antes = await context.service.listChecklistRuns(context.tenantActor, context.processId);
  assert.deepEqual(
    antes.map((item) => item.id),
    [original.id],
    "antes da correção o dossiê tem só a vistoria concluída",
  );
  assert.equal(antes[0]!.supersededByRunId, undefined, "nada substituiu a original ainda");

  // O reenvio reabre. Nenhuma chamada de vínculo manual acontece entre as duas linhas abaixo.
  const version = await context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "entry" });
  assert.notEqual(version.id, original.id);
  assert.equal(version.reopenedFromRunId, original.id);

  const depois = await context.service.listChecklistRuns(context.tenantActor, context.processId);
  const entrada = depois.find((item) => item.id === original.id);
  assert.ok(entrada, "a original continua no dossiê — o histórico é preservado");
  assert.equal(entrada.supersededByRunId, version.id, "o dossiê aponta a versão que substituiu a original");
  assert.equal(entrada.currentRunId, version.id, "a versão vigente do processo é a sucessora");
  assert.equal(
    depois.filter((item) => item.currentRunId === version.id).length,
    1,
    "a cadeia aparece UMA vez no dossiê: o elo continua na original, a sucessora é alcançada por ela",
  );

  // O motivo declarado pelo ato de reabrir fica legível na versão nova.
  const versaoDetalhe = await context.checklists.getRun(context.tenantActor, version.id);
  assert.equal(versaoDetalhe.run.reopenReason, "Reenvio da vistoria de pátio.");
  assert.equal(versaoDetalhe.run.status, "in_progress", "a versão nova nasce em andamento");

  // A original é prova: status e conteúdo inteiros, e a sucessora herdou o trabalho (não se redigita).
  const originalDetalhe = await context.checklists.getRun(context.tenantActor, original.id);
  assert.equal(originalDetalhe.run.status, "completed", "a vistoria concluída nunca é reaberta no lugar");
  assert.deepEqual(
    originalDetalhe.answers.map((answer) => [answer.componentId, answer.value]),
    [[combustivel.id, "Meio tanque"]],
    "o conteúdo da original não muda com a correção",
  );
  assert.deepEqual(
    versaoDetalhe.answers.map((answer) => [answer.componentId, answer.value]),
    [[combustivel.id, "Meio tanque"]],
    "a sucessora herda as respostas (A-05)",
  );

  // Corrigir a sucessora não respinga na original — é isso que faz dela uma prova imutável.
  await context.checklists.updateRun(context.tenantActor, version.id, {
    answers: [{ componentId: combustivel.id, value: "Tanque cheio", metadata: {} }],
  });
  const originalDepois = await context.checklists.getRun(context.tenantActor, original.id);
  assert.deepEqual(
    originalDepois.answers.map((answer) => [answer.componentId, answer.value]),
    [[combustivel.id, "Meio tanque"]],
    "escrever na versão nova não altera a anterior",
  );
});

test("T-02 (b): replay da reabertura de vistoria vinculada NÃO cria segunda versão nem segunda entrada no dossiê", async () => {
  const context = await setupYard();
  const original = await context.service.createYardChecklistRun(context.tenantActor, context.processId, { phase: "entry" });
  await context.checklists.completeRun(context.tenantActor, original.id, { hasDivergence: false });

  const clientActionId = `reopen-${randomUUID()}`;
  const reason = "Conferência do pátio encontrou avaria que não estava no registro.";

  const first = await context.checklists.reopenRun(context.tenantActor, original.id, { reason, clientActionId });
  // O app perdeu a resposta (timeout) e reenviou a MESMA intenção. É aqui que a ausência de chave custava
  // caro: sem o recibo durável o reenvio virava 409 de dupla reabertura e o gestor ficava sem saber se a
  // correção tinha nascido.
  const replay = await context.checklists.reopenRun(context.tenantActor, original.id, { reason, clientActionId });
  assert.equal(replay.run.run.id, first.run.run.id, "o replay devolve a mesma sucessora já gravada");
  assert.equal(replay.previousRunId, original.id, "a cadeia continua apontando a mesma original");
  assert.equal(replay.run.run.reopenedFromRunId, original.id);

  const dossier = await context.service.listChecklistRuns(context.tenantActor, context.processId);
  assert.deepEqual(
    dossier.map((item) => item.id),
    [original.id],
    "o dossiê continua com UMA entrada — o elo é da original e a reabertura não move o elo",
  );
  // A resolução de `currentRunId` (a vigente do processo = a sucessora do replay) depende da tabela
  // compartilhada `checklist_runs`: em Postgres o `loadSupersessionChain` encontra a sucessora de uma
  // reabertura DIRETA (`checklists.reopenRun`, o caminho do `/reopen` mobile). No double em memória o
  // repositório de vínculo mantém um espelho próprio (`this.runs`) que só o caminho de pátio alimenta via
  // `rememberChecklistRun` — uma reabertura direta não o sincroniza, então `currentRunId` fica `undefined`
  // aqui por limitação do harness, não do produto. A prova de que a vigente é a sucessora do replay está no
  // T-03 (`b-leg-m02-10a-reopen-db.test.ts`), que roda em Postgres. O que este teste de replay prova em
  // memória é o que lhe é próprio: UMA entrada no dossiê (acima) e UMA versão só (abaixo).

  // E nasceu UMA versão só: uma terceira tentativa, agora sem chave, é a dupla reabertura de sempre.
  await assert.rejects(
    context.checklists.reopenRun(context.tenantActor, original.id, { reason: "Outra reabertura, agora sem chave." }),
    (error: unknown) =>
      error instanceof Error &&
      (error as { reason?: string }).reason === "checklist_run_already_reopened",
    "sem chave a recusa continua sendo a de dupla reabertura",
  );
});

// ── harness ───────────────────────────────────────────────────────────────────────────────────────────────

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly adminB: User;
  readonly operatorA: User;
  readonly supervisorA: User;
};

async function withChecklistApi(
  callback: (context: { readonly baseUrl: string; readonly seed: SeedData }) => Promise<void>,
): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    { resetChecklistRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/checklists/index.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetChecklistRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetChecklistRuntimeForTests();
  }
}

function seedCoreSaas(service: InstanceType<typeof import("../src/modules/core-saas/services/core-saas.service.js").CoreSaasRegistry>): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Reopen A" });
  const tenantB = service.createTenant({ name: "Tenant Reopen B" });
  const adminA = service.createUser({
    tenantId: tenantA.id,
    name: "Admin A",
    email: "reopen-admin-a@example.com",
    roles: ["tenant_admin"],
  });
  const adminB = service.createUser({
    tenantId: tenantB.id,
    name: "Admin B",
    email: "reopen-admin-b@example.com",
    roles: ["tenant_admin"],
  });
  const operatorA = service.createUser({
    tenantId: tenantA.id,
    name: "Operator A",
    email: "reopen-operator-a@example.com",
    roles: ["operator"],
  });
  const supervisorA = service.createUser({
    tenantId: tenantA.id,
    name: "Supervisor A",
    email: "reopen-supervisor-a@example.com",
    roles: ["manager"],
  });

  return { tenantA, tenantB, adminA, adminB, operatorA, supervisorA };
}

function authHeaders(
  tenant: Tenant,
  user: User,
  role = "tenant_admin",
  permissions?: readonly string[],
): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
    ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();

  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once("listening", resolve);
  });
  const address = server.address() as AddressInfo;

  return `http://127.0.0.1:${address.port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function createFieldChecklist(
  baseUrl: string,
  tenant: Tenant,
  user: User,
): Promise<{ id: string; observationId: string }> {
  const created = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
    method: "POST",
    headers: authHeaders(tenant, user),
    body: {
      name: `Vistoria de reabertura ${randomUUID().slice(0, 8)}`,
      type: "towing_collection",
      schema: {},
      components: [
        { componentKey: "obs", type: "observation", label: "Observacao", required: false },
        { componentKey: "avarias", type: "damage_map", label: "Avarias", required: false },
      ],
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const published = await requestJson(baseUrl, `/api/v1/tenant/checklists/${created.body.data.id}/publish`, {
    method: "POST",
    headers: authHeaders(tenant, user),
    body: { expectedUpdatedAt: created.body.data.updatedAt, applicability: regraSemEfeito() },
  });
  assert.equal(published.status, 200, JSON.stringify(published.body));

  const components = published.body.data.components as ReadonlyArray<{ id: string; type: string }>;

  return {
    id: published.body.data.id as string,
    observationId: components.find((component) => component.type === "observation")!.id,
  };
}

/** Vistoria CONCLUÍDA — reabrir só faz sentido sobre prova encerrada (`assertChecklistRunReopenable`). */
async function createCompletedRun(
  baseUrl: string,
  headers: Record<string, string>,
  checklistId: string,
): Promise<{ id: string }> {
  const created = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
    method: "POST",
    headers,
    body: { checklistId, collectionJustification: "Não foi possível concluir no local." },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const completed = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${created.body.data.id}/complete`, {
    method: "POST",
    headers,
    body: { hasDivergence: false },
  });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));

  return { id: created.body.data.id as string };
}

/** Custódia de pátio em memória — molde: tests/b-leg-m02-01-yard-checklists.test.ts (`setupYard`). */
async function setupYard() {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createMemoryChecklistService, resetChecklistRuntimeForTests },
    {
      createMemoryImpoundChecklistLinkService,
      getMemoryImpoundChecklistLinkRepositoryForTests,
      resetImpoundChecklistLinkRuntimeForTests,
    },
  ] = await Promise.all([
    import("../src/modules/checklists/checklist.service.js"),
    import("../src/modules/impound/impound.checklist-link.service.js"),
  ]);

  resetChecklistRuntimeForTests();
  resetImpoundChecklistLinkRuntimeForTests();

  const tenantActor = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["field_technician"] as const,
    permissions: [
      "impound:yard_checklist_create",
      "checklist_runs:read",
      "checklist_runs:update",
      "checklist_runs:complete",
    ] as const,
  };

  const checklists = createMemoryChecklistService();
  const draft = await checklists.createTemplate(tenantActor, {
    name: "Vistoria de pátio — Caminhão",
    type: "custom",
    schema: { vehicleInspectionType: "TRUCK" },
    components: [
      { componentKey: "combustivel", type: "observation", label: "Combustível", required: false, config: {}, validationRules: {}, visibilityRules: {} },
      { componentKey: "assinatura_1", type: "signature", label: "Assinatura do vistoriador", required: false, config: {}, validationRules: {}, visibilityRules: {} },
    ],
  });
  const template = await checklists.publishTemplate(tenantActor, draft.id, undefined, regraSemEfeito());
  const repository = getMemoryImpoundChecklistLinkRepositoryForTests();
  const processId = randomUUID();
  repository.registerYardProcessForTests(tenantActor.tenantId, processId, "TRUCK");
  repository.registerYardTemplateForTests(tenantActor.tenantId, "TRUCK", "custody_yard", template.id);

  return {
    tenantActor,
    checklists,
    template,
    processId,
    repository,
    service: createMemoryImpoundChecklistLinkService(),
  };
}
