import assert from "node:assert/strict";
import test from "node:test";
import { listCustodyProfilesForSelect } from "../src/modules/registry/service-catalog/service-catalog.service";

const context = { token: "test-token", tenantId: "test-tenant" };

test("seletor solicita todas as páginas e inclui o perfil 101", async () => {
  const previous = globalThis.fetch;
  const offsets: number[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    offsets.push(offset);
    const items = Array.from({ length: offset === 0 ? 100 : 1 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(offset + i + 1).padStart(12, "0")}`, name: `Perfil ${offset + i + 1}`, active: true }));
    return Response.json({ items, pagination: { total: 101, limit: 100, offset } });
  };
  try {
    const profiles = await listCustodyProfilesForSelect(context);
    assert.equal(profiles.length, 101);
    assert.equal(profiles[100]?.name, "Perfil 101");
    assert.deepEqual(offsets, [0, 100]);
  } finally { globalThis.fetch = previous; }
});

test("falha da busca não é confundida com lista vazia", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => new Response("erro", { status: 500 });
  try {
    await assert.rejects(listCustodyProfilesForSelect(context));
  } finally { globalThis.fetch = previous; }
});

test("erro na segunda página não retorna uma lista parcial como se fosse completa", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const offset = Number(new URL(String(input), "http://localhost").searchParams.get("offset") ?? "0");
    if (offset > 0) return new Response("erro", { status: 500 });
    const items = Array.from({ length: 100 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, name: `Perfil ${i + 1}`, active: true }));
    return Response.json({ items, pagination: { total: 101, limit: 100, offset } });
  };
  try { await assert.rejects(listCustodyProfilesForSelect(context)); }
  finally { globalThis.fetch = previous; }
});

test("página vazia inconsistente não vira lista parcial nem repetição infinita", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ items: [], pagination: { total: 1, limit: 100, offset: 0 } });
  try { await assert.rejects(listCustodyProfilesForSelect(context)); }
  finally { globalThis.fetch = previous; }
});
