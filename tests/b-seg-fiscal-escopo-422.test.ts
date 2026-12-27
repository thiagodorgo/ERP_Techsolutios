// B-SEG-FISCAL-ESCOPO-ANTES-DO-422 (F1, sem banco) — a NFS-e confere o escopo do ator ANTES do 422
// `yard_required`. Quem só tem escopo de alguns pátios recebe, no processo sem pátio e no processo de outro
// pátio, o mesmo 404 do processo desconhecido; o 422 fica só para quem tem a organização inteira.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryFiscalDocumentRepository } from "../src/modules/fiscal/fiscal-document.repository.js";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { AllowMemoryFiscalOrgAuthorizer, DenyFiscalOrgAuthorizer, type FiscalOrgAuthorizer } from "../src/modules/fiscal/fiscal.service.js";

type ErrorBody = { name: string; statusCode: number; code: string; reason: string; message: string };

const OWN_YARD = randomUUID();
const OTHER_YARD = randomUUID();

function fixture(orgAuthorizer: FiscalOrgAuthorizer, yardScope: "own" | "all") {
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
  const noYard = randomUUID();
  const ownYard = randomUUID();
  const otherYard = randomUUID();
  const documentInOtherYard = randomUUID();
  const processes = new Map<string, { yardId: string | null }>([
    [noYard, { yardId: null }],
    [ownYard, { yardId: OWN_YARD }],
    [otherYard, { yardId: OTHER_YARD }],
  ]);
  const calls: string[] = [];
  const record = (name: string) => async () => { calls.push(name); return undefined; };
  const loadProcessContext = async (tenant: string, processId: string) =>
    tenant === tenantId ? processes.get(processId) : undefined;
  const issueRepository = new InMemoryFiscalDocumentRepository({
    loadProcess: async (tenant, processId) => {
      const context = await loadProcessContext(tenant, processId);
      return context && { ...context, status: "RELEASED", removalDocumentNumber: null };
    },
    loadCharge: record("loadCharge"),
    loadYard: record("loadYard"),
  });
  const documents = {
    loadProcessContext,
    executeIssue: issueRepository.executeIssue.bind(issueRepository),
    findById: async (tenant: string, id: string) => (tenant === tenantId && id === documentInOtherYard
      ? { id, tenantId, processId: otherYard, chargeId: randomUUID(), yardId: OTHER_YARD }
      : undefined),
    findByCharge: record("findByCharge"),
    findLatestTerminalByCharge: record("findLatestTerminalByCharge"),
    listByProcessIds: async () => { calls.push("listByProcessIds"); return []; },
  };
  const fiscal = { list: async () => { calls.push("fiscal.list"); throw new Error("fiscal.list não deveria ser chamado"); } };
  const partyRoles = new Proxy({}, { get: (_target, key) => async () => { calls.push(`partyRoles.${String(key)}`); throw new Error("tomador não deveria ser lido"); } });
  const yardAuthorizer = {
    assertAccess: async (_actor: unknown, yardId: string) => {
      if (yardScope === "own" && yardId !== OWN_YARD) throw new Error("yard_scope_forbidden");
    },
  };
  const service = new FiscalDocumentService(
    documents as never,
    fiscal as never,
    partyRoles as never,
    yardAuthorizer as never,
    undefined,
    undefined,
    undefined,
    orgAuthorizer,
  );
  const charge = randomUUID();
  const target = (processId: string) => ({ processId, chargeId: charge });
  const body = { recipientRole: "OWNER", client_action_id: `seg-fiscal-${randomUUID()}` };
  const errorOf = async (run: () => Promise<unknown>): Promise<ErrorBody> => {
    try {
      await run();
    } catch (error) {
      const actual = error as ErrorBody;
      return { name: actual.name, statusCode: actual.statusCode, code: actual.code, reason: actual.reason, message: actual.message };
    }
    assert.fail("a chamada deveria falhar");
  };
  const get = (processId: string) => errorOf(() => service.status(actor, target(processId)));
  const post = (processId: string) => errorOf(() => service.issue(actor, target(processId), body));
  const pdf = (processId: string) => errorOf(() => service.fetchPdf(actor, target(processId)));
  const list = (processId: string) => errorOf(() => service.listForProcess(actor, processId));
  const read = (documentId: string) => errorOf(() => service.read(actor, documentId));
  return { calls, noYard, ownYard, otherYard, documentInOtherYard, get, post, pdf, list, read };
}

