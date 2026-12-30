import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import { InMemoryFiscalManualDocumentRepository } from "../src/modules/fiscal/fiscal-manual-document.repository.js";
import { FiscalManualDocumentService } from "../src/modules/fiscal/fiscal-manual-document.service.js";
import type { FiscalManualDocumentAudit } from "../src/modules/fiscal/fiscal-manual-document.types.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const otherTenant = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab";
const actorId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const processId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const otherProcess = "cccccccc-cccc-4ccc-8ccc-cccccccccccd";
const unknownProcess = "cccccccc-cccc-4ccc-8ccc-ccccccccccce";
const outsideProcess = "cccccccc-cccc-4ccc-8ccc-cccccccccccf";
const yard = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const outsideYard = "dddddddd-dddd-4ddd-8ddd-ddddddddddde";
const pathFor = (id: string) => "/api/v1/impound-processes/" + id + "/manual-fiscal-documents";
const path = pathFor(processId);
const read = "fiscal_documents:read";
const issue = "fiscal_documents:issue";
const screen = "screen:patios:processo:nfse";
const permissions = [read, issue, screen] as const;
const payload = {
  documentType: "NFSE",
  documentNumber: "0042",
  issueDate: "2026-12-26",
  documentUrl: "https://notas.exemplo.gov.br/consulta",
  justification: "Recebida do prestador",
  client_action_id: "register-action",
};
const voidBody = { reason: "Lançamento duplicado", client_action_id: "void-action" };
const accessKey = "1".repeat(43) + "2";

function fixture() {
  const current = { id: processId, tenantId, yardId: yard, status: "CLOSED" };
  const processes = [current, { ...current, id: otherProcess }, { ...current, id: outsideProcess, tenantId: otherTenant }];
  const trail: FiscalManualDocumentAudit[] = [];
  const state = { transferAfterRead: false, noAudit: false, admin: false };
  const repository = new InMemoryFiscalManualDocumentRepository({
    processes,
    issuedDocuments: [{ tenantId, accessKey, status: "CONFIRMED" }],
    writeAudit: async (entry) => {
      if (state.noAudit) throw new Error("falha de auditoria com conteúdo privado");
      trail.push(entry);
    },
  });
  const service = new FiscalManualDocumentService(repository, async (organization, id) => {
    const record = processes.find((candidate) => candidate.tenantId === organization && candidate.id === id);
    if (!record) return undefined;
    const snapshot = { ...record };
    if (state.transferAfterRead && id === processId) {
      current.yardId = outsideYard;
      state.transferAfterRead = false;
    }
    return snapshot;
  }, {
    assertAccess: async (_actor, target) => {
      if (!state.admin && target !== yard) throw Object.assign(new Error("Pátio fora do alcance"), { statusCode: 403 });
    },
  }, {
    assertOrganizationWide: async () => { throw new Error("Organização fora do alcance"); },
  }, () => new Date("2026-12-27T02:30:00Z"));
  return { current, service, trail, state };
}

type Call = (method: "GET" | "POST", target?: string, body?: unknown, keys?: readonly Permission[]) => Promise<{
  status: number;
  body: { data?: any; error?: { reason: string; field?: string; message: string } };
}>;

