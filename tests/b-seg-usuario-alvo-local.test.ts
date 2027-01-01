import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { resolveUserAccessScope, type EffectiveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryFieldLocationRepository } from "../src/modules/field-location/field-location.repository.js";
import { FieldLocationService, type FieldLocationReachReader } from "../src/modules/field-location/field-location.service.js";
import type { FieldLocationActorContext } from "../src/modules/field-location/field-location.types.js";

// B-SEG-USUARIO-ALVO B1b — posição ao vivo, últimas e histórico presos ao alcance do ator × operador
// (decisões do dono "só quem cruza com ele" e "mesma regra em tudo", inclusive localização). Sem banco:
// o alcance é injetado no construtor do serviço (em memória o leitor oficial devolve organização inteira),
// mas o PREDICADO é o de produção (canReadUserTarget sobre EffectiveUserAccessScope real).
process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

const TENANT = "org-1";

type Escopo = { readonly organizationWide?: boolean; readonly yards?: readonly string[]; readonly branches?: readonly string[] };

/** Leitor de alcance no formato oficial (`resolveUsersReach`), montado sobre um mapa de escopos do teste. */
function alcanceDe(escopos: Record<string, Escopo>): FieldLocationReachReader {
  const de = (userId: string): EffectiveUserAccessScope => {
    const escopo = escopos[userId.toLowerCase()];
    if (escopo === undefined) return resolveUserAccessScope([]);
    return resolveUserAccessScope([
      ...(escopo.organizationWide ? ([{ type: "ORGANIZATION", resourceId: null }] as const) : []),
      ...(escopo.branches ?? []).map((id) => ({ type: "BRANCH" as const, resourceId: id })),
      ...(escopo.yards ?? []).map((id) => ({ type: "YARD" as const, resourceId: id })),
    ]);
  };
  return async ({ actorUserId, userIds }) => {
    const todos = [...new Set([actorUserId, ...userIds].map((id) => id.toLowerCase()))];
    const alcances = new Map(todos.map((id) => [id, de(id)]));
    return {
      actorScope: alcances.get(actorUserId.toLowerCase()) ?? resolveUserAccessScope([]),
      scopeOf: (userId: string) => alcances.get(userId.toLowerCase()) ?? resolveUserAccessScope([]),
    };
  };
}

function montar(escopos: Record<string, Escopo>, consentidos: Iterable<string> = []) {
  const consentidosSet = new Set(consentidos);
  // O repositório em memória exige o leitor de consentimento para a escrita guardada
  // (recordMobileLocation → record com `requireTrackingConsent`), como no bsan317 em memória.
  const repository = new InMemoryFieldLocationRepository((_tenantId, userId) => (consentidosSet.has(userId) ? true : undefined));
  const profiles = {
    findByUserId: async (_tenantId: string, userId: string) => (consentidosSet.has(userId) ? { trackingConsent: true } : undefined),
  };
  const service = new FieldLocationService(repository, async () => profiles as never, {}, alcanceDe(escopos));
  return { service, repository };
}

const ator = (userId: string): FieldLocationActorContext => ({ tenantId: TENANT, userId, roles: [], permissions: [] });

const ponto = (repository: InMemoryFieldLocationRepository, operatorUserId: string, quando: string, extra: { source?: "mobile" | "traccar"; latitude?: number } = {}) =>
  repository.record({
    tenantId: TENANT,
    operatorUserId,
    source: extra.source ?? "mobile",
    latitude: extra.latitude ?? -23.5,
    longitude: -46.6,
    recordedAt: new Date(quando),
  });

// -----------------------------------------------------------------------------------------------------
// Item 1 — T-USR-51 (posição ao vivo): fora do alcance = sem posição, igual a quem nunca enviou. A mesma
// porta fecha o mapa da OS (work-order.service.ts, resolveAssignedOperatorLocation) e as rotas de geo
// (geo-routing.service.ts, loadRouteEndpointsForTenant), que chamam este método sem mudar.
// -----------------------------------------------------------------------------------------------------