const PROCESS_NOT_FOUND: ErrorBody = {
  name: "CoreSaasError", statusCode: 404, code: "NOT_FOUND", reason: "process_not_found", message: "Impound process was not found.",
};
const DOCUMENT_NOT_FOUND: ErrorBody = {
  name: "CoreSaasError", statusCode: 404, code: "NOT_FOUND", reason: "not_found", message: "Impound process was not found.",
};

test("T-FE-01 restrito em processo sem pátio recebe o 404 do desconhecido no GET e no POST", async () => {
  const f = fixture(new DenyFiscalOrgAuthorizer(), "own");
  const unknownGet = await f.get(randomUUID());
  const unknownPost = await f.post(randomUUID());
  assert.deepEqual(unknownGet, PROCESS_NOT_FOUND);
  assert.deepEqual(unknownPost, PROCESS_NOT_FOUND);
  assert.deepEqual(await f.get(f.noYard), unknownGet, "GET: processo sem pátio × desconhecido");
  assert.deepEqual(await f.post(f.noYard), unknownPost, "POST: processo sem pátio × desconhecido");
  assert.deepEqual(f.calls, [], "nada além do contexto do processo foi lido ou gravado");
});

test("T-FE-02 organização inteira em processo sem pátio segue com 422 yard_required", async () => {
  const f = fixture(new AllowMemoryFiscalOrgAuthorizer(), "all");
  const expected: ErrorBody = {
    name: "CoreSaasError", statusCode: 422, code: "FISCAL_DOCUMENT_PENDING", reason: "yard_required",
    message: "The impound process has no yard; NFS-e requires the provision municipality.",
  };
  assert.deepEqual(await f.get(f.noYard), expected, "GET");
  assert.deepEqual(await f.post(f.noYard), expected, "POST");
  assert.deepEqual(f.calls, []);
});

test("T-FE-03 pátio fora do escopo devolve o mesmo 404 do processo desconhecido", async () => {
  const f = fixture(new DenyFiscalOrgAuthorizer(), "own");
  for (const [route, call] of [["GET", f.get], ["POST", f.post]] as const) {
    const unknown = await call(randomUUID());
    const outside = await call(f.otherYard);
    assert.deepEqual(outside, unknown, `${route}: pátio fora do escopo × desconhecido`);
    assert.equal(outside.reason, "process_not_found", `${route}: reason`);
  }
  assert.deepEqual(f.calls, []);
});

test("T-FE-04 erro ao ler o escopo no processo sem pátio vira 404", async () => {
  const failing: FiscalOrgAuthorizer = { assertOrganizationWide: async () => { throw new Error("scope read failed"); } };
  const f = fixture(failing, "own");
  assert.deepEqual(await f.get(f.noYard), PROCESS_NOT_FOUND, "GET");
  assert.deepEqual(await f.post(f.noYard), PROCESS_NOT_FOUND, "POST");
  assert.deepEqual(f.calls, [], "nenhuma chamada ao repositório de documento, ao tomador nem à configuração");
});

test("T-FE-05 rotas por documento, PDF e lista seguem com o corpo de hoje", async () => {
  for (const [label, orgAuthorizer, scope] of [
    ["restrito", new DenyFiscalOrgAuthorizer(), "own"],
    ["organização inteira", new AllowMemoryFiscalOrgAuthorizer(), "all"],
  ] as const) {
    const f = fixture(orgAuthorizer, scope);
    assert.deepEqual(await f.pdf(f.noYard), PROCESS_NOT_FOUND, `${label}: PDF sem pátio`);
    assert.deepEqual(await f.list(f.noYard), PROCESS_NOT_FOUND, `${label}: lista sem pátio`);
    assert.deepEqual(await f.pdf(randomUUID()), PROCESS_NOT_FOUND, `${label}: PDF desconhecido`);
    assert.deepEqual(await f.list(randomUUID()), PROCESS_NOT_FOUND, `${label}: lista desconhecida`);
    assert.deepEqual(await f.read(randomUUID()), DOCUMENT_NOT_FOUND, `${label}: documento desconhecido`);
  }
  const restricted = fixture(new DenyFiscalOrgAuthorizer(), "own");
  assert.deepEqual(await restricted.pdf(restricted.otherYard), PROCESS_NOT_FOUND, "PDF de outro pátio");
  assert.deepEqual(await restricted.list(restricted.otherYard), PROCESS_NOT_FOUND, "lista de outro pátio");
  assert.deepEqual(await restricted.read(restricted.documentInOtherYard), DOCUMENT_NOT_FOUND, "documento de outro pátio (rota por documento)");
});
