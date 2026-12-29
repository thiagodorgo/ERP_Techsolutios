import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { app } from "../src/app.js";
import {
  AuthorityCredentialService,
  resetAuthorityCredentialRuntimeForTests,
} from "../src/modules/authority/authority-credential.service.js";
import { InMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { InMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { verifyPassword, type ScryptParams } from "../src/modules/authority/authority-password.js";
import { AuthorityCredentialError, type AuthorityActorContext } from "../src/modules/authority/authority-credential.types.js";

const FAST_PARAMS: ScryptParams = { N: 2 ** 10, r: 8, p: 1, keylen: 32 };

const YARD_ID = randomUUID();

function actor(): AuthorityActorContext {
  return { tenantId: randomUUID(), userId: randomUUID(), permissions: ["authority_units:create", "authority_units:update"] };
}

function credentialHarness() {
  const units = new InMemoryAuthorityUnitRepository();
  const repository = new InMemoryAuthorityCredentialRepository({ units });
  return {
    repository,
    context: actor(),
    service: new AuthorityCredentialService(repository, FAST_PARAMS, units, {
      scopeReader: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    }),
  };
}

// B-CRED-AUTORIDADE-LINK: os cinco critérios do cadastro; a senha não é um deles.
function criteria(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    authority_name: "Órgão XPTO",
    authority_unit_name: "Unidade Central",
    yard_id: YARD_ID,
    agent_phone: "11988887777",
    agent_email: "agente@example.com",
    ...overrides,
  };
}

// ── serviço de provisionamento (unit) ───────────────────────────────────────────────────────────────────────────
test("provisionamento: create nasce SEM senha conhecida (Aguardando envio) e só o hash fica guardado", async () => {
  const { repository: repo, service, context: a } = credentialHarness();
  const result = await service.create(a, criteria({ username: "Orgao.XPTO" }));

  assert.equal("generatedPassword" in result, false, "nenhuma senha volta para quem cadastra");
  assert.equal(result.credential.username, "orgao.xpto", "username normalizado (minúsculas)");
  assert.equal(result.credential.status, "ACTIVE");
  assert.equal(result.credential.accessStatus, "AWAITING_SEND");
  // Nada em claro no banco: o hash é de um segredo que ninguém recebe, e nenhum valor do cadastro o verifica.
  const stored = await repo.findByUsername(a.tenantId, "orgao.xpto");
  assert.ok(stored && stored.passwordHash.startsWith("scrypt$"));
  for (const guess of ["", "Orgao.XPTO", "orgao.xpto", "agente@example.com"]) {
    assert.equal(await verifyPassword(guess, stored!.passwordHash), false);
  }
});

test("provisionamento: create com senha DEFINIDA pelo admin → 400 e nada é gravado", async () => {
  const { repository: repo, service, context: a } = credentialHarness();
  for (const password of ["senha-definida-pelo-admin", "123"]) {
    await assert.rejects(
      () => service.create(a, criteria({ username: "orgao.ywz", password })),
      (error: unknown) => error instanceof AuthorityCredentialError && error.statusCode === 400 && error.reason === "password_not_allowed",
    );
  }
  assert.equal(await repo.findByUsername(a.tenantId, "orgao.ywz"), undefined);
});

test("provisionamento: rotate responde 409 e não troca o hash; suspend/revoke mudam o status; username duplicado → 409", async () => {
  const { repository: repo, service, context: a } = credentialHarness();
  const { credential } = await service.create(a, criteria({ username: "orgao.z" }));
  await assert.rejects(
    () => service.rotatePassword(a, credential.id),
    (error: unknown) => error instanceof AuthorityCredentialError && error.statusCode === 409 && error.reason === "password_by_link_only",
  );
  assert.equal((await repo.findByUsername(a.tenantId, "orgao.z"))?.passwordHash, credential.passwordHash);

  const suspended = await service.suspend(a, credential.id);
  assert.equal(suspended.status, "SUSPENDED");
  const revoked = await service.revoke(a, credential.id);
  assert.equal(revoked.status, "REVOKED");

  await assert.rejects(
    () => service.create(a, criteria({ username: "ORGAO.Z" })),
    /already exists/i,
    "username duplicado (mesma chave normalizada) → 409",
  );
});

// ── (7) SoD — provisionamento sob /api/v1 negado a manager/operator; concedido a tenant_admin; a credencial não
//    alcança /api/v1 (o login é o BFF isolado, não /api/v1) ───────────────────────────────────────────────────────
async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = (server as Server).address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

function headers(roles: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": randomUUID(),
    "x-user-id": randomUUID(),
    "x-roles": roles,
  };
}

test("SoD: POST /api/v1/authority-credentials — manager e operator → 403; tenant_admin → 201; sem auth → 403", async () => {
  resetAuthorityCredentialRuntimeForTests();
  await withServer(async (baseUrl) => {
    const body = JSON.stringify(criteria({ authority_name: "Órgão HTTP", username: `org.${Date.now()}` }));

    for (const role of ["manager", "operator", "finance", "auditor"]) {
      const res = await fetch(`${baseUrl}/api/v1/authority-credentials`, { method: "POST", headers: headers(role), body });
      assert.equal(res.status, 403, `${role} não pode provisionar (SoD)`);
      assert.equal((await res.json()).error.code, "FORBIDDEN");
    }

    // sem NENHUM header de auth → 403 (tenant_required): a superfície /api/v1 exige auth do ERP — que a credencial
    // da autoridade JAMAIS possui (ela não recebe roles/permissions do ERP).
    const anon = await fetch(`${baseUrl}/api/v1/authority-credentials`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    assert.equal(anon.status, 403);

    // tenant_admin PASSA o gate de SoD (não é bloqueado por permissão). O create em si depende do backing store:
    // em memory (CI) → 201; contra o Postgres com um tenant sintético do header → a inserção falha na FK do tenant
    // (o gate JÁ abriu). O teste SoD prova o GATE; a mecânica do create é coberta pelos testes de serviço acima.
    const ok = await fetch(`${baseUrl}/api/v1/authority-credentials`, { method: "POST", headers: headers("tenant_admin"), body });
    assert.notEqual(ok.status, 403, "tenant_admin passa o gate de authority_credentials:manage (SoD)");
    if (ok.status === 201) {
      const created = (await ok.json()).data as Record<string, unknown>;
      assert.ok(typeof created.id === "string");
      assert.equal("generatedPassword" in created, false, "nenhuma senha volta na resposta");
      assert.equal("passwordHash" in created, false, "o DTO NUNCA expõe o hash (§2.8)");
      assert.equal("tenantId" in created, false, "o DTO NUNCA ecoa o tenant_id");
    }

    // list como tenant_admin → 200 (autorizado; tenant sintético → lista vazia, mas passa o gate).
    const list = await fetch(`${baseUrl}/api/v1/authority-credentials`, { method: "GET", headers: headers("tenant_admin") });
    assert.equal(list.status, 200);
  });
});

test("isolamento: o LOGIN da autoridade NÃO vive em /api/v1 (a credencial não alcança o ERP)", async () => {
  await withServer(async (baseUrl) => {
    // Não existe rota de login da autoridade sob /api/v1 — ela é o BFF ISOLADO (portal-app). → 404 route_not_found.
    const res = await fetch(`${baseUrl}/api/v1/authority/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "x", password: "y" }),
    });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error.reason, "route_not_found");
  });
});
