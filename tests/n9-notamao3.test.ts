import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createDefaultAttachmentEntityResolver } from "../src/modules/attachments/attachment-entity-resolver.js";
import { InMemoryAttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import { createAttachmentsRouter } from "../src/modules/attachments/attachment.routes.js";
import { AttachmentService } from "../src/modules/attachments/attachment.service.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { InMemoryFiscalManualDocumentRepository } from "../src/modules/fiscal/fiscal-manual-document.repository.js";
import { FiscalManualDocumentService } from "../src/modules/fiscal/fiscal-manual-document.service.js";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import { PDF_BYTES, PNG_BYTES } from "./helpers/upload-fixtures.js";

const entityType = "fiscal_manual_document";
const all = ["fiscal_documents:read", "fiscal_documents:issue", "screen:patios:processo:nfse"] as const;
const [read, issue, screen] = all;

async function fixture(run: (api: Awaited<ReturnType<typeof start>>) => Promise<void>) {
  const api = await start();
  try {
    await run(api);
  } finally {
    await new Promise<void>((resolve, reject) => api.server.close((error) => error ? reject(error) : resolve()));
  }
}

async function start() {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const yard = randomUUID();
  const process = { id: randomUUID(), tenantId, yardId: yard, status: "CLOSED" };
  const other = { ...process, id: randomUUID() };
  const actor = { tenantId, userId, roles: ["finance"], permissions: all } as const;
  const load = async (tenant: string, id: string) =>
    [process, other].find((row) => row.tenantId === tenant && row.id === id);
  const notes = new InMemoryFiscalManualDocumentRepository({ loadProcess: load });
  const fiscal = new FiscalManualDocumentService(notes, load, {
    assertAccess: async (_actor, id) => { assert.equal(id, yard); },
  }, { assertOrganizationWide: async () => { throw new Error("Pátio obrigatório"); } });
  const attachments = new InMemoryAttachmentRepository(undefined, async () => notes);
  const resolver = createDefaultAttachmentEntityResolver(async () => fiscal);
  const service = new AttachmentService(attachments, resolver);
  const register = (id: string) => fiscal.register(actor, id, {
    documentType: "NFSE", documentNumber: "42", issueDate: "2026-01-01",
    documentUrl: "https://notas.exemplo.gov.br/consulta",
    justification: "Recebida do prestador", client_action_id: randomUUID(),
  });
  const { document } = await register(process.id);
  const otherDocument = (await register(other.id)).document;
  const note = `/impound-processes/${process.id}/manual-fiscal-documents/${document.id}`;
  const files = note + "/files";
  const generic = `/attachments?entityType=${entityType}&entityId=${document.id}`;
  let granted: readonly Permission[] = all;
  const app = express();
  app.use(express.json());
  app.use((request, _res, next) => {
    request.actor = { ...actor, authType: "jwt", email: "emissor@example.invalid", permissions: granted };
    next();
  });
  const resolveAuthorization = async () => ({
    roles: actor.roles, permissions: granted, source: "persistent_rbac" as const,
  });
  app.use("/api/v1", createFiscalRouter(undefined, undefined, resolveAuthorization, async () => fiscal, async () => service));
  app.use("/api/v1", createAttachmentsRouter(async () => service, undefined, resolveAuthorization));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

  function call(method: string, path: string, body?: BodyInit, keys: readonly Permission[] = all) {
    granted = keys;
    return fetch(base + path, {
      method, body, headers: typeof body === "string" ? { "content-type": "application/json" } : {},
      signal: AbortSignal.timeout(10_000),
    });
  }
  function upload(path = files, keys: readonly Permission[] = all, bytes = PDF_BYTES) {
    const form = new FormData();
    form.set("file", new Blob([Uint8Array.from(bytes)], { type: "application/pdf" }), "nota.pdf");
    form.set("entity_type", entityType);
    form.set("entity_id", path === "/attachments" ? document.id : otherDocument.id);
    return call("POST", path, form, keys);
  }
  return { actor, attachments, call, document, upload, files, fiscal, generic, note, other, otherDocument, process, server };
}

async function json(response: Response, status: number) {
  assert.equal(response.status, status, await (response.status === status ? "" : response.clone().text()));
  return response.json();
}

test("A7 NM6: quinto arquivo recebe 409 pelas duas portas e quatro permanecem", async () => {
  await fixture(async ({ call, files, generic, upload }) => {
    for (let index = 0; index < 4; index++) {
      await json(await upload(index % 2 ? "/attachments" : files), 201);
    }
    for (const path of [files, "/attachments"]) {
      const result = await json(await upload(path), 409);
      assert.equal(result.error.reason, "attachment_limit_reached");
    }
    assert.equal((await json(await call("GET", generic), 200)).items.length, 4);
  });
});

test("A8 NM8: DELETE genérico recusa depois de verificar posse e permissão e conserva o download", async () => {
  await fixture(async ({ call, files, upload }) => {
    const { data } = await json(await upload("/attachments"), 201);
    const path = "/attachments/" + data.id;
    await json(await call("DELETE", path, undefined, [issue]), 403);
    const refusal = await json(await call("DELETE", path), 409);
    assert.equal(refusal.error.code, "ATTACHMENT_RETAINED");
    assert.equal((await call("DELETE", files + "/" + data.id)).status, 404);
    const download = await call("GET", files + "/" + data.id, undefined, [read]);
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment/);
    assert.equal(download.headers.get("content-type"), "application/pdf");
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), PDF_BYTES);
  });
});

