import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { app } from "../src/app.js";
import { resetAuthorityCredentialRuntimeForTests } from "../src/modules/authority/authority-credential.service.js";
import { toAuthorityLoginResponse } from "../src/modules/authority/authority-portal.dto.js";
import { resetAuthorityUnitRuntimeForTests } from "../src/modules/authority/authority-unit.service.js";

// B-LEG-M09-02 — superfície do CONSOLE da credencial (T-016/S-03 e T-017b): campos do agente + unidade +
// rótulo no DTO, filtros de lista, reactivate (SÓ SUSPENDED→ACTIVE) e a matriz 403 de
// authority_credentials:manage. O password_hash NUNCA aparece em nenhuma resposta.

function headers(roles: string, tenantId: string, userId: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-roles": roles };
}

async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

type CredentialDto = {
  id: string;
  username: string;
  status: string;
  registrationNumber: string | null;
  functionalCard: string | null;
  agentName: string | null;
  authorityUnitId: string | null;
  authorityUnitName: string | null;
};

test("T-016 DTO do console: campos do agente + unidade com rótulo; NUNCA password_hash; login segue {session, authorityName}", async () => {
  resetAuthorityCredentialRuntimeForTests();
  resetAuthorityUnitRuntimeForTests();
  const tenantId = randomUUID();
  const admin = headers("tenant_admin", tenantId, randomUUID());
  await withServer(async (baseUrl) => {
    const unitsUrl = `${baseUrl}/api/v1/authority-units`;
    const credUrl = `${baseUrl}/api/v1/authority-credentials`;

    const unitRes = await fetch(unitsUrl, { method: "POST", headers: admin, body: JSON.stringify({ kind: "ORGAO", name: "Órgão Central" }) });
    assert.equal(unitRes.status, 201);
    const unit = ((await unitRes.json()) as { data: { id: string } }).data;

    const createRes = await fetch(credUrl, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({
        authority_name: "Órgão Central",
        username: "orgao.central",
        password: "senha-inicial-segura",
        registration_number: "MAT-1234",
        functional_card: "CF-5678",
        agent_name: "Agente Público",
        authority_unit_id: unit.id,
      }),
    });
    assert.equal(createRes.status, 201);
    const createText = await createRes.text();
    assert.equal(createText.includes("password_hash"), false, "create nunca ecoa password_hash");
    assert.equal(createText.includes("passwordHash"), false);
    const created = (JSON.parse(createText) as { data: CredentialDto }).data;
    assert.equal(created.registrationNumber, "MAT-1234");
    assert.equal(created.functionalCard, "CF-5678");
    assert.equal(created.agentName, "Agente Público");
    assert.equal(created.authorityUnitId, unit.id);
    assert.equal(created.authorityUnitName, "Órgão Central", "rótulo da unidade resolvido");

    const listRes = await fetch(credUrl, { method: "GET", headers: admin });
    assert.equal(listRes.status, 200);
    const listText = await listRes.text();
    assert.equal(listText.includes("password_hash"), false, "list nunca expõe password_hash (MU-11)");
    assert.equal(listText.includes("scrypt$"), false, "nem o valor do hash vaza");
    const list = (JSON.parse(listText) as { data: CredentialDto[] }).data;
    assert.equal(list.length, 1);
    assert.equal(list[0].authorityUnitName, "Órgão Central");
    assert.equal((list[0] as Record<string, unknown>).tenantId, undefined, "tenant_id nunca ecoado");

    // Unidade inexistente/cross-tenant no create → 404 uniforme (não vira oráculo).
    const estrangeira = await fetch(credUrl, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ authority_name: "Órgão X", username: "orgao.x", password: "outra-senha-123", authority_unit_id: randomUUID() }),
    });
    assert.equal(estrangeira.status, 404);

    // Filtros da lista: status + authority_unit_id.
    const suspensa = await fetch(`${credUrl}/${created.id}/suspend`, { method: "POST", headers: admin });
    assert.equal(suspensa.status, 200);
    const porStatus = await fetch(`${credUrl}?status=SUSPENDED`, { headers: admin });
    assert.deepEqual(((await porStatus.json()) as { data: CredentialDto[] }).data.map((c) => c.id), [created.id]);
    const porStatusVazio = await fetch(`${credUrl}?status=REVOKED`, { headers: admin });
    assert.deepEqual(((await porStatusVazio.json()) as { data: CredentialDto[] }).data, []);
    const porUnidade = await fetch(`${credUrl}?authority_unit_id=${unit.id}`, { headers: admin });
    assert.equal(((await porUnidade.json()) as { data: CredentialDto[] }).data.length, 1);
    const porOutraUnidade = await fetch(`${credUrl}?authority_unit_id=${randomUUID()}`, { headers: admin });
    assert.deepEqual(((await porOutraUnidade.json()) as { data: CredentialDto[] }).data, []);
    const statusInvalido = await fetch(`${credUrl}?status=INVALIDO`, { headers: admin });
    assert.equal(statusInvalido.status, 400);

    // reactivate: SUSPENDED→ACTIVE; de novo → 409; REVOKED é terminal → 409.
    const reativada = await fetch(`${credUrl}/${created.id}/reactivate`, { method: "POST", headers: admin });
    assert.equal(reativada.status, 200);
    assert.equal((await reativada.json() as { data: CredentialDto }).data.status, "ACTIVE");
    const jaAtiva = await fetch(`${credUrl}/${created.id}/reactivate`, { method: "POST", headers: admin });
    assert.equal(jaAtiva.status, 409, "reativar credencial ACTIVE → 409");
    await fetch(`${credUrl}/${created.id}/revoke`, { method: "POST", headers: admin });
    const revogada = await fetch(`${credUrl}/${created.id}/reactivate`, { method: "POST", headers: admin });
    assert.equal(revogada.status, 409, "REVOKED é terminal — reactivate → 409");
    const inexistente = await fetch(`${credUrl}/${randomUUID()}/reactivate`, { method: "POST", headers: admin });
    assert.equal(inexistente.status, 404);

    // A resposta pública do LOGIN segue a allowlist {session, authorityName, locationNoticeRequired} — nenhum campo
    // do console vaza.
    const loginDto = toAuthorityLoginResponse("jwe-opaco", "Órgão Central", true);
    assert.deepEqual(Object.keys(loginDto).sort(), ["authorityName", "locationNoticeRequired", "session"]);
  });
});