test("T-USR-51: posição ao vivo de operador fora do alcance é ausente, como a de quem nunca enviou", async () => {
  const gestorY1 = randomUUID();
  const opB = randomUUID(); // pátio Y2, fora do alcance do gestor
  const opC = randomUUID(); // pátio Y1, nunca enviou posição
  const { service, repository } = montar(
    { [gestorY1]: { yards: ["y1"] }, [opB]: { yards: ["y2"] }, [opC]: { yards: ["y1"] } },
    [gestorY1, opB, opC],
  );
  await ponto(repository, opB, "2026-12-01T10:00:00Z");

  const foraDoAlcance = await service.latestLiveForOperator(ator(gestorY1), opB);
  const nuncaEnviou = await service.latestLiveForOperator(ator(gestorY1), opC);
  assert.equal(foraDoAlcance, undefined, "quem está fora do alcance não tem posição ao vivo");
  assert.equal(nuncaEnviou, undefined);
  assert.equal(foraDoAlcance, nuncaEnviou, "fora do alcance ≡ nunca enviou (mesma resposta)");
});

test("T-USR-51: nem a viatura (traccar, isenta de consentimento) de operador fora do alcance aparece", async () => {
  const gestorY1 = randomUUID();
  const opB = randomUUID();
  const { service, repository } = montar({ [gestorY1]: { yards: ["y1"] }, [opB]: { yards: ["y2"] } }, []);
  await ponto(repository, opB, "2026-12-01T10:00:00Z", { source: "traccar" });

  assert.equal(await service.latestLiveForOperator(ator(gestorY1), opB), undefined);
});

test("T-USR-51 controles: ator do mesmo pátio vê a posição; organização inteira vê a de todos", async () => {
  const gestorY1 = randomUUID();
  const opA = randomUUID();
  const opB = randomUUID();
  const amplo = randomUUID();
  const { service, repository } = montar(
    { [gestorY1]: { yards: ["y1"] }, [opA]: { yards: ["y1"] }, [opB]: { yards: ["y2"] }, [amplo]: { organizationWide: true } },
    [opA, opB],
  );
  const deA = await ponto(repository, opA, "2026-12-01T10:00:00Z");
  const deB = await ponto(repository, opB, "2026-12-01T11:00:00Z");

  const visivel = await service.latestLiveForOperator(ator(gestorY1), opA);
  assert.equal(visivel?.id, deA.id, "operador do mesmo pátio continua visível");
  const controlePositivo = await service.latestLiveForOperator(ator(amplo), opB);
  assert.equal(controlePositivo?.id, deB.id, "ator ORGANIZATION vê a posição de qualquer pátio");
});

test("item 4: a própria pessoa sempre vê a própria posição ao vivo, mesmo sem alcance gravado", async () => {
  const opSemEscopo = randomUUID();
  const { service, repository } = montar({}, [opSemEscopo]);
  const proprio = await ponto(repository, opSemEscopo, "2026-12-01T10:00:00Z");

  assert.equal((await service.latestLiveForOperator(ator(opSemEscopo), opSemEscopo))?.id, proprio.id);
});

test("erro na leitura do alcance sobe, nunca vira 'pode'", async () => {
  const gestorY1 = randomUUID();
  const opB = randomUUID();
  const repository = new InMemoryFieldLocationRepository();
  await ponto(repository, opB, "2026-12-01T10:00:00Z");
  const service = new FieldLocationService(
    repository,
    async () => ({ findByUserId: async () => ({ trackingConsent: true }) }) as never,
    {},
    async () => {
      throw new Error("falha de leitura do alcance");
    },
  );

  await assert.rejects(service.latestLiveForOperator(ator(gestorY1), opB), /falha de leitura do alcance/);
});

// -----------------------------------------------------------------------------------------------------
// Item 2 — T-USR-42 (últimas): o filtro por pessoas alcançáveis entra DENTRO da consulta, ANTES do
// limite; filtrar depois do limite esconderia gente do próprio pátio atrás de pontos mais recentes de
// quem está fora (o corte do `latest` é por pontos, não por pessoas).
// -----------------------------------------------------------------------------------------------------

