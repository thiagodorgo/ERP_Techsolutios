import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryPartyRepository } from "../src/modules/parties/party.repository.js";
import { partyAccessRetention } from "../src/modules/parties/party.types.js";

for (const purpose of ["party_detail", "exit_document_print"]) {
  test(`T-LGPD-01: ${purpose} grava base legal e cinco anos junto da trilha`, async () => {
    const repository = new InMemoryPartyRepository();
    const row = await repository.logAccess({ tenantId: randomUUID(), partyId: randomUUID(), actorId: randomUUID(), fieldClass: "PERSONAL_DATA", purpose });
    assert.equal(row.legalBasis, "LEGAL_OBLIGATION");
    const expected = new Date(row.accessedAt);
    const month = expected.getUTCMonth();
    expected.setUTCFullYear(expected.getUTCFullYear() + 5);
    if (expected.getUTCMonth() !== month) expected.setUTCDate(0);
    assert.equal(row.retentionUntil.toISOString(), expected.toISOString());
    assert.equal(repository.accesses[0], row);
  });
}

test("T-LGPD-03: base legal e prazo do cliente não controlam a trilha", async () => {
  const repository = new InMemoryPartyRepository();
  const supplied = { tenantId: randomUUID(), partyId: randomUUID(), actorId: randomUUID(), fieldClass: "PERSONAL_DATA", purpose: "party_detail", legalBasis: "CONSENT", retentionUntil: new Date(0) };
  const row = await repository.logAccess(supplied);
  assert.equal(row.legalBasis, "LEGAL_OBLIGATION");
  assert.ok(row.retentionUntil > row.accessedAt);
});

test("T-LGPD-01-CALENDARIO: cinco anos civis em UTC preservam horário e ajustam 29 de fevereiro", () => {
  for (const [input, expected] of [
    ["2024-02-29T23:59:59.123Z", "2029-02-28T23:59:59.123Z"],
    ["2027-01-01T00:00:00.000Z", "2032-01-01T00:00:00.000Z"],
  ]) assert.equal(partyAccessRetention(new Date(input!)).retentionUntil.toISOString(), expected);
});

test("T-LGPD-03-ROTA: cadastro ignora base/prazo adulterados e replay não duplica a trilha", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, runtime, { contatosDoProprietario }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/parties/party.service.js"),
    import("./helpers/pessoa-completa.js"),
  ]);
  runtime.resetPartyRuntimeForTests();
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Retenção sintética", modules: ["customers"] });
  const user = registry.createUser({ tenantId: tenant.id, name: "Administrador sintético", email: "lgpd@example.invalid", roles: ["tenant_admin"] });
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/api/v1/parties`;
    const request = {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "tenant_admin" },
      body: JSON.stringify({ kind: "PERSON", display_name: "Pessoa sintética", document_type: "NONE", document_absence_reason: "Não apresentado", contacts: contatosDoProprietario(), client_action_id: randomUUID(), legal_basis: "CONSENT", retention_until: "1970-01-01T00:00:00Z" }),
    };
    const created = await fetch(url, request);
    assert.equal(created.status, 201);
    const createdBody = await created.json() as { data: { id: string } };
    const replay = await fetch(url, request);
    assert.equal(replay.status, 201, await replay.text());
    const logs = runtime.getMemoryPartyRepositoryForTests().accesses;
    assert.equal(logs.length, 1);
    assert.equal(logs[0]!.legalBasis, "LEGAL_OBLIGATION");
    assert.equal(logs[0]!.retentionUntil.toISOString(), partyAccessRetention(logs[0]!.accessedAt).retentionUntil.toISOString());
    for (const path of [url, `${url}/${createdBody.data.id}`]) {
      const response = await fetch(path, { headers: request.headers });
      assert.equal(response.status, 200, await response.text());
    }
    const updated = await fetch(`${url}/${createdBody.data.id}`, {
      method: "PATCH", headers: request.headers,
      body: JSON.stringify({ display_name: "Pessoa atualizada", client_action_id: randomUUID(), legal_basis: "CONSENT", retention_until: "1970-01-01T00:00:00Z" }),
    });
    assert.equal(updated.status, 200, await updated.text());
    assert.deepEqual(logs.map((row) => row.purpose), ["party_create", "party_list", "party_detail", "party_update"]);
    for (const row of logs) {
      assert.equal(row.legalBasis, "LEGAL_OBLIGATION");
      assert.equal(row.retentionUntil.toISOString(), partyAccessRetention(row.accessedAt).retentionUntil.toISOString());
    }

  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    runtime.resetPartyRuntimeForTests();
  }
});

test("T-LGPD-06: esta fatia não oferece expurgo na aplicação de pessoas", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const filename of ["party.routes.ts", "party.service.ts", "party.repository.ts", "party-prisma.repository.ts", "process-document-prisma.repository.ts"]) {
    const source = await readFile(new URL(`../src/modules/parties/${filename}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /partyDataAccessLog\s*\.\s*delete(?:Many)?\s*\(|DELETE\s+FROM\s+"?party_data_access_logs/i, filename);
  }
});
