import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { contatoEmail } from "../helpers/pessoa-completa.js";

type Headers = Record<string, string>;
type SearchRow = { party: { id: string; displayName: string; document: string | null } };
type SearchBody = { data: { rows: SearchRow[]; total: number; page: number; pageSize: number } };

async function fixture() {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, partyModule] = await Promise.all([
    import("../../src/app.js"),
    import("../../src/modules/core-saas/services/core-saas.service.js"),
    import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../../src/modules/core-saas/store/core-saas.store.js"),
    import("../../src/modules/parties/party.service.js"),
  ]);
  partyModule.resetPartyRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organizacao A", modules: ["customers"] });
  const tenantB = core.createTenant({ name: "Organizacao B", modules: ["customers"] });
  const adminA = core.createUser({ tenantId: tenantA.id, name: "Admin A", email: "admin-a@example.invalid", roles: ["tenant_admin"] });
  const adminB = core.createUser({ tenantId: tenantB.id, name: "Admin B", email: "admin-b@example.invalid", roles: ["tenant_admin"] });
  const viewerA = core.createUser({ tenantId: tenantA.id, name: "Viewer A", email: "viewer-a@example.invalid", roles: ["viewer"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const headers = (tenantId: string, userId: string, role = "tenant_admin"): Headers => ({
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-user-id": userId,
    "x-role": role,
  });
  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    partyModule.resetPartyRuntimeForTests();
  };
  return { base, tenantA, tenantB, adminA, adminB, viewerA, headers, close };
}

async function createParty(base: string, headers: Headers, displayName: string, document: string) {
  const response = await fetch(`${base}/parties`, {
    method: "POST",
    headers,
    body: JSON.stringify({ kind: "PERSON", display_name: displayName, document_type: "CPF", document, contacts: [contatoEmail()] }),
  });
  assert.equal(response.status, 201);
  return (await response.json()) as { data: { id: string } };
}

test("party-registry-search-privacy: sends PII only in POST body and never logs it", async () => {
  const f = await fixture();
  try {
    const nameMarker = "Busca Privada Marcador";
    const documentMarker = "52998224725";
    await createParty(f.base, f.headers(f.tenantA.id, f.adminA.id), nameMarker, documentMarker);
    const url = `${f.base}/parties/registry/search`;
    assert.ok(!url.includes(nameMarker) && !url.includes(documentMarker));
    let captured = "";
    const stdout = process.stdout.write;
    const stderr = process.stderr.write;
    process.stdout.write = ((chunk: unknown) => { captured += String(chunk); return true; }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: unknown) => { captured += String(chunk); return true; }) as typeof process.stderr.write;
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: f.headers(f.tenantA.id, f.adminA.id),
        body: JSON.stringify({ search: documentMarker }),
      });
    } finally {
      process.stdout.write = stdout;
      process.stderr.write = stderr;
    }
    assert.equal(response.status, 200);
    assert.ok(!captured.includes(nameMarker) && !captured.includes(documentMarker));
  } finally { await f.close(); }
});

test("party-registry-search-privacy: always returns masked rows", async () => {
  const f = await fixture();
  try {
    await createParty(f.base, f.headers(f.tenantA.id, f.adminA.id), "Busca Mascarada Completa", "11144477735");
    const response = await fetch(`${f.base}/parties/registry/search`, {
      method: "POST",
      headers: f.headers(f.tenantA.id, f.adminA.id),
      body: JSON.stringify({ search: "Busca Mascarada" }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as SearchBody;
    assert.equal(body.data.rows[0]?.party.displayName, "B. M. C.");
    assert.equal(body.data.rows[0]?.party.document, "********735");
    assert.ok(!JSON.stringify(body).includes("Busca Mascarada Completa"));
    assert.ok(!JSON.stringify(body).includes("11144477735"));
  } finally { await f.close(); }
});

test("party-registry-search-privacy: returns 403 without parties:read", async () => {
  const f = await fixture();
  try {
    const response = await fetch(`${f.base}/parties/registry/search`, {
      method: "POST",
      headers: f.headers(f.tenantA.id, f.viewerA.id, "viewer"),
      body: JSON.stringify({ search: "Busca" }),
    });
    assert.equal(response.status, 403);
  } finally { await f.close(); }
});

test("party-registry-search-privacy: rejects external tenant and isolates rows and total", async () => {
  const f = await fixture();
  try {
    await createParty(f.base, f.headers(f.tenantA.id, f.adminA.id), "Busca Isolada A", "52998224725");
    await createParty(f.base, f.headers(f.tenantB.id, f.adminB.id), "Busca Isolada B", "11144477735");
    const forged = await fetch(`${f.base}/parties/registry/search`, {
      method: "POST",
      headers: f.headers(f.tenantA.id, f.adminA.id),
      body: JSON.stringify({ search: "Busca Isolada", tenant_id: f.tenantB.id }),
    });
    assert.equal(forged.status, 400);
    const response = await fetch(`${f.base}/parties/registry/search`, {
      method: "POST",
      headers: f.headers(f.tenantA.id, f.adminA.id),
      body: JSON.stringify({ search: "Busca Isolada" }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as SearchBody;
    assert.equal(body.data.total, 1);
    assert.equal(body.data.rows.length, 1);
    assert.equal(body.data.rows[0]?.party.displayName, "B. I. A.");
    assert.ok(!JSON.stringify(body).includes("Busca Isolada B"));
  } finally { await f.close(); }
});

test("party-registry-search-privacy: paginates deterministically with filtered total", async () => {
  const f = await fixture();
  try {
    await createParty(f.base, f.headers(f.tenantA.id, f.adminA.id), "Busca Zulu", "52998224725");
    await createParty(f.base, f.headers(f.tenantA.id, f.adminA.id), "Busca Alfa", "11144477735");
    await createParty(f.base, f.headers(f.tenantA.id, f.adminA.id), "Busca Beta", "93541134780");
    const search = async (page: number) => {
      const response = await fetch(`${f.base}/parties/registry/search`, {
        method: "POST",
        headers: f.headers(f.tenantA.id, f.adminA.id),
        body: JSON.stringify({ search: "Busca", page, page_size: 2 }),
      });
      assert.equal(response.status, 200);
      return (await response.json()) as SearchBody;
    };
    const first = await search(1);
    const second = await search(2);
    assert.deepEqual(first.data, { ...first.data, total: 3, page: 1, pageSize: 2 });
    assert.equal(second.data.total, 3);
    assert.equal(second.data.page, 2);
    assert.equal(second.data.pageSize, 2);
    assert.deepEqual(first.data.rows.map((row) => row.party.displayName), ["B. A.", "B. B."]);
    assert.deepEqual(second.data.rows.map((row) => row.party.displayName), ["B. Z."]);
    assert.equal(new Set([...first.data.rows, ...second.data.rows].map((row) => row.party.id)).size, 3);
  } finally { await f.close(); }
});