async function withApi(run: (call: Call, data: ReturnType<typeof fixture>) => Promise<void>): Promise<void> {
  const data = fixture();
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.actor = { tenantId, userId: actorId, authType: "jwt", email: "emissor@example.invalid", roles: ["finance"], permissions: [] };
    next();
  });
  let granted: readonly Permission[] = permissions;
  app.use("/api/v1", createFiscalRouter(undefined, undefined, async () => ({
    roles: ["finance"], permissions: granted, source: "persistent_rbac",
  }), async () => data.service));
  app.use((_request, response) => { response.status(404).json({ error: { reason: "route_not_found" } }); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    await run(async (method, target = path, body, keys = permissions) => {
      granted = keys;
      const response = await fetch(base + target, {
        method, headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      });
      return { status: response.status, body: await response.json() };
    }, data);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function assertList(call: Call, expected: Record<string, unknown>[], target = path, detail: { notes?: string | null; voidReason?: string | null } = {}) {
  const documents = expected.map((document) => ({
    ...document,
    justification: payload.justification,
    notes: detail.notes ?? null,
    voidReason: detail.voidReason ?? null,
  }));
  assert.deepEqual(await call("GET", target), { status: 200, body: { data: documents } });
}

test("P-NOTA-A-MAO-DETALHE · leitura devolve justificativa, observação e motivo da anulação; valor ausente", async () => {
  await withApi(async (call) => {
    const justification = "Conferida com o documento recebido";
    const created = await call("POST", path, {
      ...payload, justification: "  " + justification + "  ", notes: "Observação privada",
    }, [issue, screen]);
    assert.equal(created.status, 201);
    assert.equal(created.body.data.justification, undefined);
    assert.equal(created.body.data.notes, undefined);
    const denied = await call("GET", path, undefined, [issue, screen]);
    assert.equal(denied.status, 403);
    const initial = await call("GET", path, undefined, [read]);
    assert.equal(initial.status, 200);

    const target = path + "/" + created.body.data.id + "/void";
    assert.equal((await call("POST", target, voidBody, [issue, screen])).status, 200);
    const final = await call("GET", path, undefined, [read]);
    assert.equal(final.status, 200);
    const { replayed, ...document } = created.body.data;
    assert.equal(replayed, false);
    // A observação, a justificativa e o motivo da anulação vêm na LEITURA; valor não existe no manual (decisão do dono).
    assert.deepEqual(initial.body.data, [{ ...document, justification, notes: "Observação privada", voidReason: null }]);
    assert.ok(!("amount" in initial.body.data[0]), "a nota manual não inventa valor");
    assert.ok(!("value" in initial.body.data[0]), "a nota manual não inventa valor");
    assert.deepEqual(final.body.data, [{ ...initial.body.data[0], status: "VOIDED", voidedAt: final.body.data[0].voidedAt, voidReason: "Lançamento duplicado" }]);
    assert.ok(final.body.data[0].voidedAt);
  });
});

test("P-FISCAL-CHAVE-NA-OBSERVACAO · leitura oculta a chave copiada e conserva o restante da observação", async () => {
  await withApi(async (call) => {
    const notes = `Via recebida. Chave: ${accessKey}. Guardar junto à nota 0042.`;
    const created = await call("POST", path, { ...payload, notes });
    assert.equal(created.status, 201);

    const listed = await call("GET", path, undefined, [read]);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.data[0].notes, "Via recebida. Chave: [chave fiscal ocultada]. Guardar junto à nota 0042.");
    assert.equal(listed.body.data[0].accessKey, undefined);

    const replay = await call("POST", path, { ...payload, notes });
    assert.equal(replay.status, 201);
    assert.equal(replay.body.data.id, created.body.data.id);
    assert.equal(replay.body.data.replayed, true);
  });
});

test("A1 NM1: justificativa vazia recebe 422 e a lista permanece vazia", async () => {
  await withApi(async (call, { trail }) => {
    const response = await call("POST", path, { ...payload, justification: "" });
    assert.equal(response.status, 422);
    assert.equal(response.body.error?.reason, "justification_required");
    assert.equal(response.body.error?.field, "justification");
    await assertList(call, []);
    assert.deepEqual(trail, []);
  });
});

test("A1: tabela de validação nomeia o campo, omite o valor e deixa a lista vazia", async () => {
  const cases = [
    ["documentType", "NONE", "invalid_enum", 400],
    ["documentNumber", "123\u202e456", "document_number_invalid", 422],
    ["documentNumber", "7".repeat(21), "document_number_invalid", 422],
    ["issueDate", "2026-02-29", "issue_date_invalid", 422],
    ["issueDate", "1999-12-31", "issue_date_invalid", 422],
    ["issueDate", "2026-12-27", "issue_date_future", 422],
    ["accessKey", "8".repeat(50), "access_key_invalid", 422],
    ["accessKey", "1".repeat(43) + "3", "access_key_check_digit", 422],
    ["documentUrl", "http://notas.exemplo.gov.br/consulta", "url_not_allowed", 422],
    ["documentUrl", "https://127.0.0.1/consulta", "url_not_allowed", 422],
    ["documentUrl", "https://notas.exemplo.gov.br.example.invalid/", "url_not_allowed", 422],
    ["documentUrl", "https://usuario:senha@notas.exemplo.gov.br/", "credential_in_url", 422],
    ["documentUrl", "https://notas.exemplo.gov.br/?%61pi_key=valor", "credential_in_url", 422],
    ["notes", "N".repeat(201), "notes_too_long", 422],
    ["notes", "controle\u0000interno", "notes_too_long", 422],
    ["client_action_id", "curto", "client_action_id_required", 400],
    ["justification", "J".repeat(501), "justification_required", 422],
  ] as const;
  await withApi(async (call, { trail }) => {
    for (const [field, value, reason, status] of cases) {
      const response = await call("POST", path, { ...payload, ...(field === "accessKey" && { documentUrl: undefined }), [field]: value });
      assert.equal(response.status, status, field);
      assert.deepEqual(response.body.error?.field, field);
      assert.deepEqual(response.body.error?.reason, reason);
      assert.equal(JSON.stringify(response.body).includes(value), false, field);
      await assertList(call, []);
    }
    for (const target of [{ ...payload, documentUrl: undefined }, { ...payload, accessKey }]) {
      const response = await call("POST", path, target);
      assert.equal(response.status, 422);
      assert.equal(response.body.error?.reason, "key_or_url_required");
      assert.equal(response.body.error?.field, "accessKey/documentUrl");
      await assertList(call, []);
    }
    assert.deepEqual(trail, []);
  });
});

test("A2 NM2: emissão sem tela, leitura sem emissão e emissão sem leitura", async () => {
  await withApi(async (call, { trail }) => {
    for (const keys of [[read, issue], [read, screen], [read]] as const) {
      const denied = await call("POST", path, payload, keys);
      assert.equal(denied.status, 403);
      assert.match(denied.body.error?.reason ?? "", /permission_required$/);
      await assertList(call, []);
      assert.deepEqual(trail, []);
    }
    const created = await call("POST", path, payload, [issue, screen]);
    assert.equal(created.status, 201);
    const { replayed, ...document } = created.body.data;
    assert.equal(replayed, false);
    assert.equal((await call("GET", path, undefined, [issue, screen])).status, 403);
    await assertList(call, [document]);
    for (const keys of [[read, issue], [read, screen], [read]] as const) {
      assert.equal((await call("POST", path + "/" + document.id + "/void", voidBody, keys)).status, 403);
      await assertList(call, [document]);
    }
    assert.equal(trail.length, 1);
  });
});

test("A3 NM3: anulação relê o pátio atual e responde o mesmo 404 de documento desconhecido", async () => {
  await withApi(async (call, { state, trail }) => {
    const created = await call("POST", path, payload);
    assert.equal(created.status, 201);
    const { replayed, ...document } = created.body.data;
    const target = path + "/" + document.id + "/void";
    const missing = await call("POST", pathFor(unknownProcess) + "/" + document.id + "/void", voidBody);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error?.reason, "document_not_found");
    assert.deepEqual(await call("POST", pathFor(otherProcess) + "/" + document.id + "/void", voidBody), missing);
    await assertList(call, [document]);
    assert.deepEqual(await call("POST", pathFor(outsideProcess) + "/" + document.id + "/void", voidBody), missing);
    await assertList(call, [document]);
    state.transferAfterRead = true;
    assert.deepEqual(await call("POST", target, voidBody), missing);
    const hidden = await call("GET", pathFor(unknownProcess));
    assert.equal(hidden.status, 404);
    assert.deepEqual(await call("GET", path), hidden);
    assert.deepEqual(await call("GET", pathFor(outsideProcess)), hidden);
    const badRegister = await call("POST", pathFor(unknownProcess), payload);
    assert.equal(badRegister.status, 404);
    assert.deepEqual(await call("POST", path, payload), badRegister);
    assert.deepEqual(await call("POST", pathFor(outsideProcess), payload), badRegister);
    state.admin = true;
    await assertList(call, [document]);
    await assertList(call, [], pathFor(otherProcess));
    assert.equal(trail.length, 1);
  });
});

