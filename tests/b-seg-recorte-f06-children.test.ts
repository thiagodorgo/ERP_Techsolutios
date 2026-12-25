import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { ImpoundDocumentService } from "../src/modules/impound/impound.document.service.js";
import { ReceivedDocumentService } from "../src/modules/impound/impound.received-document.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";

const tenantId = randomUUID();
const processId = randomUUID();
const childId = randomUUID();
const yardA = randomUUID();
const yardB = randomUUID();
const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["impound:read", "impound:notify", "release:process"] } as unknown as ImpoundActorContext;
const yardReader: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }] };

// Repositório-espião: toda chamada fica registrada; só o portão pode aparecer quando o processo é do pátio B.
function spies() {
  const calls: string[] = [];
  const record = (scopes: Record<string, unknown>) => new Proxy({}, { get: (_target, name) => async () => { calls.push(String(name)); return scopes[String(name)]; } });
  const documents = record({ findProcessScope: { id: processId, yardId: yardB, authorityId: randomUUID() }, processExists: true });
  const received = record({ processExists: true });
  const impound = record({ findProcessById: { id: processId, tenantId, yardId: yardB, profileId: randomUUID(), status: "ACTIVE_CUSTODY" } });
  return { calls, documents, received, impound };
}

function documentCalls(service: ImpoundDocumentService): ReadonlyArray<() => Promise<unknown>> {
  return [
    () => service.listDocuments(actor, processId),
    () => service.getDocument(actor, processId, childId),
    () => service.listDocumentVersions(actor, processId, childId),
    () => service.createDocument(actor, processId, { documentType: "RELEASE_RECEIPT", title: "x" }),
    () => service.createDocumentVersion(actor, processId, childId, { reason: "x" }),
    () => service.issueAndRegisterDocumentPrint(actor, processId, "RELEASE_RECEIPT", {}),
    () => service.issueAndRegisterDocumentPrint(actor, processId, "RELEASE_RECEIPT", { documentId: childId }),
    () => service.issueQrCode(actor, processId),
  ];
}

function receivedCalls(service: ReceivedDocumentService): ReadonlyArray<() => Promise<unknown>> {
  return [
    () => service.list(actor, processId, false),
    () => service.list(actor, processId, true),
    () => service.create(actor, processId, { receivedOn: "2026-11-02", description: "x" }),
    () => service.voidDocument(actor, processId, childId, { reason: "x" }),
  ];
}

const failsWith = (statusCode: number, code: string, reason: string) => (error: unknown) => {
  const actual = error as { statusCode?: number; code?: string; reason?: string };
  assert.deepEqual([actual.statusCode, actual.code, actual.reason], [statusCode, code, reason]);
  return true;
};

test("T-F06-SVC/document: processo do pátio B é recusado antes de qualquer leitura ou escrita de documento", async () => {
  const { calls, documents } = spies();
  const service = new ImpoundDocumentService(documents as never, undefined, yardReader);
  for (const call of documentCalls(service)) {
    calls.length = 0;
    await assert.rejects(call(), failsWith(404, "IMPOUND_NOT_FOUND", "process_not_found"));
    assert.deepEqual(calls, ["findProcessScope"]);
  }
});

test("T-F06-SVC/received: processo do pátio B é recusado antes de qualquer leitura ou escrita de ofício", async () => {
  const { calls, received, impound } = spies();
  const service = new ReceivedDocumentService(received as never, undefined, yardReader, new ImpoundService(impound as never, undefined, yardReader));
  for (const call of receivedCalls(service)) {
    calls.length = 0;
    await assert.rejects(call(), failsWith(404, "IMPOUND_PROCESS_NOT_FOUND", "process_not_found"));
    assert.deepEqual(calls, ["findProcessById"]);
  }
});

test("T-F06-SVC/received: erro do portão que não é 404 sobe como veio, nunca vira acesso", async () => {
  const { calls, received } = spies();
  const failure = new Error("falha do portão");
  const service = new ReceivedDocumentService(received as never, undefined, yardReader, { get: async () => { throw failure; } });
  await assert.rejects(service.list(actor, processId, false), (error) => error === failure);
  assert.deepEqual(calls, []);
});

