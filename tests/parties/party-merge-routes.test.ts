// B-LEG-M08-04 — rotas HTTP da fila, do aviso, da fusão e da desfusão: permissão no backend, organização do
// ator (404 entre organizações), máscara na resposta e a ordem de registro antes de `/parties/:partyId`.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

test("fila, aviso, fusão e desfusão por HTTP: permissão, 404 entre organizações e máscara", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { resetPartyRuntimeForTests }, { resetPartyMergeRuntimeForTests }] = await Promise.all([
    import("../../src/app.js"),
    import("../../src/modules/core-saas/services/core-saas.service.js"),
    import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../../src/modules/core-saas/store/core-saas.store.js"),
    import("../../src/modules/parties/party.service.js"),
    import("../../src/modules/parties/merge/party-merge.service.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização Sintética A", modules: ["customers"] });
  const tenantB = core.createTenant({ name: "Organização Sintética B", modules: ["customers"] });
  const adminA = core.createUser({ tenantId: tenantA.id, name: "Gestor Sintético A", email: "gestor-a@example.invalid", roles: ["tenant_admin"] });
  const operatorA = core.createUser({ tenantId: tenantA.id, name: "Operador Sintético A", email: "operador-a@example.invalid", roles: ["operator"] });
  const adminB = core.createUser({ tenantId: tenantB.id, name: "Gestor Sintético B", email: "gestor-b@example.invalid", roles: ["tenant_admin"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const call = async (who: { tenant: string; user: string; role: string }, method: string, path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method,
      headers: { "content-type": "application/json", "x-tenant-id": who.tenant, "x-user-id": who.user, "x-role": who.role },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as { data?: any; error?: { reason?: string } } };
  };
  const a = { tenant: tenantA.id, user: adminA.id, role: "tenant_admin" };
  const op = { tenant: tenantA.id, user: operatorA.id, role: "operator" };
  const b = { tenant: tenantB.id, user: adminB.id, role: "tenant_admin" };
  const person = (name: string, document?: string) => ({
    kind: "PERSON",
    display_name: name,
    document_type: document ? "CPF" : "NONE",
    ...(document ? { document } : { document_absence_reason: "Documento não apresentado" }),
    contacts: [{ kind: "PHONE", source: "operator", phone: "11999990010" }],
  });
  try {
    const keep = await call(a, "POST", "/parties", person("Pessoa Sintética Dez", "52998224725"));
    const dup = await call(a, "POST", "/parties", person("Pessoa Sintética Dez"));
    const foreign = await call(b, "POST", "/parties", person("Pessoa Sintética Dez"));
    assert.equal(keep.status, 201);
    assert.equal(dup.status, 201);

    // a rota da fila vem antes de `/parties/:partyId` (senão seria 400 de UUID)
    const queue = await call(a, "GET", "/parties/duplicates");
    assert.equal(queue.status, 200);
    assert.equal(queue.body.data.total, 1);
    assert.equal(queue.body.data.rows[0].target.id, keep.body.data.id);
    assert.equal(queue.body.data.rows[0].target.displayName, "P. S. D.");
    assert.equal(queue.body.data.rows[0].target.document, "********725");
    assert.deepEqual(queue.body.data.rows[0].signals, ["same_name", "same_phone"]);

    // operador: sem `parties:merge` nem `parties:create` → 403 em tudo
    assert.equal((await call(op, "GET", "/parties/duplicates")).status, 403);
    assert.equal((await call(op, "GET", "/parties/merges")).status, 403);
    assert.equal((await call(op, "POST", "/parties/merges", { target_party_id: keep.body.data.id, merged_party_id: dup.body.data.id, reason: "x" })).status, 403);
    assert.equal((await call(op, "POST", `/parties/${dup.body.data.id}/unmerge`, { reason: "x" })).status, 403);
    assert.equal((await call(op, "POST", "/parties/similar", { display_name: "Pessoa Sintética Dez" })).status, 403);

    // aviso de pessoa parecida: só a própria organização, mascarado
    const similar = await call(a, "POST", "/parties/similar", { display_name: "pessoa sintetica dez", phone: "11 99999-0010" });
    assert.equal(similar.status, 200);
    assert.equal(similar.body.data.length, 2);
    assert.ok(similar.body.data.every((row: { party: { displayName: string } }) => row.party.displayName === "P. S. D."));

    // outra organização: 404, nada muda
    const cross = await call(a, "POST", "/parties/merges", { target_party_id: keep.body.data.id, merged_party_id: foreign.body.data.id, reason: "x" });
    assert.equal(cross.status, 404);
    assert.equal((await call(b, "POST", `/parties/${dup.body.data.id}/unmerge`, { reason: "x" })).status, 404);

    assert.equal((await call(a, "POST", "/parties/merges", { target_party_id: keep.body.data.id, merged_party_id: dup.body.data.id })).status, 400);
    const merged = await call(a, "POST", "/parties/merges", { target_party_id: keep.body.data.id, merged_party_id: dup.body.data.id, reason: "conferido" });
    assert.equal(merged.status, 201);
    assert.equal(merged.body.data.action, "MERGE");
    assert.equal((await call(a, "GET", "/parties/duplicates")).body.data.total, 0);
    const active = await call(a, "GET", "/parties/merges");
    assert.equal(active.body.data.length, 1);
    assert.equal(active.body.data[0].merged.id, dup.body.data.id);
    assert.equal((await call(b, "GET", "/parties/merges")).body.data.length, 0);
    assert.equal((await call(a, "PATCH", `/parties/${dup.body.data.id}`, { display_name: "Outro" })).status, 409);

    const undone = await call(a, "POST", `/parties/${dup.body.data.id}/unmerge`, { reason: "engano" });
    assert.equal(undone.status, 201);
    assert.equal(undone.body.data.action, "UNMERGE");
    assert.equal((await call(a, "GET", "/parties/duplicates")).body.data.total, 1);
    const again = await call(a, "POST", `/parties/${dup.body.data.id}/unmerge`, { reason: "engano" });
    assert.equal(again.status, 409);
    assert.equal(again.body.error?.reason, "not_merged");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetPartyRuntimeForTests();
    resetPartyMergeRuntimeForTests();
  }
});
