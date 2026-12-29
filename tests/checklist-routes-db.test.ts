import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";
import { requestJson, suffix, withPostgresChecklistApi } from "./helpers/checklist-db-api.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";
import { acquireNamedLockExclusive } from "../src/database/financial-period-lock.js";

// CHECKLIST P1 PR-03 — SUÍTE DE ROTA CONTRA O POSTGRES (autorização do dono, junta do PR-03).
//
// O PONTO CEGO QUE ESTE ARQUIVO FECHA: toda a suíte de rota do checklist roda em
// `CORE_SAAS_PERSISTENCE=memory` com `MemoryCoreSaasAdapter`. Nesse modo o gate lê o catálogo EM CÓDIGO
// e o repositório é um `Map` — ou seja, divergências entre o que o código declara e o que o BANCO aceita
// passam verdes. Foram TRÊS bugs graves da mesma família em dois dias:
//   · #341 — CHECK do banco só aceitava 7 tipos de componente enquanto o código tinha 10 (o recurso do
//     #330 nunca funcionou no modo real);
//   · `checklist_runs:reopen` nasceu MORTA em produção (o gate lê `role_permissions`, provisionada só
//     pelo seed, e o deploy roda apenas `migrate deploy`);
//   · `field_technician` sem NENHUMA permissão de checklist no banco — o login prometia, a API recusava.
//
// Aqui o app REAL sobe com `PrismaCoreSaasService` sobre o Postgres, e cada exercício passa por HTTP.
// O que falha aqui é o que falharia em produção.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("suíte de rota do checklist contra o Postgres exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrações para executar esta suíte.",
  });
} else {
  const connection = connectionString;

  test("F21: publicação recusada preserva o modelo vazio no Postgres", async () => {
    await withPostgresChecklistApi(connection, async ({ baseUrl, headers, client, tenantId }) => {
      const created = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
        method: "POST", headers,
        body: { name: `Vistoria vazia ${suffix()}`, type: "custom", schema: {}, components: [{ type: "observation", label: "Observação", required: false }] },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const id = created.body.data.id as string;
      await client.$executeRaw`DELETE FROM checklist_template_components WHERE tenant_id = ${tenantId}::uuid AND template_id = ${id}::uuid`;
      const before = await client.checklistTemplate.findFirstOrThrow({ where: { tenant_id: tenantId, id } });
      const result = await requestJson(baseUrl, `/api/v1/tenant/checklists/${id}/publish`, {
        method: "POST", headers, body: { expectedUpdatedAt: before.updated_at.toISOString(), applicability: regraSemEfeito() },
      });
      assert.equal(result.status, 422, JSON.stringify(result.body));
      assert.equal(result.body.error.reason, "components_required");
      const after = await client.checklistTemplate.findFirstOrThrow({ where: { tenant_id: tenantId, id } });
      assert.deepEqual(after, before);
    });
  });

  test("F21: criação concorrente de modelos com mesmo nome produz um conflito", async () => {
    await withPostgresChecklistApi(connection, async ({ baseUrl, headers, client, tenantId }) => {
      const body = { name: `Vistoria concorrente ${suffix()}`, type: "custom", schema: {}, components: [{ type: "observation", label: "Observação", required: false }] };
      let requests: ReturnType<typeof requestJson>[] = [];
      await client.$transaction(async (tx) => {
        const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        await acquireNamedLockExclusive(tx, `checklist_template_name:${JSON.stringify([tenantId, body.name])}`);
        requests = [0, 1].map(() => requestJson(baseUrl, "/api/v1/tenant/checklists", { method: "POST", headers, body }));
        const deadline = Date.now() + 15_000;
        let blocked = 0;
        while (Date.now() < deadline && blocked < 2) {
          const [row] = await client.$queryRaw<Array<{ count: bigint }>>`
            SELECT count(*) AS count FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`;
          blocked = Number(row.count);
        }
        assert.equal(blocked, 2, "as duas requisições devem aguardar a mesma trava antes da liberação");
      }, { timeout: 20_000 });
      const results = await Promise.all(requests);
      assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
      assert.equal(results.find((result) => result.status === 409)?.body.error.reason, "template_name_exists");
    });
  });
  test("F21: modelo manual grava autor e recusa outro nome ativo igual", async () => {
    await withPostgresChecklistApi(connection, async ({ baseUrl, headers }) => {
      const body = { name: `Vistoria F21 ${suffix()}`, type: "custom", schema: {}, components: [{ type: "observation", label: "Observação", required: false }] };
      const first = await requestJson(baseUrl, "/api/v1/tenant/checklists", { method: "POST", headers, body });
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.ok(first.body.data.createdBy);
      const duplicate = await requestJson(baseUrl, "/api/v1/tenant/checklists", { method: "POST", headers, body });
      assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
      assert.equal(duplicate.body.error.reason, "template_name_exists");
    });
  });
  test("checklist P1 PR-03 (Postgres): os 10 tipos de componente sobrevivem ao banco", async () => {
    await withPostgresChecklistApi(connection, async ({ baseUrl, headers }) => {
      // O CHECK da tabela é uma allowlist de tipos. Criar um modelo com TODOS eles é o que teria pego o
      // #341 no PR que introduziu os tipos novos, em vez de num hotfix depois do merge.
      const created = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
        method: "POST",
        headers,
        body: {
          name: `Cobertura de tipos ${suffix()}`,
          type: "towing_collection",
          schema: {},
          components: TODOS_OS_TIPOS.map((type, index) => ({
            componentKey: `campo_${index}`,
            type,
            label: `Campo ${index}`,
            required: false,
            config: type === "single_choice" || type === "multi_choice" ? { options: ["Sim", "Não"] } : undefined,
          })),
        },
      });

      assert.equal(created.status, 201, `criação recusada pelo banco: ${JSON.stringify(created.body)}`);

      const reloaded = await requestJson(baseUrl, `/api/v1/tenant/checklists/${created.body.data.id}`, { headers });
      assert.equal(reloaded.status, 200);
      assert.deepEqual(
        reloaded.body.data.components.map((component: { type: string }) => component.type),
        [...TODOS_OS_TIPOS],
        "o tipo gravado no banco divergiu do tipo enviado — CHECK ou mapeamento desatualizado",
      );
    });
  });

  test("checklist P1 PR-03 (Postgres): o gate de REABRIR lê a tabela de permissões, não o catálogo", async () => {
    await withPostgresChecklistApi(connection, async ({ baseUrl, headers, headersSemReabrir }) => {
      const checklist = await criarModeloDeCampo(baseUrl, headers);
      const run = await criarVistoria(baseUrl, headers, checklist.id);

      await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}/complete`, {
        method: "POST",
        headers,
        body: { hasDivergence: false },
      });

      // Papel SEM o grant persistido → 403 real (não é a UI escondendo).
      const negado = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}/reopen`, {
        method: "POST",
        headers: headersSemReabrir,
        body: { reason: "Tentativa sem permissão de gestão." },
      });
      assert.equal(negado.status, 403);

      // Papel COM o grant persistido → 200. Esta linha é a que prova que a migração de dados
      // (20260861000000) chegou ao banco: sem ela, TODOS os papéis levariam 403 aqui.
      const permitido = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}/reopen`, {
        method: "POST",
        headers,
        body: { reason: "Corrigir a quilometragem registrada." },
      });
      assert.equal(permitido.status, 201, `reabertura recusada: ${JSON.stringify(permitido.body)}`);
      assert.equal(permitido.body.data.run.reopenedFromRunId, run.id);
    });
  });

  test("checklist P1 PR-03 (Postgres): reabrir preserva a original e a segunda reabertura é recusada", async () => {
    await withPostgresChecklistApi(connection, async ({ baseUrl, headers }) => {
      const checklist = await criarModeloDeCampo(baseUrl, headers);
      const run = await criarVistoria(baseUrl, headers, checklist.id);

      await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}`, {
        method: "PATCH",
        headers,
        body: { answers: [{ componentId: checklist.observationId, value: "Primeira leitura." }] },
      });
      await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}/complete`, {
        method: "POST",
        headers,
        body: { hasDivergence: false },
      });

      const reaberta = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}/reopen`, {
        method: "POST",
        headers,
        body: { reason: "Corrigir a leitura do hodômetro." },
      });
      assert.equal(reaberta.status, 201);

      // A ORIGINAL continua concluída e com a resposta intacta — reabrir nunca é edição destrutiva.
      const original = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}/comparison`, { headers });
      assert.equal(original.body.data.run.status, "completed");
      assert.equal(original.body.data.answers[0].value, "Primeira leitura.");

      // E a versão nova herdou a resposta (o técnico corrige, não redigita tudo).
      const nova = await requestJson(
        baseUrl,
        `/api/v1/mobile/checklist-runs/${reaberta.body.data.run.id}/comparison`,
        { headers },
      );
      assert.equal(nova.body.data.run.status, "in_progress");
      assert.equal(nova.body.data.answers[0].value, "Primeira leitura.");

      // Segunda reabertura da MESMA vistoria: o índice parcial único do banco barra, e a recusa chega
      // como linguagem de negócio — não como erro cru do Prisma (§2.8).
      const duplicada = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}/reopen`, {
        method: "POST",
        headers,
        body: { reason: "Segunda correção paralela." },
      });
      assert.equal(duplicada.status, 409);
      assert.equal(duplicada.body.error.reason, "checklist_run_already_reopened");
      assert.equal(
        JSON.stringify(duplicada.body).includes("tenant_id"),
        false,
        "resposta vazou nome de coluna interna (§2.8)",
      );
    });
  });

  test("checklist P1 PR-03 (Postgres): PATCH não rebaixa a vistoria nem reabre modelo arquivado", async () => {
    await withPostgresChecklistApi(connection, async ({ baseUrl, headers }) => {
      const checklist = await criarModeloDeCampo(baseUrl, headers);

      // (a) Rebaixar "aguardando ciência" apagaria a divergência da prova — allowlist do PATCH.
      const comDivergencia = await criarVistoria(baseUrl, headers, checklist.id);
      const divergencia = await requestJson(
        baseUrl,
        `/api/v1/mobile/checklist-runs/${comDivergencia.id}/divergence`,
        {
          method: "POST",
          headers,
          body: {
            componentId: checklist.photoId,
            fileUrl: "https://storage.example/checklists/avaria.jpg",
            observation: "Para-choque amassado na chegada.",
          },
        },
      );
      assert.equal(divergencia.status, 200);
      assert.equal(divergencia.body.data.run.status, "pending_acknowledgement");

      const rebaixar = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${comDivergencia.id}`, {
        method: "PATCH",
        headers,
        body: { status: "in_progress", answers: [] },
      });
      assert.equal(rebaixar.status, 409);
      // Junta PR-03 (2ª rodada): a recusa que chega primeiro é a de CONTEÚDO — a vistoria já está assinada
      // e esperando a ciência, então nem o estado nem o conteúdo se mexem.
      assert.equal(rebaixar.body.error.reason, "checklist_run_locked");

      // Reescrever a prova sem reabrir: recusado, e o registro continua como foi assinado.
      const reescrever = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${comDivergencia.id}`, {
        method: "PATCH",
        headers,
        body: { answers: [{ componentId: checklist.observationId, value: "Veiculo sem avarias." }] },
      });
      assert.equal(reescrever.status, 409);
      assert.equal(reescrever.body.error.reason, "checklist_run_locked");

      const prova = await requestJson(
        baseUrl,
        `/api/v1/mobile/checklist-runs/${comDivergencia.id}/comparison`,
        { headers },
      );
      assert.equal(prova.body.data.run.status, "pending_acknowledgement");
      assert.equal(
        prova.body.data.answers.some((answer: { value: string }) => answer.value === "Veiculo sem avarias."),
        false,
        "a prova assinada foi reescrita sem reabertura",
      );

      // (b) Modelo arquivado não recebe versão nova por reabertura (nasceria em limbo: o app de campo
      // só lista modelo publicado).
      const run = await criarVistoria(baseUrl, headers, checklist.id);
      await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}/complete`, {
        method: "POST",
        headers,
        body: { hasDivergence: false },
      });
      const arquivar = await requestJson(baseUrl, `/api/v1/tenant/checklists/${checklist.id}?expectedUpdatedAt=${encodeURIComponent(checklist.updatedAt)}`, {
        method: "DELETE",
        headers,
      });
      assert.equal(arquivar.status, 204);

      const reopen = await requestJson(baseUrl, `/api/v1/mobile/checklist-runs/${run.id}/reopen`, {
        method: "POST",
        headers,
        body: { reason: "Corrigir depois do arquivamento." },
      });
      assert.equal(reopen.status, 409);
      assert.equal(reopen.body.error.reason, "checklist_template_archived");
    });
  });
}

// Os 10 tipos que o código declara. Se um tipo novo entrar no domínio sem migração de CHECK, a criação
// acima falha AQUI — no PR que o introduziu, não num hotfix depois.
const TODOS_OS_TIPOS = [
  "vehicle_selector",
  "damage_map",
  "photo_upload",
  "observation",
  "comparison",
  "acknowledgement",
  "before_after",
  "single_choice",
  "multi_choice",
  "signature",
] as const;

async function criarModeloDeCampo(
  baseUrl: string,
  headers: Record<string, string>,
): Promise<{ id: string; observationId: string; photoId: string; damageId: string; updatedAt: string }> {
  const created = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
    method: "POST",
    headers,
    body: {
      name: `Vistoria de campo ${suffix()}`,
      type: "towing_collection",
      schema: {},
      components: [
        { componentKey: "obs", type: "observation", label: "Observacao", required: false },
        { componentKey: "fotos", type: "photo_upload", label: "Fotos", required: false },
        { componentKey: "avarias", type: "damage_map", label: "Avarias", required: false },
        { componentKey: "ciencia", type: "acknowledgement", label: "Ciencia", required: false },
      ],
    },
  });
  assert.equal(created.status, 201, `criação do modelo falhou: ${JSON.stringify(created.body)}`);

  const published = await requestJson(baseUrl, `/api/v1/tenant/checklists/${created.body.data.id}/publish`, {
    method: "POST",
    headers,
    body: { expectedUpdatedAt: created.body.data.updatedAt, applicability: regraSemEfeito() },
  });
  assert.equal(published.status, 200);

  const componentes = published.body.data.components as Array<{ id: string; type: string }>;
  const acharPorTipo = (type: string) => {
    const found = componentes.find((component) => component.type === type);
    assert.ok(found, `componente ${type} ausente no modelo publicado`);
    return found.id;
  };

  return {
    id: published.body.data.id as string,
    observationId: acharPorTipo("observation"),
    photoId: acharPorTipo("photo_upload"),
    damageId: acharPorTipo("damage_map"),
    updatedAt: published.body.data.updatedAt as string,
  };
}

async function criarVistoria(
  baseUrl: string,
  headers: Record<string, string>,
  checklistId: string,
): Promise<{ id: string }> {
  const created = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
    method: "POST",
    headers,
    body: { checklistId, collectionJustification: "Não foi possível concluir no local." },
  });
  assert.equal(created.status, 201, `criação da vistoria falhou: ${JSON.stringify(created.body)}`);
  return { id: created.body.data.id as string };
}
