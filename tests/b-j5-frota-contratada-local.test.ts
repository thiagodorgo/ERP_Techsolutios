import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { resolveUserAccessScope, type EffectiveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryFieldLocationRepository } from "../src/modules/field-location/field-location.repository.js";
import {
  FieldLocationService,
  type FieldLocationReachReader,
  type TrackingAvailabilityReader,
} from "../src/modules/field-location/field-location.service.js";
import type { FieldLocationActorContext } from "../src/modules/field-location/field-location.types.js";

// B-J5 (D-DONO-2212-CARRO-NO-MAPA-SO-COM-RASTREAMENTO) — sem o módulo Frota ligado E rastreamento
// contratado, o ponto do rastreador (viara `traccar`) NÃO aparece no Mapa Operacional e NÃO esconde o
// ponto do aplicativo. O gate é o mesmo `canShowTracking` do portal da autoridade, injetado aqui em
// memória para provar as duas direções (com e sem contrato). Resposta não revela por que o carro falta:
// o filtro é silencioso, a lista apenas omite as viaturas.
process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

const TENANT = "org-1";

type Escopo = { readonly organizationWide?: boolean };

/** Leitor de alcance no formato oficial; todos os operadores em tela são visíveis ao gestor (organização). */
function alcanceOrganizacao(): FieldLocationReachReader {
  return async ({ actorUserId, userIds }) => {
    const todos = [...new Set([actorUserId, ...userIds])];
    const amplo = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
    const alcances = new Map<string, EffectiveUserAccessScope>(todos.map((id) => [id, amplo]));
    return { actorScope: amplo, scopeOf: (userId: string) => alcances.get(userId) ?? amplo };
  };
}

function montar(
  consentidos: Iterable<string>,
  canShowTracking: TrackingAvailabilityReader,
) {
  const consentidosSet = new Set(consentidos);
  const repository = new InMemoryFieldLocationRepository((_tenantId, userId) => (consentidosSet.has(userId) ? true : undefined));
  const profiles = {
    findByUserId: async (_tenantId: string, userId: string) => (consentidosSet.has(userId) ? { trackingConsent: true } : undefined),
  };
  const service = new FieldLocationService(
    repository,
    async () => profiles as never,
    {},
    alcanceOrganizacao(),
    canShowTracking,
  );
  return { service, repository };
}

const ator = (userId: string): FieldLocationActorContext => ({ tenantId: TENANT, userId, roles: [], permissions: [] });

const ponto = (
  repository: InMemoryFieldLocationRepository,
  operatorUserId: string,
  quando: string,
  source: "mobile" | "traccar",
  latitude = -23.55,
) =>
  repository.record({
    tenantId: TENANT,
    operatorUserId,
    source,
    latitude,
    longitude: -46.63,
    recordedAt: new Date(quando),
  });

test("sem rastreamento: o ponto do rastreador não aparece e não esconde o ponto do app (listLatest)", async () => {
  const gestor = randomUUID();
  const opA = randomUUID(); // consente; app mais antigo + rastreador mais novo
  const { service, repository } = montar([gestor, opA], () => Promise.resolve(false));
  const app = await ponto(repository, opA, "2026-12-01T10:00:00Z", "mobile", -23.5);
  await ponto(repository, opA, "2026-12-01T11:00:00Z", "traccar", -23.9); // mais novo que o app

  const ultimas = await service.listLatest(ator(gestor), {});
  const dele = ultimas.filter((item) => item.operatorUserId === opA);
  assert.equal(dele.length, 1, "o técnico consente e aparece pelo app");
  assert.equal(dele[0]!.id, app.id, "o ponto devolvido é o do APP, não o do rastreador (que é mais novo)");
  assert.equal(dele[0]!.source, "mobile");
});

test("sem rastreamento: a viatura de quem não consente não aparece", async () => {
  const gestor = randomUUID();
  const opB = randomUUID(); // NÃO consente; só viatura
  const { service, repository } = montar([gestor], () => Promise.resolve(false));
  await ponto(repository, opB, "2026-12-01T12:00:00Z", "traccar");

  const ultimas = await service.listLatest(ator(gestor), {});
  assert.deepEqual(
    ultimas.filter((item) => item.operatorUserId === opB),
    [],
    "sem consentimento e sem rastreamento contratado, a viatura não aparece",
  );
});

test("com rastreamento (controle): a viatura continua isenta de consentimento (listLatest)", async () => {
  const gestor = randomUUID();
  const opB = randomUUID(); // NÃO consente; só viatura
  const { service, repository } = montar([gestor], () => Promise.resolve(true));
  const viatura = await ponto(repository, opB, "2026-12-01T12:00:00Z", "traccar");

  const ultimas = await service.listLatest(ator(gestor), {});
  const dele = ultimas.filter((item) => item.operatorUserId === opB);
  assert.equal(dele.length, 1, "com Frota + rastreamento a viatura aparece");
  assert.deepEqual([dele[0]!.id, dele[0]!.source], [viatura.id, "traccar"]);
});

test("sem rastreamento: posição ao vivo devolve o app (consentido), não o rastreador mais novo", async () => {
  const gestor = randomUUID();
  const opA = randomUUID();
  const { service, repository } = montar([gestor, opA], () => Promise.resolve(false));
  const app = await ponto(repository, opA, "2026-12-01T10:00:00Z", "mobile", -23.5);
  await ponto(repository, opA, "2026-12-01T11:00:00Z", "traccar", -23.9);

  const viva = await service.latestLiveForOperator(ator(gestor), opA);
  assert.equal(viva?.id, app.id);
  assert.equal(viva?.source, "mobile");
});

test("sem rastreamento: posição ao vivo de quem só tem viatura é ausente", async () => {
  const gestor = randomUUID();
  const opB = randomUUID(); // NÃO consente; só viatura
  const { service, repository } = montar([gestor], () => Promise.resolve(false));
  await ponto(repository, opB, "2026-12-01T12:00:00Z", "traccar");

  assert.equal(await service.latestLiveForOperator(ator(gestor), opB), undefined);
});

test("falha na leitura do gate fecha (falha fechada): a viatura some, sem estourar", async () => {
  const gestor = randomUUID();
  const opB = randomUUID();
  const { service, repository } = montar([gestor], async () => {
    throw new Error("gate indisponível");
  });
  await ponto(repository, opB, "2026-12-01T12:00:00Z", "traccar");

  const ultimas = await service.listLatest(ator(gestor), {});
  assert.deepEqual(
    ultimas.filter((item) => item.operatorUserId === opB),
    [],
    "erro no gate = sem rastreamento (falha fechada), nunca vira viatura visível",
  );
});