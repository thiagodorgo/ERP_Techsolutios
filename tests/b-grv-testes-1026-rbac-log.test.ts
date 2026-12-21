// B-GRV-TESTES-1026 (fatia F3) — CA-05: quando a montagem do contexto de autorização falha, o 500
// AUTHORIZATION_CONTEXT_ERROR precisa registrar o erro no log do pedido, com mensagem fixa e SOMENTE
// as chaves { err, method, path } (path sem query), sem alterar status, código nem mensagem da
// resposta. Sem banco: o resolvedor injetado lança e o log é um espião no request falso — o logger
// real não entra (LOG_LEVEL=silent o esconderia; a fábrica saneia `err`, premissa do plano).
import assert from "node:assert/strict";
import test from "node:test";
import type { NextFunction, Request, Response } from "express";

import { createPersistentRbacContextMiddleware } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";

test("T-A3-01 erro ao montar as permissões vira 500 com registro no log", async () => {
  const resolverError = new Error("resolver exploded");
  const logCalls: Array<{ context: Record<string, unknown>; message: unknown }> = [];
  let nextCalls = 0;
  let responseStatus = 0;
  let responseBody: unknown;

  const request = {
    actor: {
      tenantId: "11111111-1111-4111-8111-111111111111",
      userId: "22222222-2222-4222-8222-222222222222",
    },
    method: "POST",
    originalUrl: "/api/v1/operations/dispatches?source=map",
    url: "/api/v1/operations/dispatches?source=map",
    log: {
      error(context: Record<string, unknown>, message: unknown) {
        logCalls.push({ context, message });
      },
    },
  } as unknown as Request;

  const response = {
    status(status: number) {
      responseStatus = status;
      return this;
    },
    json(body: unknown) {
      responseBody = body;
      return this;
    },
  } as unknown as Response;

  const next = (() => {
    nextCalls += 1;
  }) as unknown as NextFunction;

  const middleware = createPersistentRbacContextMiddleware({
    resolveAuthorization: async () => {
      throw resolverError;
    },
  });

  await middleware(request, response, next);

  // A resposta não muda (byte a byte): 500 com o código e a mensagem fixos de hoje.
  assert.equal(nextCalls, 0);
  assert.equal(responseStatus, 500);
  assert.deepEqual(responseBody, {
    error: {
      code: "AUTHORIZATION_CONTEXT_ERROR",
      message: "Unable to resolve authorization context.",
    },
  });

  // O registro no log: uma chamada, mensagem fixa, contexto EXATAMENTE { err, method, path } —
  // path sem a query; nenhuma outra chave (nada de tenantId, userId, e-mail, token ou corpo).
  assert.equal(logCalls.length, 1);
  assert.equal(logCalls[0].message, "authorization context resolution failed");
  assert.deepEqual(logCalls[0].context, {
    err: resolverError,
    method: "POST",
    path: "/api/v1/operations/dispatches",
  });
  assert.deepEqual(Object.keys(logCalls[0].context).sort(), ["err", "method", "path"]);
});
