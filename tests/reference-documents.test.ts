import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryReferenceDocumentService,
  getMemoryReferenceDocumentRepositoryForTests,
  resetReferenceDocumentRuntimeForTests,
} from "../src/modules/support/documents/index.js";
import { toReferenceDocumentDto, toReferenceDocumentListDto } from "../src/modules/support/documents/reference-document.dto.js";
import { ReferenceDocumentError, type ReferenceDocumentActorContext } from "../src/modules/support/documents/reference-document.types.js";

function actor(tenantId = randomUUID()): ReferenceDocumentActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["faq:read"] };
}

function service() {
  resetReferenceDocumentRuntimeForTests();
  return createMemoryReferenceDocumentService();
}

function seed(title: string, version: string, tenantId: string | null, documentDate: Date | null) {
  return getMemoryReferenceDocumentRepositoryForTests().seed({ tenantId, title, version, documentDate, archiveRef: `legacy://doctos-prf/${title}` });
}

test("list mostra manuais globais + do tenant com versão e data; isolamento por tenant", async () => {
  const svc = service();
  const tenantA = actor();
  const tenantB = actor();
  await seed("Norma PRF M003", "2024-01", null, new Date("2024-01-15T00:00:00Z"));
  await seed("Manual interno A", "1.0", tenantA.tenantId, new Date("2024-02-01T00:00:00Z"));
  await seed("Manual interno B", "1.0", tenantB.tenantId, new Date("2024-02-02T00:00:00Z"));

  const listA = await svc.list(tenantA, {});
  const titlesA = listA.items.map((i) => i.title);
  assert.ok(titlesA.includes("Norma PRF M003"));
  assert.ok(titlesA.includes("Manual interno A"));
  assert.ok(!titlesA.includes("Manual interno B"));

  const global = listA.items.find((i) => i.title === "Norma PRF M003");
  assert.equal(global?.version, "2024-01");
  assert.equal(global?.documentDate?.toISOString(), "2024-01-15T00:00:00.000Z");
});

test("get cross-tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const intruder = actor();
  const doc = await seed("Só do dono", "1.0", owner.tenantId, null);
  await assert.rejects(() => svc.get(intruder, doc.id), (e: unknown) => e instanceof ReferenceDocumentError && e.statusCode === 404);
});

test("allowlist do DTO: archiveRef é referência de acervo, nunca storage key/base64", async () => {
  const svc = service();
  const ctx = actor();
  await seed("Norma PRF M003", "2024-01", null, new Date("2024-01-15T00:00:00Z"));
  const list = await svc.list(ctx, {});
  const json = JSON.stringify({ items: list.items.map(toReferenceDocumentDto), list: toReferenceDocumentListDto(list) });
  for (const forbidden of ["storage_key", "storageKey", "bucket", "base64", "token", "path", "tenant_id"]) {
    assert.ok(!json.includes(forbidden), `chave proibida vazou: ${forbidden}`);
  }
  assert.ok(json.includes("legacy://doctos-prf/Norma PRF M003"));
});