test("A3: listagem confirma o pátio na releitura e processo em remoção recusa lançamento", async () => {
  await withApi(async (call, { current, state, trail }) => {
    current.status = "IN_REMOVAL";
    const denied = await call("POST", path, payload);
    assert.equal(denied.status, 409);
    assert.equal(denied.body.error?.reason, "process_not_eligible");
    current.status = "CLOSED";
    await assertList(call, []);
    state.transferAfterRead = true;
    const hidden = await call("GET", path);
    assert.equal(hidden.status, 404);
    assert.deepEqual(hidden, await call("GET", pathFor(unknownProcess)));
    state.admin = true;
    await assertList(call, []);
    assert.deepEqual(trail, []);
  });
});

test("A4 A5 A6: replay, duplicidades, anulação e trilha têm contrato fechado", async () => {
  await withApi(async (call, { trail }) => {
    const created = await call("POST", path, {
      ...payload, notes: "Observação privada", tenant_id: otherTenant, status: "VOIDED", amount: 5000,
    });
    assert.equal(created.status, 201);
    const { replayed, ...document } = created.body.data;
    assert.deepEqual(Object.keys(document).sort(), [
      "createdAt", "documentNumber", "documentType", "documentUrl", "id", "issueDate", "origin", "processId", "status", "updatedAt", "voidedAt",
    ]);
    assert.equal(document.documentNumber, "0042");
    assert.equal(document.status, "REGISTERED");
    assert.equal(document.documentUrl, payload.documentUrl);
    assert.equal(replayed, false);
    await assertList(call, [document], path, { notes: "Observação privada" });
    const replay = await call("POST", path, { ...payload, justification: " Recebida do prestador ", notes: "Observação privada" });
    assert.deepEqual(replay, { status: 201, body: { data: { ...document, replayed: true } } });
    for (const [body, reason] of [
      [{ ...payload, justification: "Outro motivo válido" }, "idempotency_conflict"],
      [{ ...payload, client_action_id: "duplicate-number" }, "duplicate_document_number"],
      [{ ...payload, documentUrl: undefined, accessKey, client_action_id: "duplicate-issued" }, "duplicate_access_key"],
    ] as const) {
      const result = await call("POST", path, body);
      assert.equal(result.status, 409);
      assert.equal(result.body.error?.reason, reason);
      await assertList(call, [document], path, { notes: "Observação privada" });
    }
    const target = path + "/" + document.id + "/void";
    const rejected = await call("POST", target, { ...voidBody, reason: "abcd" });
    assert.equal(rejected.status, 422);
    assert.equal(rejected.body.error?.reason, "void_reason_required");
    await assertList(call, [document], path, { notes: "Observação privada" });
    const voided = await call("POST", target, voidBody);
    assert.equal(voided.status, 200);
    const { replayed: voidReplay, ...finalDocument } = voided.body.data;
    assert.equal(voidReplay, false);
    assert.equal(finalDocument.status, "VOIDED");
    assert.equal(finalDocument.id, document.id);
    assert.deepEqual(await call("POST", target, { ...voidBody, reason: " Lançamento duplicado " }), {
      status: 200, body: { data: { ...finalDocument, replayed: true } },
    });
    const conflict = await call("POST", target, { ...voidBody, reason: "Motivo diferente" });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error?.reason, "void_reason_conflict");
    await assertList(call, [finalDocument], path, { notes: "Observação privada", voidReason: "Lançamento duplicado" });
    assert.deepEqual(trail.map(({ action, metadata }) => ({ action, metadata })), [
      { action: "fiscal.manual_document.registered", metadata: { status: "REGISTERED", documentType: "NFSE", justification: payload.justification } },
      { action: "fiscal.manual_document.voided", metadata: { status: "VOIDED", justification: voidBody.reason } },
    ]);
  });
});