test("T-F06-NO-READER: sem leitor, as portas de documento e ofício respondem 503 antes de qualquer consulta", async () => {
  const { calls, documents, received, impound } = spies();
  const unavailable = failsWith(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable");
  for (const call of documentCalls(new ImpoundDocumentService(documents as never))) await assert.rejects(call(), unavailable);
  const gate = new ImpoundService(impound as never, undefined, yardReader);
  for (const service of [new ReceivedDocumentService(received as never), new ReceivedDocumentService(received as never, undefined, undefined, gate), new ReceivedDocumentService(received as never, undefined, yardReader)]) {
    for (const call of receivedCalls(service)) await assert.rejects(call(), unavailable);
  }
  assert.deepEqual(calls, []);
});

function expressionsOf(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const args = (node.arguments ?? []).map((argument) => argument.getText(source).replace(/\s+/g, " ")).join(", ");
      found.push(`${ts.isNewExpression(node) ? "new" : "call"}:${node.expression.getText(source)}(${args})`);
    }
    if (ts.isParameter(node) && node.initializer) found.push(`default:${node.name.getText(source)}=${node.initializer.getText(source)}`);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("T-F06-COMPOSE: app, router, default e builder ligam o leitor de escopo no mesmo cliente", () => {
  const dir = "src/modules/impound/";
  // O único argumento é o nome de quem registrou (8º parâmetro); os sete serviços seguem nos defaults.
  assert.ok(
    expressionsOf("src/app.ts").includes(`call:createImpoundRouter(${"undefined, ".repeat(7)}resolveUserName)`),
    "o app usa os defaults do router",
  );
  const routes = expressionsOf(`${dir}impound.routes.ts`);
  for (const item of [
    "default:resolveDocumentService=createDefaultImpoundDocumentService",
    "default:resolveReceivedDocumentService=createDefaultReceivedDocumentService",
    "default:resolveChecklistLinkService=createDefaultImpoundChecklistLinkService",
    "new:ImpoundDocumentController(resolveDocumentService)",
    "new:ReceivedDocumentController(resolveReceivedDocumentService)",
  ]) assert.ok(routes.includes(item), item);

  const reader = "new:RlsUserAccessScopeRepository(client)";
  const document = expressionsOf(`${dir}impound.document.service.ts`);
  for (const item of ["call:buildPrismaImpoundDocumentService(prisma)", reader, "new:ImpoundDocumentService(new RlsPrismaImpoundDocumentRepository(client), undefined, scopeReader)", "new:ImpoundDocumentService(memoryRepository, undefined, scopeReader)"]) {
    assert.ok(document.includes(item), item);
  }
  const received = expressionsOf(`${dir}impound.received-document.service.ts`);
  for (const item of [
    "call:buildPrismaReceivedDocumentService(prisma)", reader,
    "new:ImpoundService(new RlsPrismaImpoundRepository(client), undefined, scopeReader, undefined, undefined, new RlsPrismaBranchRepository(client))",
    "new:ReceivedDocumentService(new RlsPrismaReceivedDocumentRepository(client), undefined, scopeReader, processGate)",
    "new:ReceivedDocumentService(memoryRepository, undefined, scopeReader, processGate)",
  ]) assert.ok(received.includes(item), item);
  const link = expressionsOf(`${dir}impound.checklist-link.service.ts`);
  for (const item of ["call:buildPrismaImpoundChecklistLinkService(prisma)", reader, "new:RlsPrismaImpoundChecklistLinkRepository(client)"]) assert.ok(link.includes(item), item);
});

// Todo ponto de produção que constrói os dois serviços passa um leitor: sem ele o usuário veria 503 no lugar do documento.
test("T-F06-COMPOSE/pontos: nenhum `new` dos dois serviços em src/ fica sem leitor de escopo", () => {
  const built: string[] = [];
  for (const file of ts.sys.readDirectory("src", [".ts"])) {
    if (!/(ImpoundDocument|ReceivedDocument)Service/.test(readFileSync(file, "utf8"))) continue;
    built.push(...expressionsOf(file).filter((item) => /^new:(ImpoundDocument|ReceivedDocument)Service\(/.test(item)));
  }
  assert.equal(built.length, 4, built.join("\n"));
  for (const item of built) assert.match(item, /, undefined, scopeReader[,)]/);
});
