import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAccessTokenScope } from "../src/modules/auth/services/access-token-scope.js";

test("sessão com dados pessoais vencidos recebe escopo restrito e nenhum papel", () => {
  const resolve = resolveAccessTokenScope as unknown as (password: boolean, roles: string[], personalRestricted: boolean) => { scope?: string; roles: readonly string[]; restricted: boolean };
  assert.deepEqual(resolve(false, ["tenant_admin"], true), {
    scope: "personal_data_restricted", roles: [], restricted: true,
  });
});

test("senha provisória mantém prioridade sobre o escopo pessoal", () => {
  const resolve = resolveAccessTokenScope as unknown as (password: boolean, roles: string[], personalRestricted: boolean) => { scope?: string; roles: readonly string[]; restricted: boolean };
  assert.deepEqual(resolve(true, ["tenant_admin"], true), {
    scope: "password_change", roles: [], restricted: true,
  });
});

test("token de dados pessoais restritos preserva seu escopo na verificação", async () => {
  const { signAccessToken, verifyAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const token = await signAccessToken({ user_id: "user", tenant_id: "tenant", email: "person@example.invalid", roles: [], scope: "personal_data_restricted" } as unknown as Parameters<typeof signAccessToken>[0]);
  assert.equal((await verifyAccessToken(token)).scope, "personal_data_restricted");
});

 test('sessão sem prazo vencido conserva os papéis', () => {
  assert.deepEqual(resolveAccessTokenScope(false, ['tenant_admin'], false), { roles: ['tenant_admin'], restricted: false });
});

 test('o portão restrito permite apenas PATCH de dados pessoais', async () => {
  const { permitsPersonalDataCompletion } = await import('../src/modules/auth/middleware/authenticated-actor.middleware.js');
  assert.equal(permitsPersonalDataCompletion('PATCH', '/users/me/personal-data'), true);
  assert.equal(permitsPersonalDataCompletion('GET', '/users/me/personal-data'), false);
  assert.equal(permitsPersonalDataCompletion('PATCH', '/users/me/personal-data/extra'), false);
});

test('middleware permite apenas a complementação para sessão restrita', async () => {
  const express = (await import('express')).default;
  const { attachAuthenticatedActor } = await import('../src/modules/auth/middleware/authenticated-actor.middleware.js');
  const { signAccessToken } = await import('../src/modules/auth/services/jwt.service.js');
  const { sessionLiveness } = await import('../src/modules/auth/services/session-liveness.service.js');
  const original = sessionLiveness.check;
  sessionLiveness.check = async () => 'alive';
  const app = express();
  app.use('/api/v1', attachAuthenticatedActor(), (_req, res) => res.sendStatus(204));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('endereço ausente');
    const token = await signAccessToken({ user_id: 'user', tenant_id: 'tenant', email: 'person@example.invalid', roles: [], scope: 'personal_data_restricted' });
    const base = `http://127.0.0.1:${address.port}/api/v1`;
    const headers = { authorization: `Bearer ${token}` };
    assert.equal((await fetch(`${base}/users/me/personal-data`, { method: 'PATCH', headers })).status, 204);
    assert.equal((await fetch(`${base}/users/me/personal-data`, { method: 'GET', headers })).status, 403);
    assert.equal((await fetch(`${base}/users/me/personal-data/extra`, { method: 'PATCH', headers })).status, 403);
  } finally {
    sessionLiveness.check = original;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('sessão restrita não atravessa portão fora do prefixo da API', async () => {
  const express = (await import('express')).default;
  const { attachAuthenticatedActor } = await import('../src/modules/auth/middleware/authenticated-actor.middleware.js');
  const { signAccessToken } = await import('../src/modules/auth/services/jwt.service.js');
  const { sessionLiveness } = await import('../src/modules/auth/services/session-liveness.service.js');
  const original = sessionLiveness.check;
  sessionLiveness.check = async () => 'alive';
  const app = express();
  app.use(attachAuthenticatedActor(), (_req, res) => res.sendStatus(204));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('endereço ausente');
    const token = await signAccessToken({ user_id: 'user', tenant_id: 'tenant', email: 'person@example.invalid', roles: [], scope: 'personal_data_restricted' });
    const response = await fetch(`http://127.0.0.1:${address.port}/users/me/personal-data`, { method: 'PATCH', headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 403);
  } finally {
    sessionLiveness.check = original;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
