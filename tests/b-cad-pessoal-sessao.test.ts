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

test('login com prazo pessoal vencido assina sessão restrita', async () => {
  const express = (await import('express')).default;
  const { createAuthRouter } = await import('../src/modules/auth/routes/auth.routes.js');
  const { verifyAccessToken } = await import('../src/modules/auth/services/jwt.service.js');
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const login = { authenticateLocalCredential: async () => ({ ok: true, user: { id: 'user', tenant_id: tenantId, name: 'Pessoa', email: 'pessoa@example.invalid' }, tenant: { id: tenantId, name: 'Org' }, roles: [{ id: 'r', key: 'tenant_admin', name: 'Admin' }], mustChangePassword: false }) };
  const sessions = { createSession: async () => ({ sessionId: '22222222-2222-4222-8222-222222222222', refreshToken: 'refresh', refreshTokenExpiresAt: new Date('2030-01-01T00:00:00Z'), refreshTokenExpiresIn: 3600, personalData: { falta: ['cpf'], prazoEm: '2026-12-01T00:00:00.000Z', bloqueado: true } }) };
  const app = express();
  app.use(express.json(), createAuthRouter({ getLoginService: async () => login as never, getSessionService: async () => sessions as never }));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('endereço ausente');
    const response = await fetch(`http://127.0.0.1:${address.port}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId, email: 'pessoa@example.invalid', password: 'senha' }) });
    assert.equal(response.status, 200);
    const data = (await response.json()).data;
    assert.equal((await verifyAccessToken(data.accessToken)).scope, 'personal_data_restricted');
    assert.equal(data.personalData.bloqueado, true);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('token integral emitido antes do vencimento é barrado depois do prazo', async () => {
  const express = (await import('express')).default;
  const { attachAuthenticatedActor } = await import('../src/modules/auth/middleware/authenticated-actor.middleware.js');
  const { personalDataAccess } = await import('../src/modules/auth/services/personal-data-access.service.js');
  const { signAccessToken } = await import('../src/modules/auth/services/jwt.service.js');
  const { sessionLiveness } = await import('../src/modules/auth/services/session-liveness.service.js');
  const original = sessionLiveness.check;
  const oldCheck = personalDataAccess.check;
  sessionLiveness.check = async () => 'alive';
  personalDataAccess.check = async () => true;
  const app = express(); app.use('/api/v1', attachAuthenticatedActor(), (_req, res) => res.sendStatus(204));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('endereço ausente');
    const token = await signAccessToken({ user_id: 'user', tenant_id: 'tenant', email: 'person@example.invalid', roles: ['tenant_admin'] });
    const headers = { authorization: `Bearer ${token}` };
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/v1/users`, { headers })).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/v1/users/me/personal-data`, { method: 'PATCH', headers })).status, 204);
  } finally { personalDataAccess.check = oldCheck; sessionLiveness.check = original; await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('GET me devolve prazo e campos pessoais faltantes', async () => {
  const express = (await import('express')).default;
  const { createMeRouter } = await import('../src/modules/auth/routes/me.routes.js');
  const service = { getUserForTenant: async () => ({ id: 'u', name: 'Pessoa', email: 'p@example.invalid', status: 'active' }), getTenantForActor: async () => ({ id: 't', name: 'Org', status: 'active' }) };
  const personal = { falta: ['cpf'], prazoEm: '2026-12-03T00:00:00.000Z', bloqueado: false };
  const app = express();
  app.use((req, _res, next) => { req.actor = { userId: 'u', tenantId: 't', email: 'p@example.invalid', roles: [], authType: 'jwt' }; next(); }, createMeRouter(service as never, undefined, undefined, async () => personal));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('endereço ausente');
    const response = await fetch(`http://127.0.0.1:${address.port}/me`);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data.personalData, personal);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

test('sem conseguir conferir o prazo, o portão falha fechado: 503 e a rota não roda', async () => {
  const express = (await import('express')).default;
  const { attachAuthenticatedActor } = await import('../src/modules/auth/middleware/authenticated-actor.middleware.js');
  const { personalDataAccess } = await import('../src/modules/auth/services/personal-data-access.service.js');
  const { signAccessToken } = await import('../src/modules/auth/services/jwt.service.js');
  const { sessionLiveness } = await import('../src/modules/auth/services/session-liveness.service.js');
  const original = sessionLiveness.check;
  const oldCheck = personalDataAccess.check;
  sessionLiveness.check = async () => 'alive';
  personalDataAccess.check = async () => { throw new Error('leitura indisponível'); };
  let atendidas = 0;
  const app = express(); app.use('/api/v1', attachAuthenticatedActor(), (_req, res) => { atendidas += 1; res.sendStatus(204); });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('endereço ausente');
    const token = await signAccessToken({ user_id: 'user', tenant_id: 'tenant', email: 'person@example.invalid', roles: ['tenant_admin'] });
    for (const [method, path] of [['GET', '/users'], ['POST', '/users'], ['PATCH', '/users/me/personal-data']]) {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.status, 503, `${method} ${path}`);
      assert.equal((await response.json()).error.reason, 'session_check_unavailable');
    }
    assert.equal(atendidas, 0);
  } finally { personalDataAccess.check = oldCheck; sessionLiveness.check = original; await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
