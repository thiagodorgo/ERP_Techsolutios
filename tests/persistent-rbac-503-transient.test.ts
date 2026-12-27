// B-500-SERVIDOR-CHEIO — a falha TRANSITÓRIA do banco ao montar o contexto de autorização vira 503
// "tente de novo" (com Retry-After), e nunca segue para a rota (fail-closed). O erro determinístico
// continua 500, byte a byte. Sem banco: o resolvedor é injetado e o request/response são espiões.
import assert from "node:assert/strict";
import test from "node:test";
import type { NextFunction, Request, Response } from "express";

import { createPersistentRbacContextMiddleware } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { databaseErrorCodes, isTransientDbError } from "../src/database/transient-db-error.js";

type Harness = {
  status: number;
  body: unknown;
  headers: Record<string, unknown>;
  nextCalls: number;
};

function runMiddleware(resolverError: unknown): Promise<Harness> {
  const harness: Harness = { status: 0, body: undefined, headers: {}, nextCalls: 0 };

  const request = {
    actor: {
      tenantId: "11111111-1111-4111-8111-111111111111",
      userId: "22222222-2222-4222-8222-222222222222",
    },
    method: "POST",
    originalUrl: "/api/v1/operations/dispatches?source=map",
    url: "/api/v1/operations/dispatches?source=map",
    log: {
      error() {
        /* espião vazio: o registro do log é coberto por b-grv-testes-1026-rbac-log.test.ts */
      },
    },
  } as unknown as Request;

  const response = {
    setHeader(name: string, value: unknown) {
      harness.headers[name] = value;
      return this;
    },
    status(status: number) {
      harness.status = status;
      return this;
    },
    json(body: unknown) {
      harness.body = body;
      return this;
    },
  } as unknown as Response;

  const next = (() => {
    harness.nextCalls += 1;
  }) as unknown as NextFunction;

  const middleware = createPersistentRbacContextMiddleware({
    resolveAuthorization: async () => {
      throw resolverError;
    },
  });

  return middleware(request, response, next).then(() => harness);
}

test("T-500-01 falha transitória P2028 vira 503 com Retry-After e texto de tentar de novo", async () => {
  const h = await runMiddleware({ code: "P2028", message: "Unable to start a transaction in the given time." });

  assert.equal(h.nextCalls, 0);
  assert.equal(h.status, 503);
  assert.equal(h.headers["Retry-After"], "2");
  assert.deepEqual(h.body, {
    error: {
      code: "SERVICE_UNAVAILABLE",
      reason: "authorization_context_busy",
      message: "O sistema está ocupado. Tente de novo em instantes.",
    },
  });
});

test("T-500-02 todos os códigos transitórios da lista fechada caem no 503 sem chamar next", async () => {
  const codes = ["P2028", "P2034", "P2024", "40P01", "40001", "55P03", "53300"];

  for (const code of codes) {
    const h = await runMiddleware({ code, message: "db transient" });
    assert.equal(h.status, 503, `código ${code} deveria virar 503`);
    assert.equal(h.nextCalls, 0, `código ${code} não pode chamar next`);
  }
});

test("T-500-03 erro determinístico continua 500 (byte a byte) e não segue para a rota", async () => {
  const h = await runMiddleware(new Error("resolver exploded"));

  assert.equal(h.nextCalls, 0);
  assert.equal(h.status, 500);
  assert.deepEqual(h.body, {
    error: {
      code: "AUTHORIZATION_CONTEXT_ERROR",
      message: "Unable to resolve authorization context.",
    },
  });
});

test("T-500-04 o helper isTransientDbError lê os códigos nas formas do driver adapter", () => {
  assert.equal(isTransientDbError({ code: "P2028" }), true);
  assert.equal(isTransientDbError({ meta: { code: "P2024" } }), true);
  assert.equal(isTransientDbError({ meta: { driverAdapterError: { cause: { originalCode: "40P01" } } } }), true);
  assert.equal(isTransientDbError({ cause: { originalCode: "55P03" } }), true);
  assert.equal(isTransientDbError({ code: "P2002" }), false);
  assert.equal(isTransientDbError(new Error("resolver exploded")), false);

  assert.deepEqual(databaseErrorCodes({ code: "P2028", cause: { code: "40001" } }), ["P2028", "40001"]);
});

test("T-500-05 o middleware reconhece o código transitório na forma meta.driverAdapterError.cause.code", async () => {
  const h = await runMiddleware({ meta: { driverAdapterError: { cause: { code: "40P01" } } } });

  assert.equal(h.nextCalls, 0);
  assert.equal(h.status, 503);
  assert.equal(h.headers["Retry-After"], "2");
  assert.deepEqual(h.body, {
    error: {
      code: "SERVICE_UNAVAILABLE",
      reason: "authorization_context_busy",
      message: "O sistema está ocupado. Tente de novo em instantes.",
    },
  });
});

test("T-500-06 violação de unicidade P2002 é determinística: 500 sem Retry-After", async () => {
  const h = await runMiddleware({ code: "P2002", message: "Unique constraint failed on the fields: (id)" });

  assert.equal(h.nextCalls, 0);
  assert.equal(h.status, 500);
  assert.equal(h.headers["Retry-After"], undefined);
  assert.deepEqual(h.body, {
    error: {
      code: "AUTHORIZATION_CONTEXT_ERROR",
      message: "Unable to resolve authorization context.",
    },
  });
});

// P-VOTOS-2512-41 (n5erro500d-2512, medição local 26/12) — servidor CHEIO de verdade: com o Postgres no
// limite de conexões, a criação de conexão nova é recusada com SQLSTATE 53300 (pg: "sorry, too many
// clients already"). É contenção que o tempo resolve (o servidor está vivo e atendendo quem já conectou),
// NÃO "banco caído" (ECONNREFUSED/P1001 seguem 500, decisão do dono de 13/11). Sem este código na lista
// fechada, a recusa virava 500 AUTHORIZATION_CONTEXT_ERROR — o sintoma intermitente sob carga do voto.
test("T-500-07 criação de conexão recusada com 53300 (servidor cheio) vira 503, não 500", async () => {
  const h = await runMiddleware({ code: "53300", severity: "FATAL", message: "sorry, too many clients already" });

  assert.equal(h.nextCalls, 0);
  assert.equal(h.status, 503);
  assert.equal(h.headers["Retry-After"], "2");
  assert.deepEqual(h.body, {
    error: {
      code: "SERVICE_UNAVAILABLE",
      reason: "authorization_context_busy",
      message: "O sistema está ocupado. Tente de novo em instantes.",
    },
  });

  // A mesma recusa enrolada pelo driver adapter (forma meta.driverAdapterError.cause.code, como o T-500-05).
  const aninhado = await runMiddleware({ meta: { driverAdapterError: { cause: { code: "53300", originalCode: "53300" } } } });
  assert.equal(aninhado.nextCalls, 0);
  assert.equal(aninhado.status, 503);
});