test("A4: falha de trilha reverte lançamento e anulação pela rota", async () => {
  await withApi(async (call, { state, trail }) => {
    state.noAudit = true;
    const failed = await call("POST", path, payload);
    assert.equal(failed.status, 500);
    assert.equal(failed.body.error?.reason, "manual_document_write_failed");
    assert.equal(JSON.stringify(failed.body).includes("conteúdo privado"), false);
    await assertList(call, []);
    assert.deepEqual(trail, []);
    state.noAudit = false;
    const created = await call("POST", path, payload);
    assert.equal(created.status, 201);
    const { replayed, ...document } = created.body.data;
    state.noAudit = true;
    const result = await call("POST", path + "/" + document.id + "/void", voidBody);
    assert.equal(result.status, 500);
    await assertList(call, [document]);
    assert.equal(trail.length, 1);
  });
});

test("A5 NM9: justificativa ou motivo sensível são recusados sem eco e sem escrita", async () => {
  await withApi(async (call, { trail }) => {
    for (const justification of ["Remetente @ sede fiscal", "Documento 012.345.678-90", "Fonte HTTP interna", "Ver WWW. prestador"]) {
      const response = await call("POST", path, { ...payload, justification });
      assert.equal(response.status, 422, justification);
      assert.equal(response.body.error?.reason, "justification_sensitive");
      assert.equal(JSON.stringify(response.body).includes(justification), false);
      await assertList(call, []);
    }
    assert.deepEqual(trail, []);
    const created = await call("POST", path, payload);
    assert.equal(created.status, 201);
    const { replayed, ...document } = created.body.data;
    const reason = "Contato @ prestador";
    const rejected = await call("POST", path + "/" + document.id + "/void", { ...voidBody, reason });
    assert.equal(rejected.status, 422);
    assert.equal(rejected.body.error?.reason, "justification_sensitive");
    assert.equal(rejected.body.error?.field, "reason");
    assert.equal(JSON.stringify(rejected.body).includes(reason), false);
    await assertList(call, [document]);
    assert.equal(trail.length, 1);
  });
});

test("A6: duplicidade manual de chave deixa a lista igual e anulação libera a chave", async () => {
  await withApi(async (call) => {
    const manualKey = "2".repeat(43) + "4";
    const first = { ...payload, documentUrl: undefined, accessKey: manualKey.replace(/(.{4})/g, "$1. ") };
    const created = await call("POST", path, first);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { replayed, ...document } = created.body.data;
    assert.equal(document.accessKey, undefined);
    const second = { ...first, documentNumber: "43", accessKey: manualKey, client_action_id: "second-manual" };
    const duplicate = await call("POST", path, second);
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error?.reason, "duplicate_access_key");
    await assertList(call, [document]);
    assert.equal((await call("POST", path + "/" + document.id + "/void", voidBody)).status, 200);
    assert.equal((await call("POST", path, second)).status, 201);
  });
});