test("T-USR-42: últimas trazem só os operadores que o ator alcança", async () => {
  const gestorY1 = randomUUID();
  const opA = randomUUID(); // Y1, alcançável
  const opB = randomUUID(); // Y2, fora do alcance, ponto MAIS RECENTE
  const opAB = randomUUID(); // Y1+Y2, cruza com o gestor
  const { service, repository } = montar(
    { [gestorY1]: { yards: ["y1"] }, [opA]: { yards: ["y1"] }, [opB]: { yards: ["y2"] }, [opAB]: { yards: ["y1", "y2"] } },
    [opA, opB, opAB],
  );
  await ponto(repository, opAB, "2026-12-01T09:00:00Z");
  await ponto(repository, opA, "2026-12-01T10:00:00Z");
  const deB = await ponto(repository, opB, "2026-12-01T11:00:00Z");

  const ultimas = await service.listLatest(ator(gestorY1), {});
  const operadores = ultimas.map((posicao) => posicao.operatorUserId).sort();
  assert.deepEqual(operadores, [opA, opAB].sort(), "quem está fora do alcance não aparece");
  assert.ok(!ultimas.some((posicao) => posicao.id === deB.id));

  const amplo = randomUUID();
  const { service: serviceAmplo, repository: repoAmplo } = montar(
    { [amplo]: { organizationWide: true }, [opA]: { yards: ["y1"] }, [opB]: { yards: ["y2"] } },
    [opA, opB],
  );
  await ponto(repoAmplo, opA, "2026-12-01T10:00:00Z");
  await ponto(repoAmplo, opB, "2026-12-01T11:00:00Z");
  assert.equal((await serviceAmplo.listLatest(ator(amplo), {})).length, 2, "ator ORGANIZATION vê todos (controle positivo)");
});

test("caso do limite: muita gente de fora mais recente não esconde a de dentro (filtro antes do limite)", async () => {
  const gestorY1 = randomUUID();
  const deDentro = randomUUID(); // Y1, ponto MAIS ANTIGO
  // Três operadores de fora (Y2), todos com ponto MAIS RECENTE que o de dentro: com limit=2 e filtro
  // DEPOIS do limite, o corte pegaria só os dois mais novos (de fora) e o de dentro sumiria da lista.
  const deFora = [randomUUID(), randomUUID(), randomUUID()];
  const { service, repository } = montar(
    {
      [gestorY1]: { yards: ["y1"] },
      [deDentro]: { yards: ["y1"] },
      ...Object.fromEntries(deFora.map((op) => [op, { yards: ["y2"] }])),
    },
    [deDentro, ...deFora],
  );
  const pontoDeDentro = await ponto(repository, deDentro, "2026-12-01T08:00:00Z");
  for (const [indice, quando] of ["2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z", "2026-12-01T11:00:00Z"].entries()) {
    await ponto(repository, deFora[indice]!, quando);
  }

  const ultimas = await service.listLatest(ator(gestorY1), { limit: 2 });
  assert.equal(ultimas.length, 1, "só há uma pessoa alcançável com ponto");
  assert.equal(ultimas[0]!.id, pontoDeDentro.id, "a pessoa do próprio pátio não some atrás das de fora");
});

test("item 4: operador sem alcance gravado vê só a própria posição nas últimas", async () => {
  const proprio = randomUUID();
  const outro = randomUUID();
  const { service, repository } = montar({ [outro]: { yards: ["y1"] } }, [proprio, outro]);
  const meuPonto = await ponto(repository, proprio, "2026-12-01T09:00:00Z");
  await ponto(repository, outro, "2026-12-01T10:00:00Z");

  const ultimas = await service.listLatest(ator(proprio), {});
  assert.equal(ultimas.length, 1);
  assert.equal(ultimas[0]!.id, meuPonto.id);
});

test("erro na leitura do alcance das últimas sobe, nunca vira lista sem filtro", async () => {
  const gestorY1 = randomUUID();
  const opB = randomUUID();
  const repository = new InMemoryFieldLocationRepository();
  await ponto(repository, opB, "2026-12-01T10:00:00Z");
  const service = new FieldLocationService(
    repository,
    async () => ({ findByUserId: async () => ({ trackingConsent: true }) }) as never,
    {},
    async () => {
      throw new Error("falha de leitura do alcance");
    },
  );

  await assert.rejects(service.listLatest(ator(gestorY1), {}), /falha de leitura do alcance/);
});

// -----------------------------------------------------------------------------------------------------
// Item 3 — T-USR-42 (histórico): pessoa de fora = A MESMA resposta do UUID aleatório nesta rota (lista
// vazia), sem ler a posição dela.
// -----------------------------------------------------------------------------------------------------