test("T-017b matriz 403 da credencial: sem authority_credentials:manage → 403 em GET/POST/reactivate; tenant_admin passa", async () => {
  resetAuthorityCredentialRuntimeForTests();
  resetAuthorityUnitRuntimeForTests();
  const tenantId = randomUUID();
  await withServer(async (baseUrl) => {
    const credUrl = `${baseUrl}/api/v1/authority-credentials`;
    const semPermissao = headers("manager", tenantId, randomUUID());
    assert.equal((await fetch(credUrl, { headers: semPermissao })).status, 403, "GET sem manage → 403");
    const post403 = await fetch(credUrl, {
      method: "POST",
      headers: semPermissao,
      body: JSON.stringify({ authority_name: "Órgão Y", username: "orgao.y" }),
    });
    assert.equal(post403.status, 403, "POST sem manage → 403");
    const reativar403 = await fetch(`${credUrl}/${randomUUID()}/reactivate`, { method: "POST", headers: semPermissao });
    assert.equal(reativar403.status, 403, "reactivate sem manage → 403");

    const admin = headers("tenant_admin", tenantId, randomUUID());
    const post201 = await fetch(credUrl, {
      method: "POST",
      headers: admin,
      body: JSON.stringify({ authority_name: "Órgão Z", username: "orgao.z" }),
    });
    assert.equal(post201.status, 201, "tenant_admin cria");
    assert.equal((await fetch(credUrl, { headers: admin })).status, 200, "tenant_admin lista");
  });
});