test("A3: vincula o multipart à nota da rota e o download à nota e ao processo", async () => {
  await fixture(async ({ call, files, other, otherDocument, process, upload }) => {
    const { data } = await json(await upload(), 201);
    for (const field of ["storageKey", "fileUrl", "storageProvider", "checksumSha256", "metadata", "tenantId"]) {
      assert.equal(Object.hasOwn(data, field), false, field);
    }
    const ownProcessOtherNote = files.replace(/[^/]+\/files$/, otherDocument.id + "/files");
    await json(await call("GET", ownProcessOtherNote), 404);
    await json(await upload(ownProcessOtherNote), 404);
    const otherFiles = ownProcessOtherNote.replace(process.id, other.id);
    await json(await call("GET", otherFiles + "/" + data.id), 404);
    assert.deepEqual((await json(await call("GET", otherFiles), 200)).data, []);
    assert.deepEqual((await json(await call("GET", files), 200)).data.map((item: { id: string }) => item.id), [data.id]);
  });
});

test("A2: chave fiscal e chave de tela para enviar, leitura para listar e bytes conferidos", async () => {
  await fixture(async ({ call, files, generic, upload }) => {
    for (const path of [files, "/attachments"]) {
      for (const keys of [[read], [issue], [screen]] as const) await json(await upload(path, keys), 403);
    }
    await json(await call("GET", files, undefined, [issue, screen]), 403);
    await json(await call("GET", generic, undefined, [issue, screen]), 403);
    await json(await upload(files, all, PNG_BYTES), 415);
    assert.deepEqual((await json(await call("GET", files), 200)).data, []);
    await json(await upload(files, [issue, screen]), 201);
  });
});

test("A3/A7: mudança do pátio atual oculta arquivos e nota anulada continua legível", async () => {
  await fixture(async ({ call, files, generic, note, process, upload }) => {
    const { data } = await json(await upload(), 201);
    const previousYard = process.yardId;
    process.yardId = randomUUID();
    for (const path of [files, generic, files + "/" + data.id, "/attachments/" + data.id + "/download"]) {
      await json(await call("GET", path), 404);
    }
    await json(await upload(), 404);
    await json(await upload("/attachments"), 404);
    await json(await call("DELETE", "/attachments/" + data.id), 404);
    process.yardId = previousYard;
    await json(await call("POST", note + "/void", JSON.stringify({
      reason: "Arquivo incorreto", client_action_id: randomUUID(),
    })), 200);
    for (const path of [files, "/attachments"]) {
      const result = await json(await upload(path), 409);
      assert.equal(result.error.reason, "entity_voided");
    }
    assert.equal((await json(await call("GET", files), 200)).data.length, 1);
  });
});