test("T-USR-42: histórico de pessoa fora do alcance = resposta do UUID aleatório, sem ler a posição", async () => {
  const gestorY1 = randomUUID();
  const opA = randomUUID();
  const opB = randomUUID();
  const { service, repository } = montar(
    { [gestorY1]: { yards: ["y1"] }, [opA]: { yards: ["y1"] }, [opB]: { yards: ["y2"] } },
    [opA, opB],
  );
  await ponto(repository, opA, "2026-12-01T10:00:00Z");
  await ponto(repository, opB, "2026-12-01T11:00:00Z");

  // Espia: a posição de quem está fora não pode ser sequer lida do repositório.
  let leituras = 0;
  const listHistoryOriginal = repository.listHistory.bind(repository);
  repository.listHistory = async (input) => {
    leituras += 1;
    return listHistoryOriginal(input);
  };

  const deB = await service.listHistory(ator(gestorY1), { operatorUserId: opB });
  const aleatorio = await service.listHistory(ator(gestorY1), { operatorUserId: randomUUID() });
  assert.deepEqual(deB, aleatorio, "fora do alcance ≡ UUID aleatório na mesma rota");
  assert.deepEqual(deB, []);
  assert.equal(leituras, 0, "nenhuma leitura de posição para pessoa fora do alcance");

  // Controles: mesmo pátio vê; a própria pessoa vê; ORGANIZATION vê.
  const deA = await service.listHistory(ator(gestorY1), { operatorUserId: opA });
  assert.equal(deA.length, 1, "operador do mesmo pátio continua visível");
  assert.equal(leituras, 1);
  const proprioB = await service.listHistory(ator(opB), { operatorUserId: opB });
  assert.equal(proprioB.length, 1, "a própria pessoa sempre vê a dela");
});

test("item 4: envio de posição não muda — titular consentido grava mesmo com alcance restrito", async () => {
  const op = randomUUID();
  const { service, repository } = montar({ [op]: { yards: ["y2"] } }, [op]);

  const gravado = await service.recordMobileLocation(ator(op), { latitude: -23.5, longitude: -46.6 });
  assert.equal(gravado.operatorUserId, op);
  assert.equal(gravado.source, "mobile");
  assert.equal((await repository.listHistory({ tenantId: TENANT, operatorUserId: op })).length, 1);
});

test("T-USR-42: organização inteira lê o histórico de qualquer pátio", async () => {
  const amplo = randomUUID();
  const opB = randomUUID();
  const { service, repository } = montar({ [amplo]: { organizationWide: true }, [opB]: { yards: ["y2"] } }, [opB]);
  await ponto(repository, opB, "2026-12-01T11:00:00Z", { source: "mobile" });

  const deB = await service.listHistory(ator(amplo), { operatorUserId: opB });
  assert.equal(deB.length, 1, "controle positivo: ORGANIZATION vê o histórico de B");
  assert.equal(deB[0]!.source, "mobile");
});

test("T-USR-42: validações da rota de histórico não mudam para pessoa fora do alcance", async () => {
  const gestorY1 = randomUUID();
  const opB = randomUUID();
  const { service, repository } = montar({ [gestorY1]: { yards: ["y1"] }, [opB]: { yards: ["y2"] } }, []);
  await ponto(repository, opB, "2026-12-01T11:00:00Z");

  // Id vazio: o mesmo 400 de antes, para qualquer alvo.
  await assert.rejects(
    service.listHistory(ator(gestorY1), { operatorUserId: "  " }),
    (erro: { statusCode?: number; reason?: string }) => erro.statusCode === 400 && erro.reason === "operator_required",
  );
  // Limite inválido: o mesmo 400 do UUID aleatório, também para alvo fora do alcance.
  const foraComLimiteRuim = await service
    .listHistory(ator(gestorY1), { operatorUserId: opB, limit: 9999 })
    .then(() => undefined)
    .catch((erro: { statusCode?: number; reason?: string }) => `${erro.statusCode}:${erro.reason}`);
  const aleatorioComLimiteRuim = await service
    .listHistory(ator(gestorY1), { operatorUserId: randomUUID(), limit: 9999 })
    .then(() => undefined)
    .catch((erro: { statusCode?: number; reason?: string }) => `${erro.statusCode}:${erro.reason}`);
  assert.equal(foraComLimiteRuim, "400:invalid_limit");
  assert.deepEqual(foraComLimiteRuim, aleatorioComLimiteRuim);
});

test("erro na leitura do alcance do histórico sobe, nunca vira lista vazia", async () => {
  const gestorY1 = randomUUID();
  const opB = randomUUID();
  const repository = new InMemoryFieldLocationRepository();
  await ponto(repository, opB, "2026-12-01T10:00:00Z");
  const service = new FieldLocationService(
    repository,
    async () => ({ findByUserId: async () => ({ trackingConsent: true }) }) as never,
    {},
    async () => {
      throw new Error("falha de leitura do alcance");
    },
  );

  await assert.rejects(service.listHistory(ator(gestorY1), { operatorUserId: opB }), /falha de leitura do alcance/);
});